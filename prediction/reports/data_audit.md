# Data Audit Report

## 1. Dataset Overview
- **Source:** `retail_store_inventory.csv` (granularity: `store_product`)
- **Number of products (SKUs):** 100
- **Date range:** 2022-01-01 to 2024-01-01 (731 calendar days)
- **Total rows:** 73,100
- **Rows per product (min / median / max):** 731 / 731 / 731
- **Categories (stabilized modal):** {'Groceries': 24, 'Electronics': 22, 'Clothing': 19, 'Furniture': 18, 'Toys': 17}

## 2. Completeness & Censoring Metrics
- **Missing dates:** 0.00%
- **Stockout days (`stock_on_hand == 0` & `units_sold == 0`):** 0.00%
- **Zero-sales days (`units_sold == 0`):** 0.49%

## 3. Products by History Length Bucket
| History Bucket | Product Count |
|---|---|
| <30 days | 0 |
| 30-90 days | 0 |
| 90-180 days | 0 |
| 180-365 days | 0 |
| 365+ days | 100 |

## 4. Distribution of Daily Sales
| Stat | Units Sold / Day |
|---|---|
| Min | 0 |
| 25th percentile | 49.0 |
| Median | 107.0 |
| Mean | 136.46 |
| 75th percentile | 203.0 |
| 99th percentile | 434.0 |
| Max | 499 |

**Demand pattern breakdown (Syntetos-Boylan ADI / CV²):**
| Pattern | Product Count |
|---|---|
| Smooth | 0 |
| Erratic | 100 |
| Intermittent | 0 |
| Lumpy | 0 |

## 5. Data Quality Issues & Handling
- **Unstable `Category` per SKU in raw CSV:** 100 SKUs had multiple categories across rows (Kaggle synthetic artifact). **Handling:** assigned each SKU its modal `category_id` in `products` so replacement matching stays consistent.
- **External benchmark column present (`Demand Forecast`):** **Handling:** explicitly dropped on ingestion to guarantee zero target leakage.
- **Missing Invexa metadata (`cost_price`, `margin`, `supplier_lead_time_days`, `created_at`):** not present in Kaggle CSV. **Handling:** populated with configurable defaults (`supplier_lead_time_days=7`, category gross-margin bands, first seen `date` as `created_at`) and documented in `QUESTIONS.md`.
- **Zero observed stockout days (`stock_on_hand == 0`):** minimum inventory in source data is > 0. **Handling:** stockout-censoring logic is implemented and tested on synthetic stockout fixtures so production Invexa data with real stockouts is handled properly.

## 6. Model Tier Recommendation (Section 7.1)
- **Recommended Tier:** **Tier C (Global LightGBM)**
- **Rationale:** 100 products (>= 50) and 24.0 months median history (>= 12).
- Baseline comparison (Naive, Seasonal Naive, 28-day Moving Average, Per-product Exponential Smoothing) will be evaluated on the held-out 42-day test window; LightGBM is promoted only if it beats the best baseline on WAPE with overall bias within ±10%.
