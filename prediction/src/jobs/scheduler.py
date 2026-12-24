"""APScheduler integration and CLI entry points (Task 9)."""

from __future__ import annotations

import argparse
import logging
from typing import Any

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger

from src.config import AppSettings, EnvSettings, get_app_settings, get_env_settings
from src.data.loader import build_repository
from src.data.repository import Repository
from src.jobs.monitoring import evaluate_recent_drift
from src.training.forecast_job import run_forecast_and_recommend
from src.training.train import run_training_pipeline

logger = logging.getLogger(__name__)


def nightly_forecast_job(
    repo: Repository | None = None,
    settings: AppSettings | None = None,
    env: EnvSettings | None = None,
) -> dict[str, Any]:
    """Nightly job: refresh forecasts, recommendations, and drift monitoring."""
    env = env or get_env_settings()
    settings = settings or get_app_settings()
    repo = repo or build_repository(env=env, settings=settings)

    logger.info("Starting nightly forecast & recommendation refresh...")
    res = run_forecast_and_recommend(repo=repo, settings=settings, env=env)
    try:
        drift = evaluate_recent_drift(repo=repo, settings=settings, env=env, write_report=True)
        res["monitoring_alerts"] = drift.get("alerts", [])
    except Exception as exc:
        logger.warning("Monitoring skipped or failed: %s", exc)
    logger.info("Nightly refresh complete: %s", res)
    return res


def weekly_retrain_job(
    repo: Repository | None = None,
    settings: AppSettings | None = None,
    env: EnvSettings | None = None,
    optuna_trials: int | None = None,
) -> dict[str, Any]:
    """Weekly job: retrain candidate model, promote ONLY if better than active model."""
    env = env or get_env_settings()
    settings = settings or get_app_settings()
    repo = repo or build_repository(env=env, settings=settings)

    logger.info("Starting weekly retrain job (promote_if_better=True)...")
    meta = run_training_pipeline(
        repo=repo,
        settings=settings,
        env=env,
        optuna_trials=optuna_trials,
        promote_if_better=True,
        write_report=True,
    )
    logger.info(
        "Weekly retrain finished: version=%s promoted=%s reason=%s",
        meta["model_version"],
        meta["promoted"],
        meta["promotion_reason"],
    )
    # Refresh forecasts using active model (either promoted candidate or previous active model)
    forecast_res = run_forecast_and_recommend(repo=repo, settings=settings, env=env)
    return {"training": meta, "forecast": forecast_res}


def rollback_to_previous_model(repo: Repository) -> dict[str, Any] | None:
    """Rollback active model to the most recent prior model run."""
    runs = repo.list_model_runs(limit=10)
    active = repo.get_active_model_run()
    active_ver = active["model_version"] if active else None
    for run in runs:
        if run["model_version"] != active_ver:
            run["is_active"] = True
            repo.save_model_run(run)
            return run
    return None


def create_scheduler(
    repo: Repository | None = None,
    settings: AppSettings | None = None,
    env: EnvSettings | None = None,
) -> BackgroundScheduler:
    """Create configured APScheduler instance with nightly & weekly cron triggers."""
    settings = settings or get_app_settings()
    scheduler = BackgroundScheduler(timezone=settings.locale.timezone)

    scheduler.add_job(
        nightly_forecast_job,
        trigger=CronTrigger.from_crontab(settings.scheduler.nightly_forecast_cron, timezone=settings.locale.timezone),
        kwargs={"repo": repo, "settings": settings, "env": env},
        id="nightly_forecast_job",
        replace_existing=True,
    )
    scheduler.add_job(
        weekly_retrain_job,
        trigger=CronTrigger.from_crontab(settings.scheduler.weekly_retrain_cron, timezone=settings.locale.timezone),
        kwargs={"repo": repo, "settings": settings, "env": env},
        id="weekly_retrain_job",
        replace_existing=True,
    )
    return scheduler


def main() -> None:
    parser = argparse.ArgumentParser(description="Invexa Forecast CLI Runner")
    parser.add_argument(
        "command",
        choices=["audit", "train", "forecast", "weekly-retrain", "monitor", "learning-curve", "eda"],
        help="Job to execute",
    )
    parser.add_argument("--trials", type=int, default=None, help="Override Optuna trials")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    if args.command == "audit":
        from src.data.audit import write_data_audit_report
        from src.data.loader import load_kaggle_retail_csv

        env = get_env_settings()
        settings = get_app_settings()
        s, p, m = load_kaggle_retail_csv(
            env.csv_data_path,
            sku_granularity=settings.data.sku_granularity,
            default_lead_time_days=settings.recommendations.restock.default_lead_time_days,
        )
        write_data_audit_report(s, p, f"{env.reports_dir}/data_audit.md", raw_meta=m, settings=settings)
    elif args.command == "train":
        run_training_pipeline(optuna_trials=args.trials, promote_if_better=False)
    elif args.command == "forecast":
        nightly_forecast_job()
    elif args.command == "weekly-retrain":
        weekly_retrain_job(optuna_trials=args.trials)
    elif args.command == "monitor":
        evaluate_recent_drift(write_report=True)
    elif args.command == "learning-curve":
        from src.training.learning_curve import run_learning_curve_experiment

        run_learning_curve_experiment()
    elif args.command == "eda":
        from src.training.eda_and_viz import run_eda_and_model_visualization

        run_eda_and_model_visualization()


if __name__ == "__main__":
    main()
