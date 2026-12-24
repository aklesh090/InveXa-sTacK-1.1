
"""Database Repository abstraction and MongoDB / local adapters."""

from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import date, datetime, timezone
from typing import Any
from uuid import uuid4

import pandas as pd
from pymongo import ASCENDING, DESCENDING, MongoClient, UpdateOne
from pymongo.database import Database


class Repository(ABC):
    """Engine-independent persistence interface for Invexa ML service."""

    @abstractmethod
    def get_sales(
        self,
        start: date | datetime | None = None,
        end: date | datetime | None = None,
    ) -> pd.DataFrame:
        """Fetch historical daily sales rows within [start, end]."""

    @abstractmethod
    def get_products(self) -> pd.DataFrame:
        """Fetch product catalog metadata."""

    @abstractmethod
    def save_forecasts(self, records: list[dict[str, Any]]) -> int:
        """Persist generated forecasts; returns number of upserted/written rows."""

    @abstractmethod
    def get_forecasts(
        self,
        product_id: str | None = None,
        category_id: str | None = None,
        trend: str | None = None,
        horizon_days: int | None = None,
        latest_only: bool = True,
    ) -> list[dict[str, Any]]:
        """Query stored forecasts with optional filters."""

    @abstractmethod
    def save_recommendations(self, records: list[dict[str, Any]]) -> int:
        """Persist generated recommendations; returns count written."""

    @abstractmethod
    def get_recommendations(
        self,
        rec_type: str | None = None,
        priority: str | None = None,
        status: str | None = None,
        product_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """List stored recommendations."""

    @abstractmethod
    def update_recommendation_status(self, rec_id: str, status: str) -> dict[str, Any] | None:
        """Update recommendation status and log feedback."""

    @abstractmethod
    def save_model_run(self, record: dict[str, Any]) -> str:
        """Record a model training run; if is_active=True, deactivate previous active runs."""

    @abstractmethod
    def get_active_model_run(self) -> dict[str, Any] | None:
        """Return the currently active model run metadata."""

    @abstractmethod
    def list_model_runs(self, limit: int = 20) -> list[dict[str, Any]]:
        """Return recent model runs ordered newest first."""


def _serialize_doc(doc: dict[str, Any]) -> dict[str, Any]:
    """Normalize datetime/date fields for JSON/MongoDB storage."""
    out: dict[str, Any] = {}
    for k, v in doc.items():
        if isinstance(v, pd.Timestamp):
            out[k] = v.to_pydatetime().isoformat()
        elif isinstance(v, (datetime, date)):
            out[k] = v.isoformat()
        else:
            out[k] = v
    return out


class MongoRepository(Repository):
    """MongoDB implementation of the Invexa Repository interface."""

    def __init__(
        self,
        uri: str = "mongodb://localhost:27017",
        db_name: str = "invexa",
        client: MongoClient | None = None,
    ) -> None:
        self.client: MongoClient = client or MongoClient(uri)
        self.db: Database = self.client[db_name]
        self._ensure_indexes()

    def _ensure_indexes(self) -> None:
        self.db["sales_daily"].create_index(
            [("product_id", ASCENDING), ("date", ASCENDING)], unique=True
        )
        self.db["products"].create_index([("product_id", ASCENDING)], unique=True)
        self.db["forecasts"].create_index(
            [("product_id", ASCENDING), ("generated_at", ASCENDING), ("horizon_days", ASCENDING)],
            unique=True,
        )
        self.db["forecasts"].create_index([("generated_at", DESCENDING)])
        self.db["recommendations"].create_index([("id", ASCENDING)], unique=True)
        self.db["recommendations"].create_index(
            [("status", ASCENDING), ("priority", ASCENDING), ("type", ASCENDING)]
        )
        self.db["model_runs"].create_index([("model_version", ASCENDING)], unique=True)
        self.db["model_runs"].create_index([("trained_at", DESCENDING)])
        self.db["recommendation_feedback"].create_index([("recommendation_id", ASCENDING)])

    def _bulk_upsert(
        self,
        collection_name: str,
        docs: list[dict[str, Any]],
        key_fields: tuple[str, ...],
    ) -> int:
        """Upsert documents using bulk_write with update_one fallback for mongomock compatibility."""
        if not docs:
            return 0
        coll = self.db[collection_name]
        ops = [
            UpdateOne({k: doc[k] for k in key_fields}, {"$set": doc}, upsert=True)
            for doc in docs
        ]
        try:
            coll.bulk_write(ops, ordered=False)
        except TypeError:
            for doc in docs:
                coll.update_one({k: doc[k] for k in key_fields}, {"$set": doc}, upsert=True)
        return len(docs)

    def seed_sales_and_products(
        self, sales_df: pd.DataFrame, products_df: pd.DataFrame
    ) -> tuple[int, int]:
        """Helper to load sales and product DataFrames into MongoDB collections."""
        prod_docs = [_serialize_doc(row) for row in products_df.to_dict(orient="records")]
        sales_docs = [_serialize_doc(row) for row in sales_df.to_dict(orient="records")]
        p_count = self._bulk_upsert("products", prod_docs, ("product_id",))
        s_count = self._bulk_upsert("sales_daily", sales_docs, ("product_id", "date"))
        return s_count, p_count

    def get_sales(
        self,
        start: date | datetime | None = None,
        end: date | datetime | None = None,
    ) -> pd.DataFrame:
        query: dict[str, Any] = {}
        if start or end:
            date_filter: dict[str, str] = {}
            if start:
                date_filter["$gte"] = start.isoformat()[:10]
            if end:
                date_filter["$lte"] = end.isoformat()[:10]
            query["date"] = date_filter
        docs = list(self.db["sales_daily"].find(query, {"_id": 0}))
        if not docs:
            return pd.DataFrame()
        df = pd.DataFrame(docs)
        df["date"] = pd.to_datetime(df["date"])
        return df

    def get_products(self) -> pd.DataFrame:
        docs = list(self.db["products"].find({}, {"_id": 0}))
        if not docs:
            return pd.DataFrame()
        df = pd.DataFrame(docs)
        if "created_at" in df.columns:
            df["created_at"] = pd.to_datetime(df["created_at"])
        return df

    def save_forecasts(self, records: list[dict[str, Any]]) -> int:
        docs = [_serialize_doc(rec) for rec in records]
        return self._bulk_upsert("forecasts", docs, ("product_id", "generated_at", "horizon_days"))

    def get_forecasts(
        self,
        product_id: str | None = None,
        category_id: str | None = None,
        trend: str | None = None,
        horizon_days: int | None = None,
        latest_only: bool = True,
    ) -> list[dict[str, Any]]:
        query: dict[str, Any] = {}
        if product_id:
            query["product_id"] = product_id
        if trend:
            query["trend"] = trend
        if horizon_days is not None:
            query["horizon_days"] = horizon_days
        if category_id:
            prod_ids = [
                d["product_id"]
                for d in self.db["products"].find({"category_id": category_id}, {"product_id": 1})
            ]
            query["product_id"] = {"$in": prod_ids}

        if latest_only:
            latest = self.db["forecasts"].find_one({}, {"generated_at": 1}, sort=[("generated_at", DESCENDING)])
            if latest:
                query["generated_at"] = latest["generated_at"]

        return list(self.db["forecasts"].find(query, {"_id": 0}).sort("product_id", ASCENDING))

    def save_recommendations(self, records: list[dict[str, Any]]) -> int:
        docs: list[dict[str, Any]] = []
        for rec in records:
            doc = _serialize_doc(rec)
            doc.setdefault("id", str(uuid4()))
            doc.setdefault("status", "PENDING")
            docs.append(doc)
        return self._bulk_upsert("recommendations", docs, ("id",))

    def get_recommendations(
        self,
        rec_type: str | None = None,
        priority: str | None = None,
        status: str | None = None,
        product_id: str | None = None,
    ) -> list[dict[str, Any]]:
        query: dict[str, Any] = {}
        if rec_type:
            query["type"] = rec_type
        if priority:
            query["priority"] = priority
        if status:
            query["status"] = status
        if product_id:
            query["product_id"] = product_id
        return list(
            self.db["recommendations"].find(query, {"_id": 0}).sort("generated_at", DESCENDING)
        )

    def update_recommendation_status(self, rec_id: str, status: str) -> dict[str, Any] | None:
        updated = self.db["recommendations"].find_one_and_update(
            {"id": rec_id},
            {"$set": {"status": status, "updated_at": datetime.now(timezone.utc).isoformat()}},
            projection={"_id": 0},
            return_document=True,
        )
        if updated is not None:
            self.db["recommendation_feedback"].insert_one(
                {
                    "recommendation_id": rec_id,
                    "user_action": status,
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                }
            )
        return updated

    def save_model_run(self, record: dict[str, Any]) -> str:
        doc = _serialize_doc(record)
        if doc.get("is_active", False):
            self.db["model_runs"].update_many({"is_active": True}, {"$set": {"is_active": False}})
        self.db["model_runs"].update_one(
            {"model_version": doc["model_version"]}, {"$set": doc}, upsert=True
        )
        return str(doc["model_version"])

    def get_active_model_run(self) -> dict[str, Any] | None:
        return self.db["model_runs"].find_one({"is_active": True}, {"_id": 0})

    def list_model_runs(self, limit: int = 20) -> list[dict[str, Any]]:
        return list(
            self.db["model_runs"].find({}, {"_id": 0}).sort("trained_at", DESCENDING).limit(limit)
        )


class InMemoryRepository(Repository):
    """Lightweight in-memory repository for CSV mode and unit tests without MongoDB."""

    def __init__(
        self,
        sales_df: pd.DataFrame | None = None,
        products_df: pd.DataFrame | None = None,
    ) -> None:
        self.sales_df = sales_df.copy() if sales_df is not None else pd.DataFrame()
        self.products_df = products_df.copy() if products_df is not None else pd.DataFrame()
        self.forecasts: list[dict[str, Any]] = []
        self.recommendations: dict[str, dict[str, Any]] = {}
        self.model_runs: list[dict[str, Any]] = []
        self.feedback: list[dict[str, Any]] = []

    def get_sales(
        self,
        start: date | datetime | None = None,
        end: date | datetime | None = None,
    ) -> pd.DataFrame:
        if self.sales_df.empty:
            return pd.DataFrame()
        df = self.sales_df.copy()
        df["date"] = pd.to_datetime(df["date"])
        if start is not None:
            df = df[df["date"] >= pd.Timestamp(start)]
        if end is not None:
            df = df[df["date"] <= pd.Timestamp(end)]
        return df.reset_index(drop=True)

    def get_products(self) -> pd.DataFrame:
        return self.products_df.copy()

    def save_forecasts(self, records: list[dict[str, Any]]) -> int:
        index = {
            (r["product_id"], r["generated_at"], r["horizon_days"]): r for r in self.forecasts
        }
        for rec in records:
            doc = _serialize_doc(rec)
            index[(doc["product_id"], doc["generated_at"], doc["horizon_days"])] = doc
        self.forecasts = list(index.values())
        return len(records)

    def get_forecasts(
        self,
        product_id: str | None = None,
        category_id: str | None = None,
        trend: str | None = None,
        horizon_days: int | None = None,
        latest_only: bool = True,
    ) -> list[dict[str, Any]]:
        rows = list(self.forecasts)
        if not rows:
            return []
        if latest_only:
            latest_ts = max(r["generated_at"] for r in rows)
            rows = [r for r in rows if r["generated_at"] == latest_ts]
        if product_id:
            rows = [r for r in rows if r["product_id"] == product_id]
        if trend:
            rows = [r for r in rows if r.get("trend") == trend]
        if horizon_days is not None:
            rows = [r for r in rows if r.get("horizon_days") == horizon_days]
        if category_id and not self.products_df.empty:
            cat_prods = set(
                self.products_df.loc[
                    self.products_df["category_id"] == category_id, "product_id"
                ].tolist()
            )
            rows = [r for r in rows if r["product_id"] in cat_prods]
        return sorted(rows, key=lambda r: (r["product_id"], r["horizon_days"]))

    def save_recommendations(self, records: list[dict[str, Any]]) -> int:
        for rec in records:
            doc = _serialize_doc(rec)
            doc.setdefault("id", str(uuid4()))
            doc.setdefault("status", "PENDING")
            self.recommendations[doc["id"]] = doc
        return len(records)

    def get_recommendations(
        self,
        rec_type: str | None = None,
        priority: str | None = None,
        status: str | None = None,
        product_id: str | None = None,
    ) -> list[dict[str, Any]]:
        rows = list(self.recommendations.values())
        if rec_type:
            rows = [r for r in rows if r.get("type") == rec_type]
        if priority:
            rows = [r for r in rows if r.get("priority") == priority]
        if status:
            rows = [r for r in rows if r.get("status") == status]
        if product_id:
            rows = [r for r in rows if r.get("product_id") == product_id]
        return sorted(rows, key=lambda r: r.get("generated_at", ""), reverse=True)

    def update_recommendation_status(self, rec_id: str, status: str) -> dict[str, Any] | None:
        rec = self.recommendations.get(rec_id)
        if rec is None:
            return None
        rec["status"] = status
        rec["updated_at"] = datetime.now(timezone.utc).isoformat()
        self.feedback.append(
            {
                "recommendation_id": rec_id,
                "user_action": status,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        )
        return dict(rec)

    def save_model_run(self, record: dict[str, Any]) -> str:
        doc = _serialize_doc(record)
        if doc.get("is_active", False):
            for r in self.model_runs:
                r["is_active"] = False
        self.model_runs = [r for r in self.model_runs if r["model_version"] != doc["model_version"]]
        self.model_runs.append(doc)
        return str(doc["model_version"])

    def get_active_model_run(self) -> dict[str, Any] | None:
        for r in self.model_runs:
            if r.get("is_active"):
                return dict(r)
        return None

    def list_model_runs(self, limit: int = 20) -> list[dict[str, Any]]:
        return sorted(self.model_runs, key=lambda r: r.get("trained_at", ""), reverse=True)[:limit]
