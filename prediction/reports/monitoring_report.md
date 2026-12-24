# Forecast Monitoring & Drift Report

- **Checked At:** 2026-12-16T16:08:22.265187+00:00
- **Active Model Version:** `lgbm_v1_2026-12-16T160733Z`
- **Horizon Evaluated:** 7 days (window: last 14 days)
- **Baseline Test WAPE:** 0.2365
- **Rolling WAPE:** 0.2232
- **Rolling Bias:** -0.0027
- **WAPE Drift (%):** -5.62

## Alerts
- No drift or bias alerts triggered.

## Per-Category Rolling Performance
| Category | WAPE | MAE | Bias | Rows |
|---|---|---|---|---|
| Clothing | 0.2275 | 221.80 | -0.0214 | 285 |
| Electronics | 0.2273 | 220.94 | -0.0162 | 330 |
| Furniture | 0.2101 | 204.39 | -0.0125 | 270 |
| Groceries | 0.2413 | 220.69 | +0.0430 | 360 |
| Toys | 0.2028 | 199.45 | -0.0145 | 255 |
