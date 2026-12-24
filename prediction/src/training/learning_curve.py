"""Learning-curve experiment (Section 8.4): accuracy vs history length."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd

from src.config import AppSettings, EnvSettings, get_app_settings, get_env_settings
from src.data.cleaning import clean_sales_data
from src.data.loader import build_repository
from src.data.repository import Repository
from src.features.build_features import build_features, build_horizon_targets
from src.models.lightgbm_model import predict_horizon_model, tune_and_train_horizon_model
from src.training.evaluate import compute_metrics, filter_eval_rows, make_time_splits


def run_learning_curve_experiment(
    repo: Repository | None = None,
    settings: AppSettings | None = None,
    env: EnvSettings | None = None,
    months_grid: list[int] | None = None,
    horizon: int = 30,
) -> pd.DataFrame:
    """Train on the last 3, 6, 9, 12, 18, 24 months (as available) and evaluate on a fixed test window.

    Writes `reports/learning_curve.png` and `reports/learning_curve.md`.
    """
    env = env or get_env_settings()
    settings = settings or get_app_settings()
    repo = repo or build_repository(env=env, settings=settings)
    months_grid = months_grid or [3, 6, 9, 12, 18, 24]

    sales_df = repo.get_sales()
    products_df = repo.get_products()
    clean_df, _ = clean_sales_data(sales_df, products_df=products_df)
    feat_df = build_features(
        clean_df,
        products_df=products_df,
        holiday_calendar_path=settings.locale.holiday_calendar_path,
    )
    tdf = build_horizon_targets(feat_df, horizons=[horizon])

    _, test_split = make_time_splits(
        tdf["date"],
        test_window_days=settings.modeling.test_window_days,
        cv_folds=1,
        cv_val_days=settings.modeling.cv_val_days,
    )
    eval_df = filter_eval_rows(tdf, test_split.eval_start, test_split.eval_end, horizon=horizon).copy()
    eval_df["actual"] = eval_df[f"target_h{horizon}"]

    min_dt = pd.Timestamp(tdf["date"].min()).normalize()
    available_days = (test_split.train_end - min_dt).days + 1
    cat_categories = {
        col: sorted(tdf[col].astype(str).unique().tolist())
        for col in ("product_id", "category_id")
        if col in tdf.columns
    }

    rows: list[dict[str, Any]] = []
    for m in months_grid:
        req_days = int(round(m * 30.4375))
        if req_days > available_days + 15:
            continue
        window_start = max(min_dt, test_split.train_end - pd.Timedelta(days=req_days - 1))
        sub_df = tdf[tdf["date"] >= window_start].copy()
        try:
            model = tune_and_train_horizon_model(
                feat_df=sub_df,
                cv_splits=[],
                train_end=test_split.train_end,
                horizon=horizon,
                n_trials=0,
                seed=settings.modeling.random_seed,
                quantiles=tuple(settings.modeling.quantiles),  # type: ignore[arg-type]
            )
        except ValueError:
            continue
        p, l, h_pred = predict_horizon_model(model, eval_df, cat_categories)
        scored = eval_df.copy()
        scored["forecast"] = p
        scored["forecast_low"] = l
        scored["forecast_high"] = h_pred
        metrics = compute_metrics(scored, horizon=horizon)
        rows.append(
            {
                "months": m,
                "train_start": window_start.strftime("%Y-%m-%d"),
                "train_end": test_split.train_end.strftime("%Y-%m-%d"),
                "wape": metrics["wape"],
                "mae": metrics["mae"],
                "bias": metrics["bias"],
            }
        )

    res_df = pd.DataFrame(rows)
    reports_dir = Path(env.reports_dir)
    reports_dir.mkdir(parents=True, exist_ok=True)

    # Plot PNG
    fig, ax = plt.subplots(figsize=(8, 4.5))
    if not res_df.empty:
        ax.plot(res_df["months"], res_df["wape"], marker="o", linewidth=2, color="#1f77b4")
        for _, r in res_df.iterrows():
            ax.annotate(f"{r['wape']:.3f}", (r["months"], r["wape"]), textcoords="offset points", xytext=(0, 7), ha="center", fontsize=8)
    ax.set_title(f"LightGBM Learning Curve ({horizon}-Day Horizon)")
    ax.set_xlabel("Training History Length (Months)")
    ax.set_ylabel("Held-Out Test WAPE (Lower is Better)")
    ax.grid(True, linestyle="--", alpha=0.4)
    fig.tight_layout()
    png_path = reports_dir / "learning_curve.png"
    fig.savefig(png_path, dpi=150)
    plt.close(fig)

    # Recommendation on minimum sufficient history
    recommendation = "Insufficient points evaluated."
    if not res_df.empty:
        best_row = res_df.loc[res_df["wape"].idxmin()]
        best_wape = float(best_row["wape"])
        within_2pct = res_df[res_df["wape"] <= best_wape * 1.02]
        min_sufficient = int(within_2pct["months"].min()) if not within_2pct.empty else int(best_row["months"])
        recommendation = (
            f"Best WAPE ({best_wape:.4f}) is achieved at **{int(best_row['months'])} months**. "
            f"**{min_sufficient} months** of history already reaches within 2% of the best observed WAPE on this dataset."
        )

    md_lines = [
        "# Learning Curve Report",
        "",
        f"- **Target Horizon:** {horizon} days",
        f"- **Held-out Test Window:** {test_split.eval_start.strftime('%Y-%m-%d')} to {test_split.eval_end.strftime('%Y-%m-%d')}",
        f"- **Chart:** `learning_curve.png`",
        "",
        "| History (Months) | Train Start | Train End | Test WAPE | Test MAE | Bias |",
        "|---|---|---|---|---|---|",
    ]
    for _, r in res_df.iterrows():
        md_lines.append(
            f"| {int(r['months'])} | {r['train_start']} | {r['train_end']} | {r['wape']:.4f} | {r['mae']:.2f} | {r['bias']:+.4f} |"
        )
    md_lines.extend(["", "## History Sufficiency Takeaway", recommendation, ""])
    (reports_dir / "learning_curve.md").write_text("\n".join(md_lines), encoding="utf-8")

    return res_df
