"""Time-based splitting and Section 8 evaluation metrics."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd


@dataclass(frozen=True)
class TimeWindowSplit:
    name: str
    train_end: pd.Timestamp     # training targets must finish <= train_end
    eval_start: pd.Timestamp    # prediction date t >= eval_start
    eval_end: pd.Timestamp      # prediction date t <= eval_end


def make_time_splits(
    dates: pd.Series,
    test_window_days: int = 42,
    cv_folds: int = 3,
    cv_val_days: int = 28,
) -> tuple[list[TimeWindowSplit], TimeWindowSplit]:
    """Build expanding-window CV folds and a final held-out test window.

    Never splits randomly. All folds strictly precede the held-out test window.
    """
    max_date = pd.Timestamp(dates.max()).normalize()
    min_date = pd.Timestamp(dates.min()).normalize()

    test_end = max_date
    test_start = test_end - pd.Timedelta(days=test_window_days - 1)
    test_train_end = test_start - pd.Timedelta(days=1)

    test_split = TimeWindowSplit(
        name="test",
        train_end=test_train_end,
        eval_start=test_start,
        eval_end=test_end,
    )

    cv_splits: list[TimeWindowSplit] = []
    for fold_idx in range(cv_folds, 0, -1):
        val_end = test_start - pd.Timedelta(days=1 + (fold_idx - 1) * cv_val_days)
        val_start = val_end - pd.Timedelta(days=cv_val_days - 1)
        train_end = val_start - pd.Timedelta(days=1)
        if train_end - min_date >= pd.Timedelta(days=60):
            cv_splits.append(
                TimeWindowSplit(
                    name=f"cv_fold_{cv_folds - fold_idx + 1}",
                    train_end=train_end,
                    eval_start=val_start,
                    eval_end=val_end,
                )
            )

    return cv_splits, test_split


def filter_train_rows(
    df: pd.DataFrame,
    train_end: pd.Timestamp,
    horizon: int,
) -> pd.DataFrame:
    """Select valid training rows whose h-day target window `[t, t+h-1]` ends on or before `train_end`."""
    valid_col = f"target_valid_h{horizon}"
    last_target_date = df["date"] + pd.Timedelta(days=horizon - 1)
    mask = (last_target_date <= train_end) & df[valid_col].astype(bool)
    if "is_discontinued" in df.columns:
        mask = mask & (df["is_discontinued"] == 0)
    return df.loc[mask].copy()


def filter_eval_rows(
    df: pd.DataFrame,
    eval_start: pd.Timestamp,
    eval_end: pd.Timestamp,
    horizon: int,
    max_target_date: pd.Timestamp | None = None,
) -> pd.DataFrame:
    """Select valid evaluation rows where prediction date `t` is in `[eval_start, eval_end]`
    and the full h-day horizon `[t, t+h-1]` stays within `max_target_date` (default `eval_end`).
    """
    valid_col = f"target_valid_h{horizon}"
    bound_end = max_target_date if max_target_date is not None else eval_end
    last_target_date = df["date"] + pd.Timedelta(days=horizon - 1)
    mask = (
        (df["date"] >= eval_start)
        & (df["date"] <= eval_end)
        & (last_target_date <= bound_end)
        & df[valid_col].astype(bool)
    )
    if "is_discontinued" in df.columns:
        mask = mask & (df["is_discontinued"] == 0)
    return df.loc[mask].copy()


def _trend_label(value: float, baseline_last_30d: float, rising_pct: float = 15.0, declining_pct: float = -15.0) -> str:
    if baseline_last_30d <= 0:
        return "Stable"
    growth_pct = (value / baseline_last_30d - 1.0) * 100.0
    if growth_pct >= rising_pct:
        return "Rising"
    if growth_pct <= declining_pct:
        return "Declining"
    return "Stable"


def compute_metrics(
    eval_df: pd.DataFrame,
    pred_col: str = "forecast",
    actual_col: str = "actual",
    low_col: str | None = "forecast_low",
    high_col: str | None = "forecast_high",
    horizon: int = 30,
) -> dict[str, Any]:
    """Compute Section 8.2 metrics overall, per category, and per volume bucket."""
    if eval_df.empty:
        return {
            "n_rows": 0,
            "wape": None,
            "mae": None,
            "rmse": None,
            "bias": None,
            "interval_coverage": None,
            "trend_accuracy": None,
        }

    actual = eval_df[actual_col].to_numpy(dtype=float)
    pred = np.clip(eval_df[pred_col].to_numpy(dtype=float), 0.0, None)
    abs_err = np.abs(actual - pred)
    sum_actual = float(actual.sum())
    eps = 1e-9

    wape = float(abs_err.sum() / max(sum_actual, eps))
    mae = float(abs_err.mean())
    rmse = float(np.sqrt(np.mean((actual - pred) ** 2)))
    bias = float((pred - actual).sum() / max(sum_actual, eps))

    coverage = None
    if low_col and high_col and low_col in eval_df.columns and high_col in eval_df.columns:
        low = eval_df[low_col].to_numpy(dtype=float)
        high = eval_df[high_col].to_numpy(dtype=float)
        valid_iv = ~(np.isnan(low) | np.isnan(high))
        if valid_iv.any():
            coverage = float(((actual[valid_iv] >= low[valid_iv]) & (actual[valid_iv] <= high[valid_iv])).mean())

    trend_acc = None
    if "roll_mean_28" in eval_df.columns:
        # Compare predicted vs actual direction relative to recent pre-prediction level
        scale = float(horizon)
        matches = []
        for act, prd, r28 in zip(actual, pred, eval_df["roll_mean_28"].to_numpy(dtype=float)):
            base = r28 * scale
            if base >= 10.0:
                matches.append(_trend_label(act, base) == _trend_label(prd, base))
        if matches:
            trend_acc = float(np.mean(matches))

    return {
        "n_rows": int(len(eval_df)),
        "wape": round(wape, 4),
        "mae": round(mae, 4),
        "rmse": round(rmse, 4),
        "bias": round(bias, 4),
        "interval_coverage": round(coverage, 4) if coverage is not None else None,
        "trend_accuracy": round(trend_acc, 4) if trend_acc is not None else None,
    }


def evaluate_predictions_breakdown(
    eval_df: pd.DataFrame,
    pred_col: str = "forecast",
    actual_col: str = "actual",
    low_col: str | None = "forecast_low",
    high_col: str | None = "forecast_high",
    horizon: int = 30,
) -> dict[str, Any]:
    """Compute overall, per-category, and per-volume-bucket metrics."""
    overall = compute_metrics(
        eval_df, pred_col=pred_col, actual_col=actual_col, low_col=low_col, high_col=high_col, horizon=horizon
    )

    per_category: dict[str, dict[str, Any]] = {}
    if "category_id" in eval_df.columns:
        for cat, grp in eval_df.groupby("category_id", observed=True):
            per_category[str(cat)] = compute_metrics(
                grp, pred_col=pred_col, actual_col=actual_col, low_col=low_col, high_col=high_col, horizon=horizon
            )

    per_volume_bucket: dict[str, dict[str, Any]] = {}
    if not eval_df.empty and "product_id" in eval_df.columns:
        vol_col = "roll_mean_28" if "roll_mean_28" in eval_df.columns else actual_col
        prod_vol = eval_df.groupby("product_id", observed=True)[vol_col].mean()
        if prod_vol.nunique() >= 3:
            buckets = pd.qcut(prod_vol, q=3, labels=["low", "medium", "high"], duplicates="drop")
            bucket_map = buckets.to_dict()
            temp = eval_df.copy()
            temp["_vol_bucket"] = temp["product_id"].map(bucket_map)
            for bkt, grp in temp.groupby("_vol_bucket", observed=True):
                per_volume_bucket[str(bkt)] = compute_metrics(
                    grp, pred_col=pred_col, actual_col=actual_col, low_col=low_col, high_col=high_col, horizon=horizon
                )

    return {
        "overall": overall,
        "per_category": per_category,
        "per_volume_bucket": per_volume_bucket,
    }
