"""Exploratory Data Analysis (EDA) & Trained Model Visualization generator."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import shap

from src.config import AppSettings, EnvSettings, get_app_settings, get_env_settings
from src.data.cleaning import clean_sales_data
from src.data.loader import build_repository
from src.data.repository import Repository
from src.features.build_features import build_features, build_horizon_targets
from src.models.lightgbm_model import _prepare_X_y, predict_horizon_model
from src.models.registry import ModelRegistry
from src.training.evaluate import filter_eval_rows, make_time_splits


def run_eda_and_model_visualization(
    repo: Repository | None = None,
    settings: AppSettings | None = None,
    env: EnvSettings | None = None,
    model_version: str | None = None,
) -> dict[str, Any]:
    """Compute EDA statistics, evaluate the trained model on the held-out window,
    compute SHAP & feature importance, save matplotlib PNG figures, and write
    `reports/eda_and_model_report.md` + `reports/eda_viz_summary.json`.
    """
    env = env or get_env_settings()
    settings = settings or get_app_settings()
    repo = repo or build_repository(env=env, settings=settings)

    registry = ModelRegistry(env.artifacts_dir)
    if model_version is None:
        versions = registry.list_versions()
        if not versions:
            raise RuntimeError("No trained model found in artifacts/. Run training first.")
        model_version = versions[0]

    bundle, meta = registry.load_bundle(model_version)
    sales_df = repo.get_sales()
    products_df = repo.get_products()

    clean_df, quality_summary = clean_sales_data(
        sales_df,
        products_df=products_df,
        outlier_percentile=settings.data.outlier_percentile,
        discontinued_inactive_days=settings.data.discontinued_inactive_days,
        system_outage_zero_fraction=settings.data.system_outage_zero_fraction,
    )
    clean_df["revenue"] = clean_df["units_sold"] * clean_df["price"]
    clean_df["day_of_week"] = clean_df["date"].dt.day_name()
    clean_df["dow_idx"] = clean_df["date"].dt.day_of_week
    clean_df["year_month"] = clean_df["date"].dt.to_period("M").astype(str)

    reports_dir = Path(env.reports_dir)
    fig_dir = reports_dir / "figures"
    fig_dir.mkdir(parents=True, exist_ok=True)

    # ---------------- EDA COMPUTATIONS ----------------
    daily_agg = (
        clean_df.groupby("date", as_index=False)
        .agg(total_units=("units_sold", "sum"), total_revenue=("revenue", "sum"))
        .sort_values("date")
    )
    daily_agg["rolling_30d"] = daily_agg["total_units"].rolling(30, min_periods=1).mean()

    monthly_agg = (
        clean_df.groupby("year_month", as_index=False)
        .agg(total_units=("units_sold", "sum"), avg_price=("price", "mean"))
        .sort_values("year_month")
    )

    dow_order = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
    dow_agg = (
        clean_df.groupby("day_of_week")["units_sold"]
        .mean()
        .reindex(dow_order)
    )

    promo_agg = clean_df.groupby("promo_flag")["units_sold"].agg(["count", "mean", "median"])
    non_promo_mean = float(promo_agg.loc[0, "mean"]) if 0 in promo_agg.index else 0.0
    promo_mean = float(promo_agg.loc[1, "mean"]) if 1 in promo_agg.index else 0.0
    promo_uplift_pct = ((promo_mean / non_promo_mean) - 1.0) * 100.0 if non_promo_mean > 0 else 0.0

    discount_agg = (
        clean_df.groupby("discount_pct", as_index=False)["units_sold"]
        .mean()
        .sort_values("discount_pct")
    )

    cat_agg = (
        clean_df.groupby("category_id", as_index=False)
        .agg(
            skus=("product_id", "nunique"),
            total_units=("units_sold", "sum"),
            total_revenue=("revenue", "sum"),
            avg_daily_units=("units_sold", "mean"),
            avg_price=("price", "mean"),
        )
        .sort_values("total_units", ascending=False)
    )

    # Top & bottom SKUs by total units sold
    sku_totals = (
        clean_df.groupby(["product_id", "category_id"], as_index=False)["units_sold"]
        .sum()
        .sort_values("units_sold", ascending=False)
    )

    corr_cols = ["units_sold", "price", "discount_pct", "promo_flag", "stock_on_hand", "incoming_stock"]
    corr_matrix = clean_df[[c for c in corr_cols if c in clean_df.columns]].corr().round(3)

    # ---------------- FIGURE 1: EDA SALES TRENDS ----------------
    fig, axes = plt.subplots(2, 2, figsize=(13, 8.5))
    ax = axes[0, 0]
    ax.plot(daily_agg["date"], daily_agg["total_units"], alpha=0.35, color="#64748b", label="Daily Total")
    ax.plot(daily_agg["date"], daily_agg["rolling_30d"], color="#2563eb", linewidth=2, label="30-Day Moving Avg")
    ax.set_title("Catalog Daily Units Sold (All 100 SKUs)")
    ax.set_ylabel("Units Sold / Day")
    ax.legend(frameon=False, fontsize=8)
    ax.grid(True, linestyle="--", alpha=0.3)

    ax = axes[0, 1]
    ax.bar(range(len(monthly_agg)), monthly_agg["total_units"], color="#0ea5e9")
    ax.set_xticks(range(0, len(monthly_agg), 3))
    ax.set_xticklabels(monthly_agg["year_month"].iloc[::3], rotation=35, ha="right", fontsize=8)
    ax.set_title("Monthly Total Units Sold")
    ax.set_ylabel("Units Sold")
    ax.grid(True, axis="y", linestyle="--", alpha=0.3)

    ax = axes[1, 0]
    ax.bar(dow_agg.index, dow_agg.values, color="#10b981")
    ax.set_title("Average Daily Units Sold by Day of Week")
    ax.set_ylabel("Mean Units / SKU / Day")
    ax.tick_params(axis="x", rotation=25)
    ax.grid(True, axis="y", linestyle="--", alpha=0.3)

    ax = axes[1, 1]
    ax.bar(discount_agg["discount_pct"].astype(str) + "%", discount_agg["units_sold"], color="#f59e0b")
    ax.set_title(f"Mean Units Sold by Discount % (Promo Uplift: {promo_uplift_pct:+.1f}%)")
    ax.set_xlabel("Discount %")
    ax.set_ylabel("Mean Units / SKU / Day")
    ax.grid(True, axis="y", linestyle="--", alpha=0.3)

    fig.tight_layout()
    fig.savefig(fig_dir / "eda_sales_trends.png", dpi=150)
    plt.close(fig)

    # ---------------- FIGURE 2: EDA CATEGORIES & DISTRIBUTIONS ----------------
    fig, axes = plt.subplots(1, 3, figsize=(14, 4.5))
    ax = axes[0]
    ax.hist(clean_df["units_sold"], bins=40, color="#6366f1", edgecolor="white", alpha=0.85)
    ax.axvline(clean_df["units_sold"].median(), color="#ef4444", linestyle="--", label=f"Median: {clean_df['units_sold'].median():.0f}")
    ax.axvline(clean_df["units_sold"].mean(), color="#10b981", linestyle="-", label=f"Mean: {clean_df['units_sold'].mean():.1f}")
    ax.set_title("Daily Units Sold Distribution")
    ax.set_xlabel("Units Sold")
    ax.set_ylabel("Row Count")
    ax.legend(frameon=False, fontsize=8)

    ax = axes[1]
    ax.barh(cat_agg["category_id"].astype(str), cat_agg["total_units"] / 1000.0, color="#14b8a6")
    ax.invert_yaxis()
    ax.set_title("Total Units Sold by Category (Thousands)")
    ax.set_xlabel("Units Sold (k)")

    ax = axes[2]
    im = ax.imshow(corr_matrix.to_numpy(), cmap="coolwarm", vmin=-1, vmax=1)
    ax.set_xticks(range(len(corr_matrix.columns)))
    ax.set_yticks(range(len(corr_matrix.columns)))
    ax.set_xticklabels(corr_matrix.columns, rotation=35, ha="right", fontsize=8)
    ax.set_yticklabels(corr_matrix.columns, fontsize=8)
    for r_i in range(len(corr_matrix)):
        for c_i in range(len(corr_matrix)):
            ax.text(c_i, r_i, f"{corr_matrix.iloc[r_i, c_i]:.2f}", ha="center", va="center", fontsize=7)
    ax.set_title("Feature Correlation Matrix")
    fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04)

    fig.tight_layout()
    fig.savefig(fig_dir / "eda_categories_and_distributions.png", dpi=150)
    plt.close(fig)

    # ---------------- TRAINED MODEL VISUALIZATIONS ----------------
    feat_df = build_features(
        clean_df,
        products_df=products_df,
        holiday_calendar_path=settings.locale.holiday_calendar_path,
    )
    horizons = sorted(int(h) for h in bundle["horizons"].keys())
    tdf = build_horizon_targets(feat_df, horizons=horizons)
    _, test_split = make_time_splits(
        tdf["date"],
        test_window_days=settings.modeling.test_window_days,
        cv_folds=settings.modeling.cv_folds,
        cv_val_days=settings.modeling.cv_val_days,
    )
    cat_categories = bundle.get("categorical_categories")

    # Evaluate 7d (dense 36-day daily series) and 30d (SHAP + scatter)
    vis_h = 7 if 7 in bundle["horizons"] else horizons[0]
    eval_7 = filter_eval_rows(tdf, test_split.eval_start, test_split.eval_end, horizon=vis_h).copy()
    p7, lo7, hi7 = predict_horizon_model(bundle["horizons"][vis_h], eval_7, cat_categories)
    eval_7["actual"] = eval_7[f"target_h{vis_h}"]
    eval_7["forecast"] = p7
    eval_7["forecast_low"] = lo7
    eval_7["forecast_high"] = hi7
    eval_7["residual"] = eval_7["forecast"] - eval_7["actual"]

    # Pick representative top SKU & aggregate test series
    top_sku = str(sku_totals.iloc[0]["product_id"])
    sample_skus = [str(x) for x in sku_totals["product_id"].head(4).tolist()]
    sku_series: dict[str, dict[str, list[Any]]] = {}
    for sku_id in sample_skus:
        sub = eval_7[eval_7["product_id"].astype(str) == sku_id].sort_values("date")
        sku_series[sku_id] = {
            "dates": sub["date"].dt.strftime("%Y-%m-%d").tolist(),
            "actual": [round(float(x), 1) for x in sub["actual"]],
            "forecast": [round(float(x), 1) for x in sub["forecast"]],
            "low": [round(float(x), 1) for x in sub["forecast_low"]],
            "high": [round(float(x), 1) for x in sub["forecast_high"]],
        }

    agg_test_7 = (
        eval_7.groupby("date", as_index=False)
        .agg(
            actual=("actual", "sum"),
            forecast=("forecast", "sum"),
            forecast_low=("forecast_low", "sum"),
            forecast_high=("forecast_high", "sum"),
        )
        .sort_values("date")
    )

    # ---------------- FIGURE 3: ACTUAL VS PREDICTED & RESIDUALS ----------------
    fig, axes = plt.subplots(2, 2, figsize=(13, 8.5))

    ax = axes[0, 0]
    ax.plot(agg_test_7["date"], agg_test_7["actual"], label="Actual (All SKUs)", color="#0f172a", linewidth=2)
    ax.plot(agg_test_7["date"], agg_test_7["forecast"], label=f"Predicted ({vis_h}d)", color="#2563eb", linewidth=2)
    ax.fill_between(
        agg_test_7["date"],
        agg_test_7["forecast_low"],
        agg_test_7["forecast_high"],
        color="#93c5fd",
        alpha=0.35,
        label="80% Quantile Interval",
    )
    ax.set_title(f"Held-Out Test Window: Aggregate {vis_h}-Day Demand")
    ax.set_ylabel("Total Units")
    ax.tick_params(axis="x", rotation=25)
    ax.legend(frameon=False, fontsize=8)
    ax.grid(True, linestyle="--", alpha=0.3)

    ax = axes[0, 1]
    s0 = sku_series[top_sku]
    ax.plot(s0["dates"], s0["actual"], label="Actual", color="#0f172a", marker="o", markersize=3)
    ax.plot(s0["dates"], s0["forecast"], label="Forecast", color="#2563eb", linewidth=2)
    ax.fill_between(range(len(s0["dates"])), s0["low"], s0["high"], color="#93c5fd", alpha=0.35, label="10-90% Interval")
    ax.set_xticks(range(0, len(s0["dates"]), 6))
    ax.set_xticklabels(s0["dates"][::6], rotation=25, fontsize=8)
    ax.set_title(f"Sample SKU ({top_sku}) — {vis_h}-Day Forecast vs Actual")
    ax.set_ylabel("Units")
    ax.legend(frameon=False, fontsize=8)
    ax.grid(True, linestyle="--", alpha=0.3)

    ax = axes[1, 0]
    ax.scatter(eval_7["actual"], eval_7["forecast"], alpha=0.2, s=10, color="#2563eb")
    lim = float(max(eval_7["actual"].max(), eval_7["forecast"].max()))
    ax.plot([0, lim], [0, lim], "r--", linewidth=1.5, label="Perfect Fit (y = x)")
    ax.set_title(f"Actual vs Predicted Scatter ({vis_h}-Day Test Set)")
    ax.set_xlabel("Actual Units")
    ax.set_ylabel("Predicted Units")
    ax.legend(frameon=False, fontsize=8)
    ax.grid(True, linestyle="--", alpha=0.3)

    ax = axes[1, 1]
    ax.hist(eval_7["residual"], bins=40, color="#8b5cf6", edgecolor="white", alpha=0.85)
    ax.axvline(0.0, color="#ef4444", linestyle="--", linewidth=1.5, label="Zero Error")
    ax.axvline(float(eval_7["residual"].mean()), color="#10b981", linestyle="-", linewidth=1.5, label=f"Mean Bias: {eval_7['residual'].mean():+.1f}")
    ax.set_title(f"Prediction Error Distribution (Forecast - Actual, {vis_h}d)")
    ax.set_xlabel("Residual (Units)")
    ax.set_ylabel("Count")
    ax.legend(frameon=False, fontsize=8)

    fig.tight_layout()
    fig.savefig(fig_dir / "model_actual_vs_predicted.png", dpi=150)
    plt.close(fig)

    # ---------------- FIGURE 4: LIGHTGBM GAIN & SHAP IMPORTANCE ----------------
    shap_h = 30 if 30 in bundle["horizons"] else max(horizons)
    mset_shap = bundle["horizons"][shap_h]
    eval_shap = filter_eval_rows(tdf, test_split.eval_start, test_split.eval_end, horizon=shap_h)
    if len(eval_shap) > 600:
        eval_shap = eval_shap.sample(600, random_state=42)
    X_shap, _ = _prepare_X_y(eval_shap, shap_h, mset_shap.feature_columns, cat_categories)
    explainer = shap.TreeExplainer(mset_shap.point_model)
    shap_vals = explainer.shap_values(X_shap)
    if isinstance(shap_vals, list):
        shap_vals = shap_vals[0]

    mean_abs_shap = np.abs(shap_vals).mean(axis=0)
    shap_df = (
        pd.DataFrame({"feature": mset_shap.feature_columns, "mean_abs_shap": mean_abs_shap})
        .sort_values("mean_abs_shap", ascending=False)
        .head(15)
    )

    booster = mset_shap.point_model.booster_
    gain_vals = booster.feature_importance(importance_type="gain")
    gain_df = (
        pd.DataFrame({"feature": mset_shap.feature_columns, "gain": gain_vals})
        .sort_values("gain", ascending=False)
        .head(15)
    )

    fig, axes = plt.subplots(1, 2, figsize=(13, 5.5))
    ax = axes[0]
    ax.barh(gain_df["feature"], gain_df["gain"], color="#0284c7")
    ax.invert_yaxis()
    ax.set_title(f"Top 15 LightGBM Gain Importance ({shap_h}d Model)")
    ax.set_xlabel("Total Split Gain")

    ax = axes[1]
    ax.barh(shap_df["feature"], shap_df["mean_abs_shap"], color="#f97316")
    ax.invert_yaxis()
    ax.set_title(f"Top 15 Mean |SHAP| Impact ({shap_h}d Test Window)")
    ax.set_xlabel("Mean |SHAP| (Units)")

    fig.tight_layout()
    fig.savefig(fig_dir / "model_feature_importance_shap.png", dpi=150)
    plt.close(fig)

    # ---------------- FIGURE 5: BASELINES VS LIGHTGBM & CATEGORY WAPE ----------------
    horizon_results = meta.get("horizon_results", {})
    fig, axes = plt.subplots(1, 2, figsize=(13, 4.8))

    ax = axes[0]
    model_names = ["naive", "moving_avg_28", "seasonal_naive", "exp_smoothing", "lightgbm"]
    x_pos = np.arange(len(horizons))
    width = 0.15
    colors = ["#94a3b8", "#64748b", "#a855f7", "#f59e0b", "#2563eb"]
    for idx_m, m_name in enumerate(model_names):
        wapes = []
        for h in horizons:
            h_res = horizon_results.get(str(h)) or horizon_results.get(h) or {}
            w = h_res.get("models", {}).get(m_name, {}).get("overall", {}).get("wape", 0.0)
            wapes.append(float(w or 0.0) * 100.0)
        ax.bar(x_pos + (idx_m - 2) * width, wapes, width=width, label=m_name, color=colors[idx_m])
    ax.set_xticks(x_pos)
    ax.set_xticklabels([f"{h}-Day" for h in horizons])
    ax.set_ylabel("Test WAPE (%) — Lower is Better")
    ax.set_title("Model vs Baselines Across Horizons")
    ax.legend(frameon=False, fontsize=8, ncol=2)
    ax.grid(True, axis="y", linestyle="--", alpha=0.3)

    ax = axes[1]
    h30_res = horizon_results.get(str(shap_h)) or horizon_results.get(shap_h) or {}
    cat_metrics = h30_res.get("models", {}).get("lightgbm", {}).get("per_category", {})
    cats = sorted(cat_metrics.keys())
    cat_wapes = [float(cat_metrics[c]["wape"]) * 100.0 for c in cats]
    cat_biases = [float(cat_metrics[c]["bias"]) * 100.0 for c in cats]
    ax.bar(cats, cat_wapes, color="#10b981", label="WAPE (%)")
    ax.set_ylabel("WAPE (%)")
    ax.set_title(f"LightGBM {shap_h}-Day WAPE by Category")
    ax.tick_params(axis="x", rotation=20)
    for i_c, (w_v, b_v) in enumerate(zip(cat_wapes, cat_biases)):
        ax.text(i_c, w_v + 0.3, f"{w_v:.1f}%\n(bias {b_v:+.1f}%)", ha="center", va="bottom", fontsize=7.5)
    ax.set_ylim(0, max(cat_wapes) * 1.28 if cat_wapes else 20)
    ax.grid(True, axis="y", linestyle="--", alpha=0.3)

    fig.tight_layout()
    fig.savefig(fig_dir / "model_baseline_and_category_comparison.png", dpi=150)
    plt.close(fig)

    # ---------------- SUMMARY JSON & MARKDOWN ----------------
    summary_payload: dict[str, Any] = {
        "model_version": model_version,
        "dataset": {
            "rows": int(len(clean_df)),
            "skus": int(clean_df["product_id"].nunique()),
            "date_min": clean_df["date"].min().strftime("%Y-%m-%d"),
            "date_max": clean_df["date"].max().strftime("%Y-%m-%d"),
            "total_units_sold": int(round(clean_df["units_sold"].sum())),
            "mean_daily_units_per_sku": round(float(clean_df["units_sold"].mean()), 2),
            "median_daily_units_per_sku": round(float(clean_df["units_sold"].median()), 1),
            "mean_price": round(float(clean_df["price"].mean()), 2),
            "promo_share_pct": round(float((clean_df["promo_flag"] == 1).mean() * 100.0), 2),
            "promo_uplift_pct": round(promo_uplift_pct, 2),
            "outliers_capped": int(quality_summary.outliers_capped),
        },
        "monthly_series": [
            {"month": str(r["year_month"]), "units": round(float(r["total_units"]), 0)}
            for _, r in monthly_agg.iterrows()
        ],
        "dow_series": [
            {"day": str(d), "mean_units": round(float(v), 2)}
            for d, v in dow_agg.items()
        ],
        "category_summary": [
            {
                "category": str(r["category_id"]),
                "skus": int(r["skus"]),
                "total_units": round(float(r["total_units"]), 0),
                "avg_daily_units": round(float(r["avg_daily_units"]), 2),
                "avg_price": round(float(r["avg_price"]), 2),
            }
            for _, r in cat_agg.iterrows()
        ],
        "discount_series": [
            {"discount_pct": int(r["discount_pct"]), "mean_units": round(float(r["units_sold"]), 2)}
            for _, r in discount_agg.iterrows()
        ],
        "agg_test_7d": {
            "dates": agg_test_7["date"].dt.strftime("%Y-%m-%d").tolist(),
            "actual": [round(float(x), 0) for x in agg_test_7["actual"]],
            "forecast": [round(float(x), 0) for x in agg_test_7["forecast"]],
            "low": [round(float(x), 0) for x in agg_test_7["forecast_low"]],
            "high": [round(float(x), 0) for x in agg_test_7["forecast_high"]],
        },
        "sku_test_7d": sku_series,
        "top_shap_features": [
            {"feature": str(r["feature"]), "mean_abs_shap": round(float(r["mean_abs_shap"]), 2)}
            for _, r in shap_df.head(10).iterrows()
        ],
        "horizon_comparison": {
            str(h): {
                m_name: (horizon_results.get(str(h)) or horizon_results.get(h) or {})
                .get("models", {})
                .get(m_name, {})
                .get("overall", {})
                for m_name in model_names
            }
            for h in horizons
        },
        "category_wape_30d": {
            c: {
                "wape_pct": round(float(cat_metrics[c]["wape"]) * 100.0, 2),
                "bias_pct": round(float(cat_metrics[c]["bias"]) * 100.0, 2),
            }
            for c in cats
        },
    }

    (reports_dir / "eda_viz_summary.json").write_text(
        json.dumps(summary_payload, indent=2), encoding="utf-8"
    )

    md_lines = [
        "# EDA & Trained Model Visualization Report",
        "",
        f"- **Model Version Visualized:** `{model_version}`",
        f"- **Dataset:** {summary_payload['dataset']['rows']:,} rows across {summary_payload['dataset']['skus']} SKUs (`{summary_payload['dataset']['date_min']}` to `{summary_payload['dataset']['date_max']}`)",
        f"- **Total Units Sold:** {summary_payload['dataset']['total_units_sold']:,} (Mean {summary_payload['dataset']['mean_daily_units_per_sku']} / Median {summary_payload['dataset']['median_daily_units_per_sku']} per SKU-day)",
        f"- **Promotions:** {summary_payload['dataset']['promo_share_pct']}% of days had `promo_flag=1` (mean uplift: {promo_uplift_pct:+.2f}%)",
        "",
        "## 1. Exploratory Data Analysis (EDA)",
        "![Sales Trends and Seasonality](figures/eda_sales_trends.png)",
        "",
        "![Distributions, Categories, and Correlations](figures/eda_categories_and_distributions.png)",
        "",
        "### Category Summary",
        "| Category | SKUs | Total Units Sold | Avg Daily Units / SKU | Avg Price |",
        "|---|---|---|---|---|",
    ]
    for c in summary_payload["category_summary"]:
        md_lines.append(
            f"| {c['category']} | {c['skus']} | {int(c['total_units']):,} | {c['avg_daily_units']:.2f} | {c['avg_price']:.2f} |"
        )

    md_lines.extend(
        [
            "",
            "## 2. Trained Model: Actual vs Predicted & Residuals",
            "![Actual vs Predicted and Residuals](figures/model_actual_vs_predicted.png)",
            "",
            "## 3. Feature Importance & SHAP Explainability",
            "![LightGBM Gain and SHAP Importance](figures/model_feature_importance_shap.png)",
            "",
            "| Rank | Feature | Mean \\|SHAP\\| (30d Units) |",
            "|---|---|---|",
        ]
    )
    for idx_s, f_row in enumerate(summary_payload["top_shap_features"], start=1):
        md_lines.append(f"| {idx_s} | `{f_row['feature']}` | {f_row['mean_abs_shap']:.2f} |")

    md_lines.extend(
        [
            "",
            "## 4. Baseline Comparison & Per-Category Error",
            "![Baseline vs LightGBM and Category WAPE](figures/model_baseline_and_category_comparison.png)",
            "",
        ]
    )
    (reports_dir / "eda_and_model_report.md").write_text("\n".join(md_lines), encoding="utf-8")

    return summary_payload
