"""Cloned forecasting models from the main InveXa web application.

Each model is isolated in `prediction/` with its own distinct identity so it can be
benchmarked individually or side-by-side against the same dataset without touching
any production project files.

Model identities and source origins:
- `project_app_sarima`             <- public/app.js (`sarimaForecast`)
- `project_app_holt_winters`       <- public/app.js (`exponentialSmoothingForecast`)
- `project_app_linear_regression`  <- public/app.js (`linearRegressionForecast`)
- `project_intelligence_hybrid`    <- public/analysis.js (`forecast`)
- `project_backtest_sarima`        <- evaluate-ai-accuracy.js (`sarimaForecast`)
"""

from __future__ import annotations

import math
from datetime import timedelta
from typing import Any, Callable, Sequence

import numpy as np
import pandas as pd

from src.models.baselines import BaseForecaster


def _js_round_2(value: float) -> float:
    """Match JavaScript `Math.max(0, Math.round(v * 100) / 100)` rounding behavior."""
    if not math.isfinite(value):
        return 0.0
    scaled = math.floor(value * 100.0 + 0.5) / 100.0
    return max(0.0, scaled)


def _js_round_int(value: float) -> float:
    """Match JavaScript `Math.round(v)` non-negative behavior."""
    if not math.isfinite(value):
        return 0.0
    return float(max(0, math.floor(value + 0.5)))


# ---------------------------------------------------------------------------
# Standalone daily sequence functions (1-to-1 clones of JS implementations)
# ---------------------------------------------------------------------------


def predict_daily_app_sarima(data: Sequence[float], periods: int) -> list[float]:
    """Exact Python clone of `public/app.js` -> `sarimaForecast(data, periods)`."""
    vals = [float(v) for v in data]
    n = len(vals)
    if n < 8 or periods <= 0:
        return [0.0] * max(0, periods)

    seasonal_period = 7

    ma: list[float] = []
    for i in range(6, n):
        ma.append(sum(vals[i - 6 : i + 1]) / 7.0)

    seasonal: list[float] = []
    for i in range(seasonal_period, n):
        prev = vals[i - seasonal_period]
        seasonal.append(vals[i] / prev if prev > 0 else 1.0)

    valid_seasonal = [v for v in seasonal if math.isfinite(v) and v > 0]
    avg_seasonal = sum(valid_seasonal) / len(valid_seasonal) if valid_seasonal else 1.0

    trend = [ma[i] - ma[i - 1] for i in range(1, len(ma))]
    valid_trend = [v for v in trend if math.isfinite(v)]
    avg_trend = sum(valid_trend) / len(valid_trend) if valid_trend else 0.0

    non_zero = [v for v in vals if v > 0]
    last_value = non_zero[-1] if non_zero else (ma[-1] if ma else 0.0)

    forecast: list[float] = []
    for i in range(periods):
        seasonal_index = i % seasonal_period
        sf = (
            seasonal[seasonal_index]
            if (seasonal_index < len(seasonal) and math.isfinite(seasonal[seasonal_index]) and seasonal[seasonal_index] > 0)
            else avg_seasonal
        )
        last_value = last_value * sf + avg_trend
        forecast.append(_js_round_2(last_value))

    return forecast


