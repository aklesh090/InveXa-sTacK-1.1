
"""Restock recommendation logic (Section 9.2)."""

from __future__ import annotations

import math
from dataclasses import dataclass


@dataclass(frozen=True)
class RestockResult:
    should_restock: bool
    recommended_qty: int
    reorder_point: float
    safety_stock: float
    available: float
    days_until_stockout: float | None
    priority: str
    reasons: list[str]


def evaluate_restock(
    forecast_30d: float,
    std_daily_demand: float,
    stock_on_hand: float,
    incoming_stock: float = 0.0,
    supplier_lead_time_days: int | None = None,
    default_lead_time_days: int = 7,
    service_level_z: float = 1.65,
    lead_time_is_default: bool = False,
) -> RestockResult:
    """Deterministic safety-stock and reorder-point restock calculation."""
    used_default_lt = supplier_lead_time_days is None or supplier_lead_time_days <= 0 or lead_time_is_default
    lead_time = int(supplier_lead_time_days) if (supplier_lead_time_days and supplier_lead_time_days > 0) else int(default_lead_time_days)

    forecast_per_day = max(0.0, forecast_30d) / 30.0
    lead_time_demand = forecast_per_day * lead_time
    safety_stock = service_level_z * max(0.0, std_daily_demand) * math.sqrt(lead_time)
    reorder_point = lead_time_demand + safety_stock
    available = max(0.0, stock_on_hand) + max(0.0, incoming_stock)

    days_until_stockout: float | None = (
        round(available / forecast_per_day, 2) if forecast_per_day > 1e-9 else None
    )

    should_restock = available < reorder_point and forecast_30d > 0
    recommended_qty = (
        int(math.ceil(max(0.0, forecast_30d + safety_stock - available)))
        if should_restock
        else 0
    )

    if days_until_stockout is not None and days_until_stockout < lead_time:
        priority = "High"
    elif should_restock:
        priority = "Medium"
    else:
        priority = "Low"

    reasons: list[str] = []
    if should_restock:
        reasons.append(
            f"Forecast 30d demand is {forecast_30d:.0f} units ({forecast_per_day:.1f}/day) vs {available:.0f} available (stock {stock_on_hand:.0f} + incoming {incoming_stock:.0f})"
        )
        reasons.append(
            f"Available inventory ({available:.0f}) is below reorder point ({reorder_point:.1f}) for {lead_time}-day lead time"
        )
        if days_until_stockout is not None and days_until_stockout < lead_time:
            reasons.append(
                f"Projected stockout in {days_until_stockout:.1f} days, earlier than {lead_time}-day supplier lead time"
            )
        if used_default_lt:
            reasons.append(f"Used default supplier lead time ({lead_time} days)")

    return RestockResult(
        should_restock=should_restock,
        recommended_qty=recommended_qty,
        reorder_point=round(reorder_point, 2),
        safety_stock=round(safety_stock, 2),
        available=round(available, 2),
        days_until_stockout=days_until_stockout,
        priority=priority,
        reasons=reasons,
    )
