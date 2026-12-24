"""80% / 20% chronological train-test evaluation runner."""

from __future__ import annotations

from pathlib import Path
from typing import Any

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
from src.training.evaluate import evaluate_predictions_breakdown, filter_eval_rows, make_time_splits


def run_80_20_evaluation(
    csv_path: str = "retail_store_inventory.csv",
    output_path: str = "reports/eval_80_20.md",
    n_trials: int = 10,
) -> dict[int, dict[str, Any]]: 
    """Train on the first 80% of dates chronologically and evaluate on the latest 20%."""
    settings = get_app_settings()
    sales_df, products_df, _ = load_kaggle_retail_csv(csv_path)
    clean_df, _ = clean_sales_data(sales_df, products_df=products_df)
    feat_df = build_features(
        clean_df,
        products_df=products_df,
        holiday_calendar_path=settings.locale.holiday_calendar_path,
    )
    horizons = [7, 14, 30]
    tdf = build_horizon_targets(feat_df, horizons=horizons)

    min_dt = tdf["date"].min()
    max_dt = tdf["date"].max()
    total_days = int((max_dt - min_dt).days + 1)
    test_days = int(round(total_days * 0.20))
    train_days = total_days - test_days

    cv_splits, test_split = make_time_splits(
        tdf["date"], test_window_days=test_days, cv_folds=3, cv_val_days=42
    )

    baselines = {
        "naive": NaiveLastHBaseline(),
        "moving_avg_28": MovingAverage28Baseline(),
        "seasonal_naive": SeasonalNaiveBaseline(clean_df),
        "exp_smoothing": ExponentialSmoothingBaseline(clean_df, max_products=15),
    }
    cat_cats = {
        col: sorted(tdf[col].astype(str).unique().tolist())
        for col in ("product_id", "category_id")
    }

    lines = [
        "# 80% / 20% Chronological Split Evaluation Report",
        "",
        f"- **Total Calendar Span:** {total_days} days (`{min_dt.date()}` to `{max_dt.date()}`)",
        f"- **Training Set (80.0%):** {train_days} days (`{min_dt.date()}` to `{test_split.train_end.date()}`)",
        f"- **Held-Out Test Set (20.0%):** {test_days} days (`{test_split.eval_start.date()}` to `{test_split.eval_end.date()}`)",
        "- **Split Method:** Strict chronological split (first 80% train, latest 20% unseen test — never random shuffling, to prevent future leakage).",
        "",
    ]

    results: dict[int, dict[str, Any]] = {}
    for h in horizons:
        eval_rows = filter_eval_rows(tdf, test_split.eval_start, test_split.eval_end, horizon=h).copy()
        eval_rows["actual"] = eval_rows[f"target_h{h}"]
        lines.extend(
            [
                f"## Horizon: {h} Days ({len(eval_rows):,} test predictions)",
                "| Model | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | 80% Coverage | Trend Accuracy |",
                "|---|---|---|---|---|---|---|---|",
            ]
        )
        horizon_res: dict[str, Any] = {}
        for name, b in baselines.items():
            fr = eval_rows.copy()
            fr["forecast"] = b.predict(fr, horizon=h)
            ov = evaluate_predictions_breakdown(fr, horizon=h)["overall"]
            acc = (1.0 - ov["wape"]) * 100.0
            horizon_res[name] = ov
            lines.append(
                f"| {name} | {ov['wape']:.4f} | {acc:.2f}% | {ov['mae']:.2f} | {ov['rmse']:.2f} | {ov['bias']:+.4f} | — | {ov['trend_accuracy']:.3f} |"
            )

        m = tune_and_train_horizon_model(
            tdf,
            cv_splits=cv_splits,
            train_end=test_split.train_end,
            horizon=h,
            n_trials=n_trials,
            seed=42,
        )
        p, lo, hi = predict_horizon_model(m, eval_rows, cat_cats)
        fr = eval_rows.copy()
        fr["forecast"] = p
        fr["forecast_low"] = lo
        fr["forecast_high"] = hi
        bd = evaluate_predictions_breakdown(fr, horizon=h)
        ov = bd["overall"]
        acc = (1.0 - ov["wape"]) * 100.0
        horizon_res["lightgbm"] = ov
        results[h] = horizon_res

        lines.append(
            f"| **lightgbm ({m.objective})** | **{ov['wape']:.4f}** | **{acc:.2f}%** | **{ov['mae']:.2f}** | **{ov['rmse']:.2f}** | **{ov['bias']:+.4f}** | **{ov['interval_coverage']:.3f}** | **{ov['trend_accuracy']:.3f}** |"
        )
        lines.extend(
            [
                "",
                "### Per-Category Accuracy (`lightgbm`)",
                "| Category | WAPE | Accuracy (1 - WAPE) | Bias |",
                "|---|---|---|---|",
            ]
        )
        for cat, cm in sorted(bd["per_category"].items()):
            lines.append(
                f"| {cat} | {cm['wape']:.4f} | {(1.0 - cm['wape']) * 100:.2f}% | {cm['bias']:+.4f} |"
            )
        lines.append("")

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines), encoding="utf-8")
    return results


if __name__ == "__main__":
    run_80_20_evaluation()
