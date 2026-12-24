# Invexa Forecast & Recommendation User Guide

> **Who this guide is for:** Store managers, inventory planners, and developers using **Invexa Forecast** for the first time—no Machine Learning or Data Science background required.

---

## Part 1: Understanding What the System Does

Invexa Forecast reads your historical daily sales and stock levels, learns how each product sells, and produces **three things every day**:

1. **Demand Forecasts** — How many units each product (`SKU`) is expected to sell over the next **7, 14, and 30 days**, along with a realistic low–high range.
2. **Trend Labels** — Whether each product is **`Rising`**, **`Stable`**, or **`Declining`**.
3. **Actionable Recommendations + Plain-English Reasons** — Exactly what to **Restock**, what to **Replace / Phase Out**, and which * *Alerts** need urgent attention—plus *why*.

### Key Terms Explained Simply

| Term | Plain-English Meaning | Example |
|---|---|---|
| **`product_id` (SKU)** | The item being forecasted. With store-level data (`retail_store_inventory.csv`), it combines store + product as `S001::P0001`. | `S001::P0001` |
| **`forecast`** | Expected total units sold over the next `horizon_days` (7, 14, or 30 days). | `4,120` units in next 30d |
| **`forecast_low` / `forecast_high`** | **80% prediction interval**. Actual sales should land between `low` and `high` roughly 8 out of 10 times. Use `high` for safety planning on volatile items. | `[3,480, 4,890]` |
| **`confidence`** | `high` (90+ days history), `medium` (28–89 days), or `low` (brand-new `<28` days or very slow `<1` unit/14d item using category/rule fallbacks). | `high` |
| **`trend` & `growth_pct`** | Compares next 30-day `forecast` vs `actual_last_30d`: **`Rising`** (`>= +15%`), **`Declining`** (`<= -15%`), **`Stable`** (between `-15%` and `+15%`), or **`Insufficient data`** (`< 10` units sold in last 30 days). | `Rising (+17.4%)` |
| **WAPE (Error %)** | Total units missed divided by total actual units sold. **Accuracy = `100% − WAPE`**. (e.g., `12.07%` WAPE = **87.93% accuracy**). | `0.1207` (12.07%) |
| **Bias** | Tells you if the model tends to guess too high (`+`) or too low (`−`). Healthy target is within **`±10%`**. | `-0.0036` (-0.36%) |
| **SHAP (`reasons`)** | Breaks down which clues (recent sales speed, season, price, holiday) pushed the forecast up or down. | *"7-day sales average increases demand..."* |

### How Recommendations Are Calculated

- **`RESTOCK`**: Triggered when `stock_on_hand + incoming_stock` falls below the **Reorder Point** (`lead-time demand + 95% safety stock`).
  - **Recommended order quantity** = `forecast_30d + safety_stock − available` (rounded up).
  - Marked **`High`** priority if stock will run out sooner than your supplier's lead time (`7` days by default).
- **`REPLACE`**: Triggered when a product is **`Declining`**, overstocked (`> 60` days of stock cover) or stagnant (`8+` weeks without growth), **and** underperforming its category median on margin or forecast revenue. Suggests the **Top 3 `Rising` products** in the same category ranked by expected profit minus holding cost.
- **`ALERT`**:
  - `LIKELY_STOCKOUT`: You will run out of stock before a new order can arrive (`days_until_stockout < lead_time_days`).
  - `OVERSTOCK`: More than `90` days of inventory sitting on shelves.
  - `DEAD_STOCK`: `0` units sold in the last `60` days while stock `> 0`.
  - `DEMAND_SPIKE`: Next 7-day forecast is more than `2x` your recent weekly average.

---

## Part 2: First-Time Setup (5 Minutes)

1. **Create and activate the Python environment** (already done if `.venv` exists):
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -e ".[dev]"
   ```
2. **Create your `.env` file** from the template:
   ```powershell
   copy .env.example .env
   ```
3. **Check key settings in `.env`:**
   - `DATA_SOURCE=csv` (reads `CSV_DATA_PATH=retail_store_inventory.csv` in memory) **or** `DATA_SOURCE=mongodb` (persists everything in MongoDB).
   - `API_KEY=change-me-in-production` (change this to a private key for production).

---

## Part 3: Step-by-Step Usage Workflow

### Way 1: Using the Web API & Interactive Docs (Recommended)

1. **Start the server** in Terminal 1:
   ```powershell
   .\.venv\Scripts\uvicorn.exe src.api.main:app --host 0.0.0.0 --port 8000
   ```
2. **Open Swagger UI** in your browser: `http://localhost:8000/docs`.
3. **Train the model (required once on startup when using `DATA_SOURCE=csv`):**
   - Expand **`POST /train`** → click **Try it out**.
   - Type your `API_KEY` (default `change-me-in-production`) into the **`X-API-Key`** field → click **Execute**.
   - You will receive `202 Accepted`. Wait ~2–5 minutes (watch Terminal 1 for `Weekly retrain finished`).
   - *(Tip: To run faster locally, lower `optuna_trials` from `25` to `8` in `config/settings.yaml`.)*
4. **Verify the model is ready:**
   - Call **`GET /health`** → confirm `"model_loaded": true`.

#### Daily Endpoints to Use

