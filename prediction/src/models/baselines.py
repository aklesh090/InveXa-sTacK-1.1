"""Baseline forecasters (Section 7.4) and Tier A/B/fallback rules (Sections 7.1 & 7.3)."""

from __future__ import annotations

import warnings
from abc import ABC, abstractmethod

import numpy as np
import pandas as pd
from statsmodels.tsa.holtwinters import ExponentialSmoothing, SimpleExpSmoothing


class BaseForecaster(ABC):
    name: str = "base"

    @abstractmethod
    def predict(self, df: pd.DataFrame, horizon: int) -> np.ndarray:
        """Predict `horizon`-day total demand for each row in `df` using past-only features."""


class NaiveLastHBaseline(BaseForecaster):
    """Next `h` days = last `h` days (generalizes 'next 7 days = last 7 days')."""

    name = "naive"

    def predict(self, df: pd.DataFrame, horizon: int) -> np.ndarray:
        if horizon == 7 and "roll_mean_7" in df.columns:
            return np.clip(df["roll_mean_7"].fillna(0.0).to_numpy(dtype=float) * 7.0, 0.0, None)
        if horizon == 14 and "roll_mean_14" in df.columns:
            return np.clip(df["roll_mean_14"].fillna(0.0).to_numpy(dtype=float) * 14.0, 0.0, None)
        if horizon == 30 and "roll_mean_28" in df.columns:
            return np.clip(df["roll_mean_28"].fillna(0.0).to_numpy(dtype=float) * 30.0, 0.0, None)
        col = "roll_mean_7" if "roll_mean_7" in df.columns else "lag_1"
        return np.clip(df[col].fillna(0.0).to_numpy(dtype=float) * horizon, 0.0, None)


class MovingAverage28Baseline(BaseForecaster):
    """28-day moving average multiplied by horizon."""

    name = "moving_avg_28"

    def predict(self, df: pd.DataFrame, horizon: int) -> np.ndarray:
        return np.clip(df["roll_mean_28"].fillna(0.0).to_numpy(dtype=float) * float(horizon), 0.0, None)


class SeasonalNaiveBaseline(BaseForecaster):
    """Same h-day period 52 weeks (364 days) ago, falling back to 28-day MA if <364d history."""

    name = "seasonal_naive"

    def __init__(self, full_history_df: pd.DataFrame) -> None:
        self.full_history_df = full_history_df[["product_id", "date", "units_sold"]].copy()
        self.full_history_df["date"] = pd.to_datetime(self.full_history_df["date"]).dt.normalize()
        # Precompute rolling h-day forward sum keyed by (product_id, date)
        self._lookup: dict[int, pd.Series] = {}

    def _get_h_sum_series(self, horizon: int) -> pd.Series:
        if horizon not in self._lookup:
            df = self.full_history_df.sort_values(["product_id", "date"]).copy()
            df["_h_sum"] = df.groupby("product_id", observed=True)["units_sold"].transform(
                lambda s: s.iloc[::-1].rolling(horizon, min_periods=horizon).sum().iloc[::-1]
            )
            self._lookup[horizon] = df.set_index(["product_id", "date"])["_h_sum"]
        return self._lookup[horizon]

    def predict(self, df: pd.DataFrame, horizon: int) -> np.ndarray:
        lookup = self._get_h_sum_series(horizon)
        query_idx = pd.MultiIndex.from_arrays(
            [df["product_id"].astype(str), pd.to_datetime(df["date"]) - pd.Timedelta(days=364)]
        )
        # Ensure lookup index product_id is str for alignment
        if lookup.index.levels[0].dtype.name == "category":
            lookup = lookup.copy()
            lookup.index = pd.MultiIndex.from_arrays(
                [lookup.index.get_level_values(0).astype(str), lookup.index.get_level_values(1)]
            )
        seasonal_vals = lookup.reindex(query_idx).to_numpy(dtype=float)
        fallback = MovingAverage28Baseline().predict(df, horizon)
        return np.where(np.isnan(seasonal_vals), fallback, np.clip(seasonal_vals, 0.0, None))


