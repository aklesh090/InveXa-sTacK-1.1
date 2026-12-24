# Invexa Sales Prediction & Product Recommendation Module: Build Specification

> Purpose of this file: a complete, agent-readable spec for building a demand forecasting and product recommendation module inside the **Invexa** inventory management system. Read it top to bottom. Build in the order given in Section 14. Do not skip the acceptance criteria.

---

## 1. Goal

Build a service that:

1. **Learns sales trends** from historical sales data of every product.
2. **Forecasts** future demand per product (next 7, 14 and 30 days).
3. **Classifies trend** per product: `Rising`, `Stable`, `Declining`.
4. **Recommends actions**:
   - **Restock**: products predicted to sell more than available stock.
   - **Replace / phase out**: declining, overstocked products, with a suggested replacement from the products predicted to sell more.
   - **Alerts**: likely stockouts, overstock, dead stock.
5. **Explains** every recommendation (why was this product flagged).
6. **Retrains** on a schedule so it keeps learning from new sales.

The module must integrate into Invexa as an independent Python service plus database tables that the Invexa dashboard reads.

---

## 2. Scope

**In scope:** data ingestion, cleaning, feature engineering, model training, evaluation, forecast generation, recommendation rules, REST API, scheduled retraining, tests, documentation.

**Out of scope (for v1):** automatic purchase-order placement, price optimization, multi-warehouse transfer logic, deep learning models.

---

## 3. Assumptions and Open Questions

The Invexa stack details were not provided. Agents must **detect or ask** before hardcoding anything.

| Item | Default assumption | Action |
|---|---|---|
| Backend of Invexa | Unknown | Inspect repo; write the ML service as a standalone Python service so it works with any backend |
| Database | Unknown (PostgreSQL / MySQL / MongoDB) | Put DB access behind a repository interface (Section 12); implement one concrete adapter after detecting the DB |
| Sales history available | Unknown | Run the data audit (Section 5.4) first |
| Number of products | Unknown | Audit decides model choice (Section 7.1) |
| Currency / locale | India (INR); festivals such as Diwali, Eid, Holi matter | Make holiday calendar configurable |

If any of the above cannot be determined from the repo, create a `QUESTIONS.md` listing the open questions instead of guessing.

---

## 4. Tech Stack for the ML Service

- **Language:** Python 3.10+
- **Data:** pandas, numpy
- **Model (primary):** LightGBM
- **Model (fallback / baseline):** Prophet (or statsmodels exponential smoothing) and a naive baseline
- **Evaluation:** scikit-learn metrics, custom WAPE
- **Explainability:** SHAP (or LightGBM built-in feature importance)
- **API:** FastAPI + Uvicorn
- **Scheduling:** APScheduler or cron calling a CLI entry point
- **Config:** pydantic-settings / `.env`
- **Testing:** pytest
- **Packaging:** `requirements.txt` or `pyproject.toml`, optional Dockerfile

---

## 5. Data Requirements

### 5.1 Required data (per product, per day)

| Field | Type | Required | Notes |
|---|---|---|---|
| `product_id` | string | Yes | Must be stable over time |
| `date` | date | Yes | One row per product per day (or per week) |
| `units_sold` | int | Yes | Net of returns/cancellations |
| `price` | float | Yes | Selling price on that day |
| `promo_flag` | 0/1 | Recommended | Discount or campaign active |
| `discount_pct` | float | Optional | |
| `stock_on_hand` | int | Yes | End-of-day stock; needed to detect stockouts |
| `category_id` | string | Yes | Needed for replacement suggestions |
| `cost_price` / `margin` | float | Recommended | Needed for scoring |
| `supplier_lead_time_days` | int | Recommended | Needed for restock timing |
| `incoming_stock` | int | Optional | Open purchase orders arriving |
| `created_at` (product) | date | Recommended | To detect new products |

External (optional, configurable): holiday/festival calendar, weather, local events.

### 5.2 How much data is needed

| History | Expected quality |
|---|---|
| < 3 months | Insufficient. Use moving average / reorder-point rules only |
| 6 months | Learns trend and momentum, not yearly seasonality |
| 12 months | Minimum for seasonality; good for steady sellers |
| **24 months** | **Recommended sweet spot** |
| 3+ years | Diminishing returns; old behavior may hurt |

Rules of thumb:
- Need roughly **30-50+ data points per product** (days or weeks) to forecast it individually. Products with less fall back to the category-level forecast (Section 7.3).
- A global model benefits from **hundreds+ of products**. With fewer than about 50 products, compare against per-product Prophet before choosing.