def predict_daily_backtest_sarima(data: Sequence[float], periods: int) -> list[float]:
    """Exact Python clone of `evaluate-ai-accuracy.js` -> `sarimaForecast(data, periods)`."""
    vals = [float(v) for v in data]
    n = len(vals)
    if n < 8 or periods <= 0:
        return [0.0] * max(0, periods)

    seasonal_period = 7

    ma: list[float] = []
    for i in range(6, n):
        ma.append(sum(vals[i - 6 : i + 1]) / 7.0)

    seasonal: list[float] = []
    for i in range(seasonal_period, n):
        prev = vals[i - seasonal_period]
        seasonal.append(vals[i] / prev if prev > 0 else 1.0)

    valid_seasonal = [v for v in seasonal if math.isfinite(v) and v > 0]
    avg_seasonal = sum(valid_seasonal) / len(valid_seasonal) if valid_seasonal else 1.0

    trend = [ma[i] - ma[i - 1] for i in range(1, len(ma))]
    valid_trend = [v for v in trend if math.isfinite(v)]
    avg_trend = sum(valid_trend) / len(valid_trend) if valid_trend else 0.0

    non_zero = [v for v in vals if v > 0]
    base_value = non_zero[-1] if non_zero else (ma[-1] if ma else 0.0)

    forecast: list[float] = []
    for i in range(periods):
        seasonal_index = i % seasonal_period
        sf = (
            seasonal[seasonal_index]
            if (seasonal_index < len(seasonal) and math.isfinite(seasonal[seasonal_index]) and seasonal[seasonal_index] > 0)
            else avg_seasonal
        )
        predicted_value = (base_value + (avg_trend * (i + 1))) * sf
        forecast.append(_js_round_2(predicted_value))

    return forecast


def predict_daily_app_holt_winters(data: Sequence[float], periods: int) -> list[float]:
    """Exact Python clone of `public/app.js` -> `exponentialSmoothingForecast(data, periods)`."""
    vals = [float(v) for v in data]
    n = len(vals)
    if n < 8 or periods <= 0:
        return [0.0] * max(0, periods)

    season_length = 7
    alpha = 0.3
    beta = 0.1
    gamma = 0.2

    first_week = vals[:season_length]
    second_week = vals[season_length : season_length * 2]
    level = sum(first_week) / season_length
    trend = 0.0
    if len(second_week) == season_length:
        second_avg = sum(second_week) / season_length
        trend = (second_avg - level) / season_length

    seasonals = [(first_week[i] / level if level > 0 else 1.0) for i in range(season_length)]

    for t in range(n):
        si = t % season_length
        val = vals[t]
        prev_level = level
        s = seasonals[si] if seasonals[si] else 1.0

        level = alpha * (val / s if s > 0 else val) + (1.0 - alpha) * (prev_level + trend)
        trend = beta * (level - prev_level) + (1.0 - beta) * trend
        seasonals[si] = gamma * (val / level if level > 0 else 1.0) + (1.0 - gamma) * s

    forecast: list[float] = []
    for i in range(1, periods + 1):
        si = (n + i - 1) % season_length
        s = seasonals[si] if seasonals[si] else 1.0
        predicted = (level + trend * i) * s
        forecast.append(_js_round_2(predicted))

    return forecast


def predict_daily_app_linear_regression(
    data: Sequence[float],
    periods: int,
    clamp_non_negative: bool = True,
) -> list[float]:
    """Exact Python clone of `public/app.js` -> `linearRegressionForecast(data, periods)`."""
    vals = [float(v) for v in data]
    n = len(vals)
    if n == 0 or periods <= 0:
        return [0.0] * max(0, periods)

    sum_x = n * (n - 1) / 2.0
    sum_y = sum(vals)
    sum_xy = sum(i * y for i, y in enumerate(vals))
    sum_xx = sum(i * i for i in range(n))

    denom = n * sum_xx - sum_x * sum_x
    slope = 0.0 if denom == 0.0 else (n * sum_xy - sum_x * sum_y) / denom
    intercept = (sum_y - slope * sum_x) / n

    forecast: list[float] = []
    for i in range(periods):
        pred = intercept + slope * (n + i)
        if clamp_non_negative:
            pred = max(0.0, pred)
        forecast.append(float(pred))

    return forecast


