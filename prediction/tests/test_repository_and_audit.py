"""Task 1 tests: loader, Repository adapters (MongoDB & InMemory), synthetic generator, and data audit."""

from __future__ import annotations

from pathlib import Path

import mongomock

from src.data.audit import write_data_audit_report
from src.data.loader import load_kaggle_retail_csv
from src.data.repository import InMemoryRepository, MongoRepository
from tests.fixtures.synthetic_data import generate_synthetic_invexa_data


def test_synthetic_generator_includes_stockouts_and_products() -> None:
    sales_df, products_df = generate_synthetic_invexa_data(n_products=12, n_days=180, seed=7)
    assert len(products_df) == 12
    assert not sales_df.empty
    assert ((sales_df["stock_on_hand"] == 0) & (sales_df["units_sold"] == 0)).any()


def test_mongo_repository_roundtrip_with_mongomock() -> None:
    sales_df, products_df = generate_synthetic_invexa_data(n_products=5, n_days=40, seed=1)
    client = mongomock.MongoClient()
    repo = MongoRepository(db_name="invexa_test", client=client)

    s_count, p_count = repo.seed_sales_and_products(sales_df, products_df)
    assert s_count == len(sales_df)
    assert p_count == len(products_df)

    loaded_sales = repo.get_sales()
    loaded_prods = repo.get_products()
    assert len(loaded_sales) == len(sales_df)
    assert len(loaded_prods) == len(products_df)

    repo.save_forecasts(
        [
            {
                "product_id": "SYN_001",
                "generated_at": "2026-12-16T02:00:00+05:30",
                "model_version": "test_v1",
                "horizon_days": 30,
                "forecast": 100.0,
                "forecast_low": 80.0,
                "forecast_high": 120.0,
                "actual_last_30d": 80.0,
                "trend": "Rising",
                "growth_pct": 25.0,
                "confidence": "high",
            }
        ]
    )
    assert len(repo.get_forecasts(product_id="SYN_001")) == 1

    repo.save_recommendations(
        [
            {
                "id": "rec-1",
                "product_id": "SYN_001",
                "generated_at": "2026-12-16T02:00:00+05:30",
                "type": "RESTOCK",
                "priority": "High",
                "suggested_action": "Order 50 units",
                "reasons": ["Stock below reorder point"],
            }
        ]
    )
    updated = repo.update_recommendation_status("rec-1", "APPROVED")
    assert updated is not None
    assert updated["status"] == "APPROVED"

    repo.save_model_run({"model_version": "m1", "trained_at": "2026-12-16T00:00:00", "is_active": True})
    repo.save_model_run({"model_version": "m2", "trained_at": "2026-12-16T01:00:00", "is_active": True})
    active = repo.get_active_model_run()
    assert active is not None
    assert active["model_version"] == "m2"


def test_inmemory_repository_and_audit(tmp_path: Path) -> None:
    sales_df, products_df = generate_synthetic_invexa_data(n_products=55, n_days=400, seed=42)
    repo = InMemoryRepository(sales_df, products_df)
    assert len(repo.get_products()) == 55

    audit_path = tmp_path / "data_audit.md"
    audit = write_data_audit_report(sales_df, products_df, output_path=audit_path)
    assert audit_path.exists()
    assert "Tier C" in audit["recommended_tier"]


def test_kaggle_csv_drops_demand_forecast_leakage() -> None:
    csv_path = Path("retail_store_inventory.csv")
    if not csv_path.exists():
        return
    sales_df, products_df, raw_meta = load_kaggle_retail_csv(csv_path)
    assert "Demand Forecast" not in sales_df.columns
    assert len(products_df) == 100
    assert raw_meta["dropped_leakage_columns"] == ["Demand Forecast"]