class ExponentialSmoothingBaseline(BaseForecaster):
    """Per-product statsmodels Holt-Winters / Simple Exponential Smoothing baseline."""

    name = "exp_smoothing"

    def __init__(self, full_history_df: pd.DataFrame, max_products: int | None = None) -> None:
        self.history = full_history_df[["product_id", "date", "units_sold"]].copy()
        self.history["product_id"] = self.history["product_id"].astype(str)
        self.history["date"] = pd.to_datetime(self.history["date"]).dt.normalize()
        self.max_products = max_products

    def predict(self, df: pd.DataFrame, horizon: int) -> np.ndarray:
        preds = MovingAverage28Baseline().predict(df, horizon)
        eval_pids = df["product_id"].astype(str).unique().tolist()
        if self.max_products is not None:
            eval_pids = eval_pids[: self.max_products]

        hist_by_pid = {
            str(pid): grp.sort_values("date")
            for pid, grp in self.history[self.history["product_id"].isin(eval_pids)].groupby("product_id")
        }

        cache: dict[tuple[str, pd.Timestamp], float] = {}
        df_pids = df["product_id"].astype(str).to_numpy()
        df_dates = pd.to_datetime(df["date"]).to_numpy()

        # Fit once per (product_id, cutoff_date)
        for idx, (pid, dt_raw) in enumerate(zip(df_pids, df_dates)):
            if pid not in hist_by_pid:
                continue
            dt = pd.Timestamp(dt_raw).normalize()
            key = (pid, dt)
            if key in cache:
                preds[idx] = cache[key]
                continue

            sub = hist_by_pid[pid]
            train_series = sub.loc[sub["date"] < dt, "units_sold"].to_numpy(dtype=float)
            if len(train_series) < 14 or np.std(train_series) < 1e-6:
                continue

            try:
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore")
                    if len(train_series) >= 28:
                        fit = ExponentialSmoothing(
                            train_series,
                            trend="add",
                            seasonal="add",
                            seasonal_periods=7,
                            initialization_method="estimated",
                        ).fit(optimized=True)
                    else:
                        fit = SimpleExpSmoothing(train_series, initialization_method="estimated").fit(
                            optimized=True
                        )
                    fc = float(np.clip(fit.forecast(horizon).sum(), 0.0, None))
                    cache[key] = fc
                    preds[idx] = fc
            except Exception:
                continue

        return preds


def apply_cold_start_and_low_volume_fallbacks(
    df: pd.DataFrame,
    raw_forecasts: np.ndarray,
    horizon: int,
    min_history_days: int = 28,
    very_low_volume_14d_threshold: float = 1.0,
) -> tuple[np.ndarray, list[str], list[str]]:
    """Apply Section 7.3 fallbacks for new products and very-low-volume SKUs.

    Returns `(adjusted_forecasts, confidence_labels, tier_used_labels)`.
    """
    adjusted = np.clip(raw_forecasts.astype(float), 0.0, None).copy()
    confidence: list[str] = ["high"] * len(df)
    tier_used: list[str] = ["ml_or_baseline"] * len(df)

    ages = df["product_age_days"].to_numpy(dtype=float) if "product_age_days" in df.columns else np.full(len(df), 999.0)
    roll7 = df["roll_mean_7"].fillna(0.0).to_numpy(dtype=float)
    roll14 = df["roll_mean_14"].fillna(0.0).to_numpy(dtype=float)
    roll28 = df["roll_mean_28"].fillna(0.0).to_numpy(dtype=float)
    cat_mean = df["category_roll_mean_7"].fillna(0.0).to_numpy(dtype=float) if "category_roll_mean_7" in df.columns else roll7

    for i in range(len(df)):
        if ages[i] < min_history_days:
            # Blend own sales (weight grows with age) and category average
            w_own = min(1.0, max(0.0, ages[i] / float(min_history_days)))
            daily_rate = w_own * roll7[i] + (1.0 - w_own) * cat_mean[i]
            adjusted[i] = max(0.0, daily_rate * horizon)
            confidence[i] = "low"
            tier_used[i] = "new_product_category_fallback"
        elif (roll14[i] * 14.0) < very_low_volume_14d_threshold:
            # Intermittent / very low volume reorder rate (Croston-like smoothed rate)
            adjusted[i] = max(0.0, roll28[i] * horizon)
            confidence[i] = "low"
            tier_used[i] = "very_low_volume_rule"
        elif ages[i] < 90:
            confidence[i] = "medium"

    return adjusted, confidence, tier_used
