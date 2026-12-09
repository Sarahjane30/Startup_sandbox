# Canonical datasets

Paths are under `ai_model/data_sets/` unless noted.

## Training & failure tables

| File | Role |
|------|------|
| `data_sets/final_training_data_v2.csv` | Tabular training set for the hybrid CTGAN-XGBoost success model (`target`, sector, funding, failure-mode flags). |
| `data_sets/master_failure_dataset.csv` | Merged startup-failure rows used for risk/failure features and RAG-style evidence. |

## Reference corpora

| File | Role |
|------|------|
| `data_sets/yc_companies.csv` | YC company reference list (sectors, batches, descriptions). |
| `data_sets/Y_Combinator_2025.csv` | Newer YC 2025 snapshot for comps / sector cues. |
| `data_sets/AI_Companies.csv` | AI-company reference set for similarity and positioning. |
| `data_sets/daily_scraped_startups.csv` | **Dynamic** dataset: Product Hunt + Google News launches appended daily (deduped by name). Used as live reference comps. |

## Idea-validation packs

| File | Role |
|------|------|
| `data_sets/sector_advice_pack.json` | Per-sector coaching (fatal mistakes, experiments, wedges, anti-patterns, success signals). v2 adds `clean_technology` + `media` and minimum array sizes. |
| `data_sets/idea_eval_fixtures.json` | Labeled ideas for `eval_idea_fixtures.py` / `npm run test:ideas` (score direction + advice checks). |

## Models (`models/*.pkl`)

| Artifact | Meaning |
|----------|---------|
| `ctgan_xgboost_*_model.pkl` | Primary tabular success predictor trained with CTGAN-balanced minorities. |
| `optimized_hybrid_xgboost*.pkl` | Hybrid XGBoost variants (with/without risk features). |
| `startup_success_model.pkl` / `startup_classifier.pkl` / `xgboost_startup_model.pkl` | Legacy / alternate classifiers kept for comparison. |
| `idea_validation_ensemble_models.pkl` | Ensemble used by idea validation scoring. |
| `text_meta_calibrator.pkl` | Logistic meta-calibrator over ensemble prob + text quality + founder profile (fit on first use). |
| `label_encoders.pkl` / `adaptive_encoders.pkl` / `feature_names.pkl` / `adaptive_features.pkl` | Encoding + feature metadata for inference. |
| `adaptive_model.pkl` | Adaptive/online model companion to the encoders. |

## Notes

- **CTGAN balancing:** minority (failure / rare) classes are synthetically expanded with CTGAN on the *training split only*; validation/test stay real.
- **`pet_care` remap:** idea text can classify as `pet_care` for advice, but the tabular CTGAN-XGBoost one-hot never saw that sector — inference remaps `pet_care` → `retail` for the tabular model path.
- **Text-aware scoring:** idea quality / specificity / vague-AI flags plus founder stage/skills/budget feed a learned meta calibrator on top of the tabular ensemble (tabular stay primary).
- **Success comps:** YC `one_liner` / description fields from `yc_companies.csv` enrich success similarity text and UI “why similar” blurbs.
- **Fixture CI:** `.github/workflows/idea-fixtures.yml` runs `eval_idea_fixtures.py` on changes under `ai_model/data_sets/`.
- **Daily scrape:** server runs `startDailyStartupScrapeScheduler()` on boot; `/api/product-hunt` also appends new launches; `npm run scrape:startups` or `POST /api/dataset/scrape-now` force a refresh; GitHub Action `daily-startup-scrape.yml` commits CSV updates on a cron.
