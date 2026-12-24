"""Global LightGBM multi-horizon model with Optuna tuning, quantile intervals, and SHAP explainability."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any

import lightgbm as lgb
import numpy as np
import optuna
import pandas as pd
import shap

from src.features.build_features import FEATURE_COLUMNS
from src.training.evaluate import TimeWindowSplit, compute_metrics, filter_eval_rows, filter_train_rows

optuna.logging.set_verbosity(optuna.logging.WARNING)
logger = logging.getLogger(__name__)


@dataclass
class HorizonModelSet:
    horizon: int
    objective: str
    point_model: lgb.LGBMRegressor
    low_model: lgb.LGBMRegressor
    high_model: lgb.LGBMRegressor
    best_params: dict[str, Any]
    feature_columns: list[str]


def _prepare_X_y(
    df: pd.DataFrame,
    horizon: int,
    feature_columns: list[str],
    categorical_categories: dict[str, list[str]] | None = None,
) -> tuple[pd.DataFrame, np.ndarray]:
    X = df[feature_columns].copy()
    for col in ("product_id", "category_id"):
        if col in X.columns:
            if categorical_categories and col in categorical_categories:
                X[col] = pd.Categorical(X[col].astype(str), categories=categorical_categories[col])
            else:
                X[col] = X[col].astype("category")
    y = df[f"target_h{horizon}"].to_numpy(dtype=float) if f"target_h{horizon}" in df.columns else np.zeros(len(df))
    return X, y


def tune_and_train_horizon_model(
    feat_df: pd.DataFrame,
    cv_splits: list[TimeWindowSplit],
    train_end: pd.Timestamp,
    horizon: int,
    n_trials: int = 20,
    seed: int = 42,
    quantiles: tuple[float, float] = (0.1, 0.9),
) -> HorizonModelSet:
    """Tune objective (`tweedie` vs `regression`) and hyperparameters on time-series CV,
    then fit point + quantile models up to `train_end`.
    """
    feature_cols = [c for c in FEATURE_COLUMNS if c in feat_df.columns]
    cat_categories = {
        col: sorted(feat_df[col].astype(str).unique().tolist())
        for col in ("product_id", "category_id")
        if col in feature_cols
    }

    full_train = filter_train_rows(feat_df, train_end=train_end, horizon=horizon)
    if full_train.empty:
        raise ValueError(f"No valid training rows found for horizon={horizon} before {train_end}")

    # Pre-slice CV folds
    fold_data: list[tuple[pd.DataFrame, np.ndarray, pd.DataFrame, np.ndarray]] = []
    for sp in cv_splits:
        tr = filter_train_rows(feat_df, train_end=sp.train_end, horizon=horizon)
        va = filter_eval_rows(feat_df, eval_start=sp.eval_start, eval_end=sp.eval_end, horizon=horizon)
        if not tr.empty and not va.empty:
            X_tr, y_tr = _prepare_X_y(tr, horizon, feature_cols, cat_categories)
            X_va, y_va = _prepare_X_y(va, horizon, feature_cols, cat_categories)
            fold_data.append((X_tr, y_tr, X_va, y_va))

    def _objective(trial: optuna.Trial) -> float:
        obj = trial.suggest_categorical("objective", ["tweedie", "regression"])
        params: dict[str, Any] = {
            "objective": obj,
            "learning_rate": trial.suggest_float("learning_rate", 0.02, 0.12, log=True),
            "num_leaves": trial.suggest_int("num_leaves", 15, 63),
            "min_child_samples": trial.suggest_int("min_child_samples", 10, 60),
            "subsample": trial.suggest_float("bagging_fraction", 0.65, 1.0),
            "subsample_freq": 1,
            "colsample_bytree": trial.suggest_float("feature_fraction", 0.65, 1.0),
            "reg_alpha": trial.suggest_float("lambda_l1", 1e-4, 5.0, log=True),
            "reg_lambda": trial.suggest_float("lambda_l2", 1e-4, 5.0, log=True),
            "n_estimators": 800,
            "random_state": seed,
            "n_jobs": -1,
            "verbose": -1,
        }
        if obj == "tweedie":
            params["tweedie_variance_power"] = trial.suggest_float("tweedie_variance_power", 1.1, 1.6)

        if not fold_data:
            return 0.0

        fold_wapes: list[float] = []
        for X_tr, y_tr, X_va, y_va in fold_data:
            model = lgb.LGBMRegressor(**params)
            model.fit(
                X_tr,
                y_tr,
                eval_set=[(X_va, y_va)],
                callbacks=[lgb.early_stopping(stopping_rounds=40, verbose=False)],
            )
            preds = np.clip(model.predict(X_va), 0.0, None)
            eval_frame = pd.DataFrame({"actual": y_va, "forecast": preds})
            m = compute_metrics(eval_frame, horizon=horizon)
            fold_wapes.append(float(m["wape"] or 1.0))
        return float(np.mean(fold_wapes))

    if fold_data and n_trials > 0:
        sampler = optuna.samplers.TPESampler(seed=seed)
        study = optuna.create_study(direction="minimize", sampler=sampler)
        study.optimize(_objective, n_trials=n_trials, show_progress_bar=False)
        best = dict(study.best_params)
        chosen_obj = best.pop("objective", "regression")
        best_params: dict[str, Any] = {
            "objective": chosen_obj,
            "learning_rate": best.get("learning_rate", 0.05),
            "num_leaves": best.get("num_leaves", 31),
            "min_child_samples": best.get("min_child_samples", 20),
            "subsample": best.get("bagging_fraction", 0.8),
            "subsample_freq": 1,
            "colsample_bytree": best.get("feature_fraction", 0.8),
            "reg_alpha": best.get("lambda_l1", 0.01),
            "reg_lambda": best.get("lambda_l2", 0.01),
            "n_estimators": 500,
            "random_state": seed,
            "n_jobs": -1,
            "verbose": -1,
        }
        if chosen_obj == "tweedie":
            best_params["tweedie_variance_power"] = best.get("tweedie_variance_power", 1.2)
    else:
        chosen_obj = "regression"
        best_params = {
            "objective": "regression",
            "learning_rate": 0.05,
            "num_leaves": 31,
            "min_child_samples": 20,
            "subsample": 0.8,
            "subsample_freq": 1,
            "colsample_bytree": 0.8,
            "n_estimators": 350,
            "random_state": seed,
            "n_jobs": -1,
            "verbose": -1,
        }

    # Determine optimal n_estimators via early stopping on last CV fold if available
    if fold_data:
        X_tr_last, y_tr_last, X_va_last, y_va_last = fold_data[-1]
        probe = lgb.LGBMRegressor(**{**best_params, "n_estimators": 1000})
        probe.fit(
            X_tr_last,
            y_tr_last,
            eval_set=[(X_va_last, y_va_last)],
            callbacks=[lgb.early_stopping(stopping_rounds=40, verbose=False)],
        )
        best_iter = max(50, int(probe.best_iteration_ or 300))
        best_params["n_estimators"] = best_iter

    X_full, y_full = _prepare_X_y(full_train, horizon, feature_cols, cat_categories)

    point_model = lgb.LGBMRegressor(**best_params)
    point_model.fit(X_full, y_full)

    q_base = {
        k: v
        for k, v in best_params.items()
        if k not in ("objective", "tweedie_variance_power")
    }
    low_model = lgb.LGBMRegressor(**q_base, objective="quantile", alpha=quantiles[0])
    low_model.fit(X_full, y_full)

    high_model = lgb.LGBMRegressor(**q_base, objective="quantile", alpha=quantiles[1])
    high_model.fit(X_full, y_full)

    return HorizonModelSet(
        horizon=horizon,
        objective=chosen_obj,
        point_model=point_model,
        low_model=low_model,
        high_model=high_model,
        best_params=best_params,
        feature_columns=feature_cols,
    )


def predict_horizon_model(
    model_set: HorizonModelSet,
    df: pd.DataFrame,
    cat_categories: dict[str, list[str]] | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Generate `(point, low, high)` predictions enforcing `0 <= low <= point <= high`."""
    X, _ = _prepare_X_y(df, model_set.horizon, model_set.feature_columns, cat_categories)
    point = np.clip(model_set.point_model.predict(X), 0.0, None)
    low = np.clip(model_set.low_model.predict(X), 0.0, None)
    high = np.clip(model_set.high_model.predict(X), 0.0, None)

    low = np.minimum(low, point)
    high = np.maximum(high, point)
    return point, low, high


def compute_shap_contributions(
    model_set: HorizonModelSet,
    df: pd.DataFrame,
    top_k: int = 5,
) -> list[list[dict[str, Any]]]:
    """Compute top-k SHAP feature contributions per row in `df`."""
    if df.empty:
        return []
    X, _ = _prepare_X_y(df, model_set.horizon, model_set.feature_columns)
    explainer = shap.TreeExplainer(model_set.point_model)
    shap_values = explainer.shap_values(X)
    if isinstance(shap_values, list):
        shap_values = shap_values[0]

    results: list[list[dict[str, Any]]] = []
    cols = model_set.feature_columns
    for row_idx in range(len(X)):
        vals = shap_values[row_idx]
        order = np.argsort(np.abs(vals))[::-1][:top_k]
        contribs = []
        for c_idx in order:
            col = cols[int(c_idx)]
            raw_val = X.iloc[row_idx][col]
            contribs.append(
                {
                    "feature": col,
                    "value": str(raw_val) if isinstance(X[col].dtype, pd.CategoricalDtype) or isinstance(raw_val, str) else round(float(raw_val), 3) if pd.notna(raw_val) else None,
                    "shap_impact": round(float(vals[int(c_idx)]), 3),
                }
            )
        results.append(contribs)
    return results
