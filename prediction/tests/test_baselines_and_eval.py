"""Task 4 tests: time-based splitting, Section 8.2 metrics, and baseline forecasters."""

from __future__ import annotations

import numpy as np
import pandas as pd

from src.data.cleaning import clean_sales_data
from src.features.build_features import build_features, build_horizon_targets
from src.models.baselines import (
    ExponentialSmoothingBaseline,
    MovingAverage28Baseline,
    NaiveLastHBaseline,
    SeasonalNaiveBaseline,
    apply_cold_start_and_low_volume_fallbacks,
)
from src.training.evaluate import (
    compute_metrics,
    evaluate_predictions_breakdown,
    filter_eval_rows,
    filter_train_rows,
    make_time_splits,
)
from tests.fixtures.synthetic_data import generate_synthetic_invexa_data


def test_time_splits_prevent_target_leakage_across_cutoffs() -> None:
    sales_df, products_df = generate_synthetic_invexa_data(
        n_products=10, n_days=260, seed=5, include_edge_cases=False
    )
    clean_df, _ = clean_sales_data(sales_df, products_df=products_df)
    feat_df = build_features(clean_df, products_df=products_df)
    tdf = build_horizon_targets(feat_df, horizons=[7, 30])

    cv_splits, test_split = make_time_splits(tdf["date"], test_window_days=42, cv_folds=3, cv_val_days=42)
    assert len(cv_splits) >= 2
    assert test_split.eval_start > test_split.train_end

    train_rows = filter_train_rows(tdf, test_split.train_end, horizon=30)
    eval_rows = filter_eval_rows(tdf, test_split.eval_start, test_split.eval_end, horizon=30)
    assert not train_rows.empty
    assert not eval_rows.empty
    # Every training row's 30-day target must end on or before train_end
    assert (train_rows["date"] + pd.Timedelta(days=29) <= test_split.train_end).all()
    assert (eval_rows["date"] >= test_split.eval_start).all()


def test_metrics_and_baselines_run_end_to_end() -> None:
    sales_df, products_df = generate_synthetic_invexa_data(n_products=12, n_days=400, seed=12)
    clean_df, _ = clean_sales_data(sales_df, products_df=products_df)
    feat_df = build_features(clean_df, products_df=products_df)
    tdf = build_horizon_targets(feat_df, horizons=[7, 14, 30])

    _, test_split = make_time_splits(tdf["date"], test_window_days=42, cv_folds=2, cv_val_days=28)
    eval_df = filter_eval_rows(tdf, test_split.eval_start, test_split.eval_end, horizon=7).copy()
    eval_df["actual"] = eval_df["target_h7"]

    for model in [
        NaiveLastHBaseline(),
        MovingAverage28Baseline(),
        SeasonalNaiveBaseline(clean_df),
        ExponentialSmoothingBaseline(clean_df, max_products=5),
    ]:
        preds = model.predict(eval_df, horizon=7)
        assert len(preds) == len(eval_df)
        assert np.all(preds >= 0)
        eval_df["forecast"] = preds
        report = evaluate_predictions_breakdown(eval_df, horizon=7)
        assert report["overall"]["wape"] is not None
        assert len(report["per_category"]) > 0
        assert len(report["per_volume_bucket"]) > 0


def test_cold_start_and_low_volume_fallbacks() -> None:
    df = pd.DataFrame(
        {
            "product_age_days": [5.0, 200.0, 200.0],
            "roll_mean_7": [2.0, 0.01, 10.0],
            "roll_mean_14": [2.0, 0.01, 10.0],
            "roll_mean_28": [2.0, 0.02, 10.0],
            "category_roll_mean_7": [8.0, 8.0, 8.0],
        }
    )
    adj, conf, tiers = apply_cold_start_and_low_volume_fallbacks(
        df, raw_forecasts=np.array([50.0, 50.0, 70.0]), horizon=7
    )
    assert conf == ["low", "low", "high"]
    assert tiers[0] == "new_product_category_fallback"
    assert tiers[1] == "very_low_volume_rule"
    assert adj[2] == 70.0


def test_compute_metrics_exact_values() -> None:
    df = pd.DataFrame(
        {
            "actual": [10.0, 20.0, 30.0],
            "forecast": [12.0, 18.0, 30.0],
            "forecast_low": [8.0, 15.0, 25.0],
            "forecast_high": [15.0, 21.0, 35.0],
        }
    )
    m = compute_metrics(df)
    assert m["wape"] == round(4.0 / 60.0, 4)
    assert m["bias"] == 0.0
    assert m["interval_coverage"] == 1.0
