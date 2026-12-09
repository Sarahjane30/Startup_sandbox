"""ML engine for Startup Sandbox simulation decisions.

Trains (or loads) a multi-output Random Forest that maps
current company state + operating-budget allocation → next-month
metric deltas, plus a survival classifier prior from historical
startup training rows.
"""

from __future__ import annotations

import math
import pickle
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingClassifier, RandomForestRegressor
from sklearn.multioutput import MultiOutputRegressor

ROOT = Path(__file__).resolve().parent
MODEL_PATH = ROOT / "models" / "simulation_decision_model.pkl"
TRAINING_CSV = ROOT / "data_sets" / "final_training_data_v2.csv"
SCHEMA_VERSION = 1

ALLOC_KEYS = [
    "rnd",
    "marketing",
    "compliance",
    "clinical_ops",
    "hiring",
    "cloud",
    "founder_salary",
]
SECTORS = [
    "AI",
    "Healthcare",
    "Fintech",
    "Retail",
    "Education",
    "EdTech",
    "Food Services",
    "Manufacturing",
    "Pet Care",
    "SaaS",
]
TARGET_KEYS = [
    "product_quality",
    "tech_debt",
    "customer_count",
    "competition_pressure",
    "regulatory_risk",
    "investor_confidence",
    "retention",
    "revenue",
    "morale",
    "founder_stress",
]

_CACHE: dict | None = None


