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
| `candidate_sarima_v2` | `v2 candidate :: SARIMA (non-compounding damped trend + normalized weekly sf)` |
| `candidate_holt_winters_v2` | `v2 candidate :: Damped Additive Holt-Winters (28d init)` |
| `candidate_linear_shrunk_v2` | `v2 candidate :: Shrunk Dual-Window Linear Regression` |
| `candidate_intelligence_v2` | `v2 candidate :: Intelligence Hybrid (data-driven weekday + shrunk month index)` |
| `pred_moving_avg_28` | `prediction :: MovingAverage28Baseline` |
| `pred_lightgbm` | `prediction :: tune_and_train_horizon_model` |

## Horizon: 7 Days (14,000 test predictions)
| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |
|---|---|---|---|---|---|---|---|---|
| 1 | `project_app_linear_regression` | 0.2411 | 75.89% | 229.51 | 287.99 | -0.0012 | 0.425 | 1090.5 |
| 2 | `candidate_intelligence_v2` | 0.2420 | 75.80% | 230.36 | 288.73 | -0.0014 | 0.420 | 11150.4 |
| 3 | `candidate_linear_shrunk_v2` | 0.2428 | 75.72% | 231.16 | 290.02 | +0.0004 | 0.408 | 1098.3 |
| 4 | `pred_lightgbm (tweedie)` | 0.2489 | 75.11% | 236.90 | 294.64 | +0.0262 | 0.440 | 7206.1 |
| 5 | `project_intelligence_hybrid` | 0.2634 | 73.66% | 250.77 | 311.39 | +0.0409 | 0.393 | 10984.9 |
| 6 | `pred_moving_avg_28` | 0.2665 | 73.35% | 253.70 | 318.05 | +0.0029 | 0.342 | 0.1 |
| 7 | `candidate_sarima_v2` | 0.2736 | 72.64% | 260.49 | 326.19 | +0.0018 | 0.340 | 1390.1 |
| 8 | `candidate_holt_winters_v2` | 0.3000 | 70.00% | 285.55 | 358.12 | -0.0005 | 0.338 | 1805.1 |
| 9 | `project_app_holt_winters` | 0.4879 | 51.21% | 464.46 | 590.25 | +0.0626 | 0.330 | 1984.9 |
| 10 | `project_backtest_sarima` | 3.4903 | -249.03% | 3322.61 | 9826.71 | +3.1095 | 0.319 | 3668.0 |
| 11 | `project_app_sarima` | 165.5595 | -16455.95% | 157603.87 | 851709.44 | +164.9103 | 0.328 | 3833.6 |

## Horizon: 14 Days (13,300 test predictions)
| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |
|---|---|---|---|---|---|---|---|---|
| 1 | `pred_lightgbm (tweedie)` | 0.1719 | 82.81% | 327.42 | 408.74 | +0.0140 | 0.530 | 7168.9 |
| 2 | `project_app_linear_regression` | 0.1735 | 82.65% | 330.45 | 417.00 | -0.0016 | 0.517 | 1049.9 |
| 3 | `candidate_intelligence_v2` | 0.1748 | 82.52% | 332.95 | 418.82 | -0.0016 | 0.513 | 10938.9 |
| 4 | `candidate_linear_shrunk_v2` | 0.1764 | 82.36% | 335.99 | 423.30 | +0.0001 | 0.500 | 1085.7 |
| 5 | `project_intelligence_hybrid` | 0.2025 | 79.75% | 385.68 | 478.21 | +0.0409 | 0.462 | 10701.1 |
| 6 | `pred_moving_avg_28` | 0.2097 | 79.03% | 399.38 | 499.62 | +0.0026 | 0.425 | 0.1 |
| 7 | `candidate_sarima_v2` | 0.2177 | 78.23% | 414.58 | 520.67 | +0.0016 | 0.416 | 1376.2 |
| 8 | `candidate_holt_winters_v2` | 0.2537 | 74.63% | 483.13 | 604.25 | -0.0006 | 0.359 | 1771.9 |
| 9 | `project_app_holt_winters` | 0.5476 | 45.24% | 1042.86 | 1326.02 | +0.0799 | 0.303 | 1868.7 |
| 10 | `project_backtest_sarima` | 3.4816 | -248.16% | 6630.26 | 19528.54 | +3.1112 | 0.292 | 3528.9 |
| 11 | `project_app_sarima` | 1048996.1892 | -104899518.92% | 1997686014.12 | 22845843384.21 | +1048995.4861 | 0.292 | 3518.5 |

## Horizon: 30 Days (11,700 test predictions)
| Rank | Model Identity | WAPE | Accuracy (1 - WAPE) | MAE | RMSE | Bias | Trend Accuracy | Runtime (ms) |
|---|---|---|---|---|---|---|---|---|
| 1 | `pred_lightgbm (regression)` | 0.1216 | 87.84% | 496.86 | 615.24 | +0.0075 | 0.632 | 6132.7 |
| 2 | `project_app_linear_regression` | 0.1246 | 87.54% | 509.08 | 643.43 | -0.0035 | 0.625 | 866.8 |
| 3 | `candidate_intelligence_v2` | 0.1257 | 87.43% | 513.95 | 647.42 | -0.0031 | 0.620 | 9734.7 |
| 4 | `candidate_linear_shrunk_v2` | 0.1287 | 87.13% | 526.17 | 664.06 | -0.0021 | 0.611 | 1047.6 |
| 5 | `project_intelligence_hybrid` | 0.1559 | 84.41% | 637.28 | 799.09 | +0.0408 | 0.556 | 9770.8 |
| 6 | `pred_moving_avg_28` | 0.1693 | 83.07% | 691.88 | 874.21 | -0.0001 | 0.526 | 0.1 |
| 7 | `candidate_sarima_v2` | 0.1845 | 81.55% | 753.93 | 947.14 | -0.0008 | 0.508 | 1259.9 |
| 8 | `candidate_holt_winters_v2` | 0.2292 | 77.08% | 937.00 | 1171.29 | -0.0021 | 0.393 | 1602.4 |
| 9 | `project_app_holt_winters` | 0.7170 | 28.30% | 2930.71 | 3766.16 | +0.1442 | 0.269 | 1666.4 |
| 10 | `project_backtest_sarima` | 3.6274 | -262.74% | 14826.16 | 47036.47 | +3.2586 | 0.256 | 3140.6 |
| 11 | `project_app_sarima` | 6775999630377897.0000 | -677599963037789568.00% | 27695509843604377600.00 | 352943461810430410752.00 | +6775999630377897.0000 | 0.239 | 3130.9 |