| Goal | Endpoint | What You Get |
|---|---|---|
| Check server & model status | `GET /health` | `model_loaded`, `model_version`, `last_trained_at` |
| Forecast one product | `GET /forecast/S001::P0001?horizon=30` | `forecast`, `forecast_low`, `forecast_high`, `trend`, `growth_pct`, `confidence` |
| Filter all forecasts | `GET /forecast?category_id=Groceries&trend=Rising&horizon=30` | List of matching SKU forecasts |
| Understand *why* a forecast happened | `GET /explain/S001::P0001` | Plain-English `reasons` + top SHAP features |
| See what to reorder today | `GET /recommendations?type=RESTOCK&status=PENDING` | Product ID, priority, suggested order qty, reasons |
| See phase-out & replacement ideas | `GET /recommendations?type=REPLACE&status=PENDING` | Declining SKU + top 3 rising replacements |
| Check urgent store alerts | `GET /recommendations?type=ALERT&status=PENDING` | `LIKELY_STOCKOUT`, `OVERSTOCK`, `DEAD_STOCK`, `DEMAND_SPIKE` |
| Approve or dismiss a recommendation | `POST /recommendations/{rec_id}/status` *(needs `X-API-Key`)* | Body: `{"status": "APPROVED"}` (or `"DISMISSED"`, `"APPLIED"`) |
| Inspect model accuracy | `GET /model/metrics` | WAPE, MAE, RMSE, Bias, coverage vs baselines |

#### Quick PowerShell Commands (Terminal 2)
```powershell
# 1. Trigger training
Invoke-RestMethod -Method Post -Uri "http://localhost:8000/train" -Headers @{"X-API-Key"="change-me-in-production"}

# 2. Check status
Invoke-RestMethod -Uri "http://localhost:8000/health"

# 3. Get 30-day forecast + explanation
Invoke-RestMethod -Uri "http://localhost:8000/forecast/S001::P0001?horizon=30"
(Invoke-RestMethod -Uri "http://localhost:8000/explain/S001::P0001") | ConvertTo-Json -Depth 4

# 4. View top 5 High-priority Restock actions
Invoke-RestMethod -Uri "http://localhost:8000/recommendations?type=RESTOCK&priority=High" | Select-Object -First 5

# 5. Approve a recommendation (replace <ID> with an id from step 4)
Invoke-RestMethod -Method Post -Uri "http://localhost:8000/recommendations/<ID>/status" `
  -Headers @{"X-API-Key"="change-me-in-production"} `
  -ContentType "application/json" `
  -Body '{"status":"APPROVED"}'
```

---

### Way 2: Running Offline CLI Reports & Visuals

Run any of these commands directly from `e:\prediction`:

```powershell
# Check dataset quality & recommended model tier -> reports/data_audit.md
.\.venv\Scripts\python.exe -m src.jobs.scheduler audit

# Train LightGBM vs baselines & generate metrics -> reports/model_metrics.md
.\.venv\Scripts\python.exe -m src.jobs.scheduler train --trials 12

# Generate EDA + Trained Model charts & summary -> reports/eda_and_model_report.md + reports/figures/
.\.venv\Scripts\python.exe -m src.jobs.scheduler eda

# Test how many months of history you need -> reports/learning_curve.md & .png
.\.venv\Scripts\python.exe -m src.jobs.scheduler learning-curve

# Check recent 14-day accuracy & drift alerts -> reports/monitoring_report.md
.\.venv\Scripts\python.exe -m src.jobs.scheduler monitor
```

---

## Part 4: Customizing Without Changing Code

Open `config/settings.yaml` to adjust business rules:
- **Forecast horizons:** `modeling.horizons: [7, 14, 30]`
- **Trend cutoffs:** `rising_growth_pct: 15.0`, `declining_growth_pct: -15.0`
- **Safety stock & lead time:** `service_level_z: 1.65` (95% service level), `default_lead_time_days: 7`
- **Alert thresholds:** `overstock_days: 90`, `dead_stock_no_sales_days: 60`, `demand_spike_multiplier: 2.0`
- **Indian holidays / festivals:** Edit `config/holidays_in.yaml`
- **Automated schedule:** `nightly_forecast_cron: "0 2 * * *"` (2 AM daily) and `weekly_retrain_cron: "0 3 * * 0"` (3 AM Sundays)

---

## Part 5: Connecting to Production MongoDB

1. In `.env`, set `DATA_SOURCE=mongodb`, `MONGODB_URI=<your-uri>`, and `MONGODB_DB=invexa`.
2. Ensure `sales_daily` and `products` collections exist (or load initial data using `MongoRepository.seed_sales_and_products(...)` in `src/data/repository.py`).
3. Run initial training and forecast persistence:
   ```powershell
   .\.venv\Scripts\python.exe -m src.jobs.scheduler train --trials 15
   .\.venv\Scripts\python.exe -m src.jobs.scheduler forecast
   ```
4. Start `uvicorn` — APScheduler will automatically refresh forecasts nightly and retrain weekly (promoting a new model **only if** its test WAPE beats the active model).

---

## Part 6: Common Questions & Troubleshooting

- **Why did `/train` return `401 Unauthorized`?**  
  You left the `X-API-Key` box blank or sent a key that doesn't match `API_KEY` in `.env`.
- **Why does `/health` show `model_loaded: false` right after starting in CSV mode?**  
  CSV mode starts with an empty in-memory store. Call `POST /train` once and wait for background training to finish, then re-check `/health`.
- **Should I trust replacements blindly?**  
  No—keep manager approval (`APPROVED` / `DISMISSED`) enabled for the first 1–2 months. The model matches items by category and margin, not by supplier contracts or brand-specific customer preferences.
- **How do I know if accuracy is dropping in production?**  
  Check `reports/monitoring_report.md` (or run `monitor`). If rolling WAPE worsens by `> 20%` vs baseline or Bias exceeds `±10%`, it raises an alert automatically.
