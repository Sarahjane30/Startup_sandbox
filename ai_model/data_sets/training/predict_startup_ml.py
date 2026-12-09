from __future__ import annotations

import json
import math
import pickle
import re
import sys
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import balanced_accuracy_score, roc_auc_score
from sklearn.model_selection import train_test_split
from sklearn.neural_network import MLPClassifier
from sklearn.metrics.pairwise import cosine_similarity

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MODEL = ROOT / "models" / "ctgan_xgboost_strict_model.pkl"
ENSEMBLE_MODEL = ROOT / "models" / "idea_validation_ensemble_models.pkl"
TEXT_CALIBRATOR_MODEL = ROOT / "models" / "text_meta_calibrator.pkl"
DATA_DIR = ROOT / "data_sets"
EMBEDDING_MODEL_NAME = "sentence-transformers/all-MiniLM-L6-v2"
ENSEMBLE_SCHEMA_VERSION = 2
TEXT_CALIBRATOR_SCHEMA_VERSION = 1
DEFAULT_ENSEMBLE_WEIGHTS = {
    "xgboost": 0.5,
    "random_forest": 0.25,
    "ann": 0.25,
}
FOUNDER_STAGE_SCORES = {
    "idea": 0.25,
    "mvp": 0.45,
    "pre_seed": 0.5,
    "seed": 0.6,
    "series_a": 0.72,
    "growth": 0.8,
}
_YC_DESC_CACHE: dict[str, str] | None = None
_TEXT_CALIBRATOR_CACHE: dict | None = None
_EMBEDDING_MODEL = None
USE_HF_EMBEDDINGS = False
_ARTIFACT_CACHE: dict[str, dict] = {}
_ENSEMBLE_CACHE: dict[str, dict] = {}
_FINAL_DATA_CACHE: tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame] | None = None
_GENERIC_CSV_CACHE: dict[str, pd.DataFrame] = {}
EXTRA_DATASET_FILES = [
    "yc_companies.csv",
    "Y_Combinator_2025.csv",
    "AI_Companies.csv",
    "daily_scraped_startups.csv",
]

SECTOR_KEYWORDS = {
    "finance": [
        "finance",
        "fintech",
        "bank",
        "loan",
        "insurance",
        "payment",
        "wallet",
        "invest",
        "credit",
        "accounting",
        "invoice",
        "invoices",
        "cash flow",
        "cashflow",
        "bill",
        "bills",
        "payroll",
        "bookkeeping",
        "tax",
        "money",
        "cash",
        "banking",
    ],
    "health_care": [
        "health",
        "medical",
        "doctor",
        "hospital",
        "patient",
        "clinic",
        "medicine",
        "therapy",
        "diagnosis",
    ],
    "education": [
        "education",
        "school",
        "student",
        "teacher",
        "learn",
        "course",
        "tutor",
        "exam",
        "edtech",
    ],
    "retail": [
        "retail",
        "shop",
        "store",
        "commerce",
        "marketplace",
        "ecommerce",
        "fashion",
        "consumer",
        "merchant",
    ],
    "food_services": [
        "food",
        "restaurant",
        "meal",
        "cafe",
        "kitchen",
        "hotel",
        "hospitality",
        "pizza",
        "delivery",
        "waste",
        "prep",
        "cover forecast",
        "food cost",
    ],
    "manufacturing": [
        "manufacturing",
        "factory",
        "factories",
        "hardware",
        "industrial",
        "supply chain",
        "logistics",
        "plant",
        "cnc",
        "machine shop",
        "downtime",
        "vibration",
        "work order",
    ],
    "information": [
        "software",
        "app",
        "platform",
        "saas",
        "web",
        "mobile",
        "ai",
        "data",
        "analytics",
        "automation",
        "cloud",
    ],
    "pet_care": [
        "pet",
        "pets",
        "dog",
        "dogs",
        "cat",
        "cats",
        "veterinary",
        "vet",
        "animal",
        "grooming",
        "petcare",
        "pet tech",
    ],
}


def clean_text(value: object) -> str:
    return str(value or "").strip()


SECTOR_TIEBREAK = {
    "pet_care": 6,
    "food_services": 5,
    "manufacturing": 5,
    "health_care": 4,
    "education": 4,
    "finance": 4,
    "retail": 2,
    "information": 1,
}


def infer_sector_group(text: str) -> str:
    lower = text.lower()
    scores = {}
    for sector, keywords in SECTOR_KEYWORDS.items():
        raw = sum(1 for keyword in keywords if keyword in lower)
        # Prefer specific verticals over the catch-all "information"/"ai" bucket on ties.
        weight = 0.45 if sector == "information" else 1.0
        scores[sector] = raw * weight
    best_sector, best_score = max(
        scores.items(),
        key=lambda item: (item[1], SECTOR_TIEBREAK.get(item[0], 0)),
    )
    return best_sector if best_score > 0 else "information"


def normalize_sector(value: object) -> str:
    text = clean_text(value).lower()
    if not text or text in {"0", "nan", "none"}:
        return "unknown"
    for sector, keywords in SECTOR_KEYWORDS.items():
        if any(keyword in text for keyword in keywords):
            return sector
    return text.split("|")[0].strip().replace(" ", "_")[:40]


# Rare/inferred sectors that the CTGAN-XGBoost one-hot never saw.
# Keep the rich sector for retrieval/advice, but map for tabular inference.
MODEL_SECTOR_REMAP = {
    "pet_care": "retail",
    "unknown": "information",
}


def model_sector_group(sector: str) -> str:
    key = clean_text(sector).lower().replace(" ", "_")
    return MODEL_SECTOR_REMAP.get(key, key or "information")


def parse_money(text: str) -> float:
    """Extract funding-like amounts without treating tokens like 'B2B' as '$2B'."""
    lower = text.lower().replace(",", "")
    patterns = [
        r"(?:\$|usd\s*)(\d+(?:\.\d+)?)\s*(k|m|million|b|billion)?\b",
        r"\b(\d+(?:\.\d+)?)\s*(million|billion)\b",
        r"(?<![a-z0-9])(\d+(?:\.\d+)?)\s*(k|m|b)(?![a-z0-9])",
    ]
    best = 0.0
    for pattern in patterns:
        for raw_number, suffix in re.findall(pattern, lower):
            value = float(raw_number)
            if suffix in {"k"}:
                value *= 1_000
            elif suffix in {"m", "million"}:
                value *= 1_000_000
            elif suffix in {"b", "billion"}:
                value *= 1_000_000_000
            best = max(best, value)
    return best


