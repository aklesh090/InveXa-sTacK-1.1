"""Batch forecast & recommendation refresh job."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import numpy as np
import pandas as pd

from src.config import AppSettings, EnvSettings, get_app_settings, get_env_settings
from src.data.cleaning import clean_sales_data
from src.data.loader import build_repository
from src.data.repository import Repository
from src.features.build_features import build_features
from src.models.baselines import (
    MovingAverage28Baseline,
    NaiveLastHBaseline,
    SeasonalNaiveBaseline,
    apply_cold_start_and_low_volume_fallbacks,
)
from src.models.lightgbm_model import compute_shap_contributions, predict_horizon_model
from src.models.registry import ModelRegistry
from src.recommend.explain import format_shap_reasons, generate_recommendations
from src.recommend.trend import classify_trend


def _build_next_day_prediction_rows(clean_df: pd.DataFrame) -> pd.DataFrame:
    """Append one future cutoff row (`max_date + 1 day`) per active product so `build_features`
    shifts all observed history up to `max_date` into `t-1` features for forecasting `[max_date+1 .. max_date+h]`.
    """
    latest_date = pd.Timestamp(clean_df["date"].max()).normalize()
    next_date = latest_date + pd.Timedelta(days=1)

    last_rows = clean_df.sort_values("date").groupby("product_id", as_index=False).last()
    future_rows = last_rows.copy()
    future_rows["date"] = next_date
    future_rows["units_sold"] = 0.0
    future_rows["units_sold_clean"] = 0.0
    future_rows["units_sold_imputed"] = 0.0
    future_rows["is_stockout"] = 0
    future_rows["is_data_gap"] = 0
    future_rows["is_missing_filled"] = 0

    combined = pd.concat([clean_df, future_rows], ignore_index=True)
    return combined.sort_values(["product_id", "date"]).reset_index(drop=True)


def run_forecast_and_recommend(
    repo: Repository | None = None,
    settings: AppSettings | None = None,
    env: EnvSettings | None = None,
    model_version: str | None = None,
) -> dict[str, Any]:
    """Generate forecasts across all horizons and recommendations, persisting both to Repository."""
    env = env or get_env_settings()
    settings = settings or get_app_settings()
    repo = repo or build_repository(env=env, settings=settings)

    registry = ModelRegistry(env.artifacts_dir)
    if model_version is None:
        active = repo.get_active_model_run()
        if active is not None:
            model_version = str(active["model_version"])
        else:
            versions = registry.list_versions()
            if not versions:
                raise RuntimeError("No trained model available. Run training first.")
            model_version = versions[0]

    bundle, _ = registry.load_bundle(model_version)
    sales_df = repo.get_sales()
    products_df = repo.get_products()
    clean_df, _ = clean_sales_data(
        sales_df,
        products_df=products_df,
        outlier_percentile=settings.data.outlier_percentile,
        discontinued_inactive_days=settings.data.discontinued_inactive_days,
        system_outage_zero_fraction=settings.data.system_outage_zero_fraction,
    )

    # Filter out discontinued products per Section 15
    active_clean = clean_df[clean_df["is_discontinued"] == 0].copy()
    if active_clean.empty:
        return {"model_version": model_version, "forecasts_written": 0, "recommendations_written": 0}

    latest_date = pd.Timestamp(active_clean["date"].max()).normalize()
    next_date = latest_date + pd.Timedelta(days=1)

    augmented = _build_next_day_prediction_rows(active_clean)
    feat_df = build_features(
        augmented,
        products_df=products_df,
        holiday_calendar_path=settings.locale.holiday_calendar_path,
    )
    pred_rows = feat_df[feat_df["date"] == next_date].sort_values("product_id").reset_index(drop=True)

    # Actual last 30d sales per product
    cutoff_30 = latest_date - pd.Timedelta(days=29)
    last_30_sums = (
        active_clean[active_clean["date"] >= cutoff_30]
        .groupby("product_id")["units_sold"]
        .sum()
        .to_dict()
    )

    # Compute 30d forecast first so trend is consistent across all horizon records
    horizons_models = bundle["horizons"]
    selected_strategy: dict[int, str] = bundle.get("selected_strategy", {})
    cat_categories = bundle.get("categorical_categories")

    baseline_map = {
        "naive": NaiveLastHBaseline(),
        "moving_avg_28": MovingAverage28Baseline(),
        "seasonal_naive": SeasonalNaiveBaseline(active_clean),
    }

    preds_by_h: dict[int, tuple[np.ndarray, np.ndarray, np.ndarray, list[str]]] = {}
    for h, mset in horizons_models.items():
        strat = selected_strategy.get(h, "lightgbm")
        if strat == "lightgbm" or strat not in baseline_map:
            p, lo, hi = predict_horizon_model(mset, pred_rows, cat_categories)
        else:
            p = baseline_map[strat].predict(pred_rows, horizon=h)
            lo = np.clip(p * 0.8, 0.0, None)
            hi = np.clip(p * 1.2, 0.0, None)

        p_adj, conf, _ = apply_cold_start_and_low_volume_fallbacks(
            pred_rows,
            raw_forecasts=p,
            horizon=h,
            min_history_days=settings.data.min_history_days,
            very_low_volume_14d_threshold=settings.data.very_low_volume_14d_threshold,
        )
        lo = np.minimum(lo, p_adj)
        hi = np.maximum(hi, p_adj)
        preds_by_h[int(h)] = (p_adj, lo, hi, conf)

    # Compute SHAP explanations on 30d (or max available) horizon
    explain_h = 30 if 30 in horizons_models else max(horizons_models.keys())
    shap_list = compute_shap_contributions(horizons_models[explain_h], pred_rows, top_k=5)
    shap_by_product: dict[str, list[dict[str, Any]]] = {
        str(pid): contribs
        for pid, contribs in zip(pred_rows["product_id"].astype(str), shap_list)
    }

    # Trend classification uses 30d forecast
    p30_vals = preds_by_h[explain_h][0]
    trends_by_pid: dict[str, tuple[str, float]] = {}
    for i, pid in enumerate(pred_rows["product_id"].astype(str)):
        act30 = float(last_30_sums.get(pid, 0.0))
        scaled_30 = float(p30_vals[i]) * (30.0 / float(explain_h))
        tr = classify_trend(
            forecast_30d=scaled_30,
            actual_last_30d=act30,
            rising_growth_pct=settings.recommendations.trend.rising_growth_pct,
            declining_growth_pct=settings.recommendations.trend.declining_growth_pct,
            min_last_30d_units=settings.recommendations.trend.min_last_30d_units,
        )
        trends_by_pid[pid] = (tr.trend, tr.growth_pct)

    generated_at = datetime.now(timezone.utc).isoformat()
    forecast_records: list[dict[str, Any]] = []
    for h, (p_arr, lo_arr, hi_arr, conf_arr) in preds_by_h.items():
        for i, pid in enumerate(pred_rows["product_id"].astype(str)):
            tr_label, growth_pct = trends_by_pid[pid]
            act30 = float(last_30_sums.get(pid, 0.0))
            shap_contribs = shap_by_product.get(pid, [])
            forecast_records.append(
                {
                    "product_id": pid,
                    "generated_at": generated_at,
                    "model_version": model_version,
                    "horizon_days": int(h),
                    "forecast": round(float(p_arr[i]), 2),
                    "forecast_low": round(float(lo_arr[i]), 2),
                    "forecast_high": round(float(hi_arr[i]), 2),
                    "actual_last_30d": round(act30, 2),
                    "trend": tr_label,
                    "growth_pct": growth_pct,
                    "confidence": conf_arr[i],
                    "top_features": shap_contribs,
                    "reasons": format_shap_reasons(shap_contribs),
                }
            )

    f_written = repo.save_forecasts(forecast_records)
    rec_records = generate_recommendations(
        forecast_rows=forecast_records,
        clean_df=active_clean,
        products_df=products_df,
        shap_by_product=shap_by_product,
        settings=settings,
        generated_at=generated_at,
    )
    r_written = repo.save_recommendations(rec_records)

    return {
        "model_version": model_version,
        "generated_at": generated_at,
        "forecasts_written": f_written,
        "recommendations_written": r_written,
    }
