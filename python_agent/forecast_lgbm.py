"""Regularized LightGBM time-series forecasting for live store revenue & demand.

Uses strict pre-cutoff lagged, rolling, and calendar features with L1/L2 + leaf
constraints (matching our low-overfitting audit parameters) plus 80% quantile
intervals (0.1 / 0.9), and falls back cleanly on cold-start stores (<21 train rows).
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import lightgbm as lgb
import numpy as np

FEATURE_NAMES = [
    "lag_1",
    "lag_7",
    "lag_14",
    "roll_mean_7",
    "roll_mean_14",
    "roll_mean_28",
    "roll_std_7",
    "day_of_week",
    "is_weekend",
    "day_of_month",
    "month",
    "sin_doy",
    "cos_doy",
    "trend_idx",
]


def _extract_features(history: List[float], target_date: datetime, trend_idx: int) -> List[float]:
    n = len(history)
    lag_1 = history[-1] if n >= 1 else 0.0
    lag_7 = history[-7] if n >= 7 else lag_1
    lag_14 = history[-14] if n >= 14 else lag_7

    w7 = history[-7:] if n >= 1 else [0.0]
    w14 = history[-14:] if n >= 1 else [0.0]
    w28 = history[-28:] if n >= 1 else [0.0]

    rm7 = float(np.mean(w7))
    rm14 = float(np.mean(w14))
    rm28 = float(np.mean(w28))
    rstd7 = float(np.std(w7)) if len(w7) > 1 else 0.0

    dow = target_date.weekday()
    is_weekend = 1.0 if dow in (5, 6) else 0.0
    dom = float(target_date.day)
    month = float(target_date.month)
    doy = target_date.timetuple().tm_yday
    sin_doy = math.sin(2.0 * math.pi * doy / 365.25)
    cos_doy = math.cos(2.0 * math.pi * doy / 365.25)

    return [
        lag_1,
        lag_7,
        lag_14,
        rm7,
        rm14,
        rm28,
        rstd7,
        float(dow),
        is_weekend,
        dom,
        month,
        sin_doy,
        cos_doy,
        float(trend_idx),
    ]


def load_store_daily_series(db, days: int = 180) -> List[Dict[str, Any]]:
    """Aggregate store MongoDB sales into dense daily `{date, totalSales}` points."""
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    since = today - timedelta(days=days - 1)
    daily_map: Dict[str, float] = {}
    for offset in range(days):
        ds = (since + timedelta(days=offset)).date().isoformat()
        daily_map[ds] = 0.0

    for sale in db["sales"].find({"saleDate": {"$gte": since}}, {"saleDate": 1, "totalAmount": 1}):
        sd = sale.get("saleDate")
        if not isinstance(sd, datetime):
            continue
        ds = sd.date().isoformat()
        if ds in daily_map:
            daily_map[ds] += float(sale.get("totalAmount", 0.0) or 0.0)

    return [{"date": d, "totalSales": daily_map[d]} for d in sorted(daily_map.keys())]


def forecast_lightgbm_series(daily_series: List[Dict[str, Any]], periods: int = 30) -> Dict[str, Any]:
    """Train regularized LightGBM point + 10%/90% quantile models and forecast `periods` days."""
    periods = max(1, min(365, int(periods or 30)))
    if not daily_series:
        return {
            "point": [0.0] * periods,
            "low": [0.0] * periods,
            "high": [0.0] * periods,
            "dates": [],
            "modelUsed": "lightgbm_empty",
            "topFeatures": [],
        }

    # Sort chronologically and normalize dates
    parsed: List[Tuple[datetime, float]] = []
    for row in daily_series:
        raw_dt = str(row.get("date") or "")[:10]
        try:
            dt = datetime.fromisoformat(raw_dt)
        except ValueError:
            continue
        raw_val = row.get("totalSales")
        if raw_val is None:
            raw_val = row.get("revenue")
        if raw_val is None:
            raw_val = row.get("totalAmount", 0.0)
        parsed.append((dt, max(0.0, float(raw_val or 0.0))))

    parsed.sort(key=lambda x: x[0])
    if not parsed:
        return {
            "point": [0.0] * periods,
            "low": [0.0] * periods,
            "high": [0.0] * periods,
            "dates": [],
            "modelUsed": "lightgbm_empty",
            "topFeatures": [],
        }

    dates = [p[0] for p in parsed]
    values = [p[1] for p in parsed]
    n = len(values)
    last_date = dates[-1]
    future_dates = [last_date + timedelta(days=i) for i in range(1, periods + 1)]
    future_date_strs = [d.date().isoformat() for d in future_dates]

    # Build leakage-free feature rows from index >= 14 onward
    start_idx = 14 if n > 35 else 7
    X_rows: List[List[float]] = []
    y_rows: List[float] = []
    for idx in range(start_idx, n):
        X_rows.append(_extract_features(values[:idx], dates[idx], idx))
        y_rows.append(values[idx])

    non_zero_days = sum(1 for v in values if v > 0)
    if len(X_rows) < 21 or non_zero_days < 7 or float(np.std(y_rows)) < 1e-6:
        # Cold-start safe fallback: smoothed non-zero mean + damped range bounds
        nz = [v for v in values[-28:] if v > 0]
        mean_val = float(np.mean(nz)) if nz else float(np.mean(values))
        std_val = float(np.std(nz)) if len(nz) > 1 else mean_val * 0.2
        pt = [round(max(0.0, mean_val), 2)] * periods
        lo = [round(max(0.0, mean_val - 1.28 * std_val), 2)] * periods
        hi = [round(max(0.0, mean_val + 1.28 * std_val), 2)] * periods
        return {
            "point": pt,
            "low": lo,
            "high": hi,
            "dates": future_date_strs,
            "modelUsed": "lightgbm_cold_start_fallback",
            "topFeatures": [],
        }

    X_arr = np.asarray(X_rows, dtype=np.float64)
    y_arr = np.asarray(y_rows, dtype=np.float64)
    min_child = max(4, min(20, len(X_arr) // 16))
    n_est = max(40, min(140, len(X_arr)))

    base_params: Dict[str, Any] = {
        "learning_rate": 0.05,
        "num_leaves": 15,
        "max_depth": 5,
        "min_data_in_leaf": min_child,
        "bagging_fraction": 0.8,
        "bagging_freq": 1,
        "feature_fraction": 0.8,
        "lambda_l1": 0.2,
        "lambda_l2": 1.0,
        "seed": 42,
        "num_threads": 2,
        "verbose": -1,
    }

    train_data = lgb.Dataset(X_arr, label=y_arr, feature_name=FEATURE_NAMES, free_raw_data=False)
    point_model = lgb.train({"objective": "regression", **base_params}, train_data, num_boost_round=n_est)
    low_model = lgb.train({"objective": "quantile", "alpha": 0.1, **base_params}, train_data, num_boost_round=n_est)
    high_model = lgb.train({"objective": "quantile", "alpha": 0.9, **base_params}, train_data, num_boost_round=n_est)

    # Recursive multi-step forecast using predicted trajectory for rolling lags
    sim_history = list(values)
    point_preds: List[float] = []
    low_preds: List[float] = []
    high_preds: List[float] = []

    for step_idx, f_dt in enumerate(future_dates):
        feat = np.asarray([_extract_features(sim_history, f_dt, n + step_idx)], dtype=np.float64)
        p_val = max(0.0, float(point_model.predict(feat)[0]))
        l_val = max(0.0, float(low_model.predict(feat)[0]))
        h_val = max(0.0, float(high_model.predict(feat)[0]))
        l_val = min(l_val, p_val)
        h_val = max(h_val, p_val)

        point_preds.append(round(p_val, 2))
        low_preds.append(round(l_val, 2))
        high_preds.append(round(h_val, 2))
        sim_history.append(p_val)

    importances = point_model.feature_importance(importance_type="split")
    ranked = sorted(
        [{"feature": name, "importance": int(imp)} for name, imp in zip(FEATURE_NAMES, importances)],
        key=lambda x: x["importance"],
        reverse=True,
    )[:5]

    return {
        "point": point_preds,
        "low": low_preds,
        "high": high_preds,
        "dates": future_date_strs,
        "modelUsed": "lightgbm",
        "trainingSamples": int(len(X_arr)),
        "topFeatures": ranked,
    }