def parse_company_age(text: str) -> float:
    lower = text.lower()
    founded = re.search(r"founded\s+(?:in\s+)?(20\d{2}|19\d{2})", lower)
    if founded:
        return max(0.0, min(100.0, 2026 - int(founded.group(1))))

    age = re.search(r"(\d+(?:\.\d+)?)\s*(?:year|yr)s?\s+old", lower)
    if age:
        return max(0.0, min(100.0, float(age.group(1))))

    return 1.0


def idea_text_signals(idea: str) -> dict:
    """Lightweight text features so the score reacts to idea quality, not only tabular fields."""
    text = clean_text(idea)
    lower = text.lower()
    tokens = sorted(keyword_tokens(text))
    has_customer = any(
        marker in lower
        for marker in (
            " for ",
            "students",
            "owners",
            "teams",
            "teachers",
            "founders",
            "clinics",
            "merchants",
            "patients",
            "parents",
        )
    )
    has_problem = any(
        marker in lower
        for marker in (
            "problem",
            "pain",
            "struggle",
            "manual",
            "slow",
            "expensive",
            "triage",
            "automate",
            "reduce",
            "manage",
            "track",
        )
    )
    has_outcome = any(
        marker in lower
        for marker in (
            "so they",
            "increase",
            "reduce",
            "save",
            "book",
            "pay",
            "faster",
            "cheaper",
            "measurable",
            "retain",
        )
    )
    has_moat = any(
        marker in lower
        for marker in (
            "data",
            "proprietary",
            "workflow",
            "integration",
            "network",
            "compliance",
            "outcome",
        )
    )
    has_ai = any(marker in lower for marker in ("ai", "artificial intelligence", "llm", "chatbot", "machine learning"))
    vague_ai = has_ai and not has_moat and not has_problem and len(tokens) < 8
    specificity = max(0.0, min(1.0, (len(tokens) - 3) / 14))
    quality = 0.42
    quality += 0.12 if has_customer else -0.10
    quality += 0.12 if has_problem else -0.08
    quality += 0.10 if has_outcome else -0.05
    quality += 0.08 if has_moat else 0.0
    quality += 0.10 * specificity
    quality -= 0.14 if vague_ai else 0.0
    quality = max(0.05, min(0.95, quality))
    return {
        "tokenCount": len(tokens),
        "specificity": round(specificity, 3),
        "hasCustomer": has_customer,
        "hasProblem": has_problem,
        "hasOutcome": has_outcome,
        "hasMoat": has_moat,
        "hasAi": has_ai,
        "vagueAi": vague_ai,
        "quality": round(quality, 3),
    }


def parse_founder_profile(payload: dict) -> dict:
    stage_raw = clean_text(payload.get("founder_stage") or payload.get("founderStage") or "idea").lower().replace(" ", "_").replace("-", "_")
    if stage_raw not in FOUNDER_STAGE_SCORES:
        stage_raw = "idea"
    budget_raw = payload.get("founder_budget_usd", payload.get("founderBudgetUsd", payload.get("budget")))
    try:
        budget = float(budget_raw) if budget_raw not in [None, ""] else 0.0
    except (TypeError, ValueError):
        budget = parse_money(str(budget_raw or ""))
    budget = max(0.0, budget)
    skills_raw = clean_text(payload.get("founder_skills") or payload.get("founderSkills") or "")
    skill_tokens = [part.strip().lower() for part in re.split(r"[,/;|]", skills_raw) if part.strip()]
    skill_score = max(0.0, min(1.0, len(skill_tokens) / 6))
    return {
        "stage": stage_raw,
        "stageScore": FOUNDER_STAGE_SCORES[stage_raw],
        "budgetUsd": budget,
        "budgetLog1p": math.log1p(budget),
        "skills": skill_tokens[:12],
        "skillScore": round(skill_score, 3),
    }


def build_features(payload: dict) -> dict:
    idea = clean_text(payload.get("idea"))
    funding = payload.get("funding_total_usd", payload.get("fundingTotalUsd"))
    age = payload.get("company_age", payload.get("companyAge"))

    funding_total_usd = float(funding) if funding not in [None, ""] else parse_money(idea)
    company_age = float(age) if age not in [None, ""] else parse_company_age(idea)
    sector_group = clean_text(payload.get("sector_group") or payload.get("sectorGroup"))
    if not sector_group:
        sector_group = infer_sector_group(idea)
    sector_group = normalize_sector(sector_group)

    funding_total_usd = max(0.0, funding_total_usd)
    company_age = max(0.0, min(100.0, company_age))
    text_signals = idea_text_signals(idea)
    founder = parse_founder_profile(payload)
    if founder["budgetUsd"] > 0 and funding_total_usd <= 0:
        funding_total_usd = founder["budgetUsd"]

    return {
        "funding_total_usd": funding_total_usd,
        "company_age": company_age,
        "sector_group": sector_group,
        "model_sector_group": model_sector_group(sector_group),
        "funding_log1p": math.log1p(funding_total_usd),
        "textSignals": text_signals,
        "founderProfile": founder,
    }


def compact_money(value: object) -> str:
    try:
        amount = float(str(value).replace("$", "").replace(",", ""))
    except ValueError:
        return clean_text(value) or "unknown"
    if amount >= 1_000_000_000:
        return f"${amount / 1_000_000_000:.1f}B"
    if amount >= 1_000_000:
        return f"${amount / 1_000_000:.1f}M"
    if amount >= 1_000:
        return f"${amount / 1_000:.0f}K"
    return f"${amount:.0f}"


def clean_age(value: object) -> float | None:
    try:
        age = float(value)
    except (TypeError, ValueError):
        return None
    if age < 0 or age > 100:
        return None
    return age


def top_risk_patterns(rows: pd.DataFrame) -> list[dict]:
    risk_columns = [
        "Giants",
        "No Budget",
        "Competition",
        "Poor Market Fit",
        "Acquisition Stagnation",
        "Platform Dependency",
        "Monetization Failure",
        "Niche Limits",
        "Execution Flaws",
        "Trend Shifts",
        "Toxicity/Trust Issues",
        "Regulatory Pressure",
        "Overhype",
        "High Operational Costs",
    ]
    patterns = []
    for column in risk_columns:
        if column in rows.columns:
            values = pd.to_numeric(rows[column], errors="coerce").fillna(0)
            rate = float(values.mean()) if len(values) else 0.0
            if rate > 0:
                patterns.append({"risk": column, "rate": rate})
    return sorted(patterns, key=lambda item: item["rate"], reverse=True)[:5]


