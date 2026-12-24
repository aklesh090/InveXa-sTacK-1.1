"""Strict no-leakage feature engineering (Section 6)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import yaml


def load_holiday_calendar(calendar_path: str | Path = "config/holidays_in.yaml") -> pd.DataFrame:
    """Load configurable holiday/festival dates."""
    path = Path(calendar_path)
    if not path.exists():
        return pd.DataFrame(columns=["date", "name", "is_festival_season"])
    with path.open("r", encoding="utf-8") as fh:
        raw: dict[str, Any] = yaml.safe_load(fh) or {}
    holidays = raw.get("holidays", [])
    if not holidays:
        return pd.DataFrame(columns=["date", "name", "is_festival_season"])
    hdf = pd.DataFrame(holidays)
    hdf["date"] = pd.to_datetime(hdf["date"]).dt.normalize()
    hdf["is_festival_season"] = hdf.get("is_festival_season", False).astype(int)
    return hdf.sort_values("date").reset_index(drop=True)


def _rolling_slope_28(series: pd.Series) -> pd.Series:
    """Fast vectorized OLS slope over a 28-day window (expects already-shifted series)."""
    w = 28
    x = np.arange(w, dtype=float)
    x_centered = x - x.mean()
    denom = float((x_centered ** 2).sum())

    def _slope(arr: np.ndarray) -> float:
        if np.isnan(arr).any():
            return 0.0
        return float(np.dot(x_centered, arr - arr.mean()) / denom)

    return series.rolling(window=w, min_periods=w).apply(_slope, raw=True).fillna(0.0)


def _days_since_last_promo(promo_shifted: pd.Series) -> pd.Series:
    """Compute days elapsed since last promo using strictly past (shifted) promo flags."""
    last_promo_idx = np.nan
    out = np.empty(len(promo_shifted), dtype=float)
    vals = promo_shifted.to_numpy()
    for i, val in enumerate(vals):
        if val == 1:
            last_promo_idx = i
            out[i] = 0.0
        elif np.isnan(last_promo_idx):
            out[i] = 999.0
        else:
            out[i] = float(i - last_promo_idx)
    return pd.Series(out, index=promo_shifted.index)


def build_features(
    clean_df: pd.DataFrame,
    products_df: pd.DataFrame | None = None,
    holiday_calendar_path: str | Path = "config/holidays_in.yaml",
) -> pd.DataFrame:
    """Construct Section 6 features for each `(product_id, date)` using data strictly `<= t-1`.

    Any row at date `t` only reads sales, price, promo, and stock values from `t-1` and earlier,
    plus static product metadata and calendar features derived purely from date `t`.
    """
    if clean_df.empty:
        return clean_df.copy()

    df = clean_df.sort_values(["product_id", "date"]).reset_index(drop=True).copy()
    df["date"] = pd.to_datetime(df["date"]).dt.normalize()

    demand_col = "units_sold_imputed" if "units_sold_imputed" in df.columns else "units_sold"
    df["_demand"] = df[demand_col].astype(float)

    g = df.groupby("product_id", sort=False)

    # Shifted demand base (t-1)
    d_lag1 = g["_demand"].shift(1)

    # 1. Lags
    for lag in (1, 7, 14, 21, 28):
        df[f"lag_{lag}"] = g["_demand"].shift(lag)

    # 2. Rolling stats (all shifted by 1 so day t uses <= t-1)
    for win in (7, 14, 28, 56):
        df[f"roll_mean_{win}"] = d_lag1.groupby(df["product_id"]).transform(
            lambda s, w=win: s.rolling(w, min_periods=1).mean()
        )
        df[f"roll_std_{win}"] = d_lag1.groupby(df["product_id"]).transform(
            lambda s, w=win: s.rolling(w, min_periods=2).std()
        ).fillna(0.0)
        df[f"roll_max_{win}"] = d_lag1.groupby(df["product_id"]).transform(
            lambda s, w=win: s.rolling(w, min_periods=1).max()
        )

    # 3. Momentum / trend
    eps = 1e-6
    df["momentum_7_28"] = df["roll_mean_7"] / (df["roll_mean_28"] + eps)
    df["momentum_14_56"] = df["roll_mean_14"] / (df["roll_mean_56"] + eps)
    df["slope_28"] = d_lag1.groupby(df["product_id"]).transform(_rolling_slope_28)

    # 4. Calendar & Indian holiday/festival features (purely function of date t)
    df["day_of_week"] = df["date"].dt.day_of_week
    df["day_of_month"] = df["date"].dt.day
    df["week_of_year"] = df["date"].dt.isocalendar().week.astype(int)
    df["month"] = df["date"].dt.month
    df["is_weekend"] = (df["day_of_week"] >= 5).astype(int)
    df["is_month_start"] = df["date"].dt.is_month_start.astype(int)
    df["is_month_end"] = df["date"].dt.is_month_end.astype(int)

    hdf = load_holiday_calendar(holiday_calendar_path)
    if not hdf.empty:
        h_dates = np.sort(hdf["date"].to_numpy(dtype="datetime64[D]"))
        f_dates = np.sort(
            hdf.loc[hdf["is_festival_season"] == 1, "date"].to_numpy(dtype="datetime64[D]")
        )
        cur_dates = df["date"].to_numpy(dtype="datetime64[D]")

        # Days to next holiday
        idx = np.searchsorted(h_dates, cur_dates, side="left")
        days_to_next = np.full(len(cur_dates), 365, dtype=int)
        valid = idx < len(h_dates)
        days_to_next[valid] = (h_dates[idx[valid]] - cur_dates[valid]).astype("timedelta64[D]").astype(int)
        df["days_to_next_holiday"] = days_to_next
        df["is_holiday"] = (days_to_next == 0).astype(int)

        # Festival season: within 14 days before or 2 days after a major festival
        if len(f_dates) > 0:
            f_idx = np.searchsorted(f_dates, cur_dates, side="left")
            in_fest = np.zeros(len(cur_dates), dtype=int)
            next_valid = f_idx < len(f_dates)
            d_next_f = np.full(len(cur_dates), 999, dtype=int)
            d_next_f[next_valid] = (
                f_dates[f_idx[next_valid]] - cur_dates[next_valid]
            ).astype("timedelta64[D]").astype(int)
            prev_idx = np.clip(f_idx - 1, 0, len(f_dates) - 1)
            d_prev_f = (cur_dates - f_dates[prev_idx]).astype("timedelta64[D]").astype(int)
            in_fest[(d_next_f >= 0) & (d_next_f <= 14)] = 1
            in_fest[(d_prev_f >= 0) & (d_prev_f <= 2)] = 1
            df["festival_season"] = in_fest
        else:
            df["festival_season"] = 0
    else:
        df["days_to_next_holiday"] = 365
        df["is_holiday"] = 0
        df["festival_season"] = 0

    # 5. Price & promo features (strictly shifted by 1 -> no leakage from date >= t)
    df["price_lag1"] = g["price"].shift(1)
    price_roll7 = df["price_lag1"].groupby(df["product_id"]).transform(
        lambda s: s.rolling(7, min_periods=1).mean()
    )
    df["price_vs_7d_avg"] = (df["price_lag1"] - price_roll7) / (price_roll7 + eps)
    df["discount_pct_lag1"] = g["discount_pct"].shift(1).fillna(0.0)
    df["promo_flag_lag1"] = g["promo_flag"].shift(1).fillna(0.0)
    df["days_since_last_promo"] = (
        df["promo_flag_lag1"].groupby(df["product_id"]).transform(_days_since_last_promo)
    )

    # 6. Inventory features (strictly shifted by 1)
    df["stock_on_hand_lag1"] = g["stock_on_hand"].shift(1)
    df["days_of_stock_cover"] = df["stock_on_hand_lag1"] / (df["roll_mean_28"] + 0.1)
    stockout_flag = df["is_stockout"] if "is_stockout" in df.columns else pd.Series(0, index=df.index)
    so_lag1 = stockout_flag.groupby(df["product_id"]).shift(1).fillna(0.0)
    df["recent_stockout_count_28"] = so_lag1.groupby(df["product_id"]).transform(
        lambda s: s.rolling(28, min_periods=1).sum()
    )

    # 7. Product features
    if products_df is not None and not products_df.empty:
        prod_meta = products_df.drop_duplicates("product_id").set_index("product_id")
        if "category_id" in prod_meta.columns:
            df["category_id"] = df["product_id"].map(prod_meta["category_id"]).fillna(df["category_id"])
        if "created_at" in prod_meta.columns:
            created_map = pd.to_datetime(prod_meta["created_at"]).dt.normalize().to_dict()
            created_dates = df["product_id"].map(created_map).fillna(df["date"])
            df["product_age_days"] = (df["date"] - created_dates).dt.days.clip(lower=0)
        else:
            first_dates = g["date"].transform("min")
            df["product_age_days"] = (df["date"] - first_dates).dt.days.clip(lower=0)
        if "margin" in prod_meta.columns:
            df["margin"] = df["product_id"].map(prod_meta["margin"]).fillna(0.0)
        else:
            df["margin"] = 0.0
    else:
        first_dates = g["date"].transform("min")
        df["product_age_days"] = (df["date"] - first_dates).dt.days.clip(lower=0)
        df["margin"] = 0.0

    # Expanding historical mean price band (strictly <= t-1)
    df["avg_price_band"] = df["price_lag1"].groupby(df["product_id"]).transform(
        lambda s: s.expanding(min_periods=1).mean()
    )

    # 8. Cross-product features (strictly <= t-1 via already-shifted roll_mean_7 / roll_mean_28)
    cat_date_mean7 = df.groupby(["category_id", "date"])["roll_mean_7"].transform("mean")
    cat_date_sum28 = df.groupby(["category_id", "date"])["roll_mean_28"].transform("sum")
    df["category_roll_mean_7"] = cat_date_mean7
    df["product_category_share_28"] = df["roll_mean_28"] / (cat_date_sum28 + eps)

    # Categorical typing for LightGBM
    df["product_id"] = df["product_id"].astype("category")
    df["category_id"] = df["category_id"].astype("category")

    df = df.drop(columns=["_demand"])
    return df


FEATURE_COLUMNS: list[str] = [
    "product_id",
    "category_id",
    "lag_1",
    "lag_7",
    "lag_14",
    "lag_21",
    "lag_28",
    "roll_mean_7",
    "roll_std_7",
    "roll_max_7",
    "roll_mean_14",
    "roll_std_14",
    "roll_max_14",
    "roll_mean_28",
    "roll_std_28",
    "roll_max_28",
    "roll_mean_56",
    "roll_std_56",
    "roll_max_56",
    "momentum_7_28",
    "momentum_14_56",
    "slope_28",
    "day_of_week",
    "day_of_month",
    "week_of_year",
    "month",
    "is_weekend",
    "is_month_start",
    "is_month_end",
    "days_to_next_holiday",
    "is_holiday",
    "festival_season",
    "price_lag1",
    "price_vs_7d_avg",
    "discount_pct_lag1",
    "promo_flag_lag1",
    "days_since_last_promo",
    "stock_on_hand_lag1",
    "days_of_stock_cover",
    "recent_stockout_count_28",
    "product_age_days",
    "avg_price_band",
    "margin",
    "category_roll_mean_7",
    "product_category_share_28",
]


def build_horizon_targets(
    df: pd.DataFrame,
    horizons: list[int] | None = None,
) -> pd.DataFrame:
    """Compute future h-day sum targets `target_h{h}` starting at day t (`t .. t+h-1`).

    Marks `target_valid_h{h} = False` if any day in `[t, t+h-1]` is a stockout, data gap,
    or outside observed history.
    """
    horizons = horizons or [7, 14, 30]
    out = df.sort_values(["product_id", "date"]).reset_index(drop=True).copy()
    is_so = out["is_stockout"] if "is_stockout" in out.columns else pd.Series(0, index=out.index)
    is_gap = out["is_data_gap"] if "is_data_gap" in out.columns else pd.Series(0, index=out.index)
    invalid_day = ((is_so == 1) | (is_gap == 1)).astype(int)

    for h in horizons:
        # Forward sum over [t, t+h-1]: reverse, rolling sum, reverse back
        target_col = f"target_h{h}"
        valid_col = f"target_valid_h{h}"

        fwd_sum = (
            out.groupby("product_id", observed=True)["units_sold"]
            .transform(lambda s, k=h: s.iloc[::-1].rolling(k, min_periods=k).sum().iloc[::-1])
        )
        fwd_invalid = (
            invalid_day.groupby(out["product_id"], observed=True)
            .transform(lambda s, k=h: s.iloc[::-1].rolling(k, min_periods=k).sum().iloc[::-1])
        )
        out[target_col] = fwd_sum
        out[valid_col] = fwd_sum.notna() & (fwd_invalid == 0)
    return out
