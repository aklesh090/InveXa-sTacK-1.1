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
| `pred_naive` | `prediction :: NaiveLastHBaseline` |
| `pred_moving_avg_28` | `prediction :: MovingAverage28Baseline` |
| `pred_seasonal_naive` | `prediction :: SeasonalNaiveBaseline` |
| `pred_exp_smoothing` | `prediction :: ExponentialSmoothingBaseline` |
| `pred_lightgbm` | `prediction :: tune_and_train_horizon_model` |

## Horizon: 7 Days (14,000 test predictions)
| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |
|---|---|---|---|---|---|---|---|---|
| 1 | `project_app_linear_regression` | 0.2411 | 75.89% | 229.51 | 287.99 | -0.0012 | 0.425 | 1380.3 |
| 2 | `pred_lightgbm (tweedie)` | 0.2489 | 75.11% | 236.90 | 294.64 | +0.0262 | 0.440 | 6687.9 |
| 3 | `pred_exp_smoothing` | 0.2610 | 73.90% | 248.42 | 312.17 | +0.0072 | 0.366 | 409724.3 |
| 4 | `project_intelligence_hybrid` | 0.2634 | 73.66% | 250.77 | 311.39 | +0.0409 | 0.393 | 11524.7 |
| 5 | `pred_moving_avg_28` | 0.2665 | 73.35% | 253.70 | 318.05 | +0.0029 | 0.342 | 0.1 |
| 6 | `pred_naive` | 0.3342 | 66.58% | 318.11 | 398.91 | -0.0007 | 0.330 | 0.1 |
| 7 | `pred_seasonal_naive` | 0.3384 | 66.16% | 322.14 | 405.24 | +0.0031 | 0.389 | 40.1 |
| 8 | `project_app_holt_winters` | 0.4879 | 51.21% | 464.46 | 590.25 | +0.0626 | 0.330 | 4500.5 |
| 9 | `project_backtest_sarima` | 3.4903 | -249.03% | 3322.61 | 9826.71 | +3.1095 | 0.319 | 3790.0 |
| 10 | `project_app_sarima` | 165.5595 | -16455.95% | 157603.87 | 851709.44 | +164.9103 | 0.328 | 12422.5 |

## Horizon: 14 Days (13,300 test predictions)
| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |
|---|---|---|---|---|---|---|---|---|
| 1 | `pred_lightgbm (tweedie)` | 0.1719 | 82.81% | 327.42 | 408.74 | +0.0140 | 0.530 | 7110.8 |
| 2 | `project_app_linear_regression` | 0.1735 | 82.65% | 330.45 | 417.00 | -0.0016 | 0.517 | 1021.7 |
| 3 | `pred_exp_smoothing` | 0.2018 | 79.82% | 384.37 | 482.94 | +0.0069 | 0.448 | 680979.2 |
| 4 | `project_intelligence_hybrid` | 0.2025 | 79.75% | 385.68 | 478.21 | +0.0409 | 0.462 | 10916.8 |
| 5 | `pred_moving_avg_28` | 0.2097 | 79.03% | 399.38 | 499.62 | +0.0026 | 0.425 | 0.2 |
| 6 | `pred_naive` | 0.2357 | 76.43% | 448.94 | 565.68 | +0.0006 | 0.389 | 0.2 |
| 7 | `pred_seasonal_naive` | 0.2429 | 75.71% | 462.62 | 579.16 | +0.0040 | 0.433 | 59.3 |
| 8 | `project_app_holt_winters` | 0.5476 | 45.24% | 1042.86 | 1326.02 | +0.0799 | 0.303 | 1868.1 |
| 9 | `project_backtest_sarima` | 3.4816 | -248.16% | 6630.26 | 19528.54 | +3.1112 | 0.292 | 3704.4 |
| 10 | `project_app_sarima` | 1048996.1892 | -104899518.92% | 1997686014.12 | 22845843384.21 | +1048995.4861 | 0.292 | 3589.2 |

## Horizon: 30 Days (11,700 test predictions)
| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |
|---|---|---|---|---|---|---|---|---|
| 1 | `pred_lightgbm (regression)` | 0.1216 | 87.84% | 496.86 | 615.24 | +0.0075 | 0.632 | 6483.0 |
| 2 | `project_app_linear_regression` | 0.1246 | 87.54% | 509.08 | 643.43 | -0.0035 | 0.625 | 916.5 |
| 3 | `project_intelligence_hybrid` | 0.1559 | 84.41% | 637.28 | 799.09 | +0.0408 | 0.556 | 9826.9 |
| 4 | `pred_exp_smoothing` | 0.1593 | 84.07% | 651.01 | 822.99 | +0.0034 | 0.549 | 335252.4 |
| 5 | `pred_naive` | 0.1693 | 83.07% | 691.88 | 874.21 | -0.0001 | 0.526 | 0.1 |
| 6 | `pred_moving_avg_28` | 0.1693 | 83.07% | 691.88 | 874.21 | -0.0001 | 0.526 | 0.1 |
| 7 | `pred_seasonal_naive` | 0.1699 | 83.01% | 694.63 | 865.45 | +0.0049 | 0.529 | 55.7 |
| 8 | `project_app_holt_winters` | 0.7170 | 28.30% | 2930.71 | 3766.16 | +0.1442 | 0.269 | 1684.9 |
| 9 | `project_backtest_sarima` | 3.6274 | -262.74% | 14826.16 | 47036.47 | +3.2586 | 0.256 | 3190.9 |
| 10 | `project_app_sarima` | 6775999630377897.0000 | -677599963037789568.00% | 27695509843604377600.00 | 352943461810430410752.00 | +6775999630377897.0000 | 0.239 | 3439.4 |