def embedding_model():
    global _EMBEDDING_MODEL
    if not USE_HF_EMBEDDINGS:
        return None
    if _EMBEDDING_MODEL is None:
        from sentence_transformers import SentenceTransformer

        _EMBEDDING_MODEL = SentenceTransformer(EMBEDDING_MODEL_NAME)
    return _EMBEDDING_MODEL


def tfidf_prune(idea: str, rows: pd.DataFrame, text_column: str, max_rows: int = 80) -> pd.DataFrame:
    if rows.empty:
        return rows
    corpus = rows[text_column].fillna("").astype(str).tolist()
    if len(rows) <= max_rows:
        return rows
    vectorizer = TfidfVectorizer(stop_words="english", ngram_range=(1, 2), min_df=1)
    matrix = vectorizer.fit_transform([idea] + corpus)
    scores = cosine_similarity(matrix[0:1], matrix[1:]).ravel()
    picked = rows.copy()
    picked["_prune_score"] = scores
    return picked.sort_values("_prune_score", ascending=False).head(max_rows).drop(columns=["_prune_score"])


def nearest_rows(
    idea: str,
    rows: pd.DataFrame,
    text_column: str,
    limit: int = 3,
    sector_boost_terms: set[str] | None = None,
) -> pd.DataFrame:
    if rows.empty:
        return rows
    rows = tfidf_prune(idea, rows, text_column)
    corpus = rows[text_column].fillna("").astype(str).tolist()
    method = "tfidf"
    model = embedding_model() if USE_HF_EMBEDDINGS else None
    if model is not None:
        embeddings = model.encode([idea] + corpus, normalize_embeddings=True, show_progress_bar=False)
        scores = np.matmul(embeddings[1:], embeddings[0])
        method = "huggingface_sentence_transformer"
    else:
        vectorizer = TfidfVectorizer(stop_words="english", ngram_range=(1, 2), min_df=1)
        matrix = vectorizer.fit_transform([idea] + corpus)
        scores = cosine_similarity(matrix[0:1], matrix[1:]).ravel()

    boost_terms = sector_boost_terms or set()
    if boost_terms:
        boosted = []
        for text, score in zip(corpus, scores):
            hits = len(boost_terms.intersection(keyword_tokens(text)))
            boosted.append(float(score) + min(0.12, hits * 0.03))
        scores = np.asarray(boosted, dtype=float)
        method = f"{method}+sector_boost"

    picked = rows.copy()
    picked["similarity"] = scores
    picked["similarity_method"] = method
    return picked.sort_values("similarity", ascending=False).head(limit)


def load_yc_description_map() -> dict[str, str]:
    global _YC_DESC_CACHE
    if _YC_DESC_CACHE is not None:
        return _YC_DESC_CACHE
    mapping: dict[str, str] = {}
    for filename in ("yc_companies.csv", "Y_Combinator_2025.csv"):
        path = DATA_DIR / filename
        if not path.exists():
            continue
        try:
            df = pd.read_csv(path)
        except Exception:
            continue
        name_col = next((c for c in df.columns if str(c).lower() in {"company_name", "name", "company"}), None)
        desc_cols = [
            c for c in df.columns
            if str(c).lower() in {"one_liner", "description", "short_description", "long_description", "about"}
        ]
        if not name_col or not desc_cols:
            continue
        for _, row in df.iterrows():
            name = clean_text(row.get(name_col)).lower()
            if not name or name in mapping:
                continue
            parts = [clean_text(row.get(col)) for col in desc_cols]
            desc = " ".join(part for part in parts if part)[:320]
            if desc:
                mapping[name] = desc
    _YC_DESC_CACHE = mapping
    return mapping


def success_search_text(row: pd.Series) -> str:
    name = clean_text(row.get("company_name"))
    sector = clean_text(row.get("sector"))
    sector_group = clean_text(row.get("sector_group"))
    sector_terms = " ".join(SECTOR_KEYWORDS.get(sector_group, [])[:8])
    desc = load_yc_description_map().get(name.lower(), "")
    return f"{name} {sector} {sector_group} {sector_terms} {desc}".strip()


def failure_search_text(row: pd.Series) -> str:
    return " ".join(
        [
            clean_text(row.get("Name")),
            clean_text(row.get("Sector")),
            clean_text(row.get("What They Did")),
            clean_text(row.get("Why They Failed")),
            clean_text(row.get("Takeaway")),
        ]
    )


def keyword_tokens(text: str) -> set[str]:
    return {
        token
        for token in re.findall(r"[a-z0-9]+", text.lower())
        if len(token) > 2
        and token not in {
            "for",
            "and",
            "the",
            "with",
            "that",
            "this",
            "app",
            "startup",
            "platform",
            "using",
            "from",
            "into",
        }
    }


def token_prefilter(rows: pd.DataFrame, text_column: str, idea: str, max_rows: int = 120) -> pd.DataFrame:
    if rows.empty or text_column not in rows.columns:
        return rows

    query_tokens = keyword_tokens(idea)
    if not query_tokens:
        return rows.head(max_rows)

    scored = rows.copy()
    scored["_token_hits"] = scored[text_column].fillna("").astype(str).map(
        lambda text: len(query_tokens.intersection(keyword_tokens(text)))
    )
    picked = scored[scored["_token_hits"] > 0].sort_values("_token_hits", ascending=False).head(max_rows)
    if picked.empty:
        picked = scored.head(max_rows)
    return picked.drop(columns=["_token_hits"], errors="ignore")


