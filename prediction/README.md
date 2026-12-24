# Invexa Sales Prediction & Product Recommendation Service

Standalone Python forecasting and inventory recommendation microservice for **Invexa**, built from [PREDICTION_MODEL_SPEC.md](PREDICTION_MODEL_SPEC.md).

## Features
- **Strict leakage-free pipeline**: data cleaning (missing dates, stockout censoring, returns clipping, outlier capping, data-gap detection) + lagged/rolling/calendar/Indian festival features shifted strictly `<= t-1`.
- **Multi-horizon LightGBM + Baselines**: direct 7-, 14-, and 30-day point + quantile (`0.1` / `0.9`) forecasting, Optuna CV tuning (`tweedie` vs `regression`), automatic fallback to baselines if LightGBM does not beat the best baseline on WAPE, and cold-start / low-volume rules.
- **Deterministic Recommendation Engine**: trend classification (`Rising`, `Stable`, `Declining`), reorder-point restock quantities, same-category replacement candidates, and inventory alerts (`LIKELY_STOCKOUT`, `OVERSTOCK`, `DEAD_STOCK`, `DEMAND_SPIKE`) with SHAP-backed plain-English reasons.
- **MongoDB & CSV Support**: `Repository` interface with `MongoRepository` (collections: `sales_daily`, `products`, `forecasts`, `recommendations`, `model_runs`, `recommendation_feedback`) and CSV-backed `InMemoryRepository`.
- **FastAPI + APScheduler + Drift Monitoring**: REST endpoints with OpenAPI docs, nightly forecast refresh, weekly retrain-and-promote-if-better lifecycle, rollback helper, and rolling WAPE/bias drift alerts.

---

## Setup (Under 5 Minutes)

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
copy .env.example .env
```

### Environment Variables (`.env`)
| Variable | Default | Description |
|---|---|---|
| `DATA_SOURCE` | `csv` | `csv` (loads `CSV_DATA_PATH`) or `mongodb` |
| `CSV_DATA_PATH` | `retail_store_inventory.csv` | Path to CSV sales dataset |
| `MONGODB_URI` | `mongodb://localhost:27017` | MongoDB connection string |
| `MONGODB_DB` | `invexa` | MongoDB database name |
| `API_KEY` | `change-me-in-production` | Required `X-API-Key` for `POST /train` and `POST /recommendations/{id}/status` |
| `SETTINGS_PATH` | `config/settings.yaml` | Thresholds, horizons, and holiday calendar config |

---

## Running Jobs via CLI

```powershell
# 1. Data audit -> reports/data_audit.md
.\.venv\Scripts\python.exe -m src.jobs.scheduler audit

# 2. Train LightGBM vs baselines -> artifacts/ + reports/model_metrics.md
.\.venv\Scripts\python.exe -m src.jobs.scheduler train --trials 15

# 3. Learning curve experiment -> reports/learning_curve.md & .png
.\.venv\Scripts\python.exe -m src.jobs.scheduler learning-curve

# 4. Generate forecasts, recommendations & monitoring report
.\.venv\Scripts\python.exe -m src.jobs.scheduler forecast

# 5. Weekly retrain (promotes only if avg WAPE improves over active model)
.\.venv\Scripts\python.exe -m src.jobs.scheduler weekly-retrain --trials 15

# 6. Drift monitoring check -> reports/monitoring_report.md
.\.venv\Scripts\python.exe -m src.jobs.scheduler monitor
```

---

## Running the API Server

```powershell
.\.venv\Scripts\uvicorn.exe src.api.main:app --host 0.0.0.0 --port 8000
```
OpenAPI docs are available at `http://localhost:8000/docs`. See [docs/INTEGRATION.md](docs/INTEGRATION.md) for UI integration examples.

---

## Running Tests & Coverage

```powershell
.\.venv\Scripts\python.exe -m pytest --cov=src/data --cov=src/features --cov=src/recommend --cov-report=term-missing
```

---

## Configuration
All business thresholds, horizons (`[7, 14, 30]`), service-level `z=1.65`, default lead time (`7` days), trend cutoffs (`±15%`), cron schedules, and Indian festival dates (`config/holidays_in.yaml`) are configurable without code changes in `config/settings.yaml`.

---

## Troubleshooting
- **404 on `/forecast/{product_id}` after startup**: Run `train` and `forecast` once (or trigger `POST /train` with `X-API-Key`) to populate forecasts, or start with `DATA_SOURCE=mongodb` where nightly jobs persist results.
- **401 on `POST /train` or `POST /recommendations/{id}/status`**: Pass the `X-API-Key` header matching `API_KEY` in `.env`.
- **MongoDB connection errors**: Ensure MongoDB is running at `MONGODB_URI` or set `DATA_SOURCE=csv` for local file evaluation.