### 5.3 Data quality rules (must be enforced in code)

1. Fill missing dates per product with `units_sold = 0`, **except** days flagged as stockout (see below).
2. **Stockout detection:** a day with `stock_on_hand == 0` (or stock at start of day == 0) and `units_sold == 0` is a *censored* observation, not zero demand. Flag `is_stockout = 1`. Exclude these rows from the training target (or impute using a rolling average of non-stockout days).
3. Remove or cap extreme outliers (e.g., above the 99.5th percentile per product) and log how many were changed.
4. Returns/cancellations must be subtracted from `units_sold`; negative totals are clipped to 0.
5. Product IDs that were merged or renamed must be mapped to one ID; report unmapped duplicates.
6. Prices must be > 0; drop or fix invalid rows and log them.

### 5.4 Data audit (first deliverable)

Before modeling, produce `reports/data_audit.md` containing:
- Number of products, date range, rows per product (min / median / max)
- Percentage of missing dates, stockout days, zero-sales days
- Number of products by history length bucket (<30 days, 30-90, 90-180, 180-365, 365+)
- Distribution of daily sales (intermittent vs. smooth demand)
- Data quality issues found and how each is handled
- **Recommendation:** which model tier from Section 7.1 applies

---

## 6. Feature Engineering

Build features **only from information available before the prediction date** (no leakage). All lags and rolling windows must be shifted so that day `t` features use data up to `t-1`.

| Group | Features |
|---|---|
| Lags | `units_sold` lag 1, 7, 14, 21, 28 |
| Rolling stats | mean/std/max of `units_sold` over 7, 14, 28, 56 days (shifted by 1) |
| Momentum / trend | `mean_7 / mean_28`, `mean_14 / mean_56`, slope of last 28 days (linear regression) |
| Calendar | day of week, day of month, week of year, month, is_weekend, is_month_start/end, days_to_next_holiday, is_holiday, festival_season flag |
| Price | price, price change vs. 7-day average, discount_pct, promo_flag, days since last promo |
| Inventory | stock_on_hand, days_of_stock_cover (stock / mean_28), recent stockout count (last 28 days) |
| Product | category_id (categorical), product age in days, avg price band, margin |
| Cross-product | category rolling mean sales, product share of category sales |

Categorical features (`product_id`, `category_id`) are passed as LightGBM categorical type, not one-hot encoded.

---

## 7. Modeling

### 7.1 Model tiers (choose based on the data audit)

| Tier | Condition | Model |
|---|---|---|
| A | Under 3 months of data or under 30 points per product | Moving average + reorder-point rules (no ML) |
| B | 3-12 months, or fewer than 50 products | Per-product Prophet / exponential smoothing, compared against LightGBM |
| **C (target)** | 12+ months and 50+ products | **Global LightGBM** |

The system should be built so the **same interface** serves all tiers, and the tier can be selected per product group by validation score.

### 7.2 Primary model: global LightGBM

- **Target:** units sold over the next `h` days, for horizons `h` in {7, 14, 30}. Train one model per horizon (direct multi-horizon strategy), or one model with `horizon` as a feature. Pick one and document why.
- **Objective:** try `tweedie` (good for count data with many zeros) and `regression` (L2 / L1); keep the best by validation WAPE.
- **Quantile outputs:** additionally train models with `objective="quantile"` at alpha 0.1 and 0.9 to produce a **prediction interval** (`forecast_low`, `forecast_high`).
- **Hyperparameters to tune** (with time-series CV, e.g., Optuna, max 50 trials): `num_leaves`, `learning_rate`, `n_estimators` (with early stopping), `min_child_samples`, `feature_fraction`, `bagging_fraction`, `lambda_l1`, `lambda_l2`.
- **Why this model:** handles non-linear interactions (weekend x promo x festival), supports many products in one model, trains in minutes on CPU, handles missing values, and provides feature importance. Gradient-boosted trees performed very strongly in retail forecasting benchmarks such as the M5 competition.

### 7.3 Fallbacks

- **New products** (history below the minimum, default 28 days): forecast = rolling average of the product's own sales (if any) blended with the category average; mark `confidence = "low"`.
- **Very low volume products** (average below about 1 unit per 14 days): use a simple reorder-point rule (Croston-style intermittent demand or fixed min/max), not the ML model.

### 7.4 Baselines (required for comparison)

1. Naive: next 7 days = last 7 days.
2. Seasonal naive: same period last year (if 12+ months exist).
3. 28-day moving average.
4. Per-product Prophet (on a sample of products).

