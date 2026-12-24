"""Data loader mapping Kaggle retail CSV or Invexa collections into normalized DataFrames."""

from __future__ import annotations

from pathlib import Path

import pandas as pd

from src.config import AppSettings, EnvSettings, get_app_settings, get_env_settings
from src.data.repository import InMemoryRepository, MongoRepository, Repository

# Default gross margin ratios by category when cost_price is absent from source data.
DEFAULT_CATEGORY_MARGINS: dict[str, float] = {
    "Groceries": 0.18,
    "Electronics": 0.22,
    "Clothing": 0.42,
    "Furniture": 0.35,
    "Toys": 0.38,
}


def load_kaggle_retail_csv(
    csv_path: str | Path,
    sku_granularity: str = "store_product",
    default_lead_time_days: int = 7,
) -> tuple[pd.DataFrame, pd.DataFrame, dict[str, object]]:
    """Load `retail_store_inventory.csv` into `(sales_df, products_df, raw_metadata)`.

    Drops the external `Demand Forecast` column to prevent feature leakage.
    """
    path = Path(csv_path)
    if not path.exists():
        raise FileNotFoundError(f"Dataset file not found: {path}")

    raw = pd.read_csv(path)
    raw_meta: dict[str, object] = {
        "source_file": str(path),
        "raw_row_count": int(len(raw)),
        "raw_columns": list(raw.columns),
        "sku_granularity": sku_granularity,
    }

    # Support both Kaggle `retail_store_inventory.csv` and standard Invexa CSV schemas.
    if "Store ID" in raw.columns and "Product ID" in raw.columns:
        raw["date"] = pd.to_datetime(raw["Date"])
        if sku_granularity == "store_product":
            raw["product_id"] = raw["Store ID"].astype(str) + "::" + raw["Product ID"].astype(str)
        else:
            raw["product_id"] = raw["Product ID"].astype(str)

        # Measure category instability in the raw Kaggle CSV before stabilizing per SKU.
        cats_per_sku = raw.groupby("product_id")["Category"].nunique()
        raw_meta["skus_with_unstable_category"] = int((cats_per_sku > 1).sum())

        modal_category = (
            raw.groupby("product_id")["Category"]
            .agg(lambda s: s.mode().iloc[0] if not s.mode().empty else str(s.iloc[0]))
            .rename("category_id")
        )

        if sku_granularity == "store_product":
            sales_df = pd.DataFrame(
                {
                    "product_id": raw["product_id"],
                    "date": raw["date"],
                    "units_sold": pd.to_numeric(raw["Units Sold"], errors="coerce"),
                    "price": pd.to_numeric(raw["Price"], errors="coerce"),
                    "promo_flag": pd.to_numeric(raw["Holiday/Promotion"], errors="coerce").fillna(0).astype(int),
                    "discount_pct": pd.to_numeric(raw["Discount"], errors="coerce").fillna(0.0),
                    "stock_on_hand": pd.to_numeric(raw["Inventory Level"], errors="coerce"),
                    "incoming_stock": pd.to_numeric(raw["Units Ordered"], errors="coerce").fillna(0).astype(int),
                    "store_id": raw["Store ID"].astype(str),
                    "base_product_id": raw["Product ID"].astype(str),
                }
            )
        else:
            sales_df = (
                raw.groupby(["product_id", "date"], as_index=False)
                .agg(
                    units_sold=("Units Sold", "sum"),
                    price=("Price", "mean"),
                    promo_flag=("Holiday/Promotion", "max"),
                    discount_pct=("Discount", "mean"),
                    stock_on_hand=("Inventory Level", "sum"),
                    incoming_stock=("Units Ordered", "sum"),
                )
            )
            sales_df["base_product_id"] = sales_df["product_id"]

        sales_df = sales_df.merge(modal_category.reset_index(), on="product_id", how="left")

        prod_stats = (
            sales_df.groupby("product_id", as_index=False)
            .agg(
                category_id=("category_id", "first"),
                avg_price=("price", "mean"),
                created_at=("date", "min"),
            )
        )
        prod_stats["margin_rate"] = prod_stats["category_id"].map(
            lambda c: DEFAULT_CATEGORY_MARGINS.get(str(c), 0.30)
        )
        prod_stats["cost_price"] = (prod_stats["avg_price"] * (1.0 - prod_stats["margin_rate"])).round(2)
        prod_stats["margin"] = (prod_stats["avg_price"] - prod_stats["cost_price"]).round(2)
        prod_stats["supplier_lead_time_days"] = int(default_lead_time_days)
        prod_stats["lead_time_is_default"] = True
        prod_stats["name"] = prod_stats["product_id"] + " (" + prod_stats["category_id"] + ")"
        products_df = prod_stats[
            [
                "product_id",
                "name",
                "category_id",
                "cost_price",
                "margin",
                "supplier_lead_time_days",
                "lead_time_is_default",
                "created_at",
            ]
        ].copy()
        raw_meta["dropped_leakage_columns"] = (
            ["Demand Forecast"] if "Demand Forecast" in raw.columns else []
        )
        raw_meta["missing_source_fields_defaulted"] = [
            "cost_price",
            "margin",
            "supplier_lead_time_days",
            "created_at",
        ]
    else:
        # Standard Invexa CSV schema
        sales_df = raw.copy()
        sales_df["date"] = pd.to_datetime(sales_df["date"])
        if "promo_flag" not in sales_df.columns:
            sales_df["promo_flag"] = 0
        if "discount_pct" not in sales_df.columns:
            sales_df["discount_pct"] = 0.0
        if "incoming_stock" not in sales_df.columns:
            sales_df["incoming_stock"] = 0
        if "category_id" not in sales_df.columns:
            sales_df["category_id"] = "Uncategorized"

        products_df = (
            sales_df.groupby("product_id", as_index=False)
            .agg(
                category_id=("category_id", "first"),
                avg_price=("price", "mean"),
                created_at=("date", "min"),
            )
        )
        products_df["name"] = products_df["product_id"]
        products_df["cost_price"] = (products_df["avg_price"] * 0.7).round(2)
        products_df["margin"] = (products_df["avg_price"] - products_df["cost_price"]).round(2)
        products_df["supplier_lead_time_days"] = int(default_lead_time_days)
        products_df["lead_time_is_default"] = True
        products_df = products_df[
            [
                "product_id",
                "name",
                "category_id",
                "cost_price",
                "margin",
                "supplier_lead_time_days",
                "lead_time_is_default",
                "created_at",
            ]
        ].copy()
        raw_meta["skus_with_unstable_category"] = 0
        raw_meta["dropped_leakage_columns"] = []
        raw_meta["missing_source_fields_defaulted"] = []

    sales_df = sales_df.sort_values(["product_id", "date"]).reset_index(drop=True)
    return sales_df, products_df, raw_meta


def build_repository(
    env: EnvSettings | None = None,
    settings: AppSettings | None = None,
) -> Repository:
    """Create the configured Repository (`mongodb` or `csv`-backed InMemoryRepository)."""
    env = env or get_env_settings()
    settings = settings or get_app_settings()

    if env.data_source.lower() == "mongodb":
        return MongoRepository(uri=env.mongodb_uri, db_name=env.mongodb_db)

    sales_df, products_df, _ = load_kaggle_retail_csv(
        csv_path=env.csv_data_path,
        sku_granularity=settings.data.sku_granularity,
        default_lead_time_days=settings.recommendations.restock.default_lead_time_days,
    )
    return InMemoryRepository(sales_df=sales_df, products_df=products_df)
