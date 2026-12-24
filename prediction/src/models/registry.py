"""Versioned model artifact registry (save, load, list, rollback)."""

from __future__ import annotations

import json
import pickle
from pathlib import Path
from typing import Any


class ModelRegistry:
    """Manages versioned model bundles on disk under `artifacts_dir/<model_version>/`."""

    def __init__(self, artifacts_dir: str | Path = "artifacts") -> None:
        self.artifacts_dir = Path(artifacts_dir)
        self.artifacts_dir.mkdir(parents=True, exist_ok=True)

    def save_bundle(self, model_version: str, bundle: dict[str, Any], metadata: dict[str, Any]) -> Path:
        version_dir = self.artifacts_dir / model_version
        version_dir.mkdir(parents=True, exist_ok=True)

        with (version_dir / "model_bundle.pkl").open("wb") as fh:
            pickle.dump(bundle, fh)

        meta_path = version_dir / "metadata.json"
        with meta_path.open("w", encoding="utf-8") as fh:
            json.dump(metadata, fh, indent=2, default=str)

        return version_dir

    def load_bundle(self, model_version: str) -> tuple[dict[str, Any], dict[str, Any]]:
        version_dir = self.artifacts_dir / model_version
        bundle_path = version_dir / "model_bundle.pkl"
        meta_path = version_dir / "metadata.json"
        if not bundle_path.exists():
            raise FileNotFoundError(f"Model bundle not found for version: {model_version}")
        with bundle_path.open("rb") as fh:
            bundle = pickle.load(fh)
        metadata: dict[str, Any] = {}
        if meta_path.exists():
            with meta_path.open("r", encoding="utf-8") as fh:
                metadata = json.load(fh)
        return bundle, metadata

    def list_versions(self) -> list[str]:
        if not self.artifacts_dir.exists():
            return []
        return sorted(
            [
                p.name
                for p in self.artifacts_dir.iterdir()
                if p.is_dir() and (p / "model_bundle.pkl").exists()
            ],
            reverse=True,
        )