The LightGBM model is only accepted if it beats the best baseline (Section 8).

---

## 8. Training and Evaluation Protocol

### 8.1 Splitting (time-based only, never random)

- **Final test set:** the most recent 4-8 weeks. Never used for tuning.
- **Validation:** rolling-origin (expanding window) cross-validation with at least 3 folds before the test window.
- Training must never see data from after the fold's cutoff date.

### 8.2 Metrics

| Metric | Definition | Use |
|---|---|---|
| **WAPE** (primary) | sum(abs(actual - forecast)) / sum(actual) | Overall accuracy, robust to zeros |
| MAE | mean absolute error | Unit-level error |
| RMSE | | Penalizes large misses |
| Bias | sum(forecast - actual) / sum(actual) | Systematic over/under-forecasting |
| Interval coverage | share of actuals inside [low, high] | Should be near 80% for 10/90 quantiles |
| Trend accuracy | share of products whose Rising/Stable/Declining label matches actual next-period direction | Business-relevant |

Report metrics overall, per category, and per volume bucket (high / medium / low sellers).

### 8.3 Acceptance thresholds

- LightGBM WAPE must be **lower than the best baseline** on the test window, otherwise fall back to the baseline for that product group and report it.
- Absolute WAPE targets are data-dependent. Do **not** invent a target; report the achieved numbers. As a rough expectation, steady sellers often land at 20-40% WAPE at product level, and aggregate (category) level is considerably lower.
- Bias must be within +/-10% overall.

### 8.4 Learning curve experiment (required deliverable)

Train on the last 3, 6, 9, 12, 18 and 24 months (as available) and evaluate on the same held-out window. Output `reports/learning_curve.png` and `reports/learning_curve.md`. This tells the user how much data is actually enough for their business.

---

## 9. Recommendation Engine

Runs after forecasts are generated. Pure, deterministic, unit-testable functions (no ML inside).

### 9.1 Trend classification

```
growth = forecast_30d / max(actual_last_30d, epsilon) - 1
Rising     if growth >= +15%
Declining  if growth <= -15%
Stable     otherwise
```
Thresholds must be configurable. Require minimum volume (default: at least 10 units in last 30 days) before labeling; otherwise label `Insufficient data`.

### 9.2 Restock recommendation

```
lead_time_demand = forecast_per_day * supplier_lead_time_days
safety_stock     = z * std_daily_demand * sqrt(supplier_lead_time_days)   # z default 1.65 (95%)
reorder_point    = lead_time_demand + safety_stock
available        = stock_on_hand + incoming_stock

if available < reorder_point:
    recommended_qty = forecast_30d + safety_stock - available   (min 0, rounded up)
    action = "Restock"
```
Include `days_until_stockout = available / forecast_per_day`. If this is below lead time, mark priority `High`.

### 9.3 Replace / phase-out recommendation

A product is a **replacement candidate** when ALL are true (thresholds configurable):
- Trend is `Declining`
- `days_of_stock_cover` > 60 (overstocked) **or** no sales growth for 8+ weeks
- Margin below its category median **or** forecast revenue below category median

Suggested replacement = the product in the **same category** with the highest:

```
score = forecast_30d * unit_margin - holding_cost_estimate
```
restricted to products with trend `Rising` and `confidence != low`. Return the top 3 with scores.

Output also: suggested action for the old product (`stop reordering`, `discount to clear`, `bundle`), chosen by simple rules from stock cover and margin.

### 9.4 Alerts

- `LIKELY_STOCKOUT`: days_until_stockout < lead time
- `OVERSTOCK`: days_of_stock_cover > 90
- `DEAD_STOCK`: no sales in last 60 days and stock > 0
- `DEMAND_SPIKE`: forecast_7d > 2x recent weekly average

### 9.5 Explanations

Every recommendation carries a `reasons` list of human-readable strings generated from data and SHAP/feature importance, e.g.:
- "Sales grew 32% over the last 3 weeks"
- "Forecast demand 420 units vs. 150 in stock, lead time 7 days"
- "December seasonality historically increases sales by about 25%"

---

## 10. Output Contract

### 10.1 Forecast record (stored in `forecasts` table)

```json
{
  "product_id": "P102",
  "generated_at": "2026-12-16T02:00:00+05:30",
  "model_version": "lgbm_v1_2026-12-16",
  "horizon_days": 30,
  "forecast": 420,
  "forecast_low": 340,
  "forecast_high": 510,
  "actual_last_30d": 310,
  "trend": "Rising",
  "growth_pct": 35.5,
  "confidence": "high"
}
```

