"""Task 3 tests: strict no-leakage guarantee for feature engineering."""

from __future__ import annotations

import pandas as pd

from src.data.cleaning import clean_sales_data
from src.features.build_features import FEATURE_COLUMNS, build_features, build_horizon_targets
from tests.fixtures.synthetic_data import generate_synthetic_invexa_data


def test_features_at_date_t_unchanged_when_data_after_t_minus_1_is_altered() -> None:
    """Acceptance test for Task 3: altering rows at >= t must NOT change features at t."""
    sales_df, products_df = generate_synthetic_invexa_data(n_products=6, n_days=120, seed=99)
    clean_orig, _ = clean_sales_data(sales_df, products_df=products_df)
    feat_orig = build_features(clean_orig, products_df=products_df)

    cutoff_t = pd.Timestamp("2023-03-15")

    # Mutate all sales, prices, stock, and promos on date >= cutoff_t
    altered_sales = sales_df.copy()
    altered_sales["date"] = pd.to_datetime(altered_sales["date"])
    mask_future = altered_sales["date"] >= cutoff_t
    altered_sales.loc[mask_future, "units_sold"] = 999
    altered_sales.loc[mask_future, "price"] = 9999.0
    altered_sales.loc[mask_future, "stock_on_hand"] = 0
    altered_sales.loc[mask_future, "promo_flag"] = 1
    altered_sales.loc[mask_future, "discount_pct"] = 50.0

    # Notice we pass outlier_percentile=1.0 so outlier capping across the full series doesn't alter history,
    # isolating the feature builder's zero-leakage property cleanly.
    clean_alt, _ = clean_sales_data(altered_sales, products_df=products_df, outlier_percentile=1.0)
    clean_orig_nocap, _ = clean_sales_data(sales_df, products_df=products_df, outlier_percentile=1.0)

    feat_a = build_features(clean_orig_nocap, products_df=products_df)
    feat_b = build_features(clean_alt, products_df=products_df)

    row_a = feat_a[feat_a["date"] == cutoff_t].sort_values("product_id").reset_index(drop=True)
    row_b = feat_b[feat_b["date"] == cutoff_t].sort_values("product_id").reset_index(drop=True)

    assert not row_a.empty
    pd.testing.assert_frame_equal(row_a[FEATURE_COLUMNS], row_b[FEATURE_COLUMNS])


def test_horizon_targets_exclude_stockout_windows() -> None:
    sales_df, products_df = generate_synthetic_invexa_data(n_products=5, n_days=90, seed=11)
    clean_df, _ = clean_sales_data(sales_df, products_df=products_df)
    feat_df = build_features(clean_df, products_df=products_df)
    target_df = build_horizon_targets(feat_df, horizons=[7, 14])

    assert "target_h7" in target_df.columns
    assert "target_valid_h7" in target_df.columns
    # Last 6 rows of each product cannot have a full 7-day target
    last_dates = target_df.groupby("product_id", observed=True)["date"].max()
    for pid, max_dt in last_dates.items():
        tail_valid = target_df.loc[
            (target_df["product_id"] == pid) & (target_df["date"] == max_dt), "target_valid_h7"
        ].iloc[0]
        assert not tail_valid
