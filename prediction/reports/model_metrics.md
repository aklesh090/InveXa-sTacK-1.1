# Model Evaluation & Baseline Comparison Report

- **Model Version:** `lgbm_v1_2026-12-16T162622Z`
- **Trained At:** 2026-12-16T16:26:22.660839+00:00
- **Train Window:** 2022-01-01 to 2023-11-20
- **Held-out Test Window:** 2023-11-21 to 2024-01-01
- **Strategy:** Direct multi-horizon LightGBM (`tweedie` vs `regression` selected by rolling-origin CV WAPE) + quantile models (0.1, 0.9). LightGBM is promoted per horizon only if it beats the best baseline WAPE on the held-out test window.

## Horizon: 7 Days
- **Selected Model:** `lightgbm` (LightGBM WAPE (0.2385) beat best baseline 'exp_smoothing' (0.2612))

### Overall Baseline vs LightGBM Comparison
| Model | WAPE | MAE | RMSE | Bias | Interval Coverage | Trend Accuracy |
|---|---|---|---|---|---|---|
| naive | 0.3351 | 321.01 | 398.77 | +0.0003 | — | 0.323 |
| moving_avg_28 | 0.2653 | 254.12 | 316.67 | +0.0035 | — | 0.342 |
| seasonal_naive | 0.3381 | 323.85 | 406.92 | -0.0167 | — | 0.378 |
| exp_smoothing | 0.2612 | 250.25 | 312.10 | +0.0057 | — | 0.359 |
| lightgbm | 0.2385 | 228.47 | 285.17 | +0.0008 | 0.781 | 0.435 |

### Per-Category Breakdown (`lightgbm`)
| Category | WAPE | MAE | Bias | Rows |
|---|---|---|---|---|
| Clothing | 0.2491 | 239.19 | -0.0012 | 684 |
| Electronics | 0.2362 | 230.78 | -0.0362 | 792 |
| Furniture | 0.2376 | 226.63 | +0.0131 | 648 |
| Groceries | 0.2430 | 222.30 | +0.0494 | 864 |
| Toys | 0.2251 | 224.18 | -0.0254 | 612 |

### Per-Volume-Bucket Breakdown (`lightgbm`)
| Volume Bucket | WAPE | MAE | Bias | Rows |
|---|---|---|---|---|
| high | 0.2366 | 243.09 | -0.0653 | 1188 |
| low | 0.2413 | 210.40 | +0.0793 | 1224 |
| medium | 0.2379 | 232.47 | -0.0017 | 1188 |

## Horizon: 14 Days
- **Selected Model:** `lightgbm` (LightGBM WAPE (0.1670) beat best baseline 'exp_smoothing' (0.1991))

### Overall Baseline vs LightGBM Comparison
| Model | WAPE | MAE | RMSE | Bias | Interval Coverage | Trend Accuracy |
|---|---|---|---|---|---|---|
| naive | 0.2365 | 451.07 | 568.79 | +0.0088 | — | 0.383 |
| moving_avg_28 | 0.2050 | 390.99 | 488.01 | +0.0096 | — | 0.433 |
| seasonal_naive | 0.2363 | 450.76 | 565.11 | -0.0146 | — | 0.440 |
| exp_smoothing | 0.1991 | 379.80 | 476.14 | +0.0124 | — | 0.453 |
| lightgbm | 0.1670 | 318.49 | 395.32 | -0.0062 | 0.784 | 0.532 |

### Per-Category Breakdown (`lightgbm`)
| Category | WAPE | MAE | Bias | Rows |
|---|---|---|---|---|
| Clothing | 0.1841 | 348.70 | +0.0041 | 551 |
| Electronics | 0.1678 | 326.59 | -0.0405 | 638 |
| Furniture | 0.1608 | 305.12 | +0.0001 | 522 |
| Groceries | 0.1622 | 298.21 | +0.0370 | 696 |
| Toys | 0.1602 | 317.03 | -0.0367 | 493 |

### Per-Volume-Bucket Breakdown (`lightgbm`)
| Volume Bucket | WAPE | MAE | Bias | Rows |
|---|---|---|---|---|
| high | 0.1675 | 332.75 | -0.0435 | 957 |
| low | 0.1708 | 303.19 | +0.0539 | 986 |
| medium | 0.1629 | 319.99 | -0.0245 | 957 |

## Horizon: 30 Days
- **Selected Model:** `lightgbm` (LightGBM WAPE (0.1202) beat best baseline 'exp_smoothing' (0.1575))

### Overall Baseline vs LightGBM Comparison
| Model | WAPE | MAE | RMSE | Bias | Interval Coverage | Trend Accuracy |
|---|---|---|---|---|---|---|
| naive | 0.1631 | 666.98 | 825.87 | +0.0098 | — | 0.536 |
| moving_avg_28 | 0.1631 | 666.98 | 825.87 | +0.0098 | — | 0.536 |
| seasonal_naive | 0.1722 | 704.01 | 856.72 | -0.0148 | — | 0.508 |
| exp_smoothing | 0.1575 | 643.83 | 802.66 | +0.0119 | — | 0.555 |
| lightgbm | 0.1202 | 491.33 | 595.21 | -0.0159 | 0.678 | 0.646 |

### Per-Category Breakdown (`lightgbm`)
| Category | WAPE | MAE | Bias | Rows |
|---|---|---|---|---|
| Clothing | 0.1262 | 513.52 | -0.0003 | 247 |
| Electronics | 0.1171 | 488.69 | -0.0432 | 286 |
| Furniture | 0.1137 | 462.26 | -0.0091 | 234 |
| Groceries | 0.1158 | 455.60 | +0.0203 | 312 |
| Toys | 0.1300 | 551.19 | -0.0526 | 221 |

### Per-Volume-Bucket Breakdown (`lightgbm`)
| Volume Bucket | WAPE | MAE | Bias | Rows |
|---|---|---|---|---|
| high | 0.1210 | 493.00 | -0.0159 | 429 |
| low | 0.1230 | 492.71 | +0.0076 | 442 |
| medium | 0.1166 | 488.26 | -0.0391 | 429 |