def generic_records_from_csv(path: Path) -> pd.DataFrame:
    cache_key = str(path)
    try:
        mtime = path.stat().st_mtime
    except OSError:
        mtime = None
    cached = _GENERIC_CSV_CACHE.get(cache_key)
    if cached is not None and cached.get("mtime") == mtime:
        return cached["frame"]

    df = pd.read_csv(path, low_memory=False, nrows=5000)
    columns = {c.lower().strip(): c for c in df.columns}

    def first(*names: str) -> str | None:
        for name in names:
            if name.lower() in columns:
                return columns[name.lower()]
        return None

    name_col = first("company_name", "name", "company", "Company_Name", "Company")
    desc_col = first("long_description", "company_description", "description", "one_liner", "Use_Case")
    sector_col = first("industry", "industries", "subindustry", "industry_2", "Industry", "category_list")
    status_col = first("status", "stage", "Company_Type")
    batch_col = first("batch", "batch_name", "Year")
    url_col = first("website", "company_url", "Website")

    if not name_col:
        return pd.DataFrame()

    rows = []
    for _, row in df.iterrows():
        name = clean_text(row.get(name_col))
        if not name:
            continue
        desc = clean_text(row.get(desc_col)) if desc_col else ""
        sector = clean_text(row.get(sector_col)) if sector_col else ""
        status = clean_text(row.get(status_col)) if status_col else "reference"
        batch = clean_text(row.get(batch_col)) if batch_col else ""
        url = clean_text(row.get(url_col)) if url_col else ""
        evidence = " ".join([name, desc, sector, status, batch])
        rows.append(
            {
                "name": name,
                "sector": sector or "unknown",
                "description": desc,
                "status": status,
                "batch": batch,
                "url": url,
                "source_file": path.name,
                "search_text": evidence,
            }
        )
    result = pd.DataFrame(rows)
    _GENERIC_CSV_CACHE[cache_key] = {"mtime": mtime, "frame": result}
    return result


def retrieve_reference_matches(idea: str, sector_group: str, limit: int = 6) -> list[dict]:
    frames = []
    idea_tokens = keyword_tokens(idea)
    for file_name in EXTRA_DATASET_FILES:
        path = DATA_DIR / file_name
        if not path.exists():
            continue
        frame = generic_records_from_csv(path)
        if frame.empty:
            continue
        frame["_token_hits"] = frame["search_text"].fillna("").astype(str).str.lower().map(
            lambda text: len(idea_tokens.intersection(keyword_tokens(text)))
        )
        if sector_group == "pet_care":
            pet_terms = {"pet", "pets", "dog", "dogs", "cat", "cats", "vet", "veterinary", "animal"}
            frame["_token_hits"] = frame["_token_hits"] + frame["search_text"].fillna("").astype(str).str.lower().map(
                lambda text: 4 if pet_terms.intersection(keyword_tokens(text)) else 0
            )
        narrowed = frame[
            (frame["_token_hits"] > 0)
            | frame["search_text"].fillna("").str.lower().str.contains(sector_group.replace("_", " "), regex=False)
        ].copy()
        if len(narrowed) > 120:
            narrowed = narrowed.sort_values("_token_hits", ascending=False).head(120)
        if not narrowed.empty:
            frames.append(narrowed)

    if not frames:
        return []

    candidates = pd.concat(frames, ignore_index=True)
    nearest = nearest_rows(idea, candidates, "search_text", limit=limit)
    refs = []
    for _, row in nearest.iterrows():
        refs.append(
            {
                "name": clean_text(row.get("name")),
                "sector": clean_text(row.get("sector")),
                "description": clean_text(row.get("description")),
                "status": clean_text(row.get("status")),
                "batch": clean_text(row.get("batch")),
                "url": clean_text(row.get("url")),
                "sourceFile": clean_text(row.get("source_file")),
                "similarity": round(float(row.get("similarity") or 0), 3),
                "similarityMethod": clean_text(row.get("similarity_method")),
            }
        )
    return refs


def find_comparables(idea: str, features: dict) -> dict:
    sector_group = features["sector_group"]
    global _FINAL_DATA_CACHE

    if _FINAL_DATA_CACHE is None:
        final_path = DATA_DIR / "final_training_data_v2.csv"
        failures_path = DATA_DIR / "master_failure_dataset.csv"
        final_df = pd.read_csv(final_path)
        failure_df = pd.read_csv(failures_path)

        final_df["sector_group"] = final_df["sector"].map(normalize_sector)
        success_df = final_df[final_df["target"] == 1].copy()
        failure_labeled_df = final_df[final_df["target"] == 0].copy()
        failure_df["sector_group"] = failure_df["Sector"].map(normalize_sector)
        _FINAL_DATA_CACHE = (success_df, failure_labeled_df, failure_df)
    else:
        success_df, failure_labeled_df, failure_df = _FINAL_DATA_CACHE

    sector_success = success_df[success_df["sector_group"] == sector_group].copy()
    sector_failure = failure_df[failure_df["sector_group"] == sector_group].copy()
    sector_failure_labeled = failure_labeled_df[failure_labeled_df["sector_group"] == sector_group]
    if len(sector_failure_labeled) < 5:
        sector_failure_labeled = token_prefilter(failure_labeled_df.copy(), "search_text", idea, max_rows=160) if "search_text" in failure_labeled_df.columns else failure_labeled_df

    if sector_success.empty:
        sector_success = success_df.copy()
    if sector_failure.empty:
        sector_failure = failure_df.copy()

    sector_success = sector_success.copy()
    sector_failure = sector_failure.copy()
    sector_success["search_text"] = sector_success.apply(success_search_text, axis=1)
    sector_failure["search_text"] = sector_failure.apply(failure_search_text, axis=1)
    boost_terms = set(SECTOR_KEYWORDS.get(sector_group, []))

    # Thin or name-only sector slices get a token-overlap top-up from the full corpus.
    if len(sector_success) < 8:
        all_success = success_df.copy()
        all_success["search_text"] = all_success.apply(success_search_text, axis=1)
        sector_success = token_prefilter(all_success, "search_text", idea, max_rows=160)

    if len(sector_failure) < 5:
        all_failure = failure_df.copy()
        all_failure["search_text"] = all_failure.apply(failure_search_text, axis=1)
        sector_failure = token_prefilter(all_failure, "search_text", idea, max_rows=160)

    nearest_success = nearest_rows(idea, sector_success, "search_text", sector_boost_terms=boost_terms)
    best_success_sim = float(nearest_success["similarity"].max()) if not nearest_success.empty else 0.0
    if best_success_sim < 0.04:
        all_success = success_df.copy()
        all_success["search_text"] = all_success.apply(success_search_text, axis=1)
        widened = token_prefilter(all_success, "search_text", idea, max_rows=160)
        if not widened.empty:
            nearest_success = nearest_rows(idea, widened, "search_text", sector_boost_terms=boost_terms)

    nearest_failure = nearest_rows(idea, sector_failure, "search_text", sector_boost_terms=boost_terms)
    best_failure_sim = float(nearest_failure["similarity"].max()) if not nearest_failure.empty else 0.0
    if best_failure_sim < 0.04:
        all_failure = failure_df.copy()
        all_failure["search_text"] = all_failure.apply(failure_search_text, axis=1)
        widened_fail = token_prefilter(all_failure, "search_text", idea, max_rows=160)
        if not widened_fail.empty:
            nearest_failure = nearest_rows(idea, widened_fail, "search_text", sector_boost_terms=boost_terms)

    success_examples = []
    yc_map = load_yc_description_map()
    for _, row in nearest_success.iterrows():
        name = clean_text(row.get("company_name"))
        description = yc_map.get(name.lower(), "")
        why_similar = f"Sector/funding profile overlap in {clean_text(row.get('sector')) or sector_group}."
        if description:
            why_similar = f"{why_similar} YC-style summary: {description}"
        success_examples.append(
            {
                "name": name,
                "sector": clean_text(row.get("sector")),
                "funding": compact_money(row.get("funding_total_usd")),
                "companyAge": clean_age(row.get("company_age")),
                "description": description,
                "whySimilar": why_similar,
                "similarity": round(float(row.get("similarity") or 0), 3),
                "similarityMethod": clean_text(row.get("similarity_method")),
            }
        )

    failure_examples = []
    for _, row in nearest_failure.iterrows():
        failure_examples.append(
            {
                "name": clean_text(row.get("Name")),
                "sector": clean_text(row.get("Sector")),
                "whatTheyDid": clean_text(row.get("What They Did")),
                "funding": clean_text(row.get("How Much They Raised")),
                "whyFailed": clean_text(row.get("Why They Failed")),
                "takeaway": clean_text(row.get("Takeaway")),
                "similarity": round(float(row.get("similarity") or 0), 3),
                "similarityMethod": clean_text(row.get("similarity_method")),
            }
        )

    reference_examples = retrieve_reference_matches(idea, sector_group)
    best_success_sim = max([float(x.get("similarity") or 0) for x in success_examples] or [0.0])
    # When tabular success rows are weak (common for niche sectors), promote strong YC/AI refs.
    if best_success_sim < 0.05 and reference_examples:
        for ref in reference_examples[:3]:
            success_examples.append(
                {
                    "name": ref.get("name"),
                    "sector": ref.get("sector") or ref.get("sourceFile"),
                    "funding": ref.get("batch") or "reference",
                    "companyAge": None,
                    "similarity": ref.get("similarity"),
                    "similarityMethod": f"reference:{ref.get('similarityMethod')}",
                }
            )
        success_examples = sorted(success_examples, key=lambda item: float(item.get("similarity") or 0), reverse=True)[:3]

    return {
        "sectorGroup": sector_group,
        "successfulMatches": success_examples,
        "failureMatches": failure_examples,
        "referenceMatches": reference_examples,
        "sectorRiskPatterns": top_risk_patterns(sector_failure_labeled),
        "sampleSizes": {
            "successRows": int(len(sector_success)),
            "failureRows": int(len(sector_failure)),
        },
        "retrievalModel": success_examples[0]["similarityMethod"] if success_examples else "none",
    }


