"""Data cleaning and dataset builder enforcing Section 5.3 and Section 15 rules."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

import numpy as np
import pandas as pd


@dataclass
class DataQualitySummary:
    input_rows: int
    output_rows: int
    products_count: int
    invalid_price_rows_dropped: int
    negative_units_clipped: int
    missing_dates_filled: int
    stockout_days_flagged: int
    outliers_capped: int
    data_gap_days_flagged: int
    discontinued_products: list[str]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def clean_sales_data(
    sales_df: pd.DataFrame,
    products_df: pd.DataFrame | None = None,
    product_id_map: dict[str, str] | None = None,
    outlier_percentile: float = 0.995,
    discontinued_inactive_days: int = 90,
    system_outage_zero_fraction: float = 0.98,
) -> tuple[pd.DataFrame, DataQualitySummary]:
    """Clean daily sales records per Section 5.3 & Section 15.

    Raises ValueError on unmapped duplicate `(product_id, date)` rows.
    """
    if sales_df.empty:
        summary = DataQualitySummary(0, 0, 0, 0, 0, 0, 0, 0, 0, [])
        return sales_df.copy(), summary

    df = sales_df.copy()
    input_rows = int(len(df))
    df["date"] = pd.to_datetime(df["date"]).dt.normalize()

    # 1. Product ID merge/rename mapping
    if product_id_map:
        df["product_id"] = df["product_id"].replace(product_id_map)

    dup_mask = df.duplicated(subset=["product_id", "date"], keep=False)
    if dup_mask.any():
        if product_id_map:
            # If explicitly mapped, aggregate merged SKUs deterministically.
            agg_spec: dict[str, Any] = {
                "units_sold": "sum",
                "price": "mean",
                "stock_on_hand": "sum",
                "promo_flag": "max",
                "discount_pct": "mean",
                "incoming_stock": "sum",
            }
            if "returns" in df.columns:
                agg_spec["returns"] = "sum"
            if "category_id" in df.columns:
                agg_spec["category_id"] = "first"
            agg_spec = {k: v for k, v in agg_spec.items() if k in df.columns}
            df = df.groupby(["product_id", "date"], as_index=False).agg(agg_spec)
        else:
            sample_dups = df.loc[dup_mask, ["product_id", "date"]].head(5).to_dict(orient="records")
            raise ValueError(
                f"Unmapped duplicate (product_id, date) rows detected: {sample_dups}"
            )

    # 2. Drop invalid prices (<= 0 or NaN)
    df["price"] = pd.to_numeric(df["price"], errors="coerce")
    invalid_price_mask = df["price"].isna() | (df["price"] <= 0)
    invalid_price_rows_dropped = int(invalid_price_mask.sum())
    df = df.loc[~invalid_price_mask].copy()

    # 3. Subtract returns/cancellations if present and clip negative totals to 0
    df["units_sold"] = pd.to_numeric(df["units_sold"], errors="coerce").fillna(0.0)
    if "returns" in df.columns:
        df["returns"] = pd.to_numeric(df["returns"], errors="coerce").fillna(0.0)
        df["units_sold"] = df["units_sold"] - df["returns"]

    neg_mask = df["units_sold"] < 0
    negative_units_clipped = int(neg_mask.sum())
    df.loc[neg_mask, "units_sold"] = 0.0

    # Ensure optional columns exist
    if "promo_flag" not in df.columns:
        df["promo_flag"] = 0
    if "discount_pct" not in df.columns:
        df["discount_pct"] = 0.0
    if "incoming_stock" not in df.columns:
        df["incoming_stock"] = 0
    df["stock_on_hand"] = pd.to_numeric(df["stock_on_hand"], errors="coerce").fillna(0).clip(lower=0)

    if products_df is not None and not products_df.empty and "category_id" in products_df.columns:
        cat_map = products_df.set_index("product_id")["category_id"].to_dict()
        if "category_id" not in df.columns:
            df["category_id"] = df["product_id"].map(cat_map)
        else:
            df["category_id"] = df["product_id"].map(cat_map).fillna(df["category_id"])
    elif "category_id" not in df.columns:
        df["category_id"] = "Uncategorized"

    # 4. Fill missing dates per product (from product's min_date to global max_date)
    global_max_date = df["date"].max()
    filled_parts: list[pd.DataFrame] = []
    missing_dates_filled = 0

    for pid, grp in df.groupby("product_id", sort=True):
        grp = grp.sort_values("date")
        full_dates = pd.date_range(grp["date"].min(), global_max_date, freq="D")
        missing_count = len(full_dates) - len(grp)
        if missing_count > 0:
            missing_dates_filled += missing_count
            reindexed = grp.set_index("date").reindex(full_dates)
            reindexed.index.name = "date"
            reindexed = reindexed.reset_index()
            reindexed["product_id"] = pid
            reindexed["is_missing_filled"] = reindexed["units_sold"].isna().astype(int)
            reindexed["units_sold"] = reindexed["units_sold"].fillna(0.0)
            reindexed["price"] = reindexed["price"].ffill().bfill()
            reindexed["stock_on_hand"] = reindexed["stock_on_hand"].ffill().fillna(0.0)
            reindexed["category_id"] = reindexed["category_id"].ffill().bfill()
            reindexed["promo_flag"] = reindexed["promo_flag"].fillna(0).astype(int)
            reindexed["discount_pct"] = reindexed["discount_pct"].fillna(0.0)
            reindexed["incoming_stock"] = reindexed["incoming_stock"].fillna(0).astype(int)
            filled_parts.append(reindexed)
        else:
            grp = grp.copy()
            grp["is_missing_filled"] = 0
            filled_parts.append(grp)

    clean_df = pd.concat(filled_parts, ignore_index=True).sort_values(["product_id", "date"]).reset_index(drop=True)

    # 5. Stockout detection: stock_on_hand == 0 and units_sold == 0 -> censored observation
    clean_df["is_stockout"] = (
        (clean_df["stock_on_hand"] == 0) & (clean_df["units_sold"] == 0)
    ).astype(int)
    stockout_days_flagged = int(clean_df["is_stockout"].sum())

    # 6. Detect system outage / data gap days across catalog
    clean_df["is_data_gap"] = 0
    if clean_df["product_id"].nunique() >= 5 and clean_df["units_sold"].mean() > 0.5:
        daily_zero_frac = clean_df.groupby("date")["units_sold"].apply(lambda s: float((s == 0).mean()))
        gap_dates = daily_zero_frac[daily_zero_frac >= system_outage_zero_fraction].index
        if len(gap_dates) > 0:
            clean_df.loc[clean_df["date"].isin(gap_dates), "is_data_gap"] = 1
    data_gap_days_flagged = int(clean_df.loc[clean_df["is_data_gap"] == 1, "date"].nunique())

    # 7. Cap extreme outliers per product above outlier_percentile (excluding stockout days)
    outliers_capped = 0
    clean_df["units_sold"] = clean_df["units_sold"].astype(float)
    clean_df["units_sold_raw"] = clean_df["units_sold"].astype(float)
    clean_df["is_outlier_capped"] = 0
    if 0.0 < outlier_percentile < 1.0:
        for pid, idx in clean_df.groupby("product_id").groups.items():
            sub_mask = (clean_df.index.isin(idx)) & (clean_df["is_stockout"] == 0)
            vals = clean_df.loc[sub_mask, "units_sold"]
            if len(vals) >= 20:
                cap = float(vals.quantile(outlier_percentile))
                over_mask = sub_mask & (clean_df["units_sold"] > cap)
                n_over = int(over_mask.sum())
                if n_over > 0:
                    clean_df.loc[over_mask, "units_sold"] = cap
                    clean_df.loc[over_mask, "is_outlier_capped"] = 1
                    outliers_capped += n_over

    # Compute imputed non-stockout demand helper (past-only rolling mean on non-stockout days)
    clean_df["units_sold_clean"] = clean_df["units_sold"].astype(float)
    non_stockout_series = clean_df["units_sold_clean"].where(clean_df["is_stockout"] == 0, np.nan)
    rolling_non_stockout = (
        non_stockout_series.groupby(clean_df["product_id"])
        .transform(lambda s: s.shift(1).rolling(14, min_periods=1).mean())
        .fillna(0.0)
    )
    clean_df["units_sold_imputed"] = np.where(
        clean_df["is_stockout"] == 1,
        rolling_non_stockout,
        clean_df["units_sold_clean"],
    )

    # 8. Discontinued product detection: >= N consecutive days at end with stock == 0 & sales == 0
    discontinued_products: list[str] = []
    for pid, grp in clean_df.groupby("product_id"):
        tail = grp.sort_values("date").tail(discontinued_inactive_days)
        if (
            len(tail) >= discontinued_inactive_days
            and (tail["stock_on_hand"] == 0).all()
            and (tail["units_sold"] == 0).all()
        ):
            discontinued_products.append(str(pid))
    clean_df["is_discontinued"] = clean_df["product_id"].isin(discontinued_products).astype(int)

    summary = DataQualitySummary(
        input_rows=input_rows,
        output_rows=int(len(clean_df)),
        products_count=int(clean_df["product_id"].nunique()),
        invalid_price_rows_dropped=invalid_price_rows_dropped,
        negative_units_clipped=negative_units_clipped,
        missing_dates_filled=missing_dates_filled,
        stockout_days_flagged=stockout_days_flagged,
        outliers_capped=outliers_capped,
        data_gap_days_flagged=data_gap_days_flagged,
        discontinued_products=discontinued_products,
    )
    return clean_df, summary
