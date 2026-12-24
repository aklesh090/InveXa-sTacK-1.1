# Project Models Individual & Comparison Benchmark

- **Shared Dataset:** `retail_store_inventory.csv` (100 SKUs, 731 days)
- **Train Window:** `2022-01-01` to `2023-08-08` (585 days)
- **Held-Out Test Window:** `2023-08-09` to `2024-01-01` (146 days)
- **Leakage Rule:** Every model receives strictly `< cutoff_date t` historical observations.

## Model Identities Tested
| Model Identity | Origin |
|---|---|
| `project_app_sarima` | `public/app.js :: sarimaForecast` |
| `project_app_holt_winters` | `public/app.js :: exponentialSmoothingForecast` |
| `project_app_linear_regression` | `public/app.js :: linearRegressionForecast` |
| `project_intelligence_hybrid` | `public/analysis.js :: forecast` |
| `project_backtest_sarima` | `evaluate-ai-accuracy.js :: sarimaForecast` |

## Horizon: 7 Days (14,000 test predictions)
| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |
|---|---|---|---|---|---|---|---|---|
| 1 | `project_app_linear_regression` | 0.2411 | 75.89% | 229.51 | 287.99 | -0.0012 | 0.425 | 1204.5 |
| 2 | `project_intelligence_hybrid` | 0.2634 | 73.66% | 250.77 | 311.39 | +0.0409 | 0.393 | 12014.1 |
| 3 | `project_app_holt_winters` | 0.4879 | 51.21% | 464.46 | 590.25 | +0.0626 | 0.330 | 2159.8 |
| 4 | `project_backtest_sarima` | 3.4903 | -249.03% | 3322.61 | 9826.71 | +3.1095 | 0.319 | 4203.8 |
| 5 | `project_app_sarima` | 165.5595 | -16455.95% | 157603.87 | 851709.44 | +164.9103 | 0.328 | 4092.6 |

## Horizon: 14 Days (13,300 test predictions)
| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |
|---|---|---|---|---|---|---|---|---|
| 1 | `project_app_linear_regression` | 0.1735 | 82.65% | 330.45 | 417.00 | -0.0016 | 0.517 | 1088.5 |
| 2 | `project_intelligence_hybrid` | 0.2025 | 79.75% | 385.68 | 478.21 | +0.0409 | 0.462 | 11558.6 |
| 3 | `project_app_holt_winters` | 0.5476 | 45.24% | 1042.86 | 1326.02 | +0.0799 | 0.303 | 2155.9 |
| 4 | `project_backtest_sarima` | 3.4816 | -248.16% | 6630.26 | 19528.54 | +3.1112 | 0.292 | 3789.8 |
| 5 | `project_app_sarima` | 1048996.1892 | -104899518.92% | 1997686014.12 | 22845843384.21 | +1048995.4861 | 0.292 | 4184.1 |

## Horizon: 30 Days (11,700 test predictions)
| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |
|---|---|---|---|---|---|---|---|---|
| 1 | `project_app_linear_regression` | 0.1246 | 87.54% | 509.08 | 643.43 | -0.0035 | 0.625 | 1006.8 |
| 2 | `project_intelligence_hybrid` | 0.1559 | 84.41% | 637.28 | 799.09 | +0.0408 | 0.556 | 10432.2 |
| 3 | `project_app_holt_winters` | 0.7170 | 28.30% | 2930.71 | 3766.16 | +0.1442 | 0.269 | 1801.8 |
| 4 | `project_backtest_sarima` | 3.6274 | -262.74% | 14826.16 | 47036.47 | +3.2586 | 0.256 | 3420.8 |
| 5 | `project_app_sarima` | 6775999630377897.0000 | -677599963037789568.00% | 27695509843604377600.00 | 352943461810430410752.00 | +6775999630377897.0000 | 0.239 | 3389.8 |
