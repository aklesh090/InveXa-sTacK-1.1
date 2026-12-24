# Learning Curve Report

- **Target Horizon:** 30 days
- **Held-out Test Window:** 2023-11-21 to 2024-01-01
- **Chart:** `learning_curve.png`

| History (Months) | Train Start | Train End | Test WAPE | Test MAE | Bias |
|---|---|---|---|---|---|
| 3 | 2023-08-22 | 2023-11-20 | 0.1533 | 626.54 | -0.0038 |
| 6 | 2023-05-22 | 2023-11-20 | 0.1329 | 543.33 | +0.0026 |
| 9 | 2023-02-20 | 2023-11-20 | 0.1250 | 511.07 | +0.0035 |
| 12 | 2022-11-21 | 2023-11-20 | 0.1237 | 505.90 | -0.0025 |
| 18 | 2022-05-22 | 2023-11-20 | 0.1292 | 528.02 | +0.0001 |

## History Sufficiency Takeaway
Best WAPE (0.1237) is achieved at **12 months**. **9 months** of history already reaches within 2% of the best observed WAPE on this dataset.
