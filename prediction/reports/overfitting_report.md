# Overfitting & Generalization Audit Report

- **Dataset:** `retail_store_inventory.csv` (100 SKUs, 731 days)
- **Train Window:** `2022-01-01` to `2023-08-08` (585 days)
- **Held-Out Test Window:** `2023-08-09` to `2024-01-01` (146 days)
- **Rolling CV Folds:** 3 chronological folds strictly before test start

## Horizon 7 Days: Train / CV vs Held-Out Test
| Model | Fitted Train WAPE | Train-Window WAPE | CV Mean WAPE | Held-Out Test WAPE | Gap (Test - Train) | Gap (Test - CV) | Overfit Risk |
|---|---|---|---|---|---|---|---|
| `pred_lightgbm (tweedie)` | 0.2042 | 0.2018 | 0.2510 | 0.2489 | +0.0447 | -0.0021 | **MODERATE** |
| `project_app_linear_regression` | — | 0.2450 | 0.2475 | 0.2411 | -0.0039 | -0.0064 | **LOW** |
| `candidate_intelligence_v2` | — | 0.2451 | 0.2470 | 0.2420 | -0.0031 | -0.0050 | **LOW** |
| `candidate_linear_shrunk_v2` | — | 0.2451 | 0.2478 | 0.2428 | -0.0023 | -0.0050 | **LOW** |
| `candidate_sarima_v2` | — | 0.2728 | 0.2780 | 0.2736 | +0.0008 | -0.0044 | **LOW** |
| `candidate_holt_winters_v2` | — | 0.3007 | 0.3059 | 0.3000 | -0.0007 | -0.0059 | **LOW** |
| `pred_moving_avg_28` | — | 0.2653 | 0.2703 | 0.2665 | +0.0012 | -0.0038 | **LOW** |

## Horizon 14 Days: Train / CV vs Held-Out Test
| Model | Fitted Train WAPE | Train-Window WAPE | CV Mean WAPE | Held-Out Test WAPE | Gap (Test - Train) | Gap (Test - CV) | Overfit Risk |
|---|---|---|---|---|---|---|---|
| `pred_lightgbm (tweedie)` | 0.1598 | 0.1604 | 0.1818 | 0.1719 | +0.0121 | -0.0099 | **LOW** |
| `project_app_linear_regression` | — | 0.1828 | 0.1819 | 0.1735 | -0.0093 | -0.0084 | **LOW** |
| `candidate_intelligence_v2` | — | 0.1833 | 0.1820 | 0.1748 | -0.0085 | -0.0072 | **LOW** |
| `candidate_linear_shrunk_v2` | — | 0.1827 | 0.1824 | 0.1764 | -0.0063 | -0.0060 | **LOW** |
| `candidate_sarima_v2` | — | 0.2166 | 0.2212 | 0.2177 | +0.0011 | -0.0035 | **LOW** |
| `candidate_holt_winters_v2` | — | 0.2553 | 0.2596 | 0.2537 | -0.0016 | -0.0059 | **LOW** |
| `pred_moving_avg_28` | — | 0.2067 | 0.2112 | 0.2097 | +0.0030 | -0.0015 | **LOW** |

## Horizon 30 Days: Train / CV vs Held-Out Test
| Model | Fitted Train WAPE | Train-Window WAPE | CV Mean WAPE | Held-Out Test WAPE | Gap (Test - Train) | Gap (Test - CV) | Overfit Risk |
|---|---|---|---|---|---|---|---|
| `pred_lightgbm (regression)` | 0.1058 | 0.1044 | 0.1249 | 0.1216 | +0.0158 | -0.0033 | **LOW** |
| `project_app_linear_regression` | — | 0.1323 | 0.1301 | 0.1246 | -0.0077 | -0.0055 | **LOW** |
| `candidate_intelligence_v2` | — | 0.1329 | 0.1296 | 0.1257 | -0.0072 | -0.0039 | **LOW** |
| `candidate_linear_shrunk_v2` | — | 0.1327 | 0.1311 | 0.1287 | -0.0040 | -0.0024 | **LOW** |
| `candidate_sarima_v2` | — | 0.1788 | 0.1813 | 0.1845 | +0.0057 | +0.0032 | **LOW** |
| `candidate_holt_winters_v2` | — | 0.2274 | 0.2303 | 0.2292 | +0.0018 | -0.0011 | **LOW** |
| `pred_moving_avg_28` | — | 0.1639 | 0.1654 | 0.1693 | +0.0054 | +0.0039 | **LOW** |

## Cross-Store Generalization Test (Horizon 30 Days)
- **Seen Training Stores:** `S001, S002, S003`
- **Completely Unseen Stores (never seen by LightGBM):** `S004, S005`

| Model | Seen Stores Test WAPE | Unseen Stores Test WAPE | Cross-Store Gap |
|---|---|---|---|
| `pred_lightgbm (regression)` | 0.1314 | 0.1269 | -0.0045 |
| `project_app_linear_regression` | 0.1214 | 0.1293 | +0.0079 |
| `candidate_intelligence_v2` | 0.1222 | 0.1310 | +0.0088 |
| `candidate_linear_shrunk_v2` | 0.1257 | 0.1333 | +0.0076 |