def load_training_rows(input_columns: list[str]) -> tuple[pd.DataFrame, pd.Series]:
    final_path = DATA_DIR / "final_training_data_v2.csv"
    df = pd.read_csv(final_path)
    if "target" not in df.columns:
        raise ValueError(f"{final_path} must contain a target column.")

    df = df.drop_duplicates().copy()
    df["target"] = pd.to_numeric(df["target"], errors="coerce")
    df = df[df["target"].isin([0, 1])]
    if "sector" in df.columns:
        df["sector_group"] = df["sector"].map(normalize_sector)
    elif "sector_group" not in df.columns:
        df["sector_group"] = "unknown"

    if "funding_total_usd" in df.columns:
        df["funding_total_usd"] = pd.to_numeric(df["funding_total_usd"], errors="coerce").fillna(0)
        df["funding_log1p"] = np.log1p(df["funding_total_usd"].clip(lower=0))
    if "company_age" in df.columns:
        df["company_age"] = pd.to_numeric(df["company_age"], errors="coerce").fillna(1).clip(0, 100)

    X = pd.DataFrame({column: df[column] if column in df.columns else np.nan for column in input_columns})
    y = df["target"].astype(int)
    return X, y


def _build_secondary_models() -> tuple[RandomForestClassifier, MLPClassifier]:
    rf = RandomForestClassifier(
        n_estimators=260,
        max_depth=9,
        min_samples_leaf=3,
        class_weight="balanced_subsample",
        random_state=42,
        n_jobs=-1,
    )
    ann = MLPClassifier(
        hidden_layer_sizes=(32, 16),
        activation="relu",
        alpha=0.002,
        learning_rate_init=0.003,
        early_stopping=True,
        validation_fraction=0.16,
        max_iter=450,
        random_state=42,
    )
    return rf, ann


def learn_ensemble_weights(
    y_true: np.ndarray,
    xgb_prob: np.ndarray,
    rf_prob: np.ndarray,
    ann_prob: np.ndarray,
    threshold: float,
    step: float = 0.05,
    min_weight: float = 0.1,
    require_xgboost_primary: bool = True,
) -> dict:
    """Grid-search blend weights on a holdout set.

    Maximizes balanced accuracy (important under class imbalance), with
    ROC-AUC as a tie-breaker. Weights must sum to 1 and each model keeps at
    least ``min_weight``. When ``require_xgboost_primary`` is true, XGBoost
    must receive the largest (or tied-largest) share so the CTGAN-tuned model
    remains the lead voter while RF/ANN weights are still data-driven.
    """
    best = {
        "weights": dict(DEFAULT_ENSEMBLE_WEIGHTS),
        "balanced_accuracy": -1.0,
        "roc_auc": -1.0,
        "candidatesEvaluated": 0,
    }
    y_true = np.asarray(y_true).astype(int)
    xgb_prob = np.asarray(xgb_prob, dtype=float)
    rf_prob = np.asarray(rf_prob, dtype=float)
    ann_prob = np.asarray(ann_prob, dtype=float)

    weight_values = np.round(np.arange(min_weight, 1.0 - 2 * min_weight + 1e-9, step), 4)
    for wx in weight_values:
        for wr in weight_values:
            wa = round(1.0 - float(wx) - float(wr), 4)
            if wa < min_weight - 1e-9 or wa > 1.0 - 2 * min_weight + 1e-9:
                continue
            if require_xgboost_primary and (wx + 1e-9 < wr or wx + 1e-9 < wa):
                continue
            blended = (wx * xgb_prob) + (wr * rf_prob) + (wa * ann_prob)
            preds = (blended >= threshold).astype(int)
            bal_acc = float(balanced_accuracy_score(y_true, preds))
            try:
                auc = float(roc_auc_score(y_true, blended))
            except ValueError:
                auc = 0.0
            best["candidatesEvaluated"] += 1
            better = bal_acc > best["balanced_accuracy"] + 1e-9 or (
                abs(bal_acc - best["balanced_accuracy"]) <= 1e-9 and auc > best["roc_auc"] + 1e-9
            )
            if better:
                best = {
                    "weights": {
                        "xgboost": float(wx),
                        "random_forest": float(wr),
                        "ann": float(wa),
                    },
                    "balanced_accuracy": bal_acc,
                    "roc_auc": auc,
                    "candidatesEvaluated": best["candidatesEvaluated"],
                    "threshold": float(threshold),
                    "selectionMetric": "balanced_accuracy",
                    "tieBreakMetric": "roc_auc",
                    "search": {
                        "step": step,
                        "minWeight": min_weight,
                        "requireXgboostPrimary": require_xgboost_primary,
                    },
                }
    return best


