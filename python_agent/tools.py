import math
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, Optional

from bson import ObjectId
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from pymongo import MongoClient

_mongo_client: Optional[MongoClient] = None


def get_mongo_client() -> MongoClient:
    global _mongo_client
    uri = os.getenv("MONGODB_URI") or "mongodb://localhost:27017/grocery_inventory"
    if _mongo_client is None:
        _mongo_client = MongoClient(uri, serverSelectionTimeoutMS=8000)
    return _mongo_client


def get_store_db(store_db_name: str):
    if not store_db_name or not re.match(r"^[a-zA-Z0-9_-]{1,64}$", store_db_name):
        raise ValueError("Invalid store database identifier")
    return get_mongo_client()[store_db_name]


def _serialize_product(p: Dict[str, Any]) -> Dict[str, Any]:
    stock = int(p.get("currentStock", 0) or 0)
    min_stock = int(p.get("minimumStock", 10) or 10)
    if stock <= 0:
        status = "out"
    elif stock <= min_stock:
        status = "low"
    elif stock <= min_stock * 2:
        status = "medium"
    else:
        status = "high"

    expiry_raw = p.get("expiryDate")
    days_until_expiry = None
    expiry_iso = None
    if isinstance(expiry_raw, datetime):
        exp_utc = expiry_raw if expiry_raw.tzinfo else expiry_raw.replace(tzinfo=timezone.utc)
        days_until_expiry = int((exp_utc - datetime.now(timezone.utc)).total_seconds() // 86400)
        expiry_iso = exp_utc.date().isoformat()
    elif isinstance(expiry_raw, str):
        expiry_iso = expiry_raw[:10]

    cost = float(p.get("costPrice", 0) or 0)
    sell = float(p.get("sellingPrice", 0) or 0)
    margin = round(((sell - cost) / cost * 100), 2) if cost > 0 else 0.0

    return {
        "id": str(p["_id"]),
        "name": p.get("name", ""),
        "category": p.get("category", ""),
        "currentStock": stock,
        "minimumStock": min_stock,
        "maxStock": int(p.get("maxStock", 100) or 100),
        "costPrice": round(cost, 2),
        "sellingPrice": round(sell, 2),
        "profitMarginPct": margin,
        "stockStatus": status,
        "supplier": p.get("supplier", ""),
        "salesVelocity": float(p.get("salesVelocity", 0) or 0),
        "expiryDate": expiry_iso,
        "daysUntilExpiry": days_until_expiry,
        "location": p.get("location", ""),
        "batchNumber": p.get("batchNumber", ""),
        "barcode": p.get("barcode", ""),
    }


_PRODUCT_PROJECTION = {
    "name": 1,
    "category": 1,
    "currentStock": 1,
    "minimumStock": 1,
    "maxStock": 1,
    "costPrice": 1,
    "sellingPrice": 1,
    "supplier": 1,
    "salesVelocity": 1,
    "expiryDate": 1,
    "location": 1,
    "batchNumber": 1,
    "barcode": 1,
}


def _compute_fallback_cards(db, section: str) -> List[Dict[str, Any]]:
    products = list(db["products"].find({}, _PRODUCT_PROJECTION))
    if section == "alerts":
        cards = []
        idx = 0
        for p in products:
            cur = int(p.get("currentStock", 0) or 0)
            mn = int(p.get("minimumStock", 10) or 10)
            if cur <= mn:
                idx += 1
                deficit = mn - cur
                cards.append({
                    "cardNumber": idx,
                    "product": p,
                    "suggestedQuantity": max(deficit * 2, mn),
                })
        return cards

    sup_lead_map = {
        (s.get("name") or ""): int(s.get("avgLeadTime", 3) or 3)
        for s in db["suppliers"].find({}, {"name": 1, "avgLeadTime": 1})
    }
    suggestions = []
    priority_order = {"high": 3, "medium": 2, "low": 1}
    for p in products:
        cur = int(p.get("currentStock", 0) or 0)
        mn = int(p.get("minimumStock", 10) or 10)
        mx = int(p.get("maxStock", 100) or 100)
        vel = float(p.get("salesVelocity", 0) or 0)
        days_of_stock = (cur / vel) if vel > 0 else 999.0
        lead_time = sup_lead_map.get(p.get("supplier", ""), 3)

        qty = 0
        priority = ""
        if cur <= mn:
            qty = mx - cur
            priority = "high"
        elif days_of_stock <= lead_time + 2:
            qty = int(math.ceil(vel * (lead_time + 7))) - cur
            priority = "medium"
        elif days_of_stock <= lead_time + 7:
            qty = int(math.ceil(vel * (lead_time + 14))) - cur
            priority = "low"

        if priority and qty > 0:
            suggestions.append({
                "product": p,
                "suggestedQuantity": qty,
                "priority": priority,
            })

    suggestions.sort(key=lambda x: priority_order[x["priority"]], reverse=True)
    return [
        {"cardNumber": i + 1, "product": s["product"], "suggestedQuantity": s["suggestedQuantity"]}
        for i, s in enumerate(suggestions)
    ]


def _resolve_card_product(
    db,
    card_number: int,
    card_section: Optional[str],
    ui_context: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    active_section = (ui_context or {}).get("activeSection") or ""
    section = card_section or ("alerts" if active_section == "alerts" else "reorder")
    label = SECTION_LABELS.get(section, section)

    ctx_list = (ui_context or {}).get(section)
    if isinstance(ctx_list, list) and len(ctx_list) > 0:
        matched = next((c for c in ctx_list if int(c.get("cardNumber", 0) or 0) == card_number), None)
        if not matched:
            return {"error": f"Card #{card_number} was not found in {label}. There are {len(ctx_list)} card(s) visible."}
        prod = None
        pid_raw = str(matched.get("productId") or "").strip()
        if pid_raw and ObjectId.is_valid(pid_raw):
            prod = db["products"].find_one({"_id": ObjectId(pid_raw)})
        if not prod and matched.get("productName"):
            prod = _find_best_product(db, str(matched["productName"]))
        if not prod:
            return {"error": f"Product on Card #{card_number} in {label} could not be verified in your store database."}
        suggested = int(matched.get("suggestedQuantity") or 0)
        return {"product": prod, "section": section, "cardNumber": card_number, "suggestedQuantity": suggested}

    fallback_cards = _compute_fallback_cards(db, section)
    if card_number > len(fallback_cards):
        return {"error": f"Card #{card_number} was not found in {label}. There are {len(fallback_cards)} card(s)."}
    item = fallback_cards[card_number - 1]
    return {
        "product": item["product"],
        "section": section,
        "cardNumber": card_number,
        "suggestedQuantity": int(item["suggestedQuantity"]),
    }


def _find_best_product(db, product_query: str) -> Optional[Dict[str, Any]]:
    if not product_query:
        return None
    q = product_query.strip()
    products = list(db["products"].find({}, _PRODUCT_PROJECTION))
    if not products:
        return None

    q_lower = q.lower()
    for p in products:
        if (p.get("name") or "").lower() == q_lower:
            return p
    for p in products:
        if q_lower in (p.get("name") or "").lower():
            return p

    tokens = [t for t in re.sub(r"[^a-z0-9\s]", " ", q_lower).split() if t]
    best = None
    best_score = 0
    for p in products:
        hay = f"{p.get('name', '')} {p.get('category', '')} {p.get('batchNumber', '')} {p.get('barcode', '')}".lower()
        score = sum((2 if len(t) >= 4 else 1) for t in tokens if t in hay)
        if score > best_score:
            best_score = score
            best = p
    return best if best_score >= min(2, len(tokens)) and best_score > 0 else None


# ─── Pydantic Argument Validation Schemas (for all 17 tools) ─────────────────
class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class StoreOverviewArgs(_StrictModel):
    detailed: Optional[bool] = True


class SearchProductsArgs(_StrictModel):
    query: Optional[str] = Field(default=None, max_length=120)
    category: Optional[str] = Field(default=None, max_length=80)
    stock_status: Optional[Literal["out", "low", "medium", "high"]] = None
    min_price: Optional[float] = Field(default=None, ge=0, le=1000000)
    max_price: Optional[float] = Field(default=None, ge=0, le=1000000)
    sort_by: Optional[Literal["name", "stock_asc", "stock_desc", "price_asc", "price_desc", "velocity_desc"]] = "name"
    limit: Optional[int] = Field(default=15, ge=1, le=40)


class LowStockArgs(_StrictModel):
    limit: Optional[int] = Field(default=15, ge=1, le=40)


class ExpiringProductsArgs(_StrictModel):
    days: Optional[int] = Field(default=30, ge=1, le=3650)


class SalesAnalyticsArgs(_StrictModel):
    days: Optional[int] = Field(default=30, ge=1, le=3650)


class SuppliersArgs(_StrictModel):
    query: Optional[str] = Field(default=None, max_length=120)


class CategoriesArgs(_StrictModel):
    sort_by: Optional[Literal["name", "value_desc", "count_desc"]] = "name"


class ReorderLogsArgs(_StrictModel):
    limit: Optional[int] = Field(default=10, ge=1, le=30)


SECTION_LABELS = {
    "dashboard": "Dashboard",
    "products": "Real-time Stock",
    "alerts": "Low Stock Alerts",
    "reorder": "Auto Reordering",
    "expiry": "Expiry Tracking",
    "categories": "Category Management",
    "suppliers": "Supplier Management",
    "salesprofit": "Sales & Profit",
    "valuation": "Inventory Valuation",
    "prediction": "Prediction Window",
    "intelligence": "Intelligence",
}
PREDICTION_SUBTAB_LABELS = {
    "forecasts": "Forecasts",
    "anomalies": "Anomalies",
    "seasonal": "Seasonal Analysis",
    "procurement": "Procurement",
    "strategy": "Business Strategy",
}
STAFF_RESTRICTED_SECTIONS = {"categories", "suppliers", "salesprofit", "prediction"}


class UiNavigateArgs(_StrictModel):
    section: Literal[
        "dashboard", "products", "alerts", "reorder", "expiry",
        "categories", "suppliers", "salesprofit", "valuation", "prediction", "intelligence"
    ]
    sub_tab: Optional[Literal["forecasts", "anomalies", "seasonal", "procurement", "strategy"]] = None


class UiFilterProductsArgs(_StrictModel):
    search: Optional[str] = Field(default="", max_length=120)
    category: Optional[str] = Field(default="", max_length=80)
    stock_status: Optional[Literal["all", "low", "out", "medium", "high"]] = "all"


class UiSetThemeArgs(_StrictModel):
    theme: Literal["dark", "light", "toggle"]


class UiRunForecastArgs(_StrictModel):
    period: Optional[int] = Field(default=None, ge=1, le=365)
    model: Optional[Literal["lightgbm", "linear", "sarima", "exponential"]] = None
    prediction_type: Optional[Literal["sales", "inventory", "seasonal", "anomaly", "procurement"]] = None
    aggregation: Optional[Literal["daily", "weekly", "monthly", "quarterly"]] = None
    sub_tab: Optional[Literal["forecasts", "anomalies", "seasonal", "procurement", "strategy"]] = None
    generate_business_plan: Optional[bool] = False
    run_analytics: Optional[bool] = True


class ProposeAdjustStockArgs(_StrictModel):
    product_name: str = Field(min_length=1, max_length=120)
    adjustment_type: Literal["increase", "decrease", "set"]
    quantity: int = Field(ge=0, le=1000000)
    reason: Optional[Literal["recount", "damaged", "expired", "theft", "supplier", "other"]] = "recount"


class SaleLineItemArg(_StrictModel):
    product_name: str = Field(min_length=1, max_length=120)
    quantity: int = Field(ge=1, le=100000)


class ProposeRecordSaleArgs(_StrictModel):
    items: List[SaleLineItemArg] = Field(min_length=1, max_length=25)
    notes: Optional[str] = Field(default=None, max_length=300)


class ProposeReorderArgs(_StrictModel):
    product_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    card_number: Optional[int] = Field(default=None, ge=1, le=500)
    card_section: Optional[Literal["alerts", "reorder"]] = None
    quantity: Optional[int] = Field(default=None, ge=1, le=1000000)
    call_supplier: Optional[bool] = False
    notes: Optional[str] = Field(default=None, max_length=300)


class ProposeCreateProductArgs(_StrictModel):
    name: str = Field(min_length=1, max_length=120)
    category: str = Field(min_length=1, max_length=80)
    currentStock: Optional[int] = Field(default=50, ge=0, le=1000000)
    minimumStock: Optional[int] = Field(default=15, ge=0, le=1000000)
    maxStock: Optional[int] = Field(default=None, ge=1, le=1000000)
    costPrice: Optional[float] = Field(default=None, ge=0, le=1000000)
    sellingPrice: float = Field(ge=0.01, le=1000000)
    supplier: Optional[str] = Field(default=None, max_length=120)
    location: Optional[str] = Field(default=None, max_length=120)


class ProposeDeleteProductArgs(_StrictModel):
    product_name: str = Field(min_length=1, max_length=120)


TOOL_VALIDATORS = {
    "get_store_overview": StoreOverviewArgs,
    "search_products": SearchProductsArgs,
    "get_low_stock_products": LowStockArgs,
    "get_expiring_products": ExpiringProductsArgs,
    "get_sales_analytics": SalesAnalyticsArgs,
    "get_suppliers": SuppliersArgs,
    "get_categories": CategoriesArgs,
    "get_reorder_logs": ReorderLogsArgs,
    "ui_navigate": UiNavigateArgs,
    "ui_filter_products": UiFilterProductsArgs,
    "ui_set_theme": UiSetThemeArgs,
    "ui_run_forecast": UiRunForecastArgs,
    "propose_adjust_stock": ProposeAdjustStockArgs,
    "propose_record_sale": ProposeRecordSaleArgs,
    "propose_reorder_supplier": ProposeReorderArgs,
    "propose_create_product": ProposeCreateProductArgs,
    "propose_delete_product": ProposeDeleteProductArgs,
}

READ_TOOLS = {
    "get_store_overview",
    "search_products",
    "get_low_stock_products",
    "get_expiring_products",
    "get_sales_analytics",
    "get_suppliers",
    "get_categories",
    "get_reorder_logs",
}
UI_TOOLS = {"ui_navigate", "ui_filter_products", "ui_set_theme", "ui_run_forecast"}
PROPOSE_TOOLS = {
    "propose_adjust_stock",
    "propose_record_sale",
    "propose_reorder_supplier",
    "propose_create_product",
    "propose_delete_product",
}


# ─── Gemini Function Declarations (All 17 Tools Preserved) ───────────────────
TOOL_DECLARATIONS = [
    {
        "name": "get_store_overview",
        "description": "Use for overall store KPIs: total products, inventory cost & retail value, low stock count, out of stock count, expiring within 30 days count, and 7-day & 30-day revenue. Do NOT use for individual product lookups.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "detailed": {"type": "BOOLEAN", "description": "Optional flag to include category and supplier counts (default true)"}
            }
        }
    },
    {
        "name": "search_products",
        "description": "Use to search, filter, or sort products by name, code, category, stock status, or price range. Do NOT use for aggregate sales analytics.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "query": {"type": "STRING", "description": "Optional product name, code (like P0001), supplier, or barcode keyword"},
                "category": {"type": "STRING", "description": "Optional category name (e.g. Groceries, Clothing, Electronics, Furniture, Toys)"},
                "stock_status": {"type": "STRING", "enum": ["out", "low", "medium", "high"], "description": "Filter by stock status"},
                "min_price": {"type": "NUMBER", "description": "Minimum selling price"},
                "max_price": {"type": "NUMBER", "description": "Maximum selling price"},
                "sort_by": {"type": "STRING", "enum": ["name", "stock_asc", "stock_desc", "price_asc", "price_desc", "velocity_desc"], "description": "Sort order"},
                "limit": {"type": "INTEGER", "description": "Max items to return (1-40, default 15)"}
            }
        }
    },
    {
        "name": "get_low_stock_products",
        "description": "Use when asked which products are low or out of stock and need reordering.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "limit": {"type": "INTEGER", "description": "Max results (1-40, default 15)"}
            }
        }
    },
    {
        "name": "get_expiring_products",
        "description": "Use when asked which products are expiring soon or already expired.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "days": {"type": "INTEGER", "description": "Lookahead window in days (1-3650, default 30)"}
            }
        }
    },
    {
        "name": "get_sales_analytics",
        "description": "Use to compute actual sales revenue, estimated cost & profit, units sold, and top-selling products over the past N days.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "days": {"type": "INTEGER", "description": "Number of days to analyze (1-3650, default 30)"}
            }
        }
    },
    {
        "name": "get_suppliers",
        "description": "Use to list suppliers with contact name, phone, email, reliability %, and average lead time.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "query": {"type": "STRING", "description": "Optional supplier name filter"}
            }
        }
    },
    {
        "name": "get_categories",
        "description": "Use to list store categories with product count, stock units, and inventory value per category.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "sort_by": {"type": "STRING", "enum": ["name", "value_desc", "count_desc"], "description": "Optional sort order"}
            }
        }
    },
    {
        "name": "get_reorder_logs",
        "description": "Use to inspect recent supplier reorder emails, AI voice calls, and fulfillment status.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "limit": {"type": "INTEGER", "description": "Max logs (1-30, default 10)"}
            }
        }
    },
    {
        "name": "ui_navigate",
        "description": (
            "ALWAYS call this when the user asks to open, go to, switch to, or navigate to a dashboard tab, window, "
            "or Prediction Window sub-tab (e.g., 'open prediction window' -> section='prediction', 'open anomalies' -> "
            "section='prediction', sub_tab='anomalies', 'open procurement' -> sub_tab='procurement', 'open business strategy' -> sub_tab='strategy'). "
            "Does not modify database records."
        ),
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "section": {
                    "type": "STRING",
                    "enum": ["dashboard", "products", "alerts", "reorder", "expiry", "categories", "suppliers", "salesprofit", "valuation", "prediction", "intelligence"],
                    "description": (
                        "Target section ID: dashboard (Dashboard), products (Real-time Stock), alerts (Low Stock Alerts), "
                        "reorder (Auto Reordering), expiry (Expiry Tracking), categories (Category Management), "
                        "suppliers (Supplier Management), salesprofit (Sales & Profit), valuation (Inventory Valuation), "
                        "prediction (Prediction Window), intelligence (Intelligence)"
                    )
                },
                "sub_tab": {
                    "type": "STRING",
                    "enum": ["forecasts", "anomalies", "seasonal", "procurement", "strategy"],
                    "description": "Optional Prediction Window sub-tab (forecasts, anomalies, seasonal, procurement, strategy)"
                }
            },
            "required": ["section"]
        }
    },
    {
        "name": "ui_filter_products",
        "description": "Use to navigate to Real-time Stock and apply live UI search/category/stock filters.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "search": {"type": "STRING", "description": "Search box text"},
                "category": {"type": "STRING", "description": "Exact category filter or empty string for all"},
                "stock_status": {"type": "STRING", "enum": ["all", "low", "out", "medium", "high"], "description": "Stock status filter ('all' clears the filter)"}
            }
        }
    },
    {
        "name": "ui_set_theme",
        "description": "Use to switch the UI between dark and light mode.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "theme": {"type": "STRING", "enum": ["dark", "light", "toggle"]}
            },
            "required": ["theme"]
        }
    },
    {
        "name": "ui_run_forecast",
        "description": (
            "Use to control Prediction Window: change forecast model (lightgbm, linear, sarima), period (7/30/90/180), "
            "prediction type, aggregation level, switch sub-tabs (forecasts, anomalies, seasonal, procurement, strategy), "
            "run advanced analytics, and/or trigger Generate AI Plan (generate_business_plan=True)."
        ),
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "period": {"type": "INTEGER", "description": "Forecast horizon in days (7, 30, 90, or 180)"},
                "model": {"type": "STRING", "enum": ["lightgbm", "linear", "sarima"], "description": "Forecasting model (lightgbm = LightGBM ML Trees, linear = Linear Regression, sarima = SARIMA v2)"},
                "prediction_type": {"type": "STRING", "enum": ["sales", "inventory", "seasonal", "anomaly", "procurement"], "description": "Prediction type dropdown"},
                "aggregation": {"type": "STRING", "enum": ["daily", "weekly", "monthly", "quarterly"], "description": "Aggregation level dropdown"},
                "sub_tab": {"type": "STRING", "enum": ["forecasts", "anomalies", "seasonal", "procurement", "strategy"], "description": "Sub-tab inside Prediction Window"},
                "generate_business_plan": {"type": "BOOLEAN", "description": "True to open Business Strategy and click Generate AI Plan"},
                "run_analytics": {"type": "BOOLEAN", "description": "True (default) to run Advanced Analytics charts"}
            }
        }
    },
    {
        "name": "propose_adjust_stock",
        "description": "Use ONLY when the user explicitly requests to increase, decrease, or set a product's stock. Never executes directly; opens confirmation popup.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "product_name": {"type": "STRING", "description": "Product name or ID (e.g. Clothing P0001)"},
                "adjustment_type": {"type": "STRING", "enum": ["increase", "decrease", "set"]},
                "quantity": {"type": "INTEGER", "description": "Non-negative quantity to adjust or set"},
                "reason": {"type": "STRING", "enum": ["recount", "damaged", "expired", "theft", "supplier", "other"], "description": "Adjustment reason"}
            },
            "required": ["product_name", "adjustment_type", "quantity"]
        }
    },
    {
        "name": "propose_record_sale",
        "description": "Use ONLY when the user explicitly asks to record a sale for specific product(s) and quantity. Opens confirmation popup.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "items": {
                    "type": "ARRAY",
                    "items": {
                        "type": "OBJECT",
                        "properties": {
                            "product_name": {"type": "STRING"},
                            "quantity": {"type": "INTEGER"}
                        },
                        "required": ["product_name", "quantity"]
                    }
                },
                "notes": {"type": "STRING"}
            },
            "required": ["items"]
        }
    },
    {
        "name": "propose_reorder_supplier",
        "description": (
            "Use ONLY when the user explicitly requests sending a supplier reorder email or AI phone call. "
            "Supports identifying a product either by product_name OR by card_number (e.g. Card #1) in Auto Reordering ('reorder') or Low Stock Alerts ('alerts'). Opens confirmation popup."
        ),
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "product_name": {"type": "STRING", "description": "Product name or ID (required if card_number is omitted)"},
                "card_number": {"type": "INTEGER", "description": "1-based card number shown on Auto Reordering or Low Stock Alerts cards"},
                "card_section": {"type": "STRING", "enum": ["reorder", "alerts"], "description": "Tab containing the numbered card ('reorder' for Auto Reordering, 'alerts' for Low Stock Alerts)"},
                "quantity": {"type": "INTEGER", "description": "Optional reorder quantity; omit for card's suggested quantity"},
                "call_supplier": {"type": "BOOLEAN", "description": "True to also dispatch an AI voice call; false for email only"},
                "notes": {"type": "STRING"}
            }
        }
    },
    {
        "name": "propose_create_product",
        "description": "Use ONLY when the user explicitly asks to create/add a new product with a name, category, and selling price. Opens confirmation popup.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "name": {"type": "STRING"},
                "category": {"type": "STRING"},
                "currentStock": {"type": "INTEGER"},
                "minimumStock": {"type": "INTEGER"},
                "maxStock": {"type": "INTEGER"},
                "costPrice": {"type": "NUMBER"},
                "sellingPrice": {"type": "NUMBER"},
                "supplier": {"type": "STRING"},
                "location": {"type": "STRING"}
            },
            "required": ["name", "category", "sellingPrice"]
        }
    },
    {
        "name": "propose_delete_product",
        "description": "Use ONLY when the user explicitly asks to delete a specific product. Opens danger confirmation requiring manual phrase.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "product_name": {"type": "STRING"}
            },
            "required": ["product_name"]
        }
    }
]


