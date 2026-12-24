"""Tests for cloned main-project models isolated inside `prediction/`."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from src.data.cleaning import clean_sales_data
from src.features.build_features import build_features, build_horizon_targets
from src.models.project_models import (
    PROJECT_MODEL_CLASSES,
    create_project_model,
    list_project_models,
    predict_daily_app_holt_winters,
    predict_daily_app_linear_regression,
    predict_daily_app_sarima,
    predict_daily_backtest_sarima,
    predict_daily_intelligence_hybrid,
)
from src.models.project_models_v2 import (
    CANDIDATE_V2_CLASSES,
    create_candidate_v2_model,
    list_candidate_v2_models,
    predict_daily_candidate_holt_winters_v2,
    predict_daily_candidate_intelligence_v2,
    predict_daily_candidate_linear_shrunk_v2,
    predict_daily_candidate_sarima_v2,
)
from src.training.compare_project_models import evaluate_single_forecaster, run_comparison
from src.training.overfitting_check import run_overfitting_audit
from src.training.evaluate import filter_eval_rows, make_time_splits
from tests.fixtures.synthetic_data import generate_synthetic_invexa_data


def test_cloned_models_have_distinct_identities() -> None:
    models = list_project_models()
    ids = [m["id"] for m in models]
    assert len(ids) == 5
    assert len(set(ids)) == 5
    # Must remain distinct from prediction service's native model IDs
    native_ids = {"naive", "moving_avg_28", "seasonal_naive", "exp_smoothing", "lightgbm"}
    assert native_ids.isdisjoint(set(ids))
    assert set(ids) == {
        "project_app_sarima",
        "project_app_holt_winters",
        "project_app_linear_regression",
        "project_intelligence_hybrid",
        "project_backtest_sarima",
    }
    with pytest.raises(ValueError, match="Unknown project model"):
        create_project_model("nonexistent_model", pd.DataFrame(columns=["product_id", "date", "units_sold"]))


def test_daily_clones_match_js_formulas_exactly() -> None:
    sample = [100, 120, 110, 130, 140, 160, 180, 105, 125, 115, 135, 145, 165, 185]

    # Short input guard (<8 points -> zeros for SARIMA/HW)
    assert predict_daily_app_sarima([10, 20, 30], 5) == [0.0] * 5
    assert predict_daily_app_holt_winters([10, 20, 30], 5) == [0.0] * 5

    # Exact JS parity values verified against public/app.js & evaluate-ai-accuracy.js
    sarima_app = predict_daily_app_sarima(sample, 7)
    sarima_bt = predict_daily_backtest_sarima(sample, 7)
    assert sarima_app != sarima_bt  # Distinct compounding vs fixed-base behavior preserved
    assert sarima_app == [194.96, 203.8, 213.78, 222.72, 231.39, 239.33, 246.69]
    assert sarima_bt == [195, 194.2, 195.65, 195.08, 195.31, 195.2, 195.28]

    hw = predict_daily_app_holt_winters(sample, 7)
    assert hw == [105.12, 126.09, 115.84, 137.06, 147.95, 169.5, 191.25]

    lr = predict_daily_app_linear_regression(sample, 4)
    assert lr == pytest.approx([163.90109890109892, 167.51648351648353, 171.13186813186815, 174.74725274725276])

    dates = pd.date_range("2026-01-05", periods=len(sample), freq="D")  # Mon Jan 5 .. Sun Jan 18
    intel = predict_daily_intelligence_hybrid(dates, sample, 7, start_date=pd.Timestamp("2026-01-19"))
    assert len(intel) == 7
    assert intel[:4] == [141.0, 141.0, 142.0, 143.0]
    assert intel[5] == 166.0  # Saturday 1.15x weekend boost
    assert intel[6] == 167.0  # Sunday 1.15x weekend boost


def test_leakage_free_per_cutoff_isolation() -> None:
    sales_df, products_df = generate_synthetic_invexa_data(
        n_products=3, n_days=90, seed=7, include_edge_cases=False
    )
    clean_df, _ = clean_sales_data(sales_df, products_df=products_df)
    cutoff = pd.Timestamp(clean_df["date"].max()).normalize() - pd.Timedelta(days=10)
    eval_row = pd.DataFrame({"product_id": [clean_df["product_id"].iloc[0]], "date": [cutoff]})

    # Corrupt all dates >= cutoff in a second copy; predictions strictly < cutoff must be identical
    poisoned_df = clean_df.copy()
    poisoned_df.loc[poisoned_df["date"] >= cutoff, "units_sold"] = 999999.0

    for model_id in PROJECT_MODEL_CLASSES:
        m_clean = create_project_model(model_id, clean_df)
        m_poison = create_project_model(model_id, poisoned_df)
        pred_clean = m_clean.predict(eval_row, horizon=7)
        pred_poison = m_poison.predict(eval_row, horizon=7)
        assert np.allclose(pred_clean, pred_poison), f"Future leakage detected in {model_id}"


def test_individual_and_comparison_runner_on_shared_dataset(tmp_path) -> None:
    sales_df, products_df = generate_synthetic_invexa_data(
        n_products=6, n_days=220, seed=21, include_edge_cases=False
    )
    clean_df, _ = clean_sales_data(sales_df, products_df=products_df)
    feat_df = build_features(clean_df, products_df=products_df)
    tdf = build_horizon_targets(feat_df, horizons=[7, 14])
    _, test_split = make_time_splits(tdf["date"], test_window_days=28, cv_folds=2, cv_val_days=28)

    eval_df = filter_eval_rows(tdf, test_split.eval_start, test_split.eval_end, horizon=7).copy()
    eval_df["actual"] = eval_df["target_h7"]

    # Individual model test
    sarima = create_project_model("project_app_sarima", clean_df)
    single_res = evaluate_single_forecaster("project_app_sarima", lambda df, h: sarima.predict(df, h), eval_df, horizon=7)
    assert single_res["model_id"] == "project_app_sarima"
    assert single_res["wape"] is not None
    assert single_res["accuracy_pct"] is not None

    # CSV-backed full comparison run inside tmp_path
    csv_file = tmp_path / "sample_retail.csv"
    sales_df_csv = pd.DataFrame(
        {
            "Date": pd.to_datetime(sales_df["date"]).dt.strftime("%Y-%m-%d"),
            "Store ID": "S001",
            "Product ID": sales_df["product_id"].astype(str),
            "Category": sales_df["category_id"].astype(str),
            "Region": "North",
            "Inventory Level": sales_df["stock_on_hand"],
            "Units Sold": sales_df["units_sold"],
            "Units Ordered": sales_df["incoming_stock"],
            "Demand Forecast": 0.0,
            "Price": sales_df["price"],
            "Discount": 0,
            "Weather Condition": "Sunny",
            "Holiday/Promotion": sales_df["promo_flag"],
            "Competitor Pricing": sales_df["price"],
            "Seasonality": "Normal",
        }
    )
    sales_df_csv.to_csv(csv_file, index=False)

    md_out = tmp_path / "comparison.md"
    json_out = tmp_path / "comparison.json"
    rep = run_comparison(
        csv_path=csv_file,
        selected_models=["all"],
        include_prediction_models=False,
        horizons=[7],
        test_ratio=0.20,
        output_md=md_out,
        output_json=json_out,
    )
    assert md_out.exists() and json_out.exists()
    assert len(rep["horizons"]["7"]) == 5


def test_v2_candidates_prevent_explosion_and_leakage(tmp_path) -> None:
    v2_meta = list_candidate_v2_models()
    v2_ids = {m["id"] for m in v2_meta}
    assert v2_ids == {
        "candidate_sarima_v2",
        "candidate_holt_winters_v2",
        "candidate_linear_shrunk_v2",
        "candidate_intelligence_v2",
    }
    assert v2_ids.isdisjoint(set(PROJECT_MODEL_CLASSES.keys()))

    # Early spike week-2 / week-1 ratio must NOT cause candidate_sarima_v2 to explode like v1
    spiky = [5.0, 20.0, 3.0, 15.0, 10.0, 25.0, 8.0, 80.0, 90.0, 60.0, 75.0, 85.0, 70.0, 65.0] + [72.0] * 42
    v1_out = predict_daily_app_sarima(spiky, 30)
    v2_out = predict_daily_candidate_sarima_v2(spiky, 30)
    assert max(v1_out) > 1e6  # v1 explodes exponentially
    assert 30.0 <= min(v2_out) and max(v2_out) <= 130.0  # v2 stays bounded & realistic

    hw2 = predict_daily_candidate_holt_winters_v2(spiky, 30)
    lr2 = predict_daily_candidate_linear_shrunk_v2(spiky, 30)
    dates = pd.date_range("2026-01-01", periods=len(spiky), freq="D")
    intel2 = predict_daily_candidate_intelligence_v2(dates, spiky, 30)
    assert all(len(x) == 30 and min(x) >= 0.0 and max(x) <= 200.0 for x in (hw2, lr2, intel2))

    # Strict no-leakage check on all v2 candidates
    sales_df, products_df = generate_synthetic_invexa_data(
        n_products=3, n_days=90, seed=11, include_edge_cases=False
    )
    clean_df, _ = clean_sales_data(sales_df, products_df=products_df)
    cutoff = pd.Timestamp(clean_df["date"].max()).normalize() - pd.Timedelta(days=10)
    eval_row = pd.DataFrame({"product_id": [clean_df["product_id"].iloc[0]], "date": [cutoff]})
    poisoned_df = clean_df.copy()
    poisoned_df.loc[poisoned_df["date"] >= cutoff, "units_sold"] = 999999.0

    for cid in CANDIDATE_V2_CLASSES:
        m_clean = create_candidate_v2_model(cid, clean_df)
        m_poison = create_candidate_v2_model(cid, poisoned_df)
        assert np.allclose(m_clean.predict(eval_row, horizon=7), m_poison.predict(eval_row, horizon=7))

    # End-to-end comparison with --include-v2 returns 5 v1 + 4 v2 = 9 models
    csv_file = tmp_path / "v2_sample.csv"
    pd.DataFrame(
        {
            "Date": pd.to_datetime(sales_df["date"]).dt.strftime("%Y-%m-%d"),
            "Store ID": "S001",
            "Product ID": sales_df["product_id"].astype(str),
            "Category": sales_df["category_id"].astype(str),
            "Region": "North",
            "Inventory Level": sales_df["stock_on_hand"],
            "Units Sold": sales_df["units_sold"],
            "Units Ordered": sales_df["incoming_stock"],
            "Demand Forecast": 0.0,
            "Price": sales_df["price"],
            "Discount": 0,
            "Weather Condition": "Sunny",
            "Holiday/Promotion": sales_df["promo_flag"],
            "Competitor Pricing": sales_df["price"],
            "Seasonality": "Normal",
        }
    ).to_csv(csv_file, index=False)
    rep = run_comparison(
        csv_path=csv_file,
        selected_models=["all"],
        include_v2=True,
        horizons=[7],
        test_ratio=0.20,
        output_md=tmp_path / "cmp_v2.md",
        output_json=tmp_path / "cmp_v2.json",
    )
    assert len(rep["horizons"]["7"]) == 9


def test_overfitting_audit_runs_end_to_end(tmp_path) -> None:
    sales_df, products_df = generate_synthetic_invexa_data(
        n_products=6, n_days=240, seed=31, include_edge_cases=False
    )
    csv_file = tmp_path / "overfit_sample.csv"
    pd.DataFrame(
        {
            "Date": pd.to_datetime(sales_df["date"]).dt.strftime("%Y-%m-%d"),
            "Store ID": ["S001" if i % 4 == 0 else ("S002" if i % 4 == 1 else ("S003" if i % 4 == 2 else "S004")) for i in range(len(sales_df))],
            "Product ID": sales_df["product_id"].astype(str),
            "Category": sales_df["category_id"].astype(str),
            "Region": "North",
            "Inventory Level": sales_df["stock_on_hand"],
            "Units Sold": sales_df["units_sold"],
            "Units Ordered": sales_df["incoming_stock"],
            "Demand Forecast": 0.0,
            "Price": sales_df["price"],
            "Discount": 0,
            "Weather Condition": "Sunny",
            "Holiday/Promotion": sales_df["promo_flag"],
            "Competitor Pricing": sales_df["price"],
            "Seasonality": "Normal",
        }
    ).to_csv(csv_file, index=False)

    rep = run_overfitting_audit(
        csv_path=csv_file,
        horizons=[7],
        lgbm_trials=0,
        output_md=tmp_path / "overfit.md",
        output_json=tmp_path / "overfit.json",
    )
    assert "7" in rep["horizons"]
    assert len(rep["horizons"]["7"]) >= 6
    assert rep["horizons"]["7"][0]["overfit_risk"] in {"LOW", "MODERATE", "HIGH"}
