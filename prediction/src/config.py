"""Configuration loading from environment variables and YAML settings."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class LocaleConfig(BaseModel):
    country: str = "IN"
    currency: str = "INR"
    timezone: str = "Asia/Kolkata"
    holiday_calendar_path: str = "config/holidays_in.yaml"


class DataConfig(BaseModel):
    sku_granularity: str = "store_product"
    outlier_percentile: float = 0.995
    min_history_days: int = 28
    very_low_volume_14d_threshold: float = 1.0
    discontinued_inactive_days: int = 90
    system_outage_zero_fraction: float = 0.98


class TierThresholdsConfig(BaseModel):
    min_months_tier_b: int = 3
    min_months_tier_c: int = 12
    min_products_tier_c: int = 50
    min_points_per_product: int = 30


class ModelingConfig(BaseModel):
    horizons: list[int] = Field(default_factory=lambda: [7, 14, 30])
    strategy: str = "direct"
    test_window_days: int = 42
    cv_folds: int = 3
    cv_val_days: int = 28
    optuna_trials: int = 25
    quantiles: list[float] = Field(default_factory=lambda: [0.1, 0.9])
    random_seed: int = 42
    tier_thresholds: TierThresholdsConfig = Field(default_factory=TierThresholdsConfig)


class TrendRecConfig(BaseModel):
    rising_growth_pct: float = 15.0
    declining_growth_pct: float = -15.0
    min_last_30d_units: int = 10


class RestockRecConfig(BaseModel):
    service_level_z: float = 1.65
    default_lead_time_days: int = 7


class ReplaceRecConfig(BaseModel):
    min_stock_cover_days: int = 60
    no_growth_weeks: int = 8
    holding_cost_rate_monthly: float = 0.02
    top_n_candidates: int = 3


class AlertsRecConfig(BaseModel):
    overstock_days: int = 90
    dead_stock_no_sales_days: int = 60
    demand_spike_multiplier: float = 2.0


class RecommendationsConfig(BaseModel):
    trend: TrendRecConfig = Field(default_factory=TrendRecConfig)
    restock: RestockRecConfig = Field(default_factory=RestockRecConfig)
    replace: ReplaceRecConfig = Field(default_factory=ReplaceRecConfig)
    alerts: AlertsRecConfig = Field(default_factory=AlertsRecConfig)


class SchedulerConfig(BaseModel):
    enabled: bool = True
    nightly_forecast_cron: str = "0 2 * * *"
    weekly_retrain_cron: str = "0 3 * * 0"


class MonitoringConfig(BaseModel):
    rolling_window_days: int = 14
    wape_drift_alert_pct: float = 20.0
    max_abs_bias_pct: float = 10.0


class AppSettings(BaseModel):
    locale: LocaleConfig = Field(default_factory=LocaleConfig)
    data: DataConfig = Field(default_factory=DataConfig)
    modeling: ModelingConfig = Field(default_factory=ModelingConfig)
    recommendations: RecommendationsConfig = Field(default_factory=RecommendationsConfig)
    scheduler: SchedulerConfig = Field(default_factory=SchedulerConfig)
    monitoring: MonitoringConfig = Field(default_factory=MonitoringConfig)


class EnvSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    mongodb_uri: str = "mongodb://localhost:27017"
    mongodb_db: str = "invexa"
    data_source: str = "csv"
    csv_data_path: str = "retail_store_inventory.csv"
    api_key: str = "change-me-in-production"
    settings_path: str = "config/settings.yaml"
    artifacts_dir: str = "artifacts"
    reports_dir: str = "reports"
    log_level: str = "INFO"
    random_seed: int = 42


def load_yaml_settings(path: str | Path = "config/settings.yaml") -> AppSettings:
    """Load structured YAML configuration with defaults."""
    cfg_path = Path(path)
    if not cfg_path.exists():
        return AppSettings()
    with cfg_path.open("r", encoding="utf-8") as fh:
        raw: dict[str, Any] = yaml.safe_load(fh) or {}
    return AppSettings.model_validate(raw)


@lru_cache(maxsize=1)
def get_env_settings() -> EnvSettings:
    return EnvSettings()


@lru_cache(maxsize=1)
def get_app_settings(path: str | None = None) -> AppSettings:
    env = get_env_settings()
    return load_yaml_settings(path or env.settings_path)