def _safe(value, fallback=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return float(fallback)


def _log1p(value):
    return math.log1p(max(0.0, _safe(value)))


def sector_index(sector: str) -> int:
    text = str(sector or "SaaS")
    for i, name in enumerate(SECTORS):
        if name.lower() in text.lower():
            return i
    return SECTORS.index("SaaS")


def feature_vector(state: dict, allocation: dict) -> np.ndarray:
    spend = max(sum(max(0.0, _safe(allocation.get(k))) for k in ALLOC_KEYS), 1.0)
    shares = [max(0.0, _safe(allocation.get(k))) / spend for k in ALLOC_KEYS]
    sector_i = sector_index(state.get("sector"))
    sector_oh = [1.0 if i == sector_i else 0.0 for i in range(len(SECTORS))]
    return np.array(
        [
            _safe(state.get("current_month"), 1),
            _log1p(state.get("cash")),
            _log1p(state.get("burn_rate")),
            min(24.0, _safe(state.get("runway"), 12)),
            _log1p(state.get("customer_count") or state.get("users")),
            _log1p(state.get("revenue")),
            _safe(state.get("morale"), 60) / 100.0,
            _safe(state.get("founder_stress"), 40) / 100.0,
            _safe(state.get("investor_confidence"), 50) / 100.0,
            _safe(state.get("competition_pressure"), 30) / 100.0,
            _safe(state.get("retention"), 40) / 100.0,
            _safe(state.get("tech_debt"), 20) / 100.0,
            _safe(state.get("product_quality"), 50) / 100.0,
            _safe(state.get("team_size"), 2) / 20.0,
            *shares,
            *sector_oh,
        ],
        dtype=float,
    )


def _teacher_effects(state: dict, allocation: dict) -> dict:
    """Deterministic teacher labels used to bootstrap the ML model."""
    spend = max(sum(max(0.0, _safe(allocation.get(k))) for k in ALLOC_KEYS), 1.0)

    def ratio(key):
        return max(0.0, _safe(allocation.get(key))) / spend

    effects = {
        "product_quality": ratio("rnd") * 18 - 3,
        "tech_debt": -ratio("rnd") * 10 + (5 if ratio("rnd") < 0.12 else 0),
        "customer_count": int(ratio("marketing") * max(4, _safe(state.get("customer_count"), 20) * 0.35 + 12)),
        "competition_pressure": ratio("marketing") * 4,
        "regulatory_risk": -ratio("compliance") * 16 + (6 if ratio("compliance") < 0.08 else 0),
        "investor_confidence": ratio("compliance") * 8 + ratio("marketing") * 3,
        "retention": ratio("clinical_ops") * 12 + ratio("cloud") * 4,
        "revenue": _safe(allocation.get("marketing")) * 0.35 + _safe(allocation.get("clinical_ops")) * 0.45,
        "morale": ratio("hiring") * 8 + ratio("founder_salary") * 4 - (3 if spend > _safe(state.get("burn_rate"), 1) * 1.4 else 0),
        "founder_stress": -ratio("founder_salary") * 10 + (6 if ratio("founder_salary") < 0.05 else 0),
    }
    if ratio("cloud") < 0.08:
        effects["product_quality"] -= 5
        effects["retention"] -= 4
    if ratio("founder_salary") > 0.35:
        excess = ratio("founder_salary") - 0.35
        effects["product_quality"] -= 10 + excess * 28
        effects["tech_debt"] += 8 + excess * 25
        effects["morale"] -= 7 + excess * 18
        effects["founder_stress"] += 4 + excess * 8
        effects["investor_confidence"] -= 10 + excess * 26
    # State-aware corrections so the model learns context, not only spend ratios.
    if _safe(state.get("runway"), 12) < 4:
        effects["founder_stress"] += 6
        effects["investor_confidence"] -= 4
    if _safe(state.get("product_quality"), 50) < 35:
        effects["retention"] -= 5
        effects["customer_count"] = int(effects["customer_count"] * 0.7)
    return effects


def _synthetic_training_rows(n: int = 2400, seed: int = 42) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    xs = []
    ys = []
    for _ in range(n):
        state = {
            "current_month": int(rng.integers(1, 19)),
            "cash": float(rng.uniform(2_000, 400_000)),
            "burn_rate": float(rng.uniform(1_500, 45_000)),
            "runway": float(rng.uniform(1, 24)),
            "customer_count": float(rng.uniform(0, 8_000)),
            "revenue": float(rng.uniform(0, 80_000)),
            "morale": float(rng.uniform(20, 95)),
            "founder_stress": float(rng.uniform(10, 95)),
            "investor_confidence": float(rng.uniform(10, 90)),
            "competition_pressure": float(rng.uniform(5, 90)),
            "retention": float(rng.uniform(10, 90)),
            "tech_debt": float(rng.uniform(0, 90)),
            "product_quality": float(rng.uniform(15, 90)),
            "team_size": float(rng.integers(1, 12)),
            "sector": SECTORS[int(rng.integers(0, len(SECTORS)))],
        }
        raw = rng.dirichlet(np.ones(len(ALLOC_KEYS)))
        low = max(500.0, state["burn_rate"] * 0.35)
        high = max(low + 1.0, min(max(state["cash"], low + 1.0), state["burn_rate"] * 2.2))
        budget = float(rng.uniform(low, high))
        allocation = {k: float(raw[i] * budget) for i, k in enumerate(ALLOC_KEYS)}
        effects = _teacher_effects(state, allocation)
        # Inject noise so the forest doesn't memorize the formula exactly.
        noise = rng.normal(0, 0.08, size=len(TARGET_KEYS))
        y = np.array([effects[k] for k in TARGET_KEYS], dtype=float)
        y = y + noise * np.maximum(1.0, np.abs(y))
        xs.append(feature_vector(state, allocation))
        ys.append(y)
    return np.asarray(xs, dtype=float), np.asarray(ys, dtype=float)


def _fit_survival_classifier():
    path = TRAINING_CSV
    if not path.exists():
        return None
    try:
        df = pd.read_csv(path)
    except Exception:
        return None
    if "target" not in df.columns:
        return None
    funding = pd.to_numeric(df.get("funding_total_usd"), errors="coerce").fillna(0)
    age = pd.to_numeric(df.get("company_age"), errors="coerce").fillna(1).clip(0, 40)
    y = pd.to_numeric(df["target"], errors="coerce")
    mask = y.isin([0, 1])
    x = np.column_stack([
        np.log1p(funding[mask].to_numpy(dtype=float)),
        age[mask].to_numpy(dtype=float) / 40.0,
    ])
    labels = y[mask].astype(int).to_numpy()
    if len(labels) < 40:
        return None
    model = GradientBoostingClassifier(random_state=42)
    model.fit(x, labels)
    return model


def train_simulation_model(force: bool = False) -> dict:
    global _CACHE
    if MODEL_PATH.exists() and not force:
        return load_simulation_model()

    x, y = _synthetic_training_rows(n=1600)
    regressor = MultiOutputRegressor(
        RandomForestRegressor(
            n_estimators=64,
            max_depth=8,
            min_samples_leaf=3,
            random_state=42,
            n_jobs=-1,
        )
    )
    regressor.fit(x, y)
    survival = _fit_survival_classifier()
    payload = {
        "schemaVersion": SCHEMA_VERSION,
        "regressor": regressor,
        "survival": survival,
        "featureCount": int(x.shape[1]),
        "targetKeys": TARGET_KEYS,
        "allocKeys": ALLOC_KEYS,
        "sectors": SECTORS,
        "modelType": "RandomForest multi-output + GradientBoosting survival prior",
        "trainedRows": int(x.shape[0]),
    }
    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(MODEL_PATH, "wb") as handle:
        pickle.dump(payload, handle)
    _CACHE = payload
    return payload


def load_simulation_model() -> dict:
    global _CACHE
    if _CACHE is not None:
        return _CACHE
    if not MODEL_PATH.exists():
        return train_simulation_model(force=True)
    with open(MODEL_PATH, "rb") as handle:
        payload = pickle.load(handle)
    if int(payload.get("schemaVersion") or 0) != SCHEMA_VERSION:
        return train_simulation_model(force=True)
    _CACHE = payload
    return payload


def predict_decision_effects(state: dict, allocation: dict, blend_with_teacher: float = 0.35) -> dict:
    """Predict metric deltas for an operating-budget decision.

    blend_with_teacher keeps a fraction of the transparent rule teacher so
    extreme / out-of-distribution allocations stay interpretable.
    """
    model = load_simulation_model()
    vec = feature_vector(state, allocation).reshape(1, -1)
    preds = model["regressor"].predict(vec)[0]
    teacher = _teacher_effects(state, allocation)
    effects = {}
    for i, key in enumerate(TARGET_KEYS):
        ml_value = float(preds[i])
        rule_value = float(teacher.get(key, 0.0))
        effects[key] = (1.0 - blend_with_teacher) * ml_value + blend_with_teacher * rule_value
    effects["customer_count"] = int(round(effects["customer_count"]))
    return effects


def predict_survival_probability(state: dict) -> float | None:
    model = load_simulation_model()
    clf = model.get("survival")
    if clf is None:
        return None
    funding_proxy = max(_safe(state.get("cash")), _safe(state.get("revenue")) * 6)
    age_proxy = min(40.0, _safe(state.get("current_month"), 1) / 2.0)
    proba = float(clf.predict_proba([[_log1p(funding_proxy), age_proxy / 40.0]])[0][1])
    return max(0.05, min(0.95, proba))


def model_info() -> dict:
    model = load_simulation_model()
    return {
        "modelType": model.get("modelType"),
        "trainedRows": model.get("trainedRows"),
        "featureCount": model.get("featureCount"),
        "path": str(MODEL_PATH),
        "schemaVersion": model.get("schemaVersion"),
    }


if __name__ == "__main__":
    info = train_simulation_model(force=True)
    print({
        "ok": True,
        "trainedRows": info["trainedRows"],
        "path": str(MODEL_PATH),
        "modelType": info["modelType"],
    })
