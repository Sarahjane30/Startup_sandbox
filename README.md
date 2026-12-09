# Startup Sandbox (MVP)

Free-data business analysis web app.

## Sources used

- Wikipedia
- Wikidata
- Open CSV datasets (`data/companies.csv`, `data/funding_rounds.csv`)
- Yahoo Finance (for public companies with a ticker)

## Setup on Windows (PowerShell)

Requires Git, Node.js 18+ and Python 3.10+ (tested with Python 3.14), with both `node` and `python` on your PATH.

```powershell
git clone https://github.com/Sarahjane30/Startup_sandbox.git
cd Startup_sandbox
npm install
python -m pip install -r requirements.txt
npm start
```

Then open http://localhost:3000.

If PowerShell blocks `npm` with an execution-policy error, use `npm.cmd install` / `npm.cmd start` instead.
If `python` opens the Microsoft Store or isn't found, use `py -m pip install -r requirements.txt`, then start the app with `$env:PYTHON_CMD="py"; npm start`.

### Optional: Gemini

AI-written extras (simulation taglines, idea feedback) use Gemini when a key is present. Without one, the app uses its local models. To enable Gemini, create a `.env` file in the project root:

```
GEMINI_API_KEY=your-key-here
```

### Offline / restricted networks

Live sources (Wikipedia, Wikidata, Yahoo Finance, Product Hunt) are optional. If they're blocked, company analysis falls back to the local datasets, and the Live Launch Radar shows an "unavailable" message. Set `STRICT_LIVE_DATA=true` to require at least 2 live sources for company scoring.

### Other settings

- `PORT` (default `3000`), e.g. `$env:PORT=4000; npm start`
- `PYTHON_CMD` (default `python`): the Python executable used for the ML, learning and simulation engines
- `GEMINI_TIMEOUT_MS` (default `15000`): how long idea analysis waits for the optional Gemini review before using the local feedback
- `requirements-training.txt` holds extra libraries needed only to retrain models (ctgan, sentence-transformers, matplotlib)

### Simulation ML model

Monthly operating-budget outcomes are predicted by a local **MultiOutput RandomForest** (`ai_model/data_sets/sim_ml_engine.py`), blended with a small rule teacher for stability. A GradientBoosting survival prior (fit on historical training rows) softens the ProbabilityEngine survival score. Retrain with:

```powershell
python ai_model/data_sets/sim_ml_engine.py
```

## Notes

- Use `http://localhost:3000`, not `file:///.../index.html`.
- Add your own rows to `data/companies.csv` and `data/funding_rounds.csv` to improve startup coverage.
- Yahoo Finance enrichment is best for public companies.