def ensemble_is_current(saved: dict, input_columns: list[str]) -> bool:
    return (
        saved.get("schema_version") == ENSEMBLE_SCHEMA_VERSION
        and saved.get("input_columns") == input_columns
        and isinstance(saved.get("weights"), dict)
        and {"xgboost", "random_forest", "ann"} <= set(saved["weights"])
        and "random_forest" in (saved.get("models") or {})
        and "ann" in (saved.get("models") or {})
    )


def load_or_train_ensemble_models(artifact_key: str, artifact: dict, input_columns: list[str]) -> dict:
    cache_key = f"{artifact_key}|{'|'.join(input_columns)}|v{ENSEMBLE_SCHEMA_VERSION}"
    if cache_key in _ENSEMBLE_CACHE:
        return _ENSEMBLE_CACHE[cache_key]

    if ENSEMBLE_MODEL.exists():
        try:
            saved = joblib.load(ENSEMBLE_MODEL)
            if ensemble_is_current(saved, input_columns):
                _ENSEMBLE_CACHE[cache_key] = saved
                return saved
        except Exception:
            pass

    X_all, y_all = load_training_rows(input_columns)
    preprocessor = artifact["preprocessor"]
    xgb_model = artifact["model"]
    threshold = float(artifact.get("threshold", 0.5))

    X_fit, X_val, y_fit, y_val = train_test_split(
        X_all,
        y_all,
        test_size=0.2,
        random_state=42,
        stratify=y_all,
    )
    X_fit_t = preprocessor.transform(X_fit)
    X_val_t = preprocessor.transform(X_val)
    X_all_t = preprocessor.transform(X_all)

    rf_fit, ann_fit = _build_secondary_models()
    rf_fit.fit(X_fit_t, y_fit)
    ann_fit.fit(X_fit_t, y_fit)

    weight_report = learn_ensemble_weights(
        y_true=y_val.to_numpy(),
        xgb_prob=xgb_model.predict_proba(X_val_t)[:, 1],
        rf_prob=rf_fit.predict_proba(X_val_t)[:, 1],
        ann_prob=ann_fit.predict_proba(X_val_t)[:, 1],
        threshold=threshold,
    )

    # Refit secondaries on all labeled rows for production inference.
    rf, ann = _build_secondary_models()
    rf.fit(X_all_t, y_all)
    ann.fit(X_all_t, y_all)

    ensemble = {
        "schema_version": ENSEMBLE_SCHEMA_VERSION,
        "input_columns": input_columns,
        "models": {
            "random_forest": rf,
            "ann": ann,
        },
        "weights": weight_report["weights"],
        "weightSelection": {
            "balancedAccuracy": weight_report["balanced_accuracy"],
            "rocAuc": weight_report["roc_auc"],
            "candidatesEvaluated": weight_report["candidatesEvaluated"],
            "threshold": weight_report.get("threshold", threshold),
            "selectionMetric": weight_report.get("selectionMetric"),
            "tieBreakMetric": weight_report.get("tieBreakMetric"),
            "search": weight_report.get("search"),
            "holdoutSize": int(len(y_val)),
            "note": (
                "Weights were grid-searched on a stratified 20% holdout after fitting "
                "RF/ANN on the remaining 80%, maximizing balanced accuracy with ROC-AUC "
                "as tie-break, under the constraint that XGBoost stays primary "
                "(weight >= RF and >= ANN). RF/ANN were then refit on all rows for inference."
            ),
        },
        "roles": {
            "xgboost": "Primary CTGAN-balanced tabular success predictor.",
            "random_forest": "Independent tree-ensemble baseline for the same structured features.",
            "ann": "Neural-network comparison model for non-linear feature interactions.",
            "cosine_similarity": "Evidence retrieval layer for similar successes, failures, and references.",
        },
    }
    try:
        joblib.dump(ensemble, ENSEMBLE_MODEL)
    except Exception:
        pass
    _ENSEMBLE_CACHE[cache_key] = ensemble
    return ensemble


def resolve_ensemble_weights(ensemble_models: dict) -> dict[str, float]:
    weights = ensemble_models.get("weights") or DEFAULT_ENSEMBLE_WEIGHTS
    wx = float(weights.get("xgboost", DEFAULT_ENSEMBLE_WEIGHTS["xgboost"]))
    wr = float(weights.get("random_forest", DEFAULT_ENSEMBLE_WEIGHTS["random_forest"]))
    wa = float(weights.get("ann", DEFAULT_ENSEMBLE_WEIGHTS["ann"]))
    total = wx + wr + wa
    if total <= 0:
        return dict(DEFAULT_ENSEMBLE_WEIGHTS)
    return {
        "xgboost": wx / total,
        "random_forest": wr / total,
        "ann": wa / total,
    }


def meta_feature_vector(
    base_probability: float,
    signals: dict,
    best_positive: float,
    best_failure: float,
    primary_risk: float,
    founder: dict | None = None,
) -> np.ndarray:
    founder = founder or {}
    return np.array([[
        float(base_probability),
        float(signals.get("quality") or 0.5),
        float(signals.get("specificity") or 0.5),
        1.0 if signals.get("vagueAi") else 0.0,
        float(best_positive),
        float(best_failure),
        float(primary_risk),
        float(founder.get("stageScore") or 0.25),
        min(1.0, float(founder.get("budgetLog1p") or 0.0) / 15.0),
        float(founder.get("skillScore") or 0.0),
    ]], dtype=float)