def predict_daily_intelligence_hybrid(
    dates: Sequence[pd.Timestamp],
    units: Sequence[float],
    periods: int,
    start_date: pd.Timestamp | None = None,
) -> list[float]:
    """Exact Python clone of `public/analysis.js` -> `forecast(productHistory, product, forecastDays)`."""
    if periods <= 0:
        return []
    n = len(units)
    if n < 7:
        return [0.0] * periods

    vals = [float(v) for v in units]
    # 7-day trailing moving average (dropping leading nulls)
    ma7 = [sum(vals[i - 6 : i + 1]) / 7.0 for i in range(6, n)]
    if not ma7:
        return [0.0] * periods

    k = len(ma7)
    x_mean = (k - 1) / 2.0
    y_mean = sum(ma7) / k
    num = sum((x - x_mean) * (y - y_mean) for x, y in enumerate(ma7))
    den = sum((x - x_mean) ** 2 for x in range(k))
    slope = 0.0 if den == 0.0 else num / den
    intercept = y_mean - slope * x_mean

    # 12-month seasonal index across history
    month_totals = [0.0] * 12
    month_counts = [0] * 12
    for dt_raw, u in zip(dates, vals):
        m = pd.Timestamp(dt_raw).month - 1
        month_totals[m] += u
        month_counts[m] += 1
    month_avgs = [(month_totals[m] / month_counts[m] if month_counts[m] > 0 else 0.0) for m in range(12)]
    non_zero = [v for v in month_avgs if v > 0]
    overall_avg = (sum(non_zero) / len(non_zero)) if non_zero else 1.0
    seasonal_idx = [(v / overall_avg if overall_avg > 0 else 1.0) for v in month_avgs]

    anchor_date = pd.Timestamp(start_date).normalize() if start_date is not None else (
        pd.Timestamp(dates[-1]).normalize() + timedelta(days=1)
    )

    forecast: list[float] = []
    for i in range(1, periods + 1):
        # In analysis.js `today + i` starts at tomorrow (here cutoff date t is first forecast day, i=1 -> offset 0)
        future_dt = anchor_date + timedelta(days=i - 1)
        month = future_dt.month - 1
        base_val = intercept + slope * (k + i)
        seasonal = seasonal_idx[month] if seasonal_idx[month] else 1.0
        weekend_boost = 1.15 if future_dt.weekday() in (5, 6) else 1.0
        predicted = max(0.0, base_val * seasonal * weekend_boost)
        forecast.append(_js_round_int(predicted))

    return forecast


# ---------------------------------------------------------------------------
# Leakage-free BaseForecaster wrappers (per-product history strictly `< date t`)
# ---------------------------------------------------------------------------


class _ClonedProjectSeriesForecaster(BaseForecaster):
    """Shared leakage-free evaluator harness for per-product daily series models."""

    name: str = "project_base"
    source_reference: str = ""
    description: str = ""

    def __init__(self, full_history_df: pd.DataFrame) -> None:
        df = full_history_df[["product_id", "date", "units_sold"]].copy()
        df["product_id"] = df["product_id"].astype(str)
        df["date"] = pd.to_datetime(df["date"]).dt.normalize()
        df = df.sort_values(["product_id", "date"]).reset_index(drop=True)

        self._series_by_pid: dict[str, tuple[np.ndarray, np.ndarray]] = {}
        for pid, grp in df.groupby("product_id", sort=False):
            self._series_by_pid[str(pid)] = (
                grp["date"].to_numpy(dtype="datetime64[D]"),
                grp["units_sold"].to_numpy(dtype=float),
            )

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        raise NotImplementedError

    def predict(self, df: pd.DataFrame, horizon: int) -> np.ndarray:
        preds = np.zeros(len(df), dtype=float)
        cache: dict[tuple[str, pd.Timestamp], float] = {}

        pids = df["product_id"].astype(str).to_numpy()
        dates = pd.to_datetime(df["date"]).dt.normalize().to_numpy()

        for idx, (pid, dt_raw) in enumerate(zip(pids, dates)):
            series = self._series_by_pid.get(pid)
            if series is None:
                continue
            dt = pd.Timestamp(dt_raw).normalize()
            key = (pid, dt)
            if key in cache:
                preds[idx] = cache[key]
                continue

            all_dates, all_units = series
            cutoff64 = np.datetime64(dt.date())
            end_pos = int(np.searchsorted(all_dates, cutoff64, side="left"))
            if end_pos <= 0:
                cache[key] = 0.0
                continue

            hist_dates = all_dates[:end_pos]
            hist_units = all_units[:end_pos]
            val = float(max(0.0, self._predict_single_cutoff(hist_dates, hist_units, dt, horizon)))
            cache[key] = val
            preds[idx] = val

        return preds


