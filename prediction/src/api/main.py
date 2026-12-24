"""FastAPI service exposing Invexa forecasting, recommendations, training, and explanations (Section 11)."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from src.api.schemas import (
    ExplainResponse,
    ForecastRecord,
    HealthResponse,
    RecommendationRecord,
    RecommendationStatusUpdate,
    TrainTriggerResponse,
)
from src.config import AppSettings, EnvSettings, get_app_settings, get_env_settings
from src.data.loader import build_repository
from src.data.repository import Repository
from src.jobs.scheduler import create_scheduler, weekly_retrain_job


def create_app(
    repo: Repository | None = None,
    settings: AppSettings | None = None,
    env: EnvSettings | None = None,
    enable_scheduler: bool | None = None,
) -> FastAPI:
    """Create configured FastAPI app (supports injecting InMemoryRepository/mongomock in tests)."""
    app_env = env or get_env_settings()
    app_settings = settings or get_app_settings()
    app_repo = repo or build_repository(env=app_env, settings=app_settings)
    sched_enabled = (
        enable_scheduler if enable_scheduler is not None else app_settings.scheduler.enabled
    )

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI):
        scheduler = None
        if sched_enabled:
            scheduler = create_scheduler(repo=app_repo, settings=app_settings, env=app_env)
            scheduler.start()
        app_instance.state.scheduler = scheduler
        yield
        if scheduler is not None:
            scheduler.shutdown(wait=False)

    app = FastAPI(
        title="Invexa Sales Prediction & Recommendation API",
        version="0.1.0",
        description="Demand forecasting, trend classification, restock/replace recommendations, and explainability.",
        lifespan=lifespan,
    )
    app.state.repo = app_repo
    app.state.settings = app_settings
    app.state.env = app_env

    @app.exception_handler(HTTPException)
    async def http_exception_handler(_: Request, exc: HTTPException) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": {"code": exc.status_code, "message": str(exc.detail)}},
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(_: Request, exc: Exception) -> JSONResponse:
        return JSONResponse(
            status_code=500,
            content={"error": {"code": 500, "message": str(exc)}},
        )

    def verify_api_key(x_api_key: str | None = Header(default=None, alias="X-API-Key")) -> None:
        if x_api_key != app_env.api_key:
            raise HTTPException(status_code=401, detail="Invalid or missing X-API-Key")

    @app.get("/health", response_model=HealthResponse, tags=["System"])
    def health() -> HealthResponse:
        active = app_repo.get_active_model_run()
        return HealthResponse(
            status="ok",
            model_loaded=active is not None,
            model_version=active.get("model_version") if active else None,
            last_trained_at=active.get("trained_at") if active else None,
        )

    @app.get("/forecast/{product_id}", response_model=ForecastRecord, tags=["Forecasts"])
    def get_product_forecast(
        product_id: str,
        horizon: int = Query(default=30, description="Forecast horizon in days (7, 14, or 30)"),
    ) -> dict[str, Any]:
        rows = app_repo.get_forecasts(product_id=product_id, horizon_days=horizon, latest_only=True)
        if not rows:
            raise HTTPException(
                status_code=404,
                detail=f"Forecast not found for product_id='{product_id}' and horizon={horizon}",
            )
        return rows[0]

    @app.get("/forecast", response_model=list[ForecastRecord], tags=["Forecasts"])
    def list_forecasts(
        category_id: str | None = Query(default=None),
        trend: str | None = Query(default=None),
        horizon: int | None = Query(default=None),
    ) -> list[dict[str, Any]]:
        return app_repo.get_forecasts(
            category_id=category_id,
            trend=trend,
            horizon_days=horizon,
            latest_only=True,
        )

    @app.get("/recommendations", response_model=list[RecommendationRecord], tags=["Recommendations"])
    def list_recommendations(
        type: str | None = Query(default=None),
        priority: str | None = Query(default=None),
        status: str | None = Query(default=None),
        product_id: str | None = Query(default=None),
    ) -> list[dict[str, Any]]:
        return app_repo.get_recommendations(
            rec_type=type, priority=priority, status=status, product_id=product_id
        )

    @app.post(
        "/recommendations/{rec_id}/status",
        response_model=RecommendationRecord,
        dependencies=[Depends(verify_api_key)],
        tags=["Recommendations"],
    )
    def update_recommendation_status(
        rec_id: str, payload: RecommendationStatusUpdate
    ) -> dict[str, Any]:
        updated = app_repo.update_recommendation_status(rec_id, payload.status)
        if updated is None:
            raise HTTPException(status_code=404, detail=f"Recommendation '{rec_id}' not found")
        return updated

    @app.post(
        "/train",
        response_model=TrainTriggerResponse,
        status_code=202,
        dependencies=[Depends(verify_api_key)],
        tags=["Training"],
    )
    def trigger_training(background_tasks: BackgroundTasks) -> TrainTriggerResponse:
        background_tasks.add_task(
            weekly_retrain_job,
            repo=app_repo,
            settings=app_settings,
            env=app_env,
        )
        return TrainTriggerResponse(
            status="accepted",
            message="Retraining and forecast refresh scheduled in background.",
        )

    @app.get("/model/metrics", tags=["Training"])
    def get_model_metrics() -> dict[str, Any]:
        active = app_repo.get_active_model_run()
        if active is None:
            raise HTTPException(status_code=404, detail="No trained model run recorded yet")
        return {
            "model_version": active["model_version"],
            "trained_at": active["trained_at"],
            "train_range": active.get("train_range"),
            "test_range": active.get("test_range"),
            "metrics": active.get("metrics_json", {}),
        }

    @app.get("/explain/{product_id}", response_model=ExplainResponse, tags=["Explainability"])
    def explain_product(product_id: str) -> dict[str, Any]:
        rows = app_repo.get_forecasts(product_id=product_id, horizon_days=30, latest_only=True)
        if not rows:
            rows = app_repo.get_forecasts(product_id=product_id, latest_only=True)
        if not rows:
            raise HTTPException(
                status_code=404, detail=f"No forecast explanation found for product_id='{product_id}'"
            )
        rec = rows[0]
        return {
            "product_id": rec["product_id"],
            "model_version": rec["model_version"],
            "generated_at": rec["generated_at"],
            "trend": rec["trend"],
            "reasons": rec.get("reasons", []),
            "top_features": rec.get("top_features", []),
        }

    return app


app = create_app()
