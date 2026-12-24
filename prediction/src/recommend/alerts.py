"""Alert generation rules (Section 9.4)."""

from __future__ import annotations

from typing import Any


def evaluate_alerts(
    product_id: str,
    stock_on_hand: float,
    days_until_stockout: float | None,
    lead_time_days: int,
    days_of_stock_cover: float,
    actual_last_60d: float,
    forecast_7d: float,
    recent_weekly_avg: float,
    overstock_days: int = 90,
    demand_spike_multiplier: float = 2.0,
) -> list[dict[str, Any]]:
    """Return Section 9.4 alert records (`LIKELY_STOCKOUT`, `OVERSTOCK`, `DEAD_STOCK`, `DEMAND_SPIKE`)."""
    alerts: list[dict[str, Any]] = []

    if days_until_stockout is not None and days_until_stockout < lead_time_days:
        alerts.append(
            {
                "product_id": product_id,
                "type": "ALERT",
                "alert_code": "LIKELY_STOCKOUT",
                "priority": "High",
                "suggested_action": f"Expedite restock: projected stockout in {days_until_stockout:.1f} days",
                "reasons": [
                    f"LIKELY_STOCKOUT: {days_until_stockout:.1f} days of cover left vs {lead_time_days}-day lead time"
                ],
            }
        )

    if days_of_stock_cover > overstock_days and stock_on_hand > 0:
        alerts.append(
            {
                "product_id": product_id,
                "type": "ALERT",
                "alert_code": "OVERSTOCK",
                "priority": "Medium",
                "suggested_action": "Pause replenishment and consider promotion",
                "reasons": [f"OVERSTOCK: {days_of_stock_cover:.0f} days of stock cover (threshold > {overstock_days}d)"],
            }
        )

    if actual_last_60d <= 0 and stock_on_hand > 0:
        alerts.append(
            {
                "product_id": product_id,
                "type": "ALERT",
                "alert_code": "DEAD_STOCK",
                "priority": "Medium",
                "suggested_action": "Clear or liquidate stagnant inventory",
                "reasons": [f"DEAD_STOCK: 0 units sold in last 60 days with {stock_on_hand:.0f} units in stock"],
            }
        )

    if recent_weekly_avg > 0 and forecast_7d > demand_spike_multiplier * recent_weekly_avg:
        ratio = forecast_7d / recent_weekly_avg
        alerts.append(
            {
                "product_id": product_id,
                "type": "ALERT",
                "alert_code": "DEMAND_SPIKE",
                "priority": "High",
                "suggested_action": "Review stock buffer for sudden demand surge",
                "reasons": [
                    f"DEMAND_SPIKE: 7d forecast ({forecast_7d:.0f}) is {ratio:.1f}x recent weekly average ({recent_weekly_avg:.1f})"
                ],
            }
        )

    return alerts