### 10.2 Recommendation record (stored in `recommendations` table)

```json
{
  "product_id": "P087",
  "generated_at": "2026-12-16T02:00:00+05:30",
  "type": "REPLACE",
  "priority": "Medium",
  "suggested_action": "Stop reordering and discount to clear stock",
  "replacement_candidates": [
    {"product_id": "P102", "score": 8400.0, "forecast_30d": 420}
  ],
  "reasons": [
    "Forecast demand fell 45% vs. last 30 days",
    "Stock cover is 140 days",
    "Margin is below the category median"
  ],
  "status": "PENDING"
}
```
`status` values: `PENDING`, `APPROVED`, `DISMISSED`, `APPLIED`. Dismiss/approve feedback is stored for later analysis.

---

## 11. API Specification (FastAPI)

| Method | Path | Description |
|---|---|---|
| GET | `/health` | Service and model status, model version, last training time |
| GET | `/forecast/{product_id}?horizon=30` | Forecast with interval and trend for one product |
| GET | `/forecast?category_id=&trend=` | Bulk forecasts with filters |
| GET | `/recommendations?type=&priority=&status=` | List recommendations |
| POST | `/recommendations/{id}/status` | Set APPROVED / DISMISSED / APPLIED |
| POST | `/train` | Trigger retraining (protected; async job) |
| GET | `/model/metrics` | Latest evaluation metrics and baseline comparison |
| GET | `/explain/{product_id}` | Top features / reasons behind the latest forecast |

Requirements: pydantic request/response models, consistent error format, API-key auth on write/train endpoints, OpenAPI docs enabled.

---

## 12. Database Design

Use migrations appropriate to Invexa's DB. Logical tables:

- `sales_daily` (read-only source: product_id, date, units_sold, price, promo_flag, stock_on_hand)
- `products` (product_id, name, category_id, cost_price, margin, supplier_lead_time_days, created_at)
- `forecasts` (Section 10.1 fields; unique on product_id + generated_at + horizon)
- `recommendations` (Section 10.2 fields)
- `model_runs` (model_version, trained_at, train_range, metrics_json, artifact_path, is_active)
- `recommendation_feedback` (recommendation_id, user_action, timestamp)

Implement a `Repository` interface with methods like `get_sales(start, end)`, `get_products()`, `save_forecasts()`, `save_recommendations()`, `save_model_run()` so the ML code is independent of the database engine.

---

## 13. Project Structure

```
invexa-forecast/
├── README.md
├── QUESTIONS.md                # open questions if stack is unclear
├── pyproject.toml
├── .env.example
├── config/
│   └── settings.yaml           # thresholds, horizons, holiday calendar path
├── src/
│   ├── data/
│   │   ├── repository.py       # DB interface + adapter(s)
│   │   ├── loader.py
│   │   └── cleaning.py         # Section 5.3 rules
│   ├── features/
│   │   └── build_features.py   # Section 6
│   ├── models/
│   │   ├── baselines.py
│   │   ├── lightgbm_model.py
│   │   ├── prophet_model.py
│   │   └── registry.py         # save/load/versioning
│   ├── training/
│   │   ├── train.py
│   │   ├── evaluate.py         # Section 8 metrics
│   │   └── learning_curve.py
│   ├── recommend/
│   │   ├── trend.py
│   │   ├── restock.py
│   │   ├── replace.py
│   │   ├── alerts.py
│   │   └── explain.py
│   ├── api/
│   │   ├── main.py
│   │   └── schemas.py
│   └── jobs/
│       └── scheduler.py        # nightly forecast, weekly retrain
├── tests/
├── reports/                    # data_audit.md, metrics, learning curve
├── notebooks/                  # optional EDA
└── Dockerfile
```

---

## 14. Build Plan for Agents (execute in order)

Each task lists acceptance criteria. An agent should not start the next task until the current one passes.

### Task 1: Discovery and data audit
- Inspect the Invexa repo; identify backend, DB, and where sales/stock/product data lives.
- Create `QUESTIONS.md` for anything unknown.
- Implement the repository adapter for the detected DB; if sales data is not available, create a synthetic data generator (`tests/fixtures`) with seasonality, promos, and stockouts for development.
- **Done when:** `reports/data_audit.md` is generated and recommends a model tier.

### Task 2: Cleaning and dataset builder
- Implement Section 5.3 rules in `cleaning.py` with unit tests (stockout flagging, missing dates, outliers, returns).
- **Done when:** tests pass and a cleaned dataset is produced with a data-quality summary.

