"""Task 7 tests: deterministic recommendation engine and edge cases (Section 9)."""

from __future__ import annotations

import math

import pandas as pd

from src.recommend.alerts import evaluate_alerts
from src.recommend.explain import format_shap_reasons, generate_recommendations
from src.recommend.replace import ProductSnapshot, evaluate_replacements
from src.recommend.restock import evaluate_restock
from src.recommend.trend import classify_trend


def test_trend_classification_thresholds_and_min_volume() -> None:
    assert classify_trend(forecast_30d=120, actual_last_30d=100).trend == "Rising"
    assert classify_trend(forecast_30d=80, actual_last_30d=100).trend == "Declining"
    assert classify_trend(forecast_30d=105, actual_last_30d=100).trend == "Stable"
    assert classify_trend(forecast_30d=25, actual_last_30d=5).trend == "Insufficient data"
    assert classify_trend(forecast_30d=10, actual_last_30d=0).trend == "Insufficient data"


def test_restock_matches_hand_computed_expected_values() -> None:
    # forecast_30d = 300 -> 10/day; lead_time = 9 -> sqrt(9) = 3
    # std_daily = 4 -> safety_stock = 1.65 * 4 * 3 = 19.8
    # lead_time_demand = 90; reorder_point = 109.8
    # available = 50 + 20 = 70 (< 109.8) -> days_until_stockout = 70 / 10 = 7.0 (< 9 -> High)
    # recommended_qty = ceil(300 + 19.8 - 70) = ceil(249.8) = 250
    res = evaluate_restock(
        forecast_30d=300.0,
        std_daily_demand=4.0,
        stock_on_hand=50.0,
        incoming_stock=20.0,
        supplier_lead_time_days=9,
        service_level_z=1.65,
    )
    assert res.should_restock is True
    assert res.safety_stock == 19.8
    assert res.reorder_point == 109.8
    assert res.days_until_stockout == 7.0
    assert res.priority == "High"
    assert res.recommended_qty == int(math.ceil(300.0 + 19.8 - 70.0))


def test_restock_handles_zero_sales_zero_stock_and_default_lead_time() -> None:
    zero_sales = evaluate_restock(
        forecast_30d=0.0,
        std_daily_demand=0.0,
        stock_on_hand=0.0,
        supplier_lead_time_days=None,
        default_lead_time_days=7,
    )
    assert zero_sales.should_restock is False
    assert zero_sales.days_until_stockout is None

    missing_lt = evaluate_restock(
        forecast_30d=150.0,
        std_daily_demand=2.0,
        stock_on_hand=0.0,
        supplier_lead_time_days=None,
        default_lead_time_days=7,
    )
    assert missing_lt.should_restock is True
    assert missing_lt.priority == "High"
    assert any("default supplier lead time" in r.lower() for r in missing_lt.reasons)


def test_replace_ranks_top_3_rising_same_category_candidates() -> None:
    snaps = [
        ProductSnapshot("OLD_1", "Electronics", "Declining", -30.0, "high", 40.0, 100.0, 10.0, 90.0, 300.0, 140.0, 8),
        ProductSnapshot("RISE_LOW_CONF", "Electronics", "Rising", 40.0, "low", 500.0, 100.0, 40.0, 60.0, 20.0, 5.0, 0),
        ProductSnapshot("RISE_A", "Electronics", "Rising", 25.0, "high", 200.0, 100.0, 30.0, 70.0, 50.0, 10.0, 0),
        ProductSnapshot("RISE_B", "Electronics", "Rising", 35.0, "high", 400.0, 100.0, 25.0, 75.0, 50.0, 10.0, 0),
        ProductSnapshot("RISE_C", "Electronics", "Rising", 20.0, "medium", 100.0, 100.0, 20.0, 80.0, 50.0, 10.0, 0),
        ProductSnapshot("RISE_D", "Electronics", "Rising", 20.0, "high", 300.0, 100.0, 20.0, 80.0, 50.0, 10.0, 0),
        ProductSnapshot("OTHER_CAT", "Groceries", "Rising", 80.0, "high", 999.0, 100.0, 50.0, 50.0, 10.0, 5.0, 0),
    ]
    recs = evaluate_replacements(snaps, top_n=3)
    assert len(recs) == 1
    cands = recs[0]["replacement_candidates"]
    assert len(cands) == 3
    ids = [c["product_id"] for c in cands]
    assert "RISE_LOW_CONF" not in ids
    assert "OTHER_CAT" not in ids
    assert ids[0] == "RISE_B"  # 400*25 - 50*75*0.02 = 9925


def test_alerts_all_four_types() -> None:
    alerts = evaluate_alerts(
        product_id="P1",
        stock_on_hand=20.0,
        days_until_stockout=3.0,
        lead_time_days=7,
        days_of_stock_cover=120.0,
        actual_last_60d=0.0,
        forecast_7d=50.0,
        recent_weekly_avg=10.0,
    )
    codes = {a["alert_code"] for a in alerts}
    assert codes == {"LIKELY_STOCKOUT", "OVERSTOCK", "DEAD_STOCK", "DEMAND_SPIKE"}


def test_generate_recommendations_orchestrator_and_shap_reasons() -> None:
    reasons = format_shap_reasons(
        [{"feature": "festival_season", "value": 1, "shap_impact": 18.4}]
    )
    assert len(reasons) == 1
    assert "festival" in reasons[0].lower()

    dates = pd.date_range("2024-01-01", periods=65, freq="D")
    clean_df = pd.DataFrame(
        {
            "product_id": ["P1"] * 65,
            "date": dates,
            "units_sold": [10.0] * 65,
            "price": [100.0] * 65,
            "stock_on_hand": [5.0] * 65,
            "incoming_stock": [0] * 65,
            "category_id": ["Toys"] * 65,
        }
    )
    products_df = pd.DataFrame(
        [
            {
                "product_id": "P1",
                "category_id": "Toys",
                "cost_price": 60.0,
                "margin": 40.0,
                "supplier_lead_time_days": 7,
                "lead_time_is_default": True,
            }
        ]
    )
    forecasts = [
        {"product_id": "P1", "horizon_days": 30, "forecast": 360.0, "confidence": "high"},
        {"product_id": "P1", "horizon_days": 7, "forecast": 90.0, "confidence": "high"},
    ]
    recs = generate_recommendations(
        forecast_rows=forecasts,
        clean_df=clean_df,
        products_df=products_df,
        shap_by_product={"P1": [{"feature": "roll_mean_7", "value": 10.0, "shap_impact": 12.0}]},
    )
    types = {r["type"] for r in recs}
    assert "RESTOCK" in types
    assert "ALERT" in types
    assert all(len(r["reasons"]) >= 1 for r in recs)