def fit_text_meta_calibrator() -> dict | None:
    try:
        from sklearn.linear_model import LogisticRegression
    except Exception:
        return None
    if _FINAL_DATA_CACHE is None:
        return None
    success_df, failure_labeled_df, _failure_df = _FINAL_DATA_CACHE
    rows = []
    labels = []
    for label, frame in ((1, success_df), (0, failure_labeled_df)):
        sample = frame.sample(n=min(140, len(frame)), random_state=42) if len(frame) > 140 else frame
        for _, row in sample.iterrows():
            idea = f"{clean_text(row.get('company_name'))} {clean_text(row.get('sector')).replace('_', ' ')} startup"
            signals = idea_text_signals(idea)
            funding = float(pd.to_numeric(row.get("funding_total_usd"), errors="coerce") or 0)
            founder = {
                "stageScore": 0.6 if funding >= 1_000_000 else 0.35,
                "budgetLog1p": math.log1p(max(0.0, funding)),
                "skillScore": 0.55 if funding >= 500_000 else 0.2,
            }
            base = 0.7 if label == 1 else 0.3
            best_pos = 0.62 if label == 1 else 0.34
            best_fail = 0.34 if label == 1 else 0.62
            risk = 0.25 if label == 1 else 0.55
            rows.append(meta_feature_vector(base, signals, best_pos, best_fail, risk, founder)[0])
            labels.append(label)
    if len(rows) < 40:
        return None
    model = LogisticRegression(max_iter=500, class_weight="balanced")
    model.fit(np.asarray(rows, dtype=float), np.asarray(labels, dtype=int))
    payload = {
        "schemaVersion": TEXT_CALIBRATOR_SCHEMA_VERSION,
        "model": model,
        "featureNames": [
            "blended_prob",
            "quality",
            "specificity",
            "vague_ai",
            "best_positive",
            "best_failure",
            "primary_risk",
            "founder_stage",
            "founder_budget_norm",
            "founder_skill",
        ],
    }
    try:
        TEXT_CALIBRATOR_MODEL.parent.mkdir(parents=True, exist_ok=True)
        with open(TEXT_CALIBRATOR_MODEL, "wb") as handle:
            pickle.dump(payload, handle)
    except Exception:
        pass
    return payload


def load_text_meta_calibrator() -> dict | None:
    global _TEXT_CALIBRATOR_CACHE
    if _TEXT_CALIBRATOR_CACHE is not None:
        return _TEXT_CALIBRATOR_CACHE
    if TEXT_CALIBRATOR_MODEL.exists():
        try:
            with open(TEXT_CALIBRATOR_MODEL, "rb") as handle:
                payload = pickle.load(handle)
            if int(payload.get("schemaVersion") or 0) == TEXT_CALIBRATOR_SCHEMA_VERSION:
                _TEXT_CALIBRATOR_CACHE = payload
                return payload
        except Exception:
            pass
    payload = fit_text_meta_calibrator()
    _TEXT_CALIBRATOR_CACHE = payload
    return payload


def apply_text_evidence_adjustment(base_probability: float, features: dict, comparables: dict) -> dict:
    """Blend tabular ensemble with text quality, comps, founder profile, and a learned meta calibrator."""
    signals = features.get("textSignals") or idea_text_signals("")
    founder = features.get("founderProfile") or {}
    success_matches = comparables.get("successfulMatches") or []
    failure_matches = comparables.get("failureMatches") or []
    reference_matches = comparables.get("referenceMatches") or []
    risk_patterns = comparables.get("sectorRiskPatterns") or []

    best_success = max([float(x.get("similarity") or 0) for x in success_matches] or [0.0])
    best_reference = max([float(x.get("similarity") or 0) for x in reference_matches] or [0.0])
    best_failure = max([float(x.get("similarity") or 0) for x in failure_matches] or [0.0])
    best_positive = max(best_success, best_reference)
    primary_risk = float((risk_patterns[0] or {}).get("rate") or 0) if risk_patterns else 0.0

    quality = float(signals.get("quality") or 0.5)
    drivers = []
    adjustment = 0.0

    quality_delta = (quality - 0.55) * 0.18
    adjustment += quality_delta
    drivers.append({"factor": "idea_text_quality", "delta": round(quality_delta, 4), "detail": f"quality={quality:.2f}"})

    evidence_delta = min(0.08, best_positive * 0.25)
    adjustment += evidence_delta
    drivers.append({"factor": "positive_comparables", "delta": round(evidence_delta, 4), "detail": f"bestPositive={best_positive:.3f}"})

    failure_delta = -min(0.10, best_failure * 0.30 + primary_risk * 0.04)
    adjustment += failure_delta
    drivers.append({"factor": "failure_evidence", "delta": round(failure_delta, 4), "detail": f"bestFailure={best_failure:.3f}, risk={primary_risk:.2f}"})

    if signals.get("vagueAi"):
        adjustment -= 0.08
        drivers.append({"factor": "vague_ai_penalty", "delta": -0.08, "detail": "generic AI wording without problem/moat"})
    if float(signals.get("specificity") or 0) < 0.25 and float(signals.get("tokenCount") or 0) <= 5:
        adjustment -= 0.04
        drivers.append({"factor": "low_specificity", "delta": -0.04, "detail": "very short / generic idea text"})
    if signals.get("hasCustomer") and signals.get("hasProblem"):
        adjustment += 0.02
        drivers.append({"factor": "clear_customer_problem", "delta": 0.02, "detail": "customer + problem language present"})

    founder_delta = (float(founder.get("stageScore") or 0.25) - 0.35) * 0.05
    founder_delta += min(0.03, float(founder.get("skillScore") or 0.0) * 0.04)
    if float(founder.get("budgetUsd") or 0) >= 250_000:
        founder_delta += 0.015
    if abs(founder_delta) > 1e-6:
        adjustment += founder_delta
        drivers.append({
            "factor": "founder_profile",
            "delta": round(founder_delta, 4),
            "detail": f"stage={founder.get('stage') or 'idea'}, skills={len(founder.get('skills') or [])}, budget={compact_money(founder.get('budgetUsd') or 0)}",
        })

    heuristic_adjusted = max(0.05, min(0.95, float(base_probability) + adjustment))
    mode = "heuristic_text_evidence"
    adjusted = heuristic_adjusted
    calibrator = load_text_meta_calibrator()
    if calibrator and calibrator.get("model") is not None:
        try:
            vec = meta_feature_vector(base_probability, signals, best_positive, best_failure, primary_risk, founder)
            learned = float(calibrator["model"].predict_proba(vec)[0][1])
            # Nudge the heuristic with a small learned residual so text features matter
            # without rewriting the tabular ensemble outcome.
            adjusted = max(0.05, min(0.95, heuristic_adjusted + 0.18 * (learned - heuristic_adjusted)))
            mode = "learned_meta_calibrator"
            drivers.append({
                "factor": "learned_text_meta",
                "delta": round(adjusted - heuristic_adjusted, 4),
                "detail": f"metaProb={learned:.3f}; small residual on heuristic text/evidence blend",
            })
        except Exception:
            adjusted = heuristic_adjusted
            mode = "heuristic_text_evidence"

    return {
        "baseProbability": float(base_probability),
        "adjustment": round(adjusted - float(base_probability), 4),
        "adjustedProbability": adjusted,
        "mode": mode,
        "drivers": drivers,
        "evidence": {
            "bestPositiveSimilarity": round(best_positive, 3),
            "bestFailureSimilarity": round(best_failure, 3),
            "primaryRiskRate": round(primary_risk, 3),
        },
        "founderProfile": {
            "stage": founder.get("stage"),
            "stageScore": founder.get("stageScore"),
            "skillScore": founder.get("skillScore"),
            "budgetUsd": founder.get("budgetUsd"),
        },
    }


