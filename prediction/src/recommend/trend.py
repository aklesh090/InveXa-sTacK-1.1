"""Trend classification (Section 9.1)."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class TrendResult:
    trend: str
    growth_pct: float


def classify_trend(
    forecast_30d: float,
    actual_last_30d: float,
    rising_growth_pct: float = 15.0,
    declining_growth_pct: float = -15.0,
    min_last_30d_units: int = 10,
    epsilon: float = 1e-6,
) -> TrendResult:
    """Classify product demand trend from 30d forecast vs last 30d actuals."""
    if actual_last_30d < min_last_30d_units:
        growth_pct = (
            ((forecast_30d / max(actual_last_30d, epsilon)) - 1.0) * 100.0
            if actual_last_30d > 0
            else 0.0
        )
        return TrendResult(trend="Insufficient data", growth_pct=round(growth_pct, 2))

    growth_pct = (forecast_30d / max(actual_last_30d, epsilon) - 1.0) * 100.0
    if growth_pct >= rising_growth_pct:
        label = "Rising"
    elif growth_pct <= declining_growth_pct:
        label = "Declining"
    else:
        label = "Stable"
    return TrendResult(trend=label, growth_pct=round(growth_pct, 2))
