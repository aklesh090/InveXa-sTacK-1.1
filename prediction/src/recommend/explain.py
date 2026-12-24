"""Human-readable explanations and recommendation orchestrator (Section 9.5 & 10.2)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

import numpy as np
import pandas as pd

from src.config import AppSettings, get_app_settings
from src.recommend.alerts import evaluate_alerts
from src.recommend.replace import ProductSnapshot, evaluate_replacements
from src.recommend.restock import evaluate_restock
from src.recommend.trend import classify_trend

FEATURE_DESCRIPTIONS: dict[str, str] = {
    "roll_mean_7": "7-day sales average",
    "roll_mean_14": "14-day sales average",
    "roll_mean_28": "28-day sales baseline",
    "roll_mean_56": "56-day sales baseline",
    "momentum_7_28": "recent 7d vs 28d momentum",
    "momentum_14_56": "14d vs 56d trend momentum",
    "slope_28": "28-day linear sales trend",
    "festival_season": "upcoming festival season effect",
    "is_holiday": "holiday effect",
    "days_to_next_holiday": "proximity to next holiday",
    "promo_flag_lag1": "recent promotion activity",
    "discount_pct_lag1": "recent discount percentage",
    "price_vs_7d_avg": "recent price change vs 7d average",
    "days_of_stock_cover": "available stock cover",
    "category_roll_mean_7": "category-wide demand trend",
}


def format_shap_reasons(shap_contribs: list[dict[str, Any]], max_reasons: int = 3) -> list[str]:
    """Turn top SHAP contributions into concise plain-English statements."""
    reasons: list[str] = []
    for item in shap_contribs:
        feat = item["feature"]
        impact = float(item["shap_impact"])
        if abs(impact) < 0.5:
            continue
        desc = FEATURE_DESCRIPTIONS.get(feat, feat.replace("_", " "))
        direction = "increases" if impact > 0 else "decreases"
        reasons.append(f"{desc.capitalize()} {direction} predicted demand by ~{abs(impact):.1f} units")
        if len(reasons) >= max_reasons:
            break
    return reasons


def generate_recommendations(
    forecast_rows: list[dict[str, Any]],
    clean_df: pd.DataFrame,
    products_df: pd.DataFrame,
    shap_by_product: dict[str, list[dict[str, Any]]] | None = None,
    settings: AppSettings | None = None,
    generated_at: str | None = None,
) -> list[dict[str, Any]]:
    """Build Section 10.2 recommendation records (RESTOCK, REPLACE, ALERT) from forecasts & stock."""
    settings = settings or get_app_settings()
    shap_by_product = shap_by_product or {}
    ts = generated_at or datetime.now(timezone.utc).isoformat()

    # Index 7d and 30d forecasts per product
    fc_30: dict[str, dict[str, Any]] = {}
    fc_7: dict[str, dict[str, Any]] = {}
    for row in forecast_rows:
        pid = str(row["product_id"])
        if row["horizon_days"] == 30:
            fc_30[pid] = row
        elif row["horizon_days"] == 7:
            fc_7[pid] = row

    prod_lookup = (
        products_df.drop_duplicates("product_id").set_index("product_id").to_dict(orient="index")
        if not products_df.empty
        else {}
    )

    recs: list[dict[str, Any]] = []
    snapshots: list[ProductSnapshot] = []

    for pid, grp in clean_df.groupby("product_id", observed=True):
        pid_str = str(pid)
        if pid_str not in fc_30:
            continue
        grp = grp.sort_values("date")
        if "is_discontinued" in grp.columns and int(grp["is_discontinued"].iloc[-1]) == 1:
            continue

        row30 = fc_30[pid_str]
        row7 = fc_7.get(pid_str)
        forecast_30d = float(row30["forecast"])
        forecast_7d = float(row7["forecast"]) if row7 else forecast_30d * (7.0 / 30.0)

        last_30 = grp.tail(30)
        last_60 = grp.tail(60)
        last_56 = grp.tail(56)
        actual_last_30d = float(last_30["units_sold"].sum())
        actual_last_60d = float(last_60["units_sold"].sum())
        std_daily = float(last_30["units_sold"].std(ddof=0)) if len(last_30) > 1 else 0.0
        recent_weekly_avg = float(grp.tail(28)["units_sold"].sum() / 4.0)

        latest = grp.iloc[-1]
        stock_on_hand = float(latest["stock_on_hand"])
        incoming_stock = float(latest.get("incoming_stock", 0.0))
        price = float(latest["price"])

        meta = prod_lookup.get(pid_str, {})
        cat_id = str(meta.get("category_id", latest.get("category_id", "Uncategorized")))
        cost_price = float(meta.get("cost_price", price * 0.7))
        unit_margin = float(meta.get("margin", max(0.0, price - cost_price)))
        lead_time = int(meta.get("supplier_lead_time_days", settings.recommendations.restock.default_lead_time_days))
        lt_is_default = bool(meta.get("lead_time_is_default", True))

        trend_res = classify_trend(
            forecast_30d=forecast_30d,
            actual_last_30d=actual_last_30d,
            rising_growth_pct=settings.recommendations.trend.rising_growth_pct,
            declining_growth_pct=settings.recommendations.trend.declining_growth_pct,
            min_last_30d_units=settings.recommendations.trend.min_last_30d_units,
        )

        restock_res = evaluate_restock(
            forecast_30d=forecast_30d,
            std_daily_demand=std_daily,
            stock_on_hand=stock_on_hand,
            incoming_stock=incoming_stock,
            supplier_lead_time_days=lead_time,
            default_lead_time_days=settings.recommendations.restock.default_lead_time_days,
            service_level_z=settings.recommendations.restock.service_level_z,
            lead_time_is_default=lt_is_default,
        )

        shap_reasons = format_shap_reasons(shap_by_product.get(pid_str, []))
        if restock_res.should_restock:
            recs.append(
                {
                    "id": str(uuid4()),
                    "product_id": pid_str,
                    "generated_at": ts,
                    "type": "RESTOCK",
                    "priority": restock_res.priority,
                    "suggested_action": f"Order {restock_res.recommended_qty} units",
                    "recommended_qty": restock_res.recommended_qty,
                    "replacement_candidates": [],
                    "reasons": restock_res.reasons + shap_reasons[:2],
                    "status": "PENDING",
                }
            )

        avg_daily_30 = actual_last_30d / max(1, len(last_30))
        days_of_cover = (
            stock_on_hand / avg_daily_30 if avg_daily_30 > 1e-6 else (999.0 if stock_on_hand > 0 else 0.0)
        )

        # Count consecutive non-growing weeks over last 8 weeks
        no_growth_weeks = 0
        if len(last_56) >= 56:
            first_4w = float(last_56.iloc[:28]["units_sold"].sum())
            last_4w = float(last_56.iloc[28:]["units_sold"].sum())
            if last_4w <= first_4w:
                no_growth_weeks = 8

        snapshots.append(
            ProductSnapshot(
                product_id=pid_str,
                category_id=cat_id,
                trend=trend_res.trend,
                growth_pct=trend_res.growth_pct,
                confidence=str(row30.get("confidence", "high")),
                forecast_30d=forecast_30d,
                price=price,
                unit_margin=unit_margin,
                cost_price=cost_price,
                stock_on_hand=stock_on_hand,
                days_of_stock_cover=days_of_cover,
                no_growth_weeks=no_growth_weeks,
            )
        )

        alerts = evaluate_alerts(
            product_id=pid_str,
            stock_on_hand=stock_on_hand,
            days_until_stockout=restock_res.days_until_stockout,
            lead_time_days=lead_time,
            days_of_stock_cover=days_of_cover,
            actual_last_60d=actual_last_60d,
            forecast_7d=forecast_7d,
            recent_weekly_avg=recent_weekly_avg,
            overstock_days=settings.recommendations.alerts.overstock_days,
            demand_spike_multiplier=settings.recommendations.alerts.demand_spike_multiplier,
        )
        for al in alerts:
            recs.append(
                {
                    "id": str(uuid4()),
                    "generated_at": ts,
                    "replacement_candidates": [],
                    "status": "PENDING",
                    **al,
                }
            )

    replace_recs = evaluate_replacements(
        snapshots=snapshots,
        min_stock_cover_days=settings.recommendations.replace.min_stock_cover_days,
        no_growth_weeks_threshold=settings.recommendations.replace.no_growth_weeks,
        holding_cost_rate_monthly=settings.recommendations.replace.holding_cost_rate_monthly,
        top_n=settings.recommendations.replace.top_n_candidates,
    )
    for rep in replace_recs:
        pid_str = rep["product_id"]
        rep_reasons = rep["reasons"] + format_shap_reasons(shap_by_product.get(pid_str, []), max_reasons=1)
        recs.append(
            {
                "id": str(uuid4()),
                "generated_at": ts,
                "status": "PENDING",
                **rep,
                "reasons": rep_reasons,
            }
        )

    return recs
