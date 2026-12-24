r"""Overfitting & generalization diagnostics for LightGBM and project forecasting models.

Measures:
1. Train-set vs Rolling-CV vs Held-Out Test WAPE & MAE gaps across horizons (7, 14, 30 days)
2. Chronological stability across multiple unseen CV folds + final held-out test window
3. Cross-store generalization (train LightGBM on stores S001-S003, evaluate on unseen S004-S005)

Usage (inside `prediction/`):
    .\.venv\Scripts\python.exe -m src.training.overfitting_check
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from src.models.baselines import MovingAverage28Baseline
from src.models.lightgbm_model import predict_horizon_model, tune_and_train_horizon_model
from src.models.project_models import ProjectAppLinearRegressionForecaster
from src.models.project_models_v2 import (
    CandidateHoltWintersV2Forecaster,
    CandidateIntelligenceV2Forecaster,
    CandidateLinearShrunkV2Forecaster,
    CandidateSarimaV2Forecaster,
)
from src.training.compare_project_models import prepare_shared_dataset
from src.training.evaluate import compute_metrics, filter_eval_rows, filter_train_rows


def _classify_overfit_risk(train_wape: float | None, test_wape: float | None, cv_wapes: list[float]) -> str:
    if train_wape is None or test_wape is None:
        return "UNKNOWN"
    gap = test_wape - train_wape
    ratio = test_wape / max(train_wape, 1e-6)
    cv_std = float(np.std(cv_wapes)) if len(cv_wapes) >= 2 else 0.0
    if gap >= 0.06 or ratio >= 1.35 or cv_std >= 0.04:
        return "HIGH"
    if gap >= 0.025 or ratio >= 1.15 or cv_std >= 0.02:
        return "MODERATE"
    return "LOW"


def _score_eval(df: pd.DataFrame, preds: np.ndarray, horizon: int) -> dict[str, Any]:
    tmp = df.copy()
    tmp["actual"] = tmp[f"target_h{horizon}"]
    tmp["forecast"] = np.clip(np.asarray(preds, dtype=float), 0.0, None)
    return compute_metrics(tmp, horizon=horizon)


def run_overfitting_audit(
    csv_path: str | Path = "retail_store_inventory.csv",
    horizons: list[int] | None = None,
    lgbm_trials: int = 8,
    output_md: str | Path | None = "reports/overfitting_report.md",
    output_json: str | Path | None = "reports/overfitting_report.json",
) -> dict[str, Any]:
    """Run train-vs-CV-vs-test and unseen-store overfitting diagnostics."""
    horizons = horizons or [7, 14, 30]
    ds = prepare_shared_dataset(csv_path=csv_path, horizons=horizons, test_ratio=0.20)
    clean_df: pd.DataFrame = ds["clean_df"]
    tdf: pd.DataFrame = ds["tdf"]
    cv_splits = ds["cv_splits"]
    test_split = ds["test_split"]

    cat_cats = {
        col: sorted(tdf[col].astype(str).unique().tolist())
        for col in ("product_id", "category_id")
    }

    series_models = [
        ("project_app_linear_regression", ProjectAppLinearRegressionForecaster(clean_df)),
        ("candidate_intelligence_v2", CandidateIntelligenceV2Forecaster(clean_df)),
        ("candidate_linear_shrunk_v2", CandidateLinearShrunkV2Forecaster(clean_df)),
        ("candidate_sarima_v2", CandidateSarimaV2Forecaster(clean_df)),
        ("candidate_holt_winters_v2", CandidateHoltWintersV2Forecaster(clean_df)),
        ("pred_moving_avg_28", MovingAverage28Baseline()),
    ]

    report: dict[str, Any] = {
        "dataset": str(csv_path),
        "train_range": f"{ds['min_dt'].date()} to {test_split.train_end.date()}",
        "test_range": f"{test_split.eval_start.date()} to {test_split.eval_end.date()}",
        "horizons": {},
        "cross_store_generalization": {},
    }

    md_lines = [
        "# Overfitting & Generalization Audit Report",
        "",
        f"- **Dataset:** `{csv_path}` ({int(clean_df['product_id'].nunique())} SKUs, {ds['total_days']} days)",
        f"- **Train Window:** `{ds['min_dt'].date()}` to `{test_split.train_end.date()}` ({ds['train_days']} days)",
        f"- **Held-Out Test Window:** `{test_split.eval_start.date()}` to `{test_split.eval_end.date()}` ({ds['test_days']} days)",
        f"- **Rolling CV Folds:** {len(cv_splits)} chronological folds strictly before test start",
        "",
    ]

    # Sample trailing 90-day train window (using only pre-cutoff history per row, bounded strictly <= train_end)
    train_probe_start = max(ds["min_dt"] + pd.Timedelta(days=60), test_split.train_end - pd.Timedelta(days=90))

    for h in horizons:
        train_rows = filter_train_rows(tdf, test_split.train_end, horizon=h)
        train_probe_rows = filter_eval_rows(tdf, train_probe_start, test_split.train_end, horizon=h)
        test_rows = filter_eval_rows(tdf, test_split.eval_start, test_split.eval_end, horizon=h)

        # Evaluate LightGBM: exact fitted-row WAPE vs CV folds vs held-out test
        lgbm_model = tune_and_train_horizon_model(
            tdf,
            cv_splits=cv_splits,
            train_end=test_split.train_end,
            horizon=h,
            n_trials=lgbm_trials,
            seed=42,
        )
        p_lgbm_train, _, _ = predict_horizon_model(lgbm_model, train_rows, cat_cats)
        p_lgbm_probe, _, _ = predict_horizon_model(lgbm_model, train_probe_rows, cat_cats)
        p_lgbm_test, _, _ = predict_horizon_model(lgbm_model, test_rows, cat_cats)

        m_lgbm_train = _score_eval(train_rows, p_lgbm_train, h)
        m_lgbm_probe = _score_eval(train_probe_rows, p_lgbm_probe, h)
        m_lgbm_test = _score_eval(test_rows, p_lgbm_test, h)

        lgbm_cv_wapes: list[float] = []
        for sp in cv_splits:
            cv_eval = filter_eval_rows(tdf, sp.eval_start, sp.eval_end, horizon=h)
            if cv_eval.empty:
                continue
            sp_model = tune_and_train_horizon_model(
                tdf,
                cv_splits=[],
                train_end=sp.train_end,
                horizon=h,
                n_trials=0,
                seed=42,
            )
            sp_pred, _, _ = predict_horizon_model(sp_model, cv_eval, cat_cats)
            lgbm_cv_wapes.append(float(_score_eval(cv_eval, sp_pred, h)["wape"]))

        rows_out: list[dict[str, Any]] = [
            {
                "model_id": f"pred_lightgbm ({lgbm_model.objective})",
                "in_sample_train_wape": m_lgbm_train["wape"],
                "train_probe_wape": m_lgbm_probe["wape"],
                "cv_wapes": lgbm_cv_wapes,
                "cv_mean_wape": round(float(np.mean(lgbm_cv_wapes)), 4) if lgbm_cv_wapes else None,
                "held_out_test_wape": m_lgbm_test["wape"],
                "test_minus_train_gap": round(float(m_lgbm_test["wape"] - m_lgbm_train["wape"]), 4),
                "test_minus_cv_gap": round(float(m_lgbm_test["wape"] - np.mean(lgbm_cv_wapes)), 4) if lgbm_cv_wapes else None,
                "overfit_risk": _classify_overfit_risk(m_lgbm_train["wape"], m_lgbm_test["wape"], lgbm_cv_wapes),
                "best_params": lgbm_model.best_params,
            }
        ]

        for mid, inst in series_models:
            p_probe = inst.predict(train_probe_rows, horizon=h)
            p_test = inst.predict(test_rows, horizon=h)
            m_probe = _score_eval(train_probe_rows, p_probe, h)
            m_test = _score_eval(test_rows, p_test, h)

            cv_wapes: list[float] = []
            for sp in cv_splits:
                cv_eval = filter_eval_rows(tdf, sp.eval_start, sp.eval_end, horizon=h)
                if cv_eval.empty:
                    continue
                p_cv = inst.predict(cv_eval, horizon=h)
                cv_wapes.append(float(_score_eval(cv_eval, p_cv, h)["wape"]))

            cv_mean = round(float(np.mean(cv_wapes)), 4) if cv_wapes else None
            rows_out.append(
                {
                    "model_id": mid,
                    "in_sample_train_wape": None,
                    "train_probe_wape": m_probe["wape"],
                    "cv_wapes": cv_wapes,
                    "cv_mean_wape": cv_mean,
                    "held_out_test_wape": m_test["wape"],
                    "test_minus_train_gap": round(float(m_test["wape"] - m_probe["wape"]), 4),
                    "test_minus_cv_gap": round(float(m_test["wape"] - cv_mean), 4) if cv_mean is not None else None,
                    "overfit_risk": _classify_overfit_risk(m_probe["wape"], m_test["wape"], cv_wapes),
                }
            )

        report["horizons"][str(h)] = rows_out
        md_lines.extend(
            [
                f"## Horizon {h} Days: Train / CV vs Held-Out Test",
                "| Model | Fitted Train WAPE | Train-Window WAPE | CV Mean WAPE | Held-Out Test WAPE | Gap (Test - Train) | Gap (Test - CV) | Overfit Risk |",
                "|---|---|---|---|---|---|---|---|",
            ]
        )
        for r in rows_out:
            fit_s = f"{r['in_sample_train_wape']:.4f}" if r["in_sample_train_wape"] is not None else "—"
            probe_s = f"{r['train_probe_wape']:.4f}" if r["train_probe_wape"] is not None else "—"
            cv_s = f"{r['cv_mean_wape']:.4f}" if r["cv_mean_wape"] is not None else "—"
            test_s = f"{r['held_out_test_wape']:.4f}" if r["held_out_test_wape"] is not None else "—"
            gap_tr = f"{r['test_minus_train_gap']:+.4f}" if r["test_minus_train_gap"] is not None else "—"
            gap_cv = f"{r['test_minus_cv_gap']:+.4f}" if r["test_minus_cv_gap"] is not None else "—"
            md_lines.append(
                f"| `{r['model_id']}` | {fit_s} | {probe_s} | {cv_s} | {test_s} | {gap_tr} | {gap_cv} | **{r['overfit_risk']}** |"
            )
        md_lines.append("")

    # Cross-Store Generalization Test at horizon 30 (if >= 2 store prefixes exist)
    store_series = tdf["product_id"].astype(str).str.split("::").str[0]
    unique_stores = sorted(store_series.unique().tolist())
    if len(unique_stores) >= 4:
        split_at = max(1, len(unique_stores) - 2)
        seen_stores = set(unique_stores[:split_at])
        unseen_stores = set(unique_stores[split_at:])

        h_cs = 30 if 30 in horizons else horizons[-1]
        seen_mask = store_series.isin(seen_stores)
        unseen_mask = store_series.isin(unseen_stores)

        tdf_seen_train = tdf[seen_mask].copy()
        test_seen = filter_eval_rows(tdf[seen_mask], test_split.eval_start, test_split.eval_end, horizon=h_cs)
        test_unseen = filter_eval_rows(tdf[unseen_mask], test_split.eval_start, test_split.eval_end, horizon=h_cs)

        cs_lgbm = tune_and_train_horizon_model(
            tdf_seen_train,
            cv_splits=cv_splits,
            train_end=test_split.train_end,
            horizon=h_cs,
            n_trials=min(5, lgbm_trials),
            seed=42,
        )
        p_seen, _, _ = predict_horizon_model(cs_lgbm, test_seen, cat_cats)
        p_unseen, _, _ = predict_horizon_model(cs_lgbm, test_unseen, cat_cats)
        m_seen = _score_eval(test_seen, p_seen, h_cs)
        m_unseen = _score_eval(test_unseen, p_unseen, h_cs)

        cs_results: list[dict[str, Any]] = [
            {
                "model_id": f"pred_lightgbm ({cs_lgbm.objective})",
                "seen_stores_wape": m_seen["wape"],
                "unseen_stores_wape": m_unseen["wape"],
                "unseen_minus_seen_gap": round(float(m_unseen["wape"] - m_seen["wape"]), 4),
            }
        ]
        for mid, inst in series_models[:3]:
            ms = _score_eval(test_seen, inst.predict(test_seen, horizon=h_cs), h_cs)
            mu = _score_eval(test_unseen, inst.predict(test_unseen, horizon=h_cs), h_cs)
            cs_results.append(
                {
                    "model_id": mid,
                    "seen_stores_wape": ms["wape"],
                    "unseen_stores_wape": mu["wape"],
                    "unseen_minus_seen_gap": round(float(mu["wape"] - ms["wape"]), 4),
                }
            )

        report["cross_store_generalization"] = {
            "horizon": h_cs,
            "seen_stores": sorted(seen_stores),
            "unseen_stores": sorted(unseen_stores),
            "results": cs_results,
        }
        md_lines.extend(
            [
                f"## Cross-Store Generalization Test (Horizon {h_cs} Days)",
                f"- **Seen Training Stores:** `{', '.join(sorted(seen_stores))}`",
                f"- **Completely Unseen Stores (never seen by LightGBM):** `{', '.join(sorted(unseen_stores))}`",
                "",
                "| Model | Seen Stores Test WAPE | Unseen Stores Test WAPE | Cross-Store Gap |",
                "|---|---|---|---|",
            ]
        )
        for r in cs_results:
            md_lines.append(
                f"| `{r['model_id']}` | {r['seen_stores_wape']:.4f} | {r['unseen_stores_wape']:.4f} | {r['unseen_minus_seen_gap']:+.4f} |"
            )
        md_lines.append("")

    if output_md:
        p_md = Path(output_md)
        p_md.parent.mkdir(parents=True, exist_ok=True)
        p_md.write_text("\n".join(md_lines), encoding="utf-8")
    if output_json:
        p_js = Path(output_json)
        p_js.parent.mkdir(parents=True, exist_ok=True)
        p_js.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")

    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Check model overfitting & cross-store generalization")
    parser.add_argument("--csv", default="retail_store_inventory.csv")
    parser.add_argument("--horizons", nargs="+", type=int, default=[7, 14, 30])
    parser.add_argument("--trials", type=int, default=8)
    parser.add_argument("--output-md", default="reports/overfitting_report.md")
    parser.add_argument("--output-json", default="reports/overfitting_report.json")
    args = parser.parse_args()

    rep = run_overfitting_audit(
        csv_path=args.csv,
        horizons=args.horizons,
        lgbm_trials=args.trials,
        output_md=args.output_md,
        output_json=args.output_json,
    )
    for h_str, rows in rep["horizons"].items():
        print(f"\n=== Overfitting Audit: Horizon {h_str}d ===")
        for r in rows:
            print(
                f"{r['model_id']:32s} | fit={r['in_sample_train_wape']} | probe={r['train_probe_wape']} | "
                f"cv={r['cv_mean_wape']} | test={r['held_out_test_wape']} | risk={r['overfit_risk']}"
            )
    if rep.get("cross_store_generalization"):
        cs = rep["cross_store_generalization"]
        print(f"\n=== Unseen Stores ({cs['unseen_stores']}) vs Seen ({cs['seen_stores']}) H={cs['horizon']}d ===")
        for r in cs["results"]:
            print(
                f"{r['model_id']:32s} | seen={r['seen_stores_wape']:.4f} | "
                f"unseen={r['unseen_stores_wape']:.4f} | gap={r['unseen_minus_seen_gap']:+.4f}"
            )


if __name__ == "__main__":
    main()