def xgb_feature_contributions(model, preprocessor, row: pd.DataFrame, input_columns: list[str]) -> list[dict]:
    try:
        transformed = preprocessor.transform(row)
        feature_names = list(getattr(preprocessor, "get_feature_names_out", lambda: input_columns)())
        if hasattr(preprocessor, "get_feature_names_out"):
            try:
                feature_names = [str(name) for name in preprocessor.get_feature_names_out()]
            except Exception:
                feature_names = list(input_columns)
        booster = None
        if hasattr(model, "get_booster"):
            booster = model.get_booster()
        elif hasattr(getattr(model, "estimator", None), "get_booster"):
            booster = model.estimator.get_booster()
        if booster is not None:
            import xgboost as xgb
            dmatrix = xgb.DMatrix(transformed, feature_names=feature_names[: transformed.shape[1]])
            contribs = booster.predict(dmatrix, pred_contribs=True)[0]
            pairs = []
            width = min(len(feature_names), len(contribs) - 1)
            for idx in range(width):
                value = float(contribs[idx])
                pairs.append({
                    "feature": feature_names[idx],
                    "contribution": round(value, 5),
                    "absContribution": abs(value),
                })
            pairs.sort(key=lambda item: item["absContribution"], reverse=True)
            return pairs[:8]
        importances = getattr(model, "feature_importances_", None)
        if importances is None:
            return []
        pairs = [{
            "feature": feature_names[idx] if idx < len(feature_names) else f"f{idx}",
            "contribution": round(float(importances[idx]), 5),
            "absContribution": abs(float(importances[idx])),
        } for idx in range(min(len(importances), max(len(feature_names), len(importances))))]
        pairs.sort(key=lambda item: item["absContribution"], reverse=True)
        return pairs[:8]
    except Exception:
        return []


def predict(payload: dict) -> dict:
    model_path = Path(payload.get("model_path") or DEFAULT_MODEL)
    artifact_key = str(model_path)
    artifact = _ARTIFACT_CACHE.get(artifact_key)
    if artifact is None:
        artifact = joblib.load(model_path)
        _ARTIFACT_CACHE[artifact_key] = artifact
    model = artifact["model"]
    preprocessor = artifact["preprocessor"]
    threshold = float(artifact.get("threshold", 0.5))
    input_columns = artifact.get(
        "input_columns",
        ["funding_total_usd", "company_age", "sector_group", "funding_log1p"],
    )

    features = build_features(payload)
    model_features = {
        **features,
        "sector_group": features.get("model_sector_group") or model_sector_group(features.get("sector_group")),
    }
    row = pd.DataFrame([{column: model_features.get(column, np.nan) for column in input_columns}])
    transformed = preprocessor.transform(row)
    xgboost_probability = float(model.predict_proba(transformed)[0][1])
    ensemble_models = load_or_train_ensemble_models(artifact_key, artifact, input_columns)
    random_forest_probability = float(ensemble_models["models"]["random_forest"].predict_proba(transformed)[0][1])
    ann_probability = float(ensemble_models["models"]["ann"].predict_proba(transformed)[0][1])
    weights = resolve_ensemble_weights(ensemble_models)
    blended_probability = float(
        (xgboost_probability * weights["xgboost"])
        + (random_forest_probability * weights["random_forest"])
        + (ann_probability * weights["ann"])
    )
    comparables = find_comparables(clean_text(payload.get("idea")), features)
    score_breakdown = apply_text_evidence_adjustment(blended_probability, features, comparables)
    success_probability = float(score_breakdown["adjustedProbability"])
    prediction = int(success_probability >= threshold)
    feature_contributions = xgb_feature_contributions(model, preprocessor, row, input_columns)

    return {
        "prediction": prediction,
        "label": "success" if prediction == 1 else "failure",
        "successProbability": success_probability,
        "failureProbability": 1.0 - success_probability,
        "threshold": threshold,
        "ensembleWeights": weights,
        "weightSelection": ensemble_models.get("weightSelection"),
        "scoreDrivers": score_breakdown,
        "featureContributions": feature_contributions,
        "modelPredictions": {
            "xgboost": {
                "successProbability": xgboost_probability,
                "weight": weights["xgboost"],
                "role": ensemble_models["roles"]["xgboost"],
            },
            "randomForest": {
                "successProbability": random_forest_probability,
                "weight": weights["random_forest"],
                "role": ensemble_models["roles"]["random_forest"],
            },
            "ann": {
                "successProbability": ann_probability,
                "weight": weights["ann"],
                "role": ensemble_models["roles"]["ann"],
            },
            "cosineSimilarity": {
                "role": ensemble_models["roles"]["cosine_similarity"],
                "method": "tfidf cosine similarity + sector boost + YC descriptions",
            },
            "tabularBlend": {
                "successProbability": blended_probability,
                "role": "Weighted XGBoost + RF + ANN before text/evidence adjustment.",
            },
        },
        "features": features,
        "comparables": comparables,
        "modelPath": str(model_path),
    }


def main() -> None:
    if "--server" in sys.argv:
        for line in sys.stdin:
            try:
                payload = json.loads(line or "{}")
                print(json.dumps(predict(payload)), flush=True)
            except Exception as exc:
                print(json.dumps({"error": str(exc)}), flush=True)
        return

    raw = sys.stdin.read()
    payload = json.loads(raw or "{}")
    print(json.dumps(predict(payload)))


if __name__ == "__main__":
    main()
