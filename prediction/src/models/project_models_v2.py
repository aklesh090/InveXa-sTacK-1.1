"""Improved candidate variants (`v2`) of the main InveXa web application models.

Isolated strictly inside `prediction/` so each candidate can be benchmarked against
both the exact `v1` clones (`project_models.py`) and `prediction/`'s `LightGBM` /
baselines before making any changes to the main application.

All `v2` algorithms use pure arithmetic/loops (zero external ML libraries) so any
winning candidate can be ported cleanly to browser JavaScript (`public/app.js` /
`public/analysis.js`) as well as Python.

Candidate identities:
- `candidate_sarima_v2`         : Deseasonalized recent level + damped OLS trend + normalized weekday factors
- `candidate_holt_winters_v2`   : Damped additive Holt-Winters with 28-day multi-week initialization
- `candidate_linear_shrunk_v2`  : Full/recent dual-window OLS blend with slope shrinkage
- `candidate_intelligence_v2`   : MA-7 regression + data-driven weekday index (replaces fixed 1.15x boost) + shrunk monthly index
"""

from __future__ import annotations

from datetime import timedelta
from typing import Sequence

import numpy as np
import pandas as pd

from src.models.project_models import _ClonedProjectSeriesForecaster


def _ols_line(values: Sequence[float]) -> tuple[float, float]:
    """Return `(intercept, slope)` for ordinary least squares over `x = 0..n-1`."""
    n = len(values)
    if n == 0:
        return 0.0, 0.0
    if n == 1:
        return float(values[0]), 0.0
    sum_x = n * (n - 1) / 2.0
    sum_y = float(sum(values))
    sum_xy = float(sum(i * float(y) for i, y in enumerate(values)))
    sum_xx = n * (n - 1) * (2 * n - 1) / 6.0
    denom = n * sum_xx - sum_x * sum_x
    slope = 0.0 if denom == 0.0 else (n * sum_xy - sum_x * sum_y) / denom
    intercept = (sum_y - slope * sum_x) / n
    return intercept, slope


def predict_daily_candidate_sarima_v2(data: Sequence[float], periods: int) -> list[float]:
    """Improved SARIMA candidate: no compounding ratio blowup, robust normalized weekday seasonality."""
    vals = [max(0.0, float(v)) for v in data]
    n = len(vals)
    if n == 0 or periods <= 0:
        return [0.0] * max(0, periods)
    if n < 8:
        avg = sum(vals) / n
        return [round(avg, 2)] * periods

    season_len = 7
    # Trailing smoothed recent level across last 28 days (fallback to all if shorter)
    recent_window = vals[-min(28, n) :]
    recent_mean = sum(recent_window) / len(recent_window)

    # Estimate normalized weekday seasonal factors using trailing 7-day average baseline
    bucket_ratios: list[list[float]] = [[] for _ in range(season_len)]
    lookback_start = max(season_len, n - 180)
    for t in range(lookback_start, n):
        local_avg = sum(vals[t - season_len : t]) / float(season_len)
        if local_avg > 1e-6:
            ratio = min(1.5, max(0.6, vals[t] / local_avg))
            bucket_ratios[t % season_len].append(ratio)

    raw_sf = [
        (sum(b) / len(b) if b else 1.0)
        for b in bucket_ratios
    ]
    sf_mean = sum(raw_sf) / season_len
    weekday_sf = [
        min(1.35, max(0.7, (r / sf_mean if sf_mean > 0 else 1.0)))
        for r in raw_sf
    ]
    # Re-normalize strictly to mean 1.0 so seasonal factors introduce zero bias
    norm_mean = sum(weekday_sf) / season_len
    weekday_sf = [r / norm_mean for r in weekday_sf]

    # Shrink seasonal factors gently toward 1.0 when few weeks are observed
    shrink = min(1.0, max(0.0, (n - 14) / 70.0)) * 0.7
    weekday_sf = [1.0 + shrink * (r - 1.0) for r in weekday_sf]

    # Conservative OLS trend over recent up-to-90 days with damping
    trend_win = vals[-min(90, n) :]
    _, slope = _ols_line(trend_win)
    # Cap daily trend magnitude at 2% of recent mean to avoid extrapolation blowups
    max_step_slope = 0.02 * max(recent_mean, 1.0)
    slope = max(-max_step_slope, min(max_step_slope, slope))
    phi = 0.90

    # Anchor base level near midpoint of recent window blended with 14-day mean
    last14 = vals[-min(14, n) :]
    mean14 = sum(last14) / len(last14)
    base_level = 0.5 * recent_mean + 0.5 * mean14

    out: list[float] = []
    cum_damp = 0.0
    for i in range(1, periods + 1):
        cum_damp += phi ** i
        trend_level = base_level + 0.5 * slope * cum_damp
        sf = weekday_sf[(n + i - 1) % season_len]
        pred = max(0.0, trend_level * sf)
        out.append(round(pred, 2))
    return out


