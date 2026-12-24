"""Task 5 & 6 tests: LightGBM training, registry persistence, and learning curve."""

from __future__ import annotations

from pathlib import Path

from src.config import AppSettings, EnvSettings
from src.data.repository import InMemoryRepository
from src.models.registry import ModelRegistry
from src.training.learning_curve import run_learning_curve_experiment
from src.training.train import run_training_pipeline
from tests.fixtures.synthetic_data import generate_synthetic_invexa_data


def test_training_pipeline_saves_artifacts_and_reports(tmp_path: Path) -> None:
    sales_df, products_df = generate_synthetic_invexa_data(
        n_products=15, n_days=420, seed=42, include_edge_cases=False
    )
    repo = InMemoryRepository(sales_df, products_df)
    settings = AppSettings()
    settings.modeling.horizons = [7, 30]
    settings.modeling.cv_folds = 2
    settings.modeling.cv_val_days = 42
    settings.modeling.test_window_days = 42

    env = EnvSettings(
        data_source="csv",
        artifacts_dir=str(tmp_path / "artifacts"),
        reports_dir=str(tmp_path / "reports"),
    )

    meta = run_training_pipeline(
        repo=repo,
        settings=settings,
        env=env,
        optuna_trials=3,
        promote_if_better=True,
        write_report=True,
    )

    assert (tmp_path / "reports" / "model_metrics.md").exists()
    reg = ModelRegistry(tmp_path / "artifacts")
    versions = reg.list_versions()
    assert len(versions) == 1
    bundle, loaded_meta = reg.load_bundle(versions[0])
    assert 7 in bundle["horizons"]
    assert 30 in bundle["horizons"]
    assert loaded_meta["model_version"] == meta["model_version"]
    assert repo.get_active_model_run() is not None


def test_learning_curve_generates_png_and_md(tmp_path: Path) -> None:
    sales_df, products_df = generate_synthetic_invexa_data(
        n_products=12, n_days=420, seed=7, include_edge_cases=False
    )
    repo = InMemoryRepository(sales_df, products_df)
    settings = AppSettings()
    settings.modeling.test_window_days = 42
    env = EnvSettings(reports_dir=str(tmp_path / "reports"))

    res_df = run_learning_curve_experiment(
        repo=repo,
        settings=settings,
        env=env,
        months_grid=[3, 6, 9, 12],
        horizon=30,
    )
    assert not res_df.empty
    assert (tmp_path / "reports" / "learning_curve.png").exists()
    assert (tmp_path / "reports" / "learning_curve.md").exists()
