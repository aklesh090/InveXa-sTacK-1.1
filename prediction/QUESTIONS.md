# Open Questions & Dataset Findings (Invexa Forecast Module)

## Answered Decisions
- **Deployment mode:** Standalone Python service (`invexa-forecast`) in `e:\prediction`.
- **Database engine:** MongoDB (`MONGODB_URI` / `MONGODB_DB`), abstracted behind the `Repository` interface in `src/data/repository.py`.
- **Locale & holidays:** India (`INR`, `Asia/Kolkata`) with configurable Indian festival calendar (`config/holidays_in.yaml`).
- **Scheduling:** APScheduler inside the FastAPI service (nightly forecast refresh + weekly retrain).
- **Initial dataset:** `retail_store_inventory.csv` (73,100 rows, `2022-01-01` to `2024-01-01`).

## Open Questions for Production Invexa Integration

1. **SKU Granularity (`Store ID` + `Product ID` vs `Product ID` only):**
   - In `retail_store_inventory.csv`, there are 5 stores (`S001`–`S005`) and 20 product codes (`P0001`–`P0020`), giving **100 `(Store ID, Product ID)` series** over 731 days.
   - Should production Invexa forecasts operate per `(store_id, product_id)` or globally per `product_id` across all stores? Currently configured as `store_product` (with `Store ID::Product ID` as `product_id`) so all 100 series are preserved and Tier C (50+ products, 12+ months) applies.

2. **Category Consistency per Product:**
   - In `retail_store_inventory.csv`, the `Category` column varies across dates/stores for the same `Product ID` (a synthetic Kaggle artifact).
   - For replacement recommendations (which require same-category matching), we assign each SKU its modal (most frequent) category in the catalog metadata. Confirm that production Invexa `products` has a single stable `category_id` per product.

3. **Missing Invexa Fields in Kaggle Dataset:**
   - `retail_store_inventory.csv` does **not** include `cost_price` / `margin`, `supplier_lead_time_days`, `created_at`, or explicit stockouts (`Inventory Level` never reaches 0; min is 50).
   - **Temporary defaults used for development:**
     - `supplier_lead_time_days`: configurable default (`7` days) per Section 15.
     - `cost_price` / `margin`: estimated deterministic category margin band (`cost_price = price * (1 - category_margin_rate)`) so replacement & profitability scoring can be exercised and unit-tested.
     - `incoming_stock`: mapped from `Units Ordered` when available, else `0`.
   - Confirm the exact MongoDB field names in production Invexa for `cost_price`, `supplier_lead_time_days`, `incoming_stock`, and `created_at`.

4. **MongoDB Schema & Authentication:**
   - Confirm whether production Invexa already has `sales_daily` and `products` collections (and their exact field names / indexes), or whether the ML service owns all 6 collections (`sales_daily`, `products`, `forecasts`, `recommendations`, `model_runs`, `recommendation_feedback`).
   - Confirm whether API-key authentication (`X-API-Key`) should protect `POST /train` and `POST /recommendations/{id}/status` in production.
