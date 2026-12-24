"""Pydantic request/response schemas for Invexa Forecast API (Section 11)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str
    model_loaded: bool
    model_version: str | None = None
    last_trained_at: str | None = None


class ForecastRecord(BaseModel):
    product_id: str
    generated_at: str
    model_version: str
    horizon_days: int
    forecast: float
    forecast_low: float
    forecast_high: float
    actual_last_30d: float
    trend: str
    growth_pct: float
    confidence: str


class ReplacementCandidate(BaseModel):
    product_id: str
    score: float
    forecast_30d: float


class RecommendationRecord(BaseModel):
    id: str
    product_id: str
    generated_at: str
    type: str
    priority: str
    suggested_action: str
    recommended_qty: int | None = None
    alert_code: str | None = None
    replacement_candidates: list[ReplacementCandidate] = Field(default_factory=list)
    reasons: list[str]
    status: str


class RecommendationStatusUpdate(BaseModel):
    status: Literal["APPROVED", "DISMISSED", "APPLIED"]


class TrainTriggerResponse(BaseModel):
    status: str
    message: str


class FeatureImpact(BaseModel):
    feature: str
    value: Any
    shap_impact: float


class ExplainResponse(BaseModel):
    product_id: str
    model_version: str
    generated_at: str
    trend: str
    reasons: list[str]
    top_features: list[FeatureImpact]
