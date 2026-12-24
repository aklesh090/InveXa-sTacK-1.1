"""Data audit report generator (Section 5.4 deliverable)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from src.config import AppSettings, get_app_settings


def _recommend_model_tier(
    n_products: int,
    median_days: float,
    settings: AppSettings,
) -> tuple[str, str]:
    t = settings.modeling.tier_thresholds
    median_months = median_days / 30.4375
    if median_months < t.min_months_tier_b or median_days < t.min_points_per_product:
        return (
            "Tier A (Moving average + reorder-point rules)",
            f"Median history ({median_days:.0f} days / {median_months:.1f} months) is below Tier B threshold.",
        )
    if median_months < t.min_months_tier_c or n_products < t.min_products_tier_c:
        return (
            "Tier B (Per-product exponential smoothing / Prophet vs LightGBM)",
            f"Products={n_products} (Tier C requires >= {t.min_products_tier_c}) or median months={median_months:.1f} (< {t.min_months_tier_c}).",
        )
    return (
        "Tier C (Global LightGBM)",
        f"{n_products} products (>= {t.min_products_tier_c}) and {median_months:.1f} months median history (>= {t.min_months_tier_c}).",
    )


def compute_data_audit(
    sales_df: pd.DataFrame,
    products_df: pd.DataFrame,
    raw_meta: dict[str, Any] | None = None,
    settings: AppSettings | None = None,
) -> dict[str, Any]:
    """Compute all Section 5.4 audit statistics without mutating source data."""
    settings = settings or get_app_settings()
    raw_meta = raw_meta or {}

    df = sales_df.copy()
    df["date"] = pd.to_datetime(df["date"])

    n_products = int(df["product_id"].nunique())
    min_date = df["date"].min()
    max_date = df["date"].max()
    calendar_days = int((max_date - min_date).days + 1)

    rows_per_prod = df.groupby("product_id")["date"].count()
    span_per_prod = df.groupby("product_id")["date"].agg(
        lambda s: int((s.max() - s.min()).days + 1)
    )
    expected_total_rows = int(span_per_prod.sum())
    actual_rows = int(len(df))
    missing_dates_pct = (
        max(0.0, (expected_total_rows - actual_rows) / expected_total_rows * 100.0)
        if expected_total_rows > 0
        else 0.0
    )

    stockout_mask = (df["stock_on_hand"] == 0) & (df["units_sold"] == 0)
    stockout_pct = float(stockout_mask.mean() * 100.0)
    zero_sales_pct = float((df["units_sold"] == 0).mean() * 100.0)
    negative_sales_count = int((df["units_sold"] < 0).sum())
    invalid_price_count = int((df["price"] <= 0).sum())
    duplicate_key_count = int(df.duplicated(subset=["product_id", "date"]).sum())

    buckets = {
        "<30 days": int((rows_per_prod < 30).sum()),
        "30-90 days": int(((rows_per_prod >= 30) & (rows_per_prod < 90)).sum()),
        "90-180 days": int(((rows_per_prod >= 90) & (rows_per_prod < 180)).sum()),
        "180-365 days": int(((rows_per_prod >= 180) & (rows_per_prod < 365)).sum()),
        "365+ days": int((rows_per_prod >= 365).sum()),
    }

    # Syntetos-Boylan demand classification per product (ADI and CV^2)
    demand_classes = {"Smooth": 0, "Erratic": 0, "Intermittent": 0, "Lumpy": 0}
    prod_means: list[float] = []
    for _, grp in df.groupby("product_id"):
        vals = grp["units_sold"].to_numpy(dtype=float)
        nonzero = vals[vals > 0]
        prod_means.append(float(vals.mean()))
        if len(nonzero) <= 1:
            demand_classes["Intermittent"] += 1
            continue
        adi = len(vals) / len(nonzero)
        cv2 = float((np.std(nonzero) / np.mean(nonzero)) ** 2) if np.mean(nonzero) > 0 else 0.0
        if adi < 1.32 and cv2 < 0.49:
            demand_classes["Smooth"] += 1
        elif adi < 1.32 and cv2 >= 0.49:
            demand_classes["Erratic"] += 1
        elif adi >= 1.32 and cv2 < 0.49:
            demand_classes["Intermittent"] += 1
        else:
            demand_classes["Lumpy"] += 1

    tier_name, tier_reason = _recommend_model_tier(
        n_products=n_products,
        median_days=float(rows_per_prod.median()),
        settings=settings,
    )

    category_counts = (
        products_df["category_id"].value_counts().to_dict()
        if not products_df.empty and "category_id" in products_df.columns
        else {}
    )

    return {
        "n_products": n_products,
        "date_min": min_date.strftime("%Y-%m-%d"),
        "date_max": max_date.strftime("%Y-%m-%d"),
        "calendar_days": calendar_days,
        "actual_rows": actual_rows,
        "rows_per_product_min": int(rows_per_prod.min()),
        "rows_per_product_median": float(rows_per_prod.median()),
        "rows_per_product_max": int(rows_per_prod.max()),
        "missing_dates_pct": round(missing_dates_pct, 3),
        "stockout_days_pct": round(stockout_pct, 3),
        "zero_sales_days_pct": round(zero_sales_pct, 3),
        "negative_sales_count": negative_sales_count,
        "invalid_price_count": invalid_price_count,
        "duplicate_key_count": duplicate_key_count,
        "history_buckets": buckets,
        "demand_classes": demand_classes,
        "daily_sales_quantiles": {
            "min": float(df["units_sold"].min()),
            "p25": float(df["units_sold"].quantile(0.25)),
            "median": float(df["units_sold"].median()),
            "mean": round(float(df["units_sold"].mean()), 2),
            "p75": float(df["units_sold"].quantile(0.75)),
            "p99": float(df["units_sold"].quantile(0.99)),
            "max": float(df["units_sold"].max()),
        },
        "category_counts": category_counts,
        "recommended_tier": tier_name,
        "recommended_tier_reason": tier_reason,
        "raw_meta": raw_meta,
    }


def render_data_audit_markdown(audit: dict[str, Any]) -> str:
    """Format the computed audit dictionary into `reports/data_audit.md`."""
    raw_meta = audit.get("raw_meta", {})
    q = audit["daily_sales_quantiles"]
    buckets = audit["history_buckets"]
    dcls = audit["demand_classes"]

    issues = []
    if raw_meta.get("skus_with_unstable_category", 0) > 0:
        issues.append(
            f"- **Unstable `Category` per SKU in raw CSV:** {raw_meta['skus_with_unstable_category']} SKUs had multiple categories across rows (Kaggle synthetic artifact). **Handling:** assigned each SKU its modal `category_id` in `products` so replacement matching stays consistent."
        )
    if raw_meta.get("dropped_leakage_columns"):
        cols = ", ".join(f"`{c}`" for c in raw_meta["dropped_leakage_columns"])
        issues.append(
            f"- **External benchmark column present ({cols}):** **Handling:** explicitly dropped on ingestion to guarantee zero target leakage."
        )
    if raw_meta.get("missing_source_fields_defaulted"):
        cols = ", ".join(f"`{c}`" for c in raw_meta["missing_source_fields_defaulted"])
        issues.append(
            f"- **Missing Invexa metadata ({cols}):** not present in Kaggle CSV. **Handling:** populated with configurable defaults (`supplier_lead_time_days=7`, category gross-margin bands, first seen `date` as `created_at`) and documented in `QUESTIONS.md`."
        )
    if audit["stockout_days_pct"] == 0.0:
        issues.append(
            "- **Zero observed stockout days (`stock_on_hand == 0`):** minimum inventory in source data is > 0. **Handling:** stockout-censoring logic is implemented and tested on synthetic stockout fixtures so production Invexa data with real stockouts is handled properly."
        )
    if audit["negative_sales_count"] > 0 or audit["invalid_price_count"] > 0 or audit["duplicate_key_count"] > 0:
        issues.append(
            f"- **Row anomalies:** negative sales={audit['negative_sales_count']}, invalid price={audit['invalid_price_count']}, duplicate keys={audit['duplicate_key_count']}. **Handling:** clipped/dropped and logged in `cleaning.py`."
        )
    if not issues:
        issues.append("- No critical anomalies found.")

    lines = [
        "# Data Audit Report",
        "",
        "## 1. Dataset Overview",
        f"- **Source:** `{raw_meta.get('source_file', 'repository')}` (granularity: `{raw_meta.get('sku_granularity', 'store_product')}`)",
        f"- **Number of products (SKUs):** {audit['n_products']}",
        f"- **Date range:** {audit['date_min']} to {audit['date_max']} ({audit['calendar_days']} calendar days)",
        f"- **Total rows:** {audit['actual_rows']:,}",
        f"- **Rows per product (min / median / max):** {audit['rows_per_product_min']} / {audit['rows_per_product_median']:.0f} / {audit['rows_per_product_max']}",
        f"- **Categories (stabilized modal):** {audit['category_counts']}",
        "",
        "## 2. Completeness & Censoring Metrics",
        f"- **Missing dates:** {audit['missing_dates_pct']:.2f}%",
        f"- **Stockout days (`stock_on_hand == 0` & `units_sold == 0`):** {audit['stockout_days_pct']:.2f}%",
        f"- **Zero-sales days (`units_sold == 0`):** {audit['zero_sales_days_pct']:.2f}%",
        "",
        "## 3. Products by History Length Bucket",
        "| History Bucket | Product Count |",
        "|---|---|",
    ]
    for k, v in buckets.items():
        lines.append(f"| {k} | {v} |")

    lines.extend(
        [
            "",
            "## 4. Distribution of Daily Sales",
            "| Stat | Units Sold / Day |",
            "|---|---|",
            f"| Min | {q['min']:.0f} |",
            f"| 25th percentile | {q['p25']:.1f} |",
            f"| Median | {q['median']:.1f} |",
            f"| Mean | {q['mean']:.2f} |",
            f"| 75th percentile | {q['p75']:.1f} |",
            f"| 99th percentile | {q['p99']:.1f} |",
            f"| Max | {q['max']:.0f} |",
            "",
            "**Demand pattern breakdown (Syntetos-Boylan ADI / CV²):**",
            "| Pattern | Product Count |",
            "|---|---|",
        ]
    )
    for k, v in dcls.items():
        lines.append(f"| {k} | {v} |")

    lines.extend(
        [
            "",
            "## 5. Data Quality Issues & Handling",
            *issues,
            "",
            "## 6. Model Tier Recommendation (Section 7.1)",
            f"- **Recommended Tier:** **{audit['recommended_tier']}**",
            f"- **Rationale:** {audit['recommended_tier_reason']}",
            "- Baseline comparison (Naive, Seasonal Naive, 28-day Moving Average, Per-product Exponential Smoothing) will be evaluated on the held-out 42-day test window; LightGBM is promoted only if it beats the best baseline on WAPE with overall bias within ±10%.",
            "",
        ]
    )
    return "\n".join(lines)


def write_data_audit_report(
    sales_df: pd.DataFrame,
    products_df: pd.DataFrame,
    output_path: str | Path = "reports/data_audit.md",
    raw_meta: dict[str, Any] | None = None,
    settings: AppSettings | None = None,
) -> dict[str, Any]:
    """Compute audit and write markdown report to `output_path`."""
    audit = compute_data_audit(sales_df, products_df, raw_meta=raw_meta, settings=settings)
    out_file = Path(output_path)
    out_file.parent.mkdir(parents=True, exist_ok=True)
    out_file.write_text(render_data_audit_markdown(audit), encoding="utf-8")
    return audit
