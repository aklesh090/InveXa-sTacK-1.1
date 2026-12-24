"""Model drift monitoring: rolling WAPE & bias per category (Task 11)."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd

from src.config import AppSettings, EnvSettings, get_app_settings, get_env_settings
from src.data.cleaning import clean_sales_data
from src.data.loader import build_repository
from src.data.repository import Repository
from src.features.build_features import build_features, build_horizon_targets
from src.models.lightgbm_model import predict_horizon_model
from src.models.registry import ModelRegistry
from src.training.evaluate import compute_metrics, filter_eval_rows


def evaluate_recent_drift(
    repo: Repository | None = None,
    settings: AppSettings | None = None,
    env: EnvSettings | None = None,
    lookback_days: int | None = None,
    horizon: int = 7,
    write_report: bool = True,
) -> dict[str, Any]:
    """Compare recent forecasts vs actuals over the last N days and flag WAPE/bias drift."""
    env = env or get_env_settings()
    settings = settings or get_app_settings()
    repo = repo or build_repository(env=env, settings=settings)
    n_days = lookback_days or settings.monitoring.rolling_window_days

    registry = ModelRegistry(env.artifacts_dir)
    active = repo.get_active_model_run()
    if active is not None:
        model_version = str(active["model_version"])
    else:
        versions = registry.list_versions()
        if not versions:
            raise RuntimeError("No active model run found for monitoring.")
        model_version = versions[0]
    bundle, meta = registry.load_bundle(model_version)
    if horizon not in bundle["horizons"]:
        horizon = min(bundle["horizons"].keys())

    sales_df = repo.get_sales()
    products_df = repo.get_products()
    clean_df, _ = clean_sales_data(sales_df, products_df=products_df)
    feat_df = build_features(
        clean_df,
        products_df=products_df,
        holiday_calendar_path=settings.locale.holiday_calendar_path,
    )
    tdf = build_horizon_targets(feat_df, horizons=[horizon])

    max_date = pd.Timestamp(tdf["date"].max()).normalize()
    window_start = max_date - pd.Timedelta(days=n_days + horizon - 1)
    eval_df = filter_eval_rows(tdf, eval_start=window_start, eval_end=max_date, horizon=horizon).copy()

    if eval_df.empty:
        return {"status": "no_eval_rows", "alerts": []}

    p, lo, hi = predict_horizon_model(
        bundle["horizons"][horizon], eval_df, bundle.get("categorical_categories")
    )
    eval_df["actual"] = eval_df[f"target_h{horizon}"]
    eval_df["forecast"] = p
    eval_df["forecast_low"] = lo
    eval_df["forecast_high"] = hi

    overall = compute_metrics(eval_df, horizon=horizon)
    per_category: dict[str, dict[str, Any]] = {}
    for cat, grp in eval_df.groupby("category_id", observed=True):
        per_category[str(cat)] = compute_metrics(grp, horizon=horizon)

    # Compare against stored baseline WAPE from training
    h_meta = meta.get("horizon_results", {}).get(str(horizon), {}) or meta.get("horizon_results", {}).get(horizon, {})
    sel_model = h_meta.get("selected_model", "lightgbm")
    baseline_wape = (
        h_meta.get("models", {}).get(sel_model, {}).get("overall", {}).get("wape")
    )

    alerts: list[str] = []
    drift_pct = None
    if baseline_wape and baseline_wape > 0 and overall["wape"] is not None:
        drift_pct = round(((overall["wape"] - baseline_wape) / baseline_wape) * 100.0, 2)
        if drift_pct > settings.monitoring.wape_drift_alert_pct:
            alerts.append(
                f"DRIFT_ALERT: Overall WAPE ({overall['wape']:.4f}) degraded by {drift_pct:.1f}% vs validation baseline ({baseline_wape:.4f})"
            )

    if overall["bias"] is not None and abs(overall["bias"]) > (settings.monitoring.max_abs_bias_pct / 100.0):
        alerts.append(
            f"BIAS_ALERT: Overall bias ({overall['bias']:+.4f}) exceeds +/-{settings.monitoring.max_abs_bias_pct:.0f}%"
        )

    result = {
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "model_version": model_version,
        "horizon_days": horizon,
        "lookback_days": n_days,
        "baseline_wape": baseline_wape,
        "rolling_wape": overall["wape"],
        "wape_drift_pct": drift_pct,
        "overall": overall,
        "per_category": per_category,
        "alerts": alerts,
    }

    if write_report:
        lines = [
            "# Forecast Monitoring & Drift Report",
            "",
            f"- **Checked At:** {result['checked_at']}",
            f"- **Active Model Version:** `{model_version}`",
            f"- **Horizon Evaluated:** {horizon} days (window: last {n_days} days)",
            f"- **Baseline Test WAPE:** {baseline_wape if baseline_wape is not None else 'N/A'}",
            f"- **Rolling WAPE:** {overall['wape']}",
            f"- **Rolling Bias:** {overall['bias']:+.4f}" if overall["bias"] is not None else "- **Rolling Bias:** N/A",
            f"- **WAPE Drift (%):** {drift_pct if drift_pct is not None else 'N/A'}",
            "",
            "## Alerts",
            *([f"- {a}" for a in alerts] if alerts else ["- No drift or bias alerts triggered."]),
            "",
            "## Per-Category Rolling Performance",
            "| Category | WAPE | MAE | Bias | Rows |",
            "|---|---|---|---|---|",
        ]
        for cat, cm in sorted(per_category.items()):
            lines.append(
                f"| {cat} | {cm['wape']:.4f} | {cm['mae']:.2f} | {cm['bias']:+.4f} | {cm['n_rows']} |"
            )
        rep_path = Path(env.reports_dir) / "monitoring_report.md"
        rep_path.parent.mkdir(parents=True, exist_ok=True)
        rep_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    return result
