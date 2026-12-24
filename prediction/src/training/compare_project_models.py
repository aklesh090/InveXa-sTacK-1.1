r"""Individual testing & side-by-side benchmark runner for cloned project models.

Evaluates each cloned project model (individually or all together) against the
exact same chronological dataset split so results can be compared fairly inside
`prediction/` without modifying any production project files.

Examples (run inside `prediction/`):
    # Test ONE cloned model individually:
    .\.venv\Scripts\python.exe -m src.training.compare_project_models --model project_app_sarima

    # Compare ALL cloned project models side-by-side on the same dataset:
    .\.venv\Scripts\python.exe -m src.training.compare_project_models --model all

    # Compare cloned project models + prediction baselines + LightGBM together:
    .\.venv\Scripts\python.exe -m src.training.compare_project_models --model all --include-prediction-models
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from src.config import get_app_settings
from src.data.cleaning import clean_sales_data
from src.data.loader import load_kaggle_retail_csv
from src.features.build_features import build_features, build_horizon_targets
from src.models.baselines import (
    ExponentialSmoothingBaseline,
    MovingAverage28Baseline,
    NaiveLastHBaseline,
    SeasonalNaiveBaseline,
)
from src.models.lightgbm_model import predict_horizon_model, tune_and_train_horizon_model
from src.models.project_models import (
    PROJECT_MODEL_CLASSES,
    create_project_model,
    list_project_models,
)
from src.models.project_models_v2 import (
    CANDIDATE_V2_CLASSES,
    create_candidate_v2_model,
    list_candidate_v2_models,
)
from src.training.evaluate import evaluate_predictions_breakdown, filter_eval_rows, make_time_splits


def prepare_shared_dataset(
    csv_path: str | Path = "retail_store_inventory.csv",
    horizons: list[int] | None = None,
    test_ratio: float = 0.20,
) -> dict[str, Any]:
    """Load, clean, featurize, and split the shared dataset once for fair model comparison."""
    horizons = horizons or [7, 14, 30]
    settings = get_app_settings()

    sales_df, products_df, raw_meta = load_kaggle_retail_csv(csv_path)
    clean_df, clean_report = clean_sales_data(sales_df, products_df=products_df)
    feat_df = build_features(
        clean_df,
        products_df=products_df,
        holiday_calendar_path=settings.locale.holiday_calendar_path,
    )
    tdf = build_horizon_targets(feat_df, horizons=horizons)

    min_dt = tdf["date"].min()
    max_dt = tdf["date"].max()
    total_days = int((max_dt - min_dt).days + 1)
    test_days = max(max(horizons), int(round(total_days * test_ratio)))
    train_days = total_days - test_days

    cv_splits, test_split = make_time_splits(
        tdf["date"],
        test_window_days=test_days,
        cv_folds=3,
        cv_val_days=42,
    )

    return {
        "csv_path": str(csv_path),
        "raw_meta": raw_meta,
        "clean_report": clean_report,
        "clean_df": clean_df,
        "tdf": tdf,
        "horizons": horizons,
        "total_days": total_days,
        "train_days": train_days,
        "test_days": test_days,
        "min_dt": min_dt,
        "max_dt": max_dt,
        "cv_splits": cv_splits,
        "test_split": test_split,
    }


def evaluate_single_forecaster(
    forecaster_id: str,
    predict_fn,
    eval_rows: pd.DataFrame,
    horizon: int,
    include_breakdowns: bool = True,
) -> dict[str, Any]:
    """Run one model on `eval_rows` and compute standardized Section 8 metrics + runtime."""
    t0 = time.perf_counter()
    preds = predict_fn(eval_rows, horizon)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    fr = eval_rows.copy()
    fr["forecast"] = np.clip(np.asarray(preds, dtype=float), 0.0, None)
    breakdown = evaluate_predictions_breakdown(fr, horizon=horizon)
    ov = breakdown["overall"]
    acc = round((1.0 - float(ov["wape"])) * 100.0, 2) if ov.get("wape") is not None else None

    result: dict[str, Any] = {
        "model_id": forecaster_id,
        "horizon": horizon,
        "accuracy_pct": acc,
        "runtime_ms": elapsed_ms,
        **ov,
    }
    if include_breakdowns:
        result["per_category"] = breakdown["per_category"]
        result["per_volume_bucket"] = breakdown["per_volume_bucket"]
    return result


def run_comparison(
    csv_path: str | Path = "retail_store_inventory.csv",
    selected_models: list[str] | None = None,
    include_prediction_models: bool = False,
    include_v2: bool = False,
    include_lgbm: bool = False,
    horizons: list[int] | None = None,
    test_ratio: float = 0.20,
    lgbm_trials: int = 8,
    output_md: str | Path | None = "reports/project_models_comparison.md",
    output_json: str | Path | None = "reports/project_models_comparison.json",
) -> dict[str, Any]:
    """Run selected cloned project models / v2 candidates (individually or together) on the same dataset."""
    horizons = horizons or [7, 14, 30]
    ds = prepare_shared_dataset(csv_path=csv_path, horizons=horizons, test_ratio=test_ratio)
    clean_df: pd.DataFrame = ds["clean_df"]
    tdf: pd.DataFrame = ds["tdf"]
    test_split = ds["test_split"]
    cv_splits = ds["cv_splits"]

    all_registry: dict[str, Any] = {**PROJECT_MODEL_CLASSES, **CANDIDATE_V2_CLASSES}
    if not selected_models or selected_models == ["all"]:
        project_ids = list(PROJECT_MODEL_CLASSES.keys())
        if include_v2:
            project_ids = project_ids + list(CANDIDATE_V2_CLASSES.keys())
    else:
        for mid in selected_models:
            if mid not in all_registry:
                raise ValueError(f"Unknown model '{mid}'. Choose from: {', '.join(all_registry.keys())} or 'all'")
        project_ids = list(selected_models)
        if include_v2:
            for cid in CANDIDATE_V2_CLASSES:
                if cid not in project_ids:
                    project_ids.append(cid)

    # Instantiate each requested cloned / candidate model with its distinct identity
    model_entries: list[tuple[str, str, Any]] = []
    for mid in project_ids:
        if mid in PROJECT_MODEL_CLASSES:
            inst = create_project_model(mid, clean_df)
        else:
            inst = create_candidate_v2_model(mid, clean_df)
        model_entries.append((mid, inst.source_reference, lambda df, h, m=inst: m.predict(df, horizon=h)))

    run_lgbm = bool(include_prediction_models or include_lgbm)
    if include_prediction_models:
        baseline_map = [
            ("pred_naive", "prediction :: NaiveLastHBaseline", NaiveLastHBaseline()),
            ("pred_moving_avg_28", "prediction :: MovingAverage28Baseline", MovingAverage28Baseline()),
            ("pred_seasonal_naive", "prediction :: SeasonalNaiveBaseline", SeasonalNaiveBaseline(clean_df)),
            ("pred_exp_smoothing", "prediction :: ExponentialSmoothingBaseline", ExponentialSmoothingBaseline(clean_df, max_products=25)),
        ]
        for bid, src_ref, b_inst in baseline_map:
            model_entries.append((bid, src_ref, lambda df, h, m=b_inst: m.predict(df, horizon=h)))
    elif include_lgbm:
        model_entries.append(
            ("pred_moving_avg_28", "prediction :: MovingAverage28Baseline", lambda df, h, m=MovingAverage28Baseline(): m.predict(df, horizon=h))
        )

    cat_cats = {
        col: sorted(tdf[col].astype(str).unique().tolist())
        for col in ("product_id", "category_id")
    }

    report: dict[str, Any] = {
        "dataset": {
            "csv_path": ds["csv_path"],
            "total_days": ds["total_days"],
            "train_days": ds["train_days"],
            "test_days": ds["test_days"],
            "train_range": f"{ds['min_dt'].date()} to {test_split.train_end.date()}",
            "test_range": f"{test_split.eval_start.date()} to {test_split.eval_end.date()}",
            "products": int(clean_df["product_id"].nunique()),
        },
        "models_tested": [
            {"id": m_id, "source": src_ref} for m_id, src_ref, _ in model_entries
        ] + ([{"id": "pred_lightgbm", "source": "prediction :: tune_and_train_horizon_model"}] if run_lgbm else []),
        "horizons": {},
    }

    md_lines = [
        "# Project Models Individual & Comparison Benchmark",
        "",
        f"- **Shared Dataset:** `{ds['csv_path']}` ({int(clean_df['product_id'].nunique())} SKUs, {ds['total_days']} days)",
        f"- **Train Window:** `{ds['min_dt'].date()}` to `{test_split.train_end.date()}` ({ds['train_days']} days)",
        f"- **Held-Out Test Window:** `{test_split.eval_start.date()}` to `{test_split.eval_end.date()}` ({ds['test_days']} days)",
        "- **Leakage Rule:** Every model receives strictly `< cutoff_date t` historical observations.",
        "",
        "## Model Identities Tested",
        "| Model Identity | Origin |",
        "|---|---|",
    ]
    for m_id, src_ref, _ in model_entries:
        md_lines.append(f"| `{m_id}` | `{src_ref}` |")
    if run_lgbm:
        md_lines.append("| `pred_lightgbm` | `prediction :: tune_and_train_horizon_model` |")
    md_lines.append("")

    for h in horizons:
        eval_rows = filter_eval_rows(tdf, test_split.eval_start, test_split.eval_end, horizon=h).copy()
        eval_rows["actual"] = eval_rows[f"target_h{h}"]

        horizon_results: list[dict[str, Any]] = []
        for m_id, _, fn in model_entries:
            res = evaluate_single_forecaster(m_id, fn, eval_rows, horizon=h)
            horizon_results.append(res)

        if run_lgbm:
            t0 = time.perf_counter()
            lgbm_model = tune_and_train_horizon_model(
                tdf,
                cv_splits=cv_splits,
                train_end=test_split.train_end,
                horizon=h,
                n_trials=lgbm_trials,
                seed=42,
            )
            preds, _, _ = predict_horizon_model(lgbm_model, eval_rows, cat_cats)
            lgbm_res = evaluate_single_forecaster(
                f"pred_lightgbm ({lgbm_model.objective})",
                lambda _df, _h, p=preds: p,
                eval_rows,
                horizon=h,
            )
            lgbm_res["runtime_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
            horizon_results.append(lgbm_res)

        # Rank best WAPE first
        horizon_results.sort(key=lambda r: float("inf") if r.get("wape") is None else r["wape"])
        report["horizons"][str(h)] = horizon_results

        md_lines.extend(
            [
                f"## Horizon: {h} Days ({len(eval_rows):,} test predictions)",
                "| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |",
                "|---|---|---|---|---|---|---|---|---|",
            ]
        )
        for rank, r in enumerate(horizon_results, start=1):
            wape_s = f"{r['wape']:.4f}" if r.get("wape") is not None else "—"
            acc_s = f"{r['accuracy_pct']:.2f}%" if r.get("accuracy_pct") is not None else "—"
            mae_s = f"{r['mae']:.2f}" if r.get("mae") is not None else "—"
            rmse_s = f"{r['rmse']:.2f}" if r.get("rmse") is not None else "—"
            bias_s = f"{r['bias']:+.4f}" if r.get("bias") is not None else "—"
            trend_s = f"{r['trend_accuracy']:.3f}" if r.get("trend_accuracy") is not None else "—"
            md_lines.append(
                f"| {rank} | `{r['model_id']}` | {wape_s} | {acc_s} | {mae_s} | {rmse_s} | {bias_s} | {trend_s} | {r['runtime_ms']:.1f} |"
            )
        md_lines.append("")

    if output_md:
        md_path = Path(output_md)
        md_path.parent.mkdir(parents=True, exist_ok=True)
        md_path.write_text("\n".join(md_lines), encoding="utf-8")

    if output_json:
        json_path = Path(output_json)
        json_path.parent.mkdir(parents=True, exist_ok=True)
        json_path.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")

    return report


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Test or compare cloned project models inside prediction/")
    parser.add_argument(
        "--model",
        nargs="+",
        default=["all"],
        help="One or more project model IDs to test individually, or 'all'",
    )
    parser.add_argument(
        "--list-models",
        action="store_true",
        help="Print all cloned project model identities and exit",
    )
    parser.add_argument(
        "--include-prediction-models",
        action="store_true",
        help="Also run prediction's built-in baselines & LightGBM on the exact same test split",
    )
    parser.add_argument(
        "--include-v2",
        action="store_true",
        help="Include improved v2 candidate models alongside v1 clones",
    )
    parser.add_argument(
        "--include-lgbm",
        action="store_true",
        help="Also include prediction's LightGBM + MA28 without running slow statsmodels ExpSmoothing",
    )
    parser.add_argument("--csv", default="retail_store_inventory.csv", help="Dataset CSV path relative to prediction/")
    parser.add_argument("--horizons", nargs="+", type=int, default=[7, 14, 30], help="Horizons to evaluate")
    parser.add_argument("--test-split", type=float, default=0.20, help="Chronological held-out test fraction")
    parser.add_argument("--trials", type=int, default=8, help="LightGBM Optuna trials when --include-prediction-models is set")
    parser.add_argument("--output-md", default="reports/project_models_comparison.md", help="Markdown report path")
    parser.add_argument("--output-json", default="reports/project_models_comparison.json", help="JSON report path")
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    if args.list_models:
        for item in list_project_models() + list_candidate_v2_models():
            print(f"{item['id']:32s} | {item['source']:62s} | {item['description']}")
        return

    report = run_comparison(
        csv_path=args.csv,
        selected_models=args.model,
        include_prediction_models=args.include_prediction_models,
        include_v2=args.include_v2,
        include_lgbm=args.include_lgbm,
        horizons=args.horizons,
        test_ratio=args.test_split,
        lgbm_trials=args.trials,
        output_md=args.output_md,
        output_json=args.output_json,
    )
    for h_str, rows in report["horizons"].items():
        print(f"\n=== Horizon {h_str} Days ===")
        for rank, r in enumerate(rows, start=1):
            print(
                f"#{rank} {r['model_id']:32s} | WAPE={r['wape']:.4f} | Acc={r['accuracy_pct']:.2f}% | "
                f"MAE={r['mae']:.2f} | RMSE={r['rmse']:.2f} | Bias={r['bias']:+.4f}"
            )
    print(f"\nSaved reports: {args.output_md} and {args.output_json}")


if __name__ == "__main__":
    main()
