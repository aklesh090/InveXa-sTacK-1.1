# Invexa Dashboard Integration Guide

This guide documents how the Invexa web dashboard consumes the `invexa-forecast` REST API (and MongoDB collections) for each UI component.

Base URL (local): `http://localhost:8000`  
Write/train endpoints require header: `X-API-Key: <API_KEY>`

---

## 1. Product Trend & Forecast Chart
Fetch 7-, 14-, and 30-day forecasts with prediction intervals (`forecast_low`, `forecast_high`) and trend badge (`Rising`, `Stable`, `Declining`, `Insufficient data`).

**Request**
```http
GET /forecast/S001::P0001?horizon=30
```

**Response (`200 OK`)**
```json
{
  "product_id": "S001::P0001",
  "generated_at": "2026-12-16T02:00:00+00:00",
  "model_version": "lgbm_v1_2026-12-16T020000Z",
  "horizon_days": 30,
  "forecast": 4120.5,
  "forecast_low": 3480.0,
  "forecast_high": 4890.0,
  "actual_last_30d": 3510.0,
  "trend": "Rising",
  "growth_pct": 17.39,
  "confidence": "high"
}
```

To inspect why the model produced this forecast (for a tooltip or "Why?" drawer):

**Request**
```http
GET /explain/S001::P0001
```

**Response (`200 OK`)**
```json
{
  "product_id": "S001::P0001",
  "model_version": "lgbm_v1_2026-12-16T020000Z",
  "generated_at": "2026-12-16T02:00:00+00:00",
  "trend": "Rising",
  "reasons": [
    "7-day sales average increases predicted demand by ~145.2 units",
    "Upcoming festival season effect increases predicted demand by ~68.4 units"
  ],
  "top_features": [
    {"feature": "roll_mean_7", "value": 138.4, "shap_impact": 145.2},
    {"feature": "festival_season", "value": 1, "shap_impact": 68.4}
  ]
}
```

---

## 2. Restock Action List
Fetch pending restock recommendations sorted by urgency.

**Request**
```http
GET /recommendations?type=RESTOCK&status=PENDING
```

**Response (`200 OK`)**
```json
[
  {
    "id": "b7b6c410-12a4-4f88-90b5-1a8bc9f2b111",
    "product_id": "S001::P0002",
    "generated_at": "2026-12-16T02:00:00+00:00",
    "type": "RESTOCK",
    "priority": "High",
    "suggested_action": "Order 1250 units",
    "recommended_qty": 1250,
    "alert_code": null,
    "replacement_candidates": [],
    "reasons": [
      "Forecast 30d demand is 3800 units (126.7/day) vs 250 available (stock 200 + incoming 50)",
      "Projected stockout in 2.0 days, earlier than 7-day supplier lead time"
    ],
    "status": "PENDING"
  }
]
```

---

## 3. Replacement / Phase-Out Cards
Display declining/overstocked SKUs alongside their top-3 rising same-category replacement candidates.

**Request**
```http
GET /recommendations?type=REPLACE&status=PENDING
```

**Response (`200 OK`)**
```json
[
  {
    "id": "d21a8e44-70b1-4b23-85f0-6a2f1f144c22",
    "product_id": "S002::P0009",
    "generated_at": "2026-12-16T02:00:00+00:00",
    "type": "REPLACE",
    "priority": "Medium",
    "suggested_action": "Stop reordering and discount to clear stock",
    "recommended_qty": null,
    "alert_code": null,
    "replacement_candidates": [
      {"product_id": "S002::P0014", "score": 84200.5, "forecast_30d": 3900.0},
      {"product_id": "S002::P0003", "score": 61500.0, "forecast_30d": 2850.0}
    ],
    "reasons": [
      "Forecast demand fell 22.4% vs. last 30 days",
      "Stock cover is 95 days (overstocked)",
      "Margin is below the category median"
    ],
    "status": "PENDING"
  }
]
```

---

## 4. Inventory Alert Badges
Query active alerts (`LIKELY_STOCKOUT`, `OVERSTOCK`, `DEAD_STOCK`, `DEMAND_SPIKE`).

**Request**
```http
GET /recommendations?type=ALERT&status=PENDING
```

**Response (`200 OK`)**
```json
[
  {
    "id": "f4c9d312-90f4-4c6e-8c42-9c355f6b9999",
    "product_id": "S003::P0011",
    "generated_at": "2026-12-16T02:00:00+00:00",
    "type": "ALERT",
    "priority": "High",
    "suggested_action": "Expedite restock: projected stockout in 3.1 days",
    "recommended_qty": null,
    "alert_code": "LIKELY_STOCKOUT",
    "replacement_candidates": [],
    "reasons": [
      "LIKELY_STOCKOUT: 3.1 days of cover left vs 7-day lead time"
    ],
    "status": "PENDING"
  }
]
```

---

## 5. Approve / Dismiss / Apply Buttons
Record manager feedback on any recommendation (persisted in `recommendations` and `recommendation_feedback` MongoDB collections).

**Request**
```http
POST /recommendations/b7b6c410-12a4-4f88-90b5-1a8bc9f2b111/status
X-API-Key: change-me-in-production
Content-Type: application/json

{"status": "APPROVED"}
```

**Response (`200 OK`)**
```json
{
  "id": "b7b6c410-12a4-4f88-90b5-1a8bc9f2b111",
  "product_id": "S001::P0002",
  "generated_at": "2026-12-16T02:00:00+00:00",
  "type": "RESTOCK",
  "priority": "High",
  "suggested_action": "Order 1250 units",
  "recommended_qty": 1250,
  "alert_code": null,
  "replacement_candidates": [],
  "reasons": ["..."],
  "status": "APPROVED"
}
```

---

## 6. Model Health & Metrics Banner

- `GET /health` -> service status, `model_loaded`, `model_version`, `last_trained_at`
- `GET /model/metrics` -> latest WAPE, MAE, RMSE, Bias, and baseline comparison per horizon
- `POST /train` (with `X-API-Key`) -> `202 Accepted` async retrain + promotion check

### Error Format
All 4xx/5xx responses follow a single envelope:
```json
{
  "error": {
    "code": 404,
    "message": "Forecast not found for product_id='UNKNOWN' and horizon=30"
  }
}
```
