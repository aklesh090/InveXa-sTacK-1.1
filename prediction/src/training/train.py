"""End-to-end training pipeline: baselines, LightGBM tuning, comparison, and artifact persistence."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from src.config import AppSettings, EnvSettings, get_app_settings, get_env_settings
from src.data.cleaning import clean_sales_data
from src.data.loader import build_repository
from src.data.repository import Repository
from src.features.build_features import build_features, build_horizon_targets
from src.models.baselines import (
    ExponentialSmoothingBaseline,
    MovingAverage28Baseline,
    NaiveLastHBaseline,
    SeasonalNaiveBaseline,
)
from src.models.lightgbm_model import predict_horizon_model, tune_and_train_horizon_model
from src.models.registry import ModelRegistry
from src.training.evaluate import (
    evaluate_predictions_breakdown,
    filter_eval_rows,
    make_time_splits,
)


def _render_model_metrics_markdown(
    model_version: str,
    trained_at: str,
    train_range: str,
    test_range: str,
    horizon_results: dict[int, dict[str, Any]],
) -> str:
    lines = [
        "# Model Evaluation & Baseline Comparison Report",
        "",
        f"- **Model Version:** `{model_version}`",
        f"- **Trained At:** {trained_at}",
        f"- **Train Window:** {train_range}",
        f"- **Held-out Test Window:** {test_range}",
        "- **Strategy:** Direct multi-horizon LightGBM (`tweedie` vs `regression` selected by rolling-origin CV WAPE) + quantile models (0.1, 0.9). LightGBM is promoted per horizon only if it beats the best baseline WAPE on the held-out test window.",
        "",
    ]

    for h, res in sorted(horizon_results.items()):
        lines.extend(
            [
                f"## Horizon: {h} Days",
                f"- **Selected Model:** `{res['selected_model']}` ({res['selection_reason']})",
                "",
                "### Overall Baseline vs LightGBM Comparison",
                "| Model | WAPE | MAE | RMSE | Bias | Interval Coverage | Trend Accuracy |",
                "|---|---|---|---|---|---|---|",
            ]
        )
        for m_name, m_dict in res["models"].items():
            ov = m_dict["overall"]
            cov = f"{ov['interval_coverage']:.3f}" if ov["interval_coverage"] is not None else "—"
            tacc = f"{ov['trend_accuracy']:.3f}" if ov["trend_accuracy"] is not None else "—"
            lines.append(
                f"| {m_name} | {ov['wape']:.4f} | {ov['mae']:.2f} | {ov['rmse']:.2f} | {ov['bias']:+.4f} | {cov} | {tacc} |"
            )

        sel_breakdown = res["models"][res["selected_model"]]
        if sel_breakdown.get("per_category"):
            lines.extend(
                [
                    "",
                    f"### Per-Category Breakdown (`{res['selected_model']}`)",
                    "| Category | WAPE | MAE | Bias | Rows |",
                    "|---|---|---|---|---|",
                ]
            )
            for cat, cm in sorted(sel_breakdown["per_category"].items()):
                lines.append(
                    f"| {cat} | {cm['wape']:.4f} | {cm['mae']:.2f} | {cm['bias']:+.4f} | {cm['n_rows']} |"
                )

        if sel_breakdown.get("per_volume_bucket"):
            lines.extend(
                [
                    "",
                    f"### Per-Volume-Bucket Breakdown (`{res['selected_model']}`)",
                    "| Volume Bucket | WAPE | MAE | Bias | Rows |",
                    "|---|---|---|---|---|",
                ]
            )
            for bkt, bm in sel_breakdown["per_volume_bucket"].items():
                lines.append(
                    f"| {bkt} | {bm['wape']:.4f} | {bm['mae']:.2f} | {bm['bias']:+.4f} | {bm['n_rows']} |"
                )
        lines.append("")

    return "\n".join(lines)


def run_training_pipeline(
    repo: Repository | None = None,
    settings: AppSettings | None = None,
    env: EnvSettings | None = None,
    optuna_trials: int | None = None,
    promote_if_better: bool = False,
    write_report: bool = True,
) -> dict[str, Any]:
    """Execute full training, evaluation against baselines, artifact save, and optional promotion."""
    env = env or get_env_settings()
    settings = settings or get_app_settings()
    repo = repo or build_repository(env=env, settings=settings)

    sales_df = repo.get_sales()
    products_df = repo.get_products()
    if sales_df.empty:
        raise ValueError("Cannot train: repository returned empty sales data.")

    clean_df, quality_summary = clean_sales_data(
        sales_df,
        products_df=products_df,
        outlier_percentile=settings.data.outlier_percentile,
        discontinued_inactive_days=settings.data.discontinued_inactive_days,
        system_outage_zero_fraction=settings.data.system_outage_zero_fraction,
    )
    feat_df = build_features(
        clean_df,
        products_df=products_df,
        holiday_calendar_path=settings.locale.holiday_calendar_path,
    )
    horizons = settings.modeling.horizons
    tdf = build_horizon_targets(feat_df, horizons=horizons)

    cv_splits, test_split = make_time_splits(
        tdf["date"],
        test_window_days=settings.modeling.test_window_days,
        cv_folds=settings.modeling.cv_folds,
        cv_val_days=settings.modeling.cv_val_days,
    )

    # Instantiate baselines (limit exp_smoothing to sample of 15 products for fast comparison)
    baselines = {
        "naive": NaiveLastHBaseline(),
        "moving_avg_28": MovingAverage28Baseline(),
        "seasonal_naive": SeasonalNaiveBaseline(clean_df),
        "exp_smoothing": ExponentialSmoothingBaseline(clean_df, max_products=15),
    }

    trials = settings.modeling.optuna_trials if optuna_trials is None else optuna_trials
    cat_categories = {
        col: sorted(tdf[col].astype(str).unique().tolist())
        for col in ("product_id", "category_id")
        if col in tdf.columns
    }

    horizon_results: dict[int, dict[str, Any]] = {}
    bundle_models: dict[int, Any] = {}
    selected_strategy: dict[int, str] = {}

    for h in horizons:
        eval_rows = filter_eval_rows(
            tdf, eval_start=test_split.eval_start, eval_end=test_split.eval_end, horizon=h
        )
        if eval_rows.empty:
            raise ValueError(f"Empty held-out evaluation window for horizon={h}")

        eval_base = eval_rows.copy()
        eval_base["actual"] = eval_base[f"target_h{h}"]

        model_breakdowns: dict[str, dict[str, Any]] = {}
        best_baseline_name = ""
        best_baseline_wape = float("inf")

        for b_name, b_model in baselines.items():
            preds = b_model.predict(eval_base, horizon=h)
            frame = eval_base.copy()
            frame["forecast"] = preds
            bd = evaluate_predictions_breakdown(frame, horizon=h)
            model_breakdowns[b_name] = bd
            wape_val = bd["overall"]["wape"]
            if wape_val is not None and wape_val < best_baseline_wape:
                best_baseline_wape = wape_val
                best_baseline_name = b_name

        # Train LightGBM strictly up to test_split.train_end for honest held-out evaluation
        lgb_test_model = tune_and_train_horizon_model(
            feat_df=tdf,
            cv_splits=cv_splits,
            train_end=test_split.train_end,
            horizon=h,
            n_trials=trials,
            seed=settings.modeling.random_seed,
            quantiles=tuple(settings.modeling.quantiles),  # type: ignore[arg-type]
        )
        p_test, l_test, h_test = predict_horizon_model(lgb_test_model, eval_base, cat_categories)
        lgb_frame = eval_base.copy()
        lgb_frame["forecast"] = p_test
        lgb_frame["forecast_low"] = l_test
        lgb_frame["forecast_high"] = h_test
        lgb_bd = evaluate_predictions_breakdown(lgb_frame, horizon=h)
        model_breakdowns["lightgbm"] = lgb_bd

        lgb_wape = float(lgb_bd["overall"]["wape"] or 1.0)
        lgb_bias = float(lgb_bd["overall"]["bias"] or 0.0)
        beats_baseline = lgb_wape < best_baseline_wape
        bias_ok = abs(lgb_bias) <= (settings.monitoring.max_abs_bias_pct / 100.0)

        if beats_baseline:
            sel = "lightgbm"
            reason = (
                f"LightGBM WAPE ({lgb_wape:.4f}) beat best baseline '{best_baseline_name}' ({best_baseline_wape:.4f})"
                + ("" if bias_ok else f"; note bias={lgb_bias:+.4f} exceeds +/-10%")
            )
        else:
            sel = best_baseline_name
            reason = (
                f"Fallback to '{best_baseline_name}' ({best_baseline_wape:.4f}) because LightGBM WAPE was {lgb_wape:.4f}"
            )

        selected_strategy[h] = sel
        horizon_results[h] = {
            "selected_model": sel,
            "selection_reason": reason,
            "best_baseline": best_baseline_name,
            "best_baseline_wape": best_baseline_wape,
            "models": model_breakdowns,
        }

        # Refit final production model up to max_date (keeping tuned params/objective)
        max_dt = pd.Timestamp(tdf["date"].max()).normalize()
        from src.models.lightgbm_model import HorizonModelSet, _prepare_X_y
        from src.training.evaluate import filter_train_rows
        import lightgbm as lgb

        full_rows = filter_train_rows(tdf, train_end=max_dt, horizon=h)
        X_all, y_all = _prepare_X_y(full_rows, h, lgb_test_model.feature_columns, cat_categories)
        p_full = lgb.LGBMRegressor(**lgb_test_model.best_params)
        p_full.fit(X_all, y_all)
        q_base = {
            k: v
            for k, v in lgb_test_model.best_params.items()
            if k not in ("objective", "tweedie_variance_power")
        }
        q_low = lgb.LGBMRegressor(**q_base, objective="quantile", alpha=settings.modeling.quantiles[0])
        q_low.fit(X_all, y_all)
        q_high = lgb.LGBMRegressor(**q_base, objective="quantile", alpha=settings.modeling.quantiles[1])
        q_high.fit(X_all, y_all)

        bundle_models[h] = HorizonModelSet(
            horizon=h,
            objective=lgb_test_model.objective,
            point_model=p_full,
            low_model=q_low,
            high_model=q_high,
            best_params=lgb_test_model.best_params,
            feature_columns=lgb_test_model.feature_columns,
        )

    now_iso = datetime.now(timezone.utc).isoformat()
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H%M%SZ")
    model_version = f"lgbm_v1_{stamp}"
    train_range = f"{tdf['date'].min().strftime('%Y-%m-%d')} to {test_split.train_end.strftime('%Y-%m-%d')}"
    test_range = f"{test_split.eval_start.strftime('%Y-%m-%d')} to {test_split.eval_end.strftime('%Y-%m-%d')}"

    # Primary comparison metric: average selected WAPE across horizons
    avg_wape = float(
        np.mean([res["models"][res["selected_model"]]["overall"]["wape"] for res in horizon_results.values()])
    )

    # Check promotion rule against currently active model
    active_run = repo.get_active_model_run()
    promoted = True
    promotion_reason = "Initial active model"
    if promote_if_better and active_run is not None:
        prev_wape = active_run.get("metrics_json", {}).get("avg_test_wape")
        if prev_wape is not None and avg_wape >= float(prev_wape):
            promoted = False
            promotion_reason = (
                f"Not promoted: new avg WAPE ({avg_wape:.4f}) did not improve over active ({float(prev_wape):.4f})"
            )
        else:
            promotion_reason = (
                f"Promoted: new avg WAPE ({avg_wape:.4f}) improved over active ({prev_wape})"
            )

    registry = ModelRegistry(env.artifacts_dir)
    bundle = {
        "model_version": model_version,
        "horizons": bundle_models,
        "selected_strategy": selected_strategy,
        "categorical_categories": cat_categories,
    }
    metadata = {
        "model_version": model_version,
        "trained_at": now_iso,
        "train_range": train_range,
        "test_range": test_range,
        "avg_test_wape": round(avg_wape, 4),
        "selected_strategy": selected_strategy,
        "horizon_results": horizon_results,
        "data_quality": quality_summary.to_dict(),
        "promoted": promoted,
        "promotion_reason": promotion_reason,
    }
    artifact_path = registry.save_bundle(model_version, bundle, metadata)

    repo.save_model_run(
        {
            "model_version": model_version,
            "trained_at": now_iso,
            "train_range": train_range,
            "test_range": test_range,
            "metrics_json": {
                "avg_test_wape": round(avg_wape, 4),
                "horizons": {str(h): res for h, res in horizon_results.items()},
            },
            "artifact_path": str(artifact_path),
            "is_active": promoted,
            "promotion_reason": promotion_reason,
        }
    )

    if write_report:
        report_md = _render_model_metrics_markdown(
            model_version=model_version,
            trained_at=now_iso,
            train_range=train_range,
            test_range=test_range,
            horizon_results=horizon_results,
        )
        rep_path = Path(env.reports_dir) / "model_metrics.md"
        rep_path.parent.mkdir(parents=True, exist_ok=True)
        rep_path.write_text(report_md, encoding="utf-8")

    return metadata