# ─── Tool Execution Engine (Validated + Tenant-Isolated) ─────────────────────
def execute_tool(
    name: str,
    raw_args: Dict[str, Any],
    store_db_name: str,
    user_role: str,
    ui_actions: List[Dict[str, Any]],
    pending_confirmations: List[Dict[str, Any]],
    ui_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    validator = TOOL_VALIDATORS.get(name)
    if not validator:
        return {"error": f"Unknown tool: {name}"}

    try:
        validated = validator.model_validate(raw_args or {})
    except ValidationError as exc:
        issues = "; ".join(f"{'.'.join(str(x) for x in e['loc'])}: {e['msg']}" for e in exc.errors()[:3])
        return {"error": f"Invalid arguments for {name}: {issues}"}

    args = validated.model_dump()
    db = get_store_db(store_db_name)
    role = (user_role or "staff").lower()

    if name == "get_store_overview":
        products = [_serialize_product(p) for p in db["products"].find({}, _PRODUCT_PROJECTION)]
        total_cost_val = sum(p["currentStock"] * p["costPrice"] for p in products)
        total_retail_val = sum(p["currentStock"] * p["sellingPrice"] for p in products)
        low_count = sum(1 for p in products if p["stockStatus"] == "low")
        out_count = sum(1 for p in products if p["stockStatus"] == "out")
        exp_count = sum(1 for p in products if p["daysUntilExpiry"] is not None and p["daysUntilExpiry"] <= 30)

        now = datetime.now(timezone.utc)
        since_7 = now - timedelta(days=7)
        since_30 = now - timedelta(days=30)
        rev_7 = 0.0
        rev_30 = 0.0
        for s in db["sales"].find({"saleDate": {"$gte": since_30}}, {"saleDate": 1, "totalAmount": 1}):
            amt = float(s.get("totalAmount", 0) or 0)
            rev_30 += amt
            sd = s.get("saleDate")
            if isinstance(sd, datetime):
                sd_utc = sd if sd.tzinfo else sd.replace(tzinfo=timezone.utc)
                if sd_utc >= since_7:
                    rev_7 += amt
        return {
            "totalProducts": len(products),
            "totalInventoryCostValue": round(total_cost_val, 2),
            "totalInventoryRetailValue": round(total_retail_val, 2),
            "lowStockCount": low_count,
            "outOfStockCount": out_count,
            "expiringWithin30DaysCount": exp_count,
            "revenueLast7Days": round(rev_7, 2),
            "revenueLast30Days": round(rev_30, 2),
            "categoriesCount": db["categories"].count_documents({}),
            "suppliersCount": db["suppliers"].count_documents({}),
        }

    if name == "search_products":
        products = [_serialize_product(p) for p in db["products"].find({}, _PRODUCT_PROJECTION)]
        q = (args.get("query") or "").strip().lower()
        cat = (args.get("category") or "").strip().lower()
        status = (args.get("stock_status") or "").strip().lower()
        min_p = args.get("min_price")
        max_p = args.get("max_price")

        if q:
            tokens = [t for t in q.split() if t]
            products = [
                p for p in products
                if all(t in f"{p['name']} {p['category']} {p['supplier']} {p['batchNumber']} {p['barcode']}".lower() for t in tokens)
            ]
        if cat:
            products = [p for p in products if cat in p["category"].lower()]
        if status:
            products = [p for p in products if p["stockStatus"] == status]
        if min_p is not None:
            products = [p for p in products if p["sellingPrice"] >= float(min_p)]
        if max_p is not None:
            products = [p for p in products if p["sellingPrice"] <= float(max_p)]

        sort_by = args.get("sort_by") or "name"
        if sort_by == "stock_asc":
            products.sort(key=lambda x: x["currentStock"])
        elif sort_by == "stock_desc":
            products.sort(key=lambda x: x["currentStock"], reverse=True)
        elif sort_by == "price_asc":
            products.sort(key=lambda x: x["sellingPrice"])
        elif sort_by == "price_desc":
            products.sort(key=lambda x: x["sellingPrice"], reverse=True)
        elif sort_by == "velocity_desc":
            products.sort(key=lambda x: x["salesVelocity"], reverse=True)
        else:
            products.sort(key=lambda x: x["name"])

        limit = int(args.get("limit") or 15)
        return {"totalMatched": len(products), "products": products[:limit]}

    if name == "get_low_stock_products":
        products = [_serialize_product(p) for p in db["products"].find({}, _PRODUCT_PROJECTION)]
        low = [p for p in products if p["currentStock"] <= p["minimumStock"]]
        for i, p in enumerate(low):
            deficit = p["minimumStock"] - p["currentStock"]
            p["cardNumber"] = i + 1
            p["recommendedReorderQty"] = max(deficit * 2, p["minimumStock"])
        low_sorted = sorted(low, key=lambda x: x["currentStock"])
        limit = int(args.get("limit") or 15)
        return {"totalLowOrOut": len(low), "products": low_sorted[:limit]}

    if name == "get_expiring_products":
        days = int(args.get("days") or 30)
        products = [_serialize_product(p) for p in db["products"].find({}, _PRODUCT_PROJECTION)]
        exp = [p for p in products if p["daysUntilExpiry"] is not None and p["daysUntilExpiry"] <= days]
        exp.sort(key=lambda x: x["daysUntilExpiry"])
        return {"windowDays": days, "totalExpiring": len(exp), "products": exp[:30]}

    if name == "get_sales_analytics":
        days = int(args.get("days") or 30)
        since = datetime.now(timezone.utc) - timedelta(days=days)
        sales = list(db["sales"].find({"saleDate": {"$gte": since}}, {"totalAmount": 1, "items": 1, "saleDate": 1}).sort("saleDate", -1))
        product_cost_map = {str(p["_id"]): float(p.get("costPrice", 0) or 0) for p in db["products"].find({}, {"costPrice": 1})}

        total_rev = 0.0
        total_cost = 0.0
        total_units = 0
        by_product: Dict[str, Dict[str, Any]] = {}
        for s in sales:
            total_rev += float(s.get("totalAmount", 0) or 0)
            for item in s.get("items", []):
                qty = int(item.get("quantity", 0) or 0)
                sub = float(item.get("subtotal", 0) or 0)
                pid = str(item.get("productId", ""))
                pname = item.get("productName", "Unknown")
                total_units += qty
                total_cost += qty * product_cost_map.get(pid, 0.0)
                entry = by_product.setdefault(pname, {"productName": pname, "unitsSold": 0, "revenue": 0.0})
                entry["unitsSold"] += qty
                entry["revenue"] = round(entry["revenue"] + sub, 2)

        top_products = sorted(by_product.values(), key=lambda x: x["revenue"], reverse=True)[:10]
        return {
            "windowDays": days,
            "salesRecords": len(sales),
            "actualRevenue": round(total_rev, 2),
            "estimatedCost": round(total_cost, 2),
            "estimatedProfit": round(total_rev - total_cost, 2),
            "totalUnitsSold": total_units,
            "topProductsByRevenue": top_products,
        }

    if name == "get_suppliers":
        q = (args.get("query") or "").strip().lower()
        suppliers = []
        for s in db["suppliers"].find({}, {"name": 1, "contact": 1, "phone": 1, "email": 1, "reliability": 1, "avgLeadTime": 1}):
            if q and q not in (s.get("name") or "").lower():
                continue
            suppliers.append({
                "id": str(s["_id"]),
                "name": s.get("name", ""),
                "contact": s.get("contact", ""),
                "phone": s.get("phone", ""),
                "email": s.get("email", ""),
                "reliability": s.get("reliability", 90),
                "avgLeadTimeDays": s.get("avgLeadTime", 3),
            })
        return {"suppliers": suppliers}

    if name == "get_categories":
        cats = [c.get("name", "") for c in db["categories"].find({}, {"name": 1})]
        products = [_serialize_product(p) for p in db["products"].find({}, _PRODUCT_PROJECTION)]
        summary = {}
        for c in cats:
            summary[c] = {"name": c, "productCount": 0, "totalStockUnits": 0, "inventoryValue": 0.0}
        for p in products:
            entry = summary.setdefault(p["category"], {"name": p["category"], "productCount": 0, "totalStockUnits": 0, "inventoryValue": 0.0})
            entry["productCount"] += 1
            entry["totalStockUnits"] += p["currentStock"]
            entry["inventoryValue"] = round(entry["inventoryValue"] + p["currentStock"] * p["costPrice"], 2)
        result_cats = list(summary.values())
        cat_sort = args.get("sort_by") or "name"
        if cat_sort == "value_desc":
            result_cats.sort(key=lambda x: x["inventoryValue"], reverse=True)
        elif cat_sort == "count_desc":
            result_cats.sort(key=lambda x: x["productCount"], reverse=True)
        else:
            result_cats.sort(key=lambda x: x["name"])
        return {"categories": result_cats}

    if name == "get_reorder_logs":
        limit = int(args.get("limit") or 10)
        logs = []
        for l in db["reorderlogs"].find({}, {"productName": 1, "supplierName": 1, "reorderQuantity": 1, "emailStatus": 1, "callStatus": 1, "orderStatus": 1, "createdAt": 1}).sort("createdAt", -1).limit(limit):
            logs.append({
                "productName": l.get("productName", ""),
                "supplierName": l.get("supplierName", ""),
                "reorderQuantity": l.get("reorderQuantity", 0),
                "emailStatus": l.get("emailStatus", ""),
                "callStatus": l.get("callStatus", ""),
                "orderStatus": l.get("orderStatus", ""),
                "createdAt": l.get("createdAt").isoformat() if isinstance(l.get("createdAt"), datetime) else None,
            })
        return {"logs": logs}

    if name == "ui_navigate":
        section = args["section"]
        sub_tab = args.get("sub_tab")
        if sub_tab:
            section = "prediction"
        if role == "staff" and section in STAFF_RESTRICTED_SECTIONS:
            return {"error": f"Permission denied: role '{role}' cannot open {SECTION_LABELS.get(section, section)}."}
        ui_action: Dict[str, Any] = {"type": "navigate", "section": section}
        if sub_tab:
            ui_action["subTab"] = sub_tab
        ui_actions.append(ui_action)
        out: Dict[str, Any] = {"ok": True, "navigatedTo": section, "label": SECTION_LABELS.get(section, section)}
        if sub_tab:
            out["subTab"] = sub_tab
            out["subTabLabel"] = PREDICTION_SUBTAB_LABELS.get(sub_tab, sub_tab)
        return out

    if name == "ui_filter_products":
        raw_status = args.get("stock_status", "all")
        ui_actions.append({
            "type": "filter_products",
            "search": args.get("search") or "",
            "category": args.get("category") or "",
            "stockStatus": "" if raw_status in ("", "all", None) else raw_status,
        })
        return {"ok": True, "appliedFilter": args}

    if name == "ui_set_theme":
        theme = args["theme"]
        ui_actions.append({"type": "set_theme", "theme": theme})
        return {"ok": True, "theme": theme}

    if name == "ui_run_forecast":
        if role == "staff":
            return {"error": "Permission denied: role 'staff' cannot access Prediction Window."}
        sub_tab = "strategy" if args.get("generate_business_plan") else args.get("sub_tab")
        ui_actions.append({
            "type": "run_forecast",
            "period": args.get("period"),
            "model": args.get("model"),
            "predictionType": args.get("prediction_type"),
            "aggregation": args.get("aggregation"),
            "subTab": sub_tab,
            "generateBusinessPlan": bool(args.get("generate_business_plan", False)),
            "runAnalytics": args.get("run_analytics") if args.get("run_analytics") is not None else True,
        })
        return {"ok": True, "triggeredForecast": args, "subTab": sub_tab}

    # ─── Confirmation-Gated Proposal Tools ───────────────────────────────────
    if name == "propose_adjust_stock":
        if role not in ("admin", "owner"):
            return {"error": f"Permission denied: role '{role}' cannot adjust stock. Admin or Owner is required."}
        prod = _find_best_product(db, args["product_name"])
        if not prod:
            return {"error": f"Product '{args['product_name']}' was not found in your store."}
        p = _serialize_product(prod)
        adj_type = args["adjustment_type"]
        qty = int(args["quantity"])
        new_stock = p["currentStock"] + qty if adj_type == "increase" else (max(0, p["currentStock"] - qty) if adj_type == "decrease" else qty)
        reason = args.get("reason") or "recount"

        ui_actions.append({
            "type": "prefill_stock_adjust",
            "productId": p["id"],
            "adjustmentType": adj_type,
            "quantity": qty,
            "reason": reason,
        })
        pending_confirmations.append({
            "action": "adjust_stock",
            "badge": "Stock Adjustment",
            "danger": False,
            "title": f"{adj_type.title()} Stock — {p['name']}",
            "summary": f"Confirm {adj_type} of {qty} units for {p['name']}?",
            "details": [
                ["Product", p["name"]],
                ["Current Stock", f"{p['currentStock']} units"],
                ["Adjustment", f"{adj_type.upper()} ({qty} units)"],
                ["New Stock", f"{new_stock} units"],
                ["Reason", reason],
            ],
            "payload": {
                "productId": p["id"],
                "productName": p["name"],
                "adjustmentType": adj_type,
                "quantity": qty,
                "reason": reason,
            },
        })
        return {"confirmationQueued": True, "product": p["name"], "oldStock": p["currentStock"], "newStock": new_stock}

    if name == "propose_record_sale":
        raw_items = args["items"]
        resolved = []
        total_amount = 0.0
        for item in raw_items:
            prod = _find_best_product(db, item["product_name"])
            if not prod:
                return {"error": f"Product '{item['product_name']}' not found."}
            p = _serialize_product(prod)
            qty = int(item["quantity"])
            if qty > p["currentStock"]:
                return {"error": f"Insufficient stock for {p['name']}. Available: {p['currentStock']}, requested: {qty}."}
            sub = round(qty * p["sellingPrice"], 2)
            total_amount = round(total_amount + sub, 2)
            resolved.append({
                "productId": p["id"],
                "productName": p["name"],
                "quantity": qty,
                "price": p["sellingPrice"],
                "subtotal": sub,
                "currentStock": p["currentStock"],
            })

        ui_actions.append({"type": "prefill_sale", "items": resolved})
        details = [[f"{r['productName']} × {r['quantity']}", f"₹{r['subtotal']:.2f}"] for r in resolved]
        details.append(["Total Amount", f"₹{total_amount:.2f}"])
        pending_confirmations.append({
            "action": "record_sale",
            "badge": "Record Sale",
            "danger": False,
            "title": f"Record Sale ({len(resolved)} item{'s' if len(resolved) > 1 else ''})",
            "summary": f"Confirm recording this sale for ₹{total_amount:.2f}?",
            "details": details,
            "payload": {
                "items": [{"productId": r["productId"], "quantity": r["quantity"], "price": r["price"]} for r in resolved],
                "notes": args.get("notes") or "Recorded via InveXa Voice Agent",
            },
        })
        return {"confirmationQueued": True, "items": resolved, "totalAmount": total_amount}

    if name == "propose_reorder_supplier":
        if role not in ("manager", "admin", "owner"):
            return {"error": f"Permission denied: role '{role}' cannot place reorders."}

        card_num = args.get("card_number")
        card_section = args.get("card_section")
        resolved_section = card_section or "reorder"
        suggested_from_card = 0

        if card_num is not None:
            card_res = _resolve_card_product(db, int(card_num), card_section, ui_context)
            if "error" in card_res:
                return {"error": card_res["error"]}
            prod = card_res["product"]
            resolved_section = card_res["section"]
            suggested_from_card = int(card_res.get("suggestedQuantity") or 0)
        else:
            if not args.get("product_name"):
                return {"error": "Please specify either a product_name or a card_number to reorder."}
            prod = _find_best_product(db, args["product_name"])
            if not prod:
                return {"error": f"Product '{args['product_name']}' not found."}

        p = _serialize_product(prod)
        supplier_doc = db["suppliers"].find_one({"name": p["supplier"]}, {"email": 1, "phone": 1, "name": 1})
        if not supplier_doc:
            return {"error": f"Supplier '{p['supplier']}' not found in store suppliers."}
        qty = int(
            args.get("quantity")
            or (suggested_from_card if suggested_from_card > 0 else max(p["maxStock"] - p["currentStock"], p["minimumStock"] * 2))
        )
        call_supplier = bool(args.get("call_supplier", False))

        recipient_info = supplier_doc.get("phone") or supplier_doc.get("email") or "N/A"
        if not call_supplier and supplier_doc.get("email"):
            recipient_info = supplier_doc["email"]
        elif call_supplier and supplier_doc.get("phone"):
            recipient_info = f"{supplier_doc['phone']} / {supplier_doc.get('email', 'no email')}"

        if card_num is not None:
            ui_actions.append({
                "type": "spotlight_card",
                "section": resolved_section,
                "cardNumber": int(card_num),
                "productId": p["id"],
                "label": f"InveXa: Verified Card #{int(card_num)} — {p['name']}",
            })
        else:
            ui_actions.append({"type": "navigate", "section": "reorder"})

        card_tag = f"Card #{int(card_num)} ({SECTION_LABELS.get(resolved_section, resolved_section)}) — " if card_num is not None else ""
        details = []
        if card_num is not None:
            details.append(["Verified Card", f"#{int(card_num)} in {SECTION_LABELS.get(resolved_section, resolved_section)}"])
        details.extend([
            ["Product", p["name"]],
            ["Supplier", p["supplier"]],
            ["Recipient", recipient_info],
            ["Current Stock", f"{p['currentStock']} units"],
            ["Order Quantity", f"{qty} units"],
            ["Method", "AI Voice Call + Email" if call_supplier else "Email"],
        ])

        pending_confirmations.append({
            "action": "voice_call" if call_supplier else "reorder_email",
            "badge": "AI Supplier Call + Email" if call_supplier else "Supplier Reorder Email",
            "danger": False,
            "title": f"{'AI Call & Email' if call_supplier else 'Send Reorder Email'} — {card_tag}{p['name']}",
            "summary": f"{'Verified ' + card_tag if card_num is not None else ''}Send reorder request to {p['supplier']} ({recipient_info}) for {qty} units of {p['name']}?",
            "details": details,
            "payload": {
                "productId": p["id"],
                "productName": p["name"],
                "quantity": qty,
                "notes": args.get("notes") or (f"Card #{int(card_num)} ({resolved_section}) via InveXa Voice Agent" if card_num is not None else "Requested via InveXa Voice Agent"),
            },
        })
        return {
            "confirmationQueued": True,
            "cardNumber": int(card_num) if card_num is not None else None,
            "cardSection": resolved_section if card_num is not None else None,
            "product": p["name"],
            "supplier": p["supplier"],
            "recipient": recipient_info,
            "quantity": qty,
            "callSupplier": call_supplier,
        }

    if name == "propose_create_product":
        if role not in ("admin", "owner"):
            return {"error": f"Permission denied: role '{role}' cannot create products."}
        cats = [c.get("name", "") for c in db["categories"].find({}, {"name": 1})]
        sups = [s.get("name", "") for s in db["suppliers"].find({}, {"name": 1})]
        sell = float(args["sellingPrice"])
        cost = float(args.get("costPrice") if args.get("costPrice") is not None else round(sell * 0.72, 2))
        cat = args.get("category") or (cats[0] if cats else "Groceries")
        sup = args.get("supplier") or (sups[0] if sups else "General Supplier")
        curr_stock = int(args.get("currentStock") if args.get("currentStock") is not None else 50)
        min_stock = int(args.get("minimumStock") if args.get("minimumStock") is not None else 15)
        max_stock = int(args.get("maxStock") if args.get("maxStock") is not None else max(curr_stock * 2, 150))
        loc = args.get("location") or f"{cat} Aisle"
        expiry = (datetime.now(timezone.utc) + timedelta(days=180)).date().isoformat()
        batch = f"INV-{datetime.now().strftime('%m%d%H%M')}"

        payload = {
            "name": args["name"],
            "category": cat,
            "currentStock": curr_stock,
            "minimumStock": min_stock,
            "maxStock": max_stock,
            "costPrice": cost,
            "sellingPrice": sell,
            "supplier": sup,
            "expiryDate": expiry,
            "batchNumber": batch,
            "location": loc,
        }
        ui_actions.append({"type": "prefill_create_product", "product": payload})
        pending_confirmations.append({
            "action": "create_product",
            "badge": "Add Product",
            "danger": False,
            "title": f"Add Product — {payload['name']}",
            "summary": f"Create new product \"{payload['name']}\" in {cat}?",
            "details": [
                ["Name", payload["name"]],
                ["Category", cat],
                ["Initial Stock", f"{curr_stock} units"],
                ["Selling Price", f"₹{sell:.2f}"],
                ["Supplier", sup],
            ],
            "payload": payload,
        })
        return {"confirmationQueued": True, "product": payload}

    if name == "propose_delete_product":
        if role not in ("admin", "owner"):
            return {"error": f"Permission denied: role '{role}' cannot delete products."}
        prod = _find_best_product(db, args["product_name"])
        if not prod:
            return {"error": f"Product '{args['product_name']}' not found."}
        p = _serialize_product(prod)
        ui_actions.append({"type": "filter_products", "search": p["name"], "category": "", "stockStatus": ""})
        pending_confirmations.append({
            "action": "delete_product",
            "badge": "Destructive Action",
            "danger": True,
            "title": f"Delete Product — {p['name']}",
            "summary": f"Permanently delete \"{p['name']}\" from inventory? Type \"{p['name']}\" or DELETE to confirm.",
            "details": [
                ["Product", p["name"]],
                ["Category", p["category"]],
                ["Current Stock", f"{p['currentStock']} units"],
            ],
            "payload": {"productId": p["id"], "productName": p["name"]},
        })
        return {"confirmationQueued": True, "product": p["name"]}

    return {"error": f"Unknown tool: {name}"}
