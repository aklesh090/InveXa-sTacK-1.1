"""Unit tests for Task 2 data cleaning rules (Section 5.3 & Section 15)."""

from __future__ import annotations

import pandas as pd
import pytest

from src.data.cleaning import clean_sales_data
from src.data.loader import load_kaggle_retail_csv


def test_cleaning_handles_missing_dates_stockouts_returns_invalid_prices_and_outliers() -> None:
    dates = pd.date_range("2024-01-01", periods=30, freq="D")
    rows = []
    for i, dt in enumerate(dates):
        if i == 5:
            # Missing date for P1 (should be filled with units_sold=0, is_missing_filled=1)
            continue
        units = 10
        stock = 50
        price = 100.0
        returns = 0
        if i == 10:
            # Stockout day: stock=0, units=0 -> is_stockout=1
            stock = 0
            units = 0
        elif i == 12:
            # Returns > units_sold -> clipped to 0
            units = 2
            returns = 5
        elif i == 15:
            # Invalid price -> row dropped
            price = 0.0
        elif i == 20:
            # Extreme outlier -> capped at 99.5th percentile
            units = 5000
        rows.append(
            {
                "product_id": "P1",
                "date": dt,
                "units_sold": units,
                "returns": returns,
                "price": price,
                "stock_on_hand": stock,
                "category_id": "Groceries",
            }
        )

    df = pd.DataFrame(rows)
    clean_df, summary = clean_sales_data(df, outlier_percentile=0.95)

    assert summary.invalid_price_rows_dropped == 1
    assert summary.negative_units_clipped == 1
    assert summary.missing_dates_filled == 2  # i=5 and i=15 dropped then refilled
    assert summary.stockout_days_flagged == 1
    assert summary.outliers_capped >= 1

    # Stockout row has is_stockout=1 and imputed demand > 0
    so_row = clean_df[clean_df["date"] == pd.Timestamp("2024-01-11")].iloc[0]
    assert so_row["is_stockout"] == 1
    assert so_row["units_sold_imputed"] > 0

    # Outlier was capped below 5000
    assert clean_df["units_sold"].max() < 5000


def test_cleaning_fails_loudly_on_unmapped_duplicates() -> None:
    df = pd.DataFrame(
        [
            {"product_id": "P1", "date": "2024-01-01", "units_sold": 5, "price": 10.0, "stock_on_hand": 20},
            {"product_id": "P1", "date": "2024-01-01", "units_sold": 7, "price": 10.0, "stock_on_hand": 20},
        ]
    )
    with pytest.raises(ValueError, match="Unmapped duplicate"):
        clean_sales_data(df)


def test_cleaning_merges_mapped_product_ids() -> None:
    df = pd.DataFrame(
        [
            {"product_id": "OLD_P1", "date": "2024-01-01", "units_sold": 5, "price": 10.0, "stock_on_hand": 20},
            {"product_id": "P1", "date": "2024-01-01", "units_sold": 7, "price": 10.0, "stock_on_hand": 10},
        ]
    )
    clean_df, _ = clean_sales_data(df, product_id_map={"OLD_P1": "P1"})
    assert len(clean_df) == 1
    assert clean_df.iloc[0]["units_sold"] == 12


def test_cleaning_detects_discontinued_products() -> None:
    dates = pd.date_range("2024-01-01", periods=100, freq="D")
    df = pd.DataFrame(
        {
            "product_id": ["DEAD_1"] * 100,
            "date": dates,
            "units_sold": [10] * 5 + [0] * 95,
            "price": [50.0] * 100,
            "stock_on_hand": [20] * 5 + [0] * 95,
            "category_id": ["Toys"] * 100,
        }
    )
    clean_df, summary = clean_sales_data(df, discontinued_inactive_days=90)
    assert "DEAD_1" in summary.discontinued_products
    assert (clean_df["is_discontinued"] == 1).all()


def test_cleaning_on_kaggle_dataset() -> None:
    sales_df, products_df, _ = load_kaggle_retail_csv("retail_store_inventory.csv")
    clean_df, summary = clean_sales_data(sales_df, products_df=products_df)
    assert summary.output_rows == 73100
    assert summary.products_count == 100
    assert summary.invalid_price_rows_dropped == 0
    assert not clean_df.isna().any().any()