class ProjectAppSarimaForecaster(_ClonedProjectSeriesForecaster):
    name = "project_app_sarima"
    source_reference = "public/app.js :: sarimaForecast"
    description = "7-day MA + weekly seasonal ratio + compounding average trend"

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        return sum(predict_daily_app_sarima(hist_units.tolist(), horizon))


class ProjectAppHoltWintersForecaster(_ClonedProjectSeriesForecaster):
    name = "project_app_holt_winters"
    source_reference = "public/app.js :: exponentialSmoothingForecast"
    description = "Multiplicative Holt-Winters triple smoothing (alpha=0.3, beta=0.1, gamma=0.2, s=7)"

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        return sum(predict_daily_app_holt_winters(hist_units.tolist(), horizon))


class ProjectAppLinearRegressionForecaster(_ClonedProjectSeriesForecaster):
    name = "project_app_linear_regression"
    source_reference = "public/app.js :: linearRegressionForecast"
    description = "OLS Linear Regression on daily time index (clamped >= 0)"

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        return sum(predict_daily_app_linear_regression(hist_units.tolist(), horizon, clamp_non_negative=True))


class ProjectIntelligenceForecaster(_ClonedProjectSeriesForecaster):
    name = "project_intelligence_hybrid"
    source_reference = "public/analysis.js :: forecast"
    description = "7-day MA + OLS Linear Regression + Monthly Seasonal Index + 1.15x Weekend Boost"

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        date_list = [pd.Timestamp(d) for d in hist_dates]
        return sum(
            predict_daily_intelligence_hybrid(
                date_list,
                hist_units.tolist(),
                horizon,
                start_date=cutoff_date,
            )
        )


class ProjectBacktestSarimaForecaster(_ClonedProjectSeriesForecaster):
    name = "project_backtest_sarima"
    source_reference = "evaluate-ai-accuracy.js :: sarimaForecast"
    description = "7-day MA + weekly seasonal ratio + fixed-base additive trend"

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        return sum(predict_daily_backtest_sarima(hist_units.tolist(), horizon))


PROJECT_MODEL_CLASSES: dict[str, type[_ClonedProjectSeriesForecaster]] = {
    ProjectAppSarimaForecaster.name: ProjectAppSarimaForecaster,
    ProjectAppHoltWintersForecaster.name: ProjectAppHoltWintersForecaster,
    ProjectAppLinearRegressionForecaster.name: ProjectAppLinearRegressionForecaster,
    ProjectIntelligenceForecaster.name: ProjectIntelligenceForecaster,
    ProjectBacktestSarimaForecaster.name: ProjectBacktestSarimaForecaster,
}


def list_project_models() -> list[dict[str, str]]:
    """Return metadata for every cloned project model with its distinct identity."""
    return [
        {
            "id": cls.name,
            "source": cls.source_reference,
            "description": cls.description,
        }
        for cls in PROJECT_MODEL_CLASSES.values()
    ]


def create_project_model(model_id: str, full_history_df: pd.DataFrame) -> _ClonedProjectSeriesForecaster:
    """Instantiate one cloned project model by its distinct identifier."""
    if model_id not in PROJECT_MODEL_CLASSES:
        available = ", ".join(PROJECT_MODEL_CLASSES.keys())
        raise ValueError(f"Unknown project model '{model_id}'. Available: {available}")
    return PROJECT_MODEL_CLASSES[model_id](full_history_df)