def predict_daily_candidate_holt_winters_v2(data: Sequence[float], periods: int) -> list[float]:
    """Improved Holt-Winters candidate: multi-week init + damped additive smoothing."""
    vals = [max(0.0, float(v)) for v in data]
    n = len(vals)
    if n == 0 or periods <= 0:
        return [0.0] * max(0, periods)
    if n < 14:
        avg = sum(vals) / n
        return [round(avg, 2)] * periods

    season_len = 7
    alpha = 0.14
    beta = 0.03
    gamma = 0.10
    phi = 0.88

    # Multi-week initialization (up to first 28 days -> avoids week-1 spike distortion)
    init_len = min(n, 28)
    init_slice = vals[:init_len]
    level = sum(init_slice) / init_len

    # Initial centered additive seasonal offsets averaged across full weeks in init_slice
    n_init_weeks = max(1, init_len // season_len)
    seasonals = [0.0] * season_len
    for w in range(n_init_weeks):
        wk = init_slice[w * season_len : (w + 1) * season_len]
        wk_mean = sum(wk) / len(wk)
        for j, v in enumerate(wk):
            seasonals[j] += (v - wk_mean) / n_init_weeks
    s_mean = sum(seasonals) / season_len
    seasonals = [s - s_mean for s in seasonals]

    _, init_slope = _ols_line(init_slice)
    max_slope = 0.02 * max(level, 1.0)
    trend = max(-max_slope, min(max_slope, init_slope))

    for t, val in enumerate(vals):
        si = t % season_len
        prev_level = level
        prev_s = seasonals[si]
        level = alpha * (val - prev_s) + (1.0 - alpha) * (prev_level + phi * trend)
        trend = beta * (level - prev_level) + (1.0 - beta) * phi * trend
        seasonals[si] = gamma * (val - level) + (1.0 - gamma) * prev_s

    # Re-center additive seasonals before forecasting so seasonal mean == 0
    final_s_mean = sum(seasonals) / season_len
    seasonals = [s - final_s_mean for s in seasonals]

    out: list[float] = []
    cum_phi = 0.0
    for i in range(1, periods + 1):
        cum_phi += phi ** i
        si = (n + i - 1) % season_len
        pred = max(0.0, level + trend * cum_phi + seasonals[si])
        out.append(round(pred, 2))
    return out


def predict_daily_candidate_linear_shrunk_v2(data: Sequence[float], periods: int) -> list[float]:
    """Improved Linear Regression candidate: full-history OLS blended with recent 90-day shrunk OLS."""
    vals = [max(0.0, float(v)) for v in data]
    n = len(vals)
    if n == 0 or periods <= 0:
        return [0.0] * max(0, periods)

    ic_full, sl_full = _ols_line(vals)
    if n <= 45:
        return [round(max(0.0, ic_full + sl_full * (n + i)), 2) for i in range(periods)]

    recent_n = min(90, n)
    recent_vals = vals[-recent_n:]
    ic_rec, sl_rec = _ols_line(recent_vals)
    rec_mean = sum(recent_vals) / recent_n

    # Damped recent slope anchored to recent mean, blended with global OLS line
    phi = 0.94
    out: list[float] = []
    cum_phi = 0.0
    for i in range(periods):
        full_pred = max(0.0, ic_full + sl_full * (n + i))
        cum_phi += phi ** (i + 1)
        # Recent OLS starts from end of recent window (recent_n - 1)/2 offset
        rec_anchor = ic_rec + sl_rec * ((recent_n - 1) / 2.0 + recent_n / 2.0)
        rec_pred = max(0.0, 0.5 * rec_anchor + 0.5 * rec_mean + 0.5 * sl_rec * cum_phi)
        blended = 0.7 * full_pred + 0.3 * rec_pred
        out.append(round(max(0.0, blended), 2))
    return out


def predict_daily_candidate_intelligence_v2(
    dates: Sequence[pd.Timestamp],
    units: Sequence[float],
    periods: int,
    start_date: pd.Timestamp | None = None,
) -> list[float]:
    """Improved Intelligence Hybrid candidate: removes hardcoded +15% weekend bias, uses shrunk data-driven weekday + month indices."""
    if periods <= 0:
        return []
    vals = [max(0.0, float(v)) for v in units]
    n = len(vals)
    if n == 0:
        return [0.0] * periods
    if n < 14:
        avg = sum(vals) / n
        return [round(avg, 2)] * periods

    # Global + recent MA7 regression to eliminate +4% over-prediction and reduce stale drift
    ma7 = [sum(vals[i - 6 : i + 1]) / 7.0 for i in range(6, n)]
    k = len(ma7)
    ic_full, sl_full = _ols_line(ma7)

    # Data-driven weekday index over trailing 180 days (replacing hardcoded 1.15x weekend boost)
    weekday_totals = [0.0] * 7
    weekday_counts = [0] * 7
    month_totals = [0.0] * 12
    month_counts = [0] * 12

    ts_list = [pd.Timestamp(d) for d in dates]
    overall_mean = max(1e-6, sum(vals) / n)

    for idx in range(max(0, n - 180), n):
        wd = ts_list[idx].weekday()
        weekday_totals[wd] += vals[idx]
        weekday_counts[wd] += 1

    for dt, u in zip(ts_list, vals):
        m = dt.month - 1
        month_totals[m] += u
        month_counts[m] += 1

    wd_avgs = [(weekday_totals[w] / weekday_counts[w] if weekday_counts[w] > 0 else overall_mean) for w in range(7)]
    wd_mean = sum(wd_avgs) / 7.0
    # Regularized weekday index (50% shrinkage toward 1.0)
    wd_idx = [1.0 + 0.5 * ((a / wd_mean if wd_mean > 0 else 1.0) - 1.0) for a in wd_avgs]
    wd_norm = sum(wd_idx) / 7.0
    wd_idx = [w / wd_norm for w in wd_idx]

    m_avgs = [(month_totals[m] / month_counts[m] if month_counts[m] > 0 else 0.0) for m in range(12)]
    non_zero_m = [v for v in m_avgs if v > 0]
    m_overall = (sum(non_zero_m) / len(non_zero_m)) if non_zero_m else 1.0
    # 50% shrinkage toward 1.0 + renormalized across populated months
    month_idx = [
        (1.0 + 0.5 * ((v / m_overall if m_overall > 0 else 1.0) - 1.0)) if v > 0 else 1.0
        for v in m_avgs
    ]
    pop_vals = [month_idx[m] for m in range(12) if month_counts[m] > 0]
    if pop_vals:
        pop_mean = sum(pop_vals) / len(pop_vals)
        month_idx = [v / pop_mean for v in month_idx]

    anchor_date = pd.Timestamp(start_date).normalize() if start_date is not None else (
        ts_list[-1].normalize() + timedelta(days=1)
    )

    out: list[float] = []
    # Compensate centered MA7 3-day lag: end of history corresponds to k - 1 + 3
    for i in range(1, periods + 1):
        future_dt = anchor_date + timedelta(days=i - 1)
        base_val = max(0.0, ic_full + sl_full * (k + 2 + i))
        m_factor = month_idx[future_dt.month - 1]
        w_factor = wd_idx[future_dt.weekday()]
        # Combine gently and clamp extreme shifts
        combined_factor = min(1.25, max(0.75, 0.5 * m_factor + 0.5 * w_factor))
        out.append(round(max(0.0, base_val * combined_factor), 2))
    return out


# ---------------------------------------------------------------------------
# Leakage-free BaseForecaster wrappers for benchmarking inside `prediction/`
# ---------------------------------------------------------------------------


class CandidateSarimaV2Forecaster(_ClonedProjectSeriesForecaster):
    name = "candidate_sarima_v2"
    source_reference = "v2 candidate :: SARIMA (non-compounding damped trend + normalized weekly sf)"
    description = "Fixed SARIMA candidate eliminating sf^k explosion and week-1 noise"

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        return sum(predict_daily_candidate_sarima_v2(hist_units.tolist(), horizon))


class CandidateHoltWintersV2Forecaster(_ClonedProjectSeriesForecaster):
    name = "candidate_holt_winters_v2"
    source_reference = "v2 candidate :: Damped Additive Holt-Winters (28d init)"
    description = "Fixed additive damped Holt-Winters candidate with 28-day initialization"

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        return sum(predict_daily_candidate_holt_winters_v2(hist_units.tolist(), horizon))


class CandidateLinearShrunkV2Forecaster(_ClonedProjectSeriesForecaster):
    name = "candidate_linear_shrunk_v2"
    source_reference = "v2 candidate :: Shrunk Dual-Window Linear Regression"
    description = "Full-history OLS blended 70/30 with recent 90d damped OLS"

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        return sum(predict_daily_candidate_linear_shrunk_v2(hist_units.tolist(), horizon))


class CandidateIntelligenceV2Forecaster(_ClonedProjectSeriesForecaster):
    name = "candidate_intelligence_v2"
    source_reference = "v2 candidate :: Intelligence Hybrid (data-driven weekday + shrunk month index)"
    description = "Fixed Intelligence forecast removing hardcoded +15% weekend bias"

    def _predict_single_cutoff(
        self,
        hist_dates: np.ndarray,
        hist_units: np.ndarray,
        cutoff_date: pd.Timestamp,
        horizon: int,
    ) -> float:
        date_list = [pd.Timestamp(d) for d in hist_dates]
        return sum(
            predict_daily_candidate_intelligence_v2(
                date_list,
                hist_units.tolist(),
                horizon,
                start_date=cutoff_date,
            )
        )


CANDIDATE_V2_CLASSES: dict[str, type[_ClonedProjectSeriesForecaster]] = {
    CandidateSarimaV2Forecaster.name: CandidateSarimaV2Forecaster,
    CandidateHoltWintersV2Forecaster.name: CandidateHoltWintersV2Forecaster,
    CandidateLinearShrunkV2Forecaster.name: CandidateLinearShrunkV2Forecaster,
    CandidateIntelligenceV2Forecaster.name: CandidateIntelligenceV2Forecaster,
}


def list_candidate_v2_models() -> list[dict[str, str]]:
    """Return metadata for every v2 candidate model."""
    return [
        {
            "id": cls.name,
            "source": cls.source_reference,
            "description": cls.description,
        }
        for cls in CANDIDATE_V2_CLASSES.values()
    ]


def create_candidate_v2_model(model_id: str, full_history_df: pd.DataFrame) -> _ClonedProjectSeriesForecaster:
    """Instantiate one v2 candidate model by its identifier."""
    if model_id not in CANDIDATE_V2_CLASSES:
        available = ", ".join(CANDIDATE_V2_CLASSES.keys())
        raise ValueError(f"Unknown v2 candidate model '{model_id}'. Available: {available}")
    return CANDIDATE_V2_CLASSES[model_id](full_history_df)

