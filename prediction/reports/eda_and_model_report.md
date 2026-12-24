# EDA & Trained Model Visualization Report

- **Model Version Visualized:** `lgbm_v1_2026-12-16T162622Z`
- **Dataset:** 73,100 rows across 100 SKUs (`2022-01-01` to `2024-01-01`)
- **Total Units Sold:** 9,969,031 (Mean 136.38 / Median 107.0 per SKU-day)
- **Promotions:** 49.73% of days had `promo_flag=1` (mean uplift: -0.05%)

## 1. Exploratory Data Analysis (EDA)
![Sales Trends and Seasonality](figures/eda_sales_trends.png)

![Distributions, Categories, and Correlations](figures/eda_categories_and_distributions.png)

### Category Summary
| Category | SKUs | Total Units Sold | Avg Daily Units / SKU | Avg Price |
|---|---|---|---|---|
| Groceries | 24 | 2,385,469 | 135.97 | 54.70 |
| Electronics | 22 | 2,189,523 | 136.15 | 55.37 |
| Clothing | 19 | 1,882,346 | 135.53 | 55.11 |
| Furniture | 18 | 1,793,929 | 136.34 | 55.38 |
| Toys | 17 | 1,717,764 | 138.23 | 55.21 |

## 2. Trained Model: Actual vs Predicted & Residuals
![Actual vs Predicted and Residuals](figures/model_actual_vs_predicted.png)

## 3. Feature Importance & SHAP Explainability
![LightGBM Gain and SHAP Importance](figures/model_feature_importance_shap.png)

| Rank | Feature | Mean \|SHAP\| (30d Units) |
|---|---|---|
| 1 | `product_id` | 0.03 |
| 2 | `product_age_days` | 0.01 |
| 3 | `roll_mean_56` | 0.01 |
| 4 | `roll_max_56` | 0.01 |
| 5 | `week_of_year` | 0.01 |
| 6 | `month` | 0.00 |
| 7 | `margin` | 0.00 |
| 8 | `roll_max_28` | 0.00 |
| 9 | `roll_std_56` | 0.00 |
| 10 | `roll_mean_7` | 0.00 |

## 4. Baseline Comparison & Per-Category Error
![Baseline vs LightGBM and Category WAPE](figures/model_baseline_and_category_comparison.png)
