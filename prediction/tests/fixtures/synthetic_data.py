"""Synthetic Invexa sales & inventory generator for development and unit tests."""

from __future__ import annotations

import numpy as np
import pandas as pd


def generate_synthetic_invexa_data(
    n_products: int = 60,
    n_days: int = 420,
    start_date: str = "2023-01-01",
    seed: int = 42,
    include_edge_cases: bool = True,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Generate realistic daily sales + product metadata with seasonality, promos, and stockouts."""
    rng = np.random.default_rng(seed)
    dates = pd.date_range(start=start_date, periods=n_days, freq="D")
    categories = ["Groceries", "Electronics", "Clothing", "Furniture", "Toys"]

    product_rows = []
    sales_rows = []

    for idx in range(n_products):
        pid = f"SYN_{idx + 1:03d}"
        cat = categories[idx % len(categories)]
        base_price = float(rng.uniform(150.0, 2500.0))
        margin_rate = float(rng.uniform(0.18, 0.45))
        cost_price = round(base_price * (1.0 - margin_rate), 2)
        margin = round(base_price - cost_price, 2)
        lead_time = int(rng.choice([3, 5, 7, 10, 14]))

        # Assign distinct demand regimes for test coverage
        if include_edge_cases and idx == 0:
            # New product: only last 15 days
            prod_dates = dates[-15:]
            trend_slope = 0.01
            base_demand = 12.0
        elif include_edge_cases and idx == 1:
            # Dead stock: zero sales in last 75 days, positive stock
            prod_dates = dates
            trend_slope = -0.02
            base_demand = 6.0
        elif include_edge_cases and idx == 2:
            # Very low volume: < 1 unit per 14 days
            prod_dates = dates
            trend_slope = 0.0
            base_demand = 0.04
        else:
            prod_dates = dates
            trend_slope = float(rng.uniform(-0.0015, 0.0025))
            base_demand = float(rng.uniform(5.0, 45.0))

        product_rows.append(
            {
                "product_id": pid,
                "name": f"Product {pid}",
                "category_id": cat,
                "cost_price": cost_price,
                "margin": margin,
                "supplier_lead_time_days": lead_time,
                "lead_time_is_default": False,
                "created_at": prod_dates[0],
            }
        )

        stock = int(rng.integers(80, 300))
        for day_i, dt in enumerate(prod_dates):
            # Weekly & yearly seasonality + Oct/Nov festival uplift
            dow_mult = 1.25 if dt.day_of_week >= 5 else 0.95
            yr_mult = 1.0 + 0.2 * np.sin(2 * np.pi * dt.day_of_year / 365.25)
            fest_mult = 1.4 if dt.month in (10, 11) else 1.0
            promo = 1 if rng.random() < 0.12 else 0
            disc = float(rng.choice([10.0, 15.0, 20.0])) if promo else 0.0
            promo_mult = 1.35 if promo else 1.0

            mean_d = max(0.0, base_demand * (1.0 + trend_slope * day_i) * dow_mult * yr_mult * fest_mult * promo_mult)
            if include_edge_cases and idx == 1 and day_i >= len(prod_dates) - 75:
                demand = 0
                stock = max(stock, 40)
            elif include_edge_cases and idx > 2 and rng.random() < 0.03:
                # Inject deliberate stockout days
                stock = 0
                demand = 0
            else:
                demand = int(rng.poisson(mean_d))
                if stock == 0:
                    demand = 0
                    stock += int(rng.integers(150, 300))
                else:
                    demand = min(demand, stock)
                    stock = stock - demand
                    if stock < 30 and rng.random() < 0.65:
                        stock += int(rng.integers(100, 250))

            sales_rows.append(
                {
                    "product_id": pid,
                    "date": dt,
                    "units_sold": demand,
                    "price": round(base_price * (1.0 - disc / 100.0), 2),
                    "promo_flag": promo,
                    "discount_pct": disc,
                    "stock_on_hand": stock,
                    "incoming_stock": int(rng.integers(0, 40)) if stock < 50 else 0,
                    "category_id": cat,
                }
            )

    return pd.DataFrame(sales_rows), pd.DataFrame(product_rows)
