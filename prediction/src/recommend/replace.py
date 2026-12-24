"""Replace / phase-out recommendation logic (Section 9.3)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np


@dataclass(frozen=True)
class ProductSnapshot:
    product_id: str
    category_id: str
    trend: str
    growth_pct: float
    confidence: str
    forecast_30d: float
    price: float
    unit_margin: float
    cost_price: float
    stock_on_hand: float
    days_of_stock_cover: float
    no_growth_weeks: int


def _suggested_clear_action(days_of_stock_cover: float, unit_margin: float, cat_median_margin: float) -> str:
    if days_of_stock_cover > 90:
        return "Stop reordering and discount to clear stock"
    if unit_margin >= cat_median_margin:
        return "Stop reordering and bundle with rising items"
    return "Stop reordering"


def evaluate_replacements(
    snapshots: list[ProductSnapshot],
    min_stock_cover_days: int = 60,
    no_growth_weeks_threshold: int = 8,
    holding_cost_rate_monthly: float = 0.02,
    top_n: int = 3,
) -> list[dict[str, Any]]:
    """Identify declining/overstocked/underperforming SKUs and rank same-category rising replacements."""
    if not snapshots:
        return []

    by_cat: dict[str, list[ProductSnapshot]] = {}
    for s in snapshots:
        by_cat.setdefault(s.category_id, []).append(s)

    recommendations: list[dict[str, Any]] = []
    for cat, items in by_cat.items():
        cat_margins = [i.unit_margin for i in items]
        cat_revs = [i.forecast_30d * i.price for i in items]
        median_margin = float(np.median(cat_margins)) if cat_margins else 0.0
        median_rev = float(np.median(cat_revs)) if cat_revs else 0.0

        rising_pool = [
            i for i in items if i.trend == "Rising" and i.confidence != "low"
        ]

        for item in items:
            if item.trend != "Declining":
                continue

            overstocked_or_stagnant = (
                item.days_of_stock_cover > min_stock_cover_days
                or item.no_growth_weeks >= no_growth_weeks_threshold
            )
            if not overstocked_or_stagnant:
                continue

            item_rev = item.forecast_30d * item.price
            underperforming = (item.unit_margin < median_margin) or (item_rev < median_rev)
            if not underperforming:
                continue

            scored_candidates: list[dict[str, Any]] = []
            for cand in rising_pool:
                if cand.product_id == item.product_id:
                    continue
                holding_cost_est = max(0.0, cand.stock_on_hand * cand.cost_price * holding_cost_rate_monthly)
                score = cand.forecast_30d * cand.unit_margin - holding_cost_est
                scored_candidates.append(
                    {
                        "product_id": cand.product_id,
                        "score": round(float(score), 2),
                        "forecast_30d": round(float(cand.forecast_30d), 2),
                    }
                )
            scored_candidates.sort(key=lambda c: c["score"], reverse=True)
            top_cands = scored_candidates[:top_n]

            reasons = [f"Forecast demand fell {abs(item.growth_pct):.1f}% vs. last 30 days"]
            if item.days_of_stock_cover > min_stock_cover_days:
                reasons.append(f"Stock cover is {item.days_of_stock_cover:.0f} days (overstocked)")
            if item.no_growth_weeks >= no_growth_weeks_threshold:
                reasons.append(f"No positive sales growth over the last {item.no_growth_weeks} weeks")
            if item.unit_margin < median_margin:
                reasons.append("Margin is below the category median")
            elif item_rev < median_rev:
                reasons.append("Forecast revenue is below the category median")

            priority = "High" if item.days_of_stock_cover > 90 else "Medium"
            recommendations.append(
                {
                    "product_id": item.product_id,
                    "type": "REPLACE",
                    "priority": priority,
                    "suggested_action": _suggested_clear_action(
                        item.days_of_stock_cover, item.unit_margin, median_margin
                    ),
                    "replacement_candidates": top_cands,
                    "reasons": reasons,
                }
            )

    return recommendations
