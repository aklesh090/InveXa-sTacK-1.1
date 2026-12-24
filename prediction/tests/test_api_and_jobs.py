"""Tasks 8, 9, and 11 tests: FastAPI endpoints, OpenAPI docs, scheduler, promotion/rollback, and drift monitoring."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from src.api.main import create_app
from src.config import AppSettings, EnvSettings
from src.data.repository import InMemoryRepository
from src.jobs.monitoring import evaluate_recent_drift
from src.jobs.scheduler import create_scheduler, nightly_forecast_job, rollback_to_previous_model, weekly_retrain_job
from src.training.forecast_job import run_forecast_and_recommend
from src.training.train import run_training_pipeline
from tests.fixtures.synthetic_data import generate_synthetic_invexa_data


def test_api_endpoints_and_scheduler_end_to_end(tmp_path: Path) -> None:
    sales_df, products_df = generate_synthetic_invexa_data(
        n_products=10, n_days=420, seed=21, include_edge_cases=False
    )
    repo = InMemoryRepository(sales_df, products_df)
    settings = AppSettings()
    settings.modeling.horizons = [7, 30]
    settings.modeling.cv_folds = 2
    settings.modeling.cv_val_days = 42
    settings.modeling.test_window_days = 42
    settings.scheduler.enabled = False

    env = EnvSettings(
        data_source="csv",
        api_key="test-secret-key",
        artifacts_dir=str(tmp_path / "artifacts"),
        reports_dir=str(tmp_path / "reports"),
    )

    # Train initial model and run forecast + recommendations
    run_training_pipeline(
        repo=repo,
        settings=settings,
        env=env,
        optuna_trials=2,
        promote_if_better=True,
        write_report=True,
    )
    res = run_forecast_and_recommend(repo=repo, settings=settings, env=env)
    assert res["forecasts_written"] == 20  # 10 products x 2 horizons

    # Monitoring dry-run
    drift = evaluate_recent_drift(repo=repo, settings=settings, env=env, lookback_days=14, horizon=7)
    assert (tmp_path / "reports" / "monitoring_report.md").exists()
    assert drift["rolling_wape"] is not None

    # Nightly & weekly jobs + rollback check
    nightly_res = nightly_forecast_job(repo=repo, settings=settings, env=env)
    assert nightly_res["forecasts_written"] == 20

    weekly_res = weekly_retrain_job(repo=repo, settings=settings, env=env, optuna_trials=1)
    assert "promotion_reason" in weekly_res["training"]
    assert len(repo.list_model_runs()) >= 2
    rolled = rollback_to_previous_model(repo)
    assert rolled is not None

    # Scheduler creation
    sched = create_scheduler(repo=repo, settings=settings, env=env)
    assert len(sched.get_jobs()) == 2

    # FastAPI endpoints
    app = create_app(repo=repo, settings=settings, env=env, enable_scheduler=False)
    client = TestClient(app)

    # OpenAPI docs load
    assert client.get("/openapi.json").status_code == 200
    assert client.get("/docs").status_code == 200

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["model_loaded"] is True

    fc_one = client.get("/forecast/SYN_001?horizon=30")
    assert fc_one.status_code == 200
    assert fc_one.json()["product_id"] == "SYN_001"

    fc_bulk = client.get("/forecast?horizon=30")
    assert fc_bulk.status_code == 200
    assert len(fc_bulk.json()) == 10

    metrics = client.get("/model/metrics")
    assert metrics.status_code == 200
    assert "metrics" in metrics.json()

    explain = client.get("/explain/SYN_001")
    assert explain.status_code == 200
    assert "top_features" in explain.json()

    recs = client.get("/recommendations")
    assert recs.status_code == 200
    rec_list = recs.json()
    if rec_list:
        rec_id = rec_list[0]["id"]
        # Protected endpoint rejects missing API key
        unauth = client.post(f"/recommendations/{rec_id}/status", json={"status": "APPROVED"})
        assert unauth.status_code == 401
        auth = client.post(
            f"/recommendations/{rec_id}/status",
            json={"status": "APPROVED"},
            headers={"X-API-Key": "test-secret-key"},
        )
        assert auth.status_code == 200
        assert auth.json()["status"] == "APPROVED"

    # Train endpoint auth check
    assert client.post("/train").status_code == 401