### Task 3: Feature engineering
- Implement Section 6 with strict no-leakage guarantees.
- **Done when:** a test proves features for date `t` do not change if data after `t-1` is altered.

### Task 4: Baselines and evaluation harness
- Implement baselines, time-based splits, and all Section 8.2 metrics.
- **Done when:** baseline metrics report is produced on the test window.

### Task 5: LightGBM model
- Train point models (7/14/30 day) and quantile models; tune with time-series CV; save versioned artifacts.
- **Done when:** the model beats the best baseline on WAPE, or a documented fallback decision is recorded; the metrics report includes per-category and per-volume-bucket results.

### Task 6: Learning-curve experiment
- Implement Section 8.4.
- **Done when:** `reports/learning_curve.md` states how much history is enough for this dataset.

### Task 7: Recommendation engine
- Implement Section 9 as pure functions with thorough unit tests (edge cases: zero sales, zero stock, new products, missing lead time).
- **Done when:** given a fixture of forecasts and stock, outputs match hand-computed expected values.

### Task 8: Persistence and API
- Create DB migrations/tables; implement Section 11 endpoints.
- **Done when:** endpoint tests pass and OpenAPI docs load.

### Task 9: Scheduling and model lifecycle
- Nightly: refresh forecasts and recommendations. Weekly (configurable): retrain, compare the new model with the active one on the latest window, and **promote only if it is better**; keep the previous model for rollback.
- **Done when:** a dry run executes end to end and logs model promotion decisions.

### Task 10: Dashboard integration hooks
- Provide the response shapes and an integration guide `docs/INTEGRATION.md` for Invexa's UI: trend chart per product, restock list, replacement cards, alert badges, approve/dismiss buttons.
- **Done when:** the guide contains example requests/responses for each UI element.

### Task 11: Monitoring and documentation
- Log forecast vs. actual daily; compute rolling WAPE and bias per category; raise an alert when WAPE degrades by more than a configured percentage versus the validation baseline (drift).
- Write `README.md` (setup, run, retrain, config, troubleshooting).
- **Done when:** a monitoring report is generated from the last N days of forecasts vs. actuals.

---

## 15. Edge Cases Checklist

| Situation | Required handling |
|---|---|
| Stockout days | Flag; exclude from target; never read as zero demand |
| New product | Category-based fallback, low confidence |
| Discontinued product | Exclude from forecasts after N days with no stock and no sales |
| Very low volume | Reorder-point rule, not ML |
| Promo or price change | Feature inputs; forecast should be re-run when a planned promo is entered |
| One-off spike (viral, bulk order) | Outlier cap in training; allow manual override of the forecast |
| Product ID merge/rename | Mapping table; fail loudly on unmapped duplicates |
| Missing lead time | Use configurable default (e.g., 7 days) and mark in reasons |
| Data gap (system outage) | Detect and exclude gap days from training |

---

## 16. Non-Functional Requirements

- Forecasting all products completes in under 60 seconds per 5,000 SKUs on a standard CPU server.
- Training completes in under 30 minutes at that scale.
- Reproducible: fixed random seeds, pinned dependencies, model and data version recorded in `model_runs`.
- No secrets in code; use environment variables.
- Test coverage of at least 80% on `data/`, `features/`, and `recommend/`.
- Everything configurable (thresholds, horizons, lead-time default) via `config/settings.yaml`.

---

## 17. Risks and Honest Limitations

- Forecasts are **probabilistic guidance, not certainty**. Always show the interval and confidence.
- Accuracy depends on data quality and history length; with under 6-12 months of data, expect weak seasonal accuracy.
- Accuracy varies by product: steady sellers forecast well, erratic ones do not.
- The model cannot foresee unprecedented events (new competitor, supply shock).
- Replacement suggestions rely on same-category similarity; they do not know about brand, supplier or customer-fit constraints. Keep a human approval step initially, and automate only low-risk actions after the recommendations have proven better than manual decisions over 1-2 months.

---

## 18. Definition of Done (whole project)

1. `reports/data_audit.md`, `reports/model_metrics.md`, `reports/learning_curve.md` exist and are filled with real results.
2. The chosen model beats the best baseline on the held-out window (or the fallback is documented).
3. Nightly job writes forecasts and recommendations to the database.
4. API endpoints work and are documented.
5. Every recommendation includes reasons.
6. Tests pass; README lets a new developer run everything in under 30 minutes.
7. Monitoring compares forecasts with actual sales and flags drift.
