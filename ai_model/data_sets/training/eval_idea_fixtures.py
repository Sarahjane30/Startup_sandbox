#!/usr/bin/env python3
"""Run labeled idea fixtures through predict() and print pass/fail checks."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "data_sets" / "idea_eval_fixtures.json"

sys.path.insert(0, str(Path(__file__).resolve().parent))
from predict_startup_ml import predict  # noqa: E402


def decision_from_score(score: int) -> str:
    if score >= 82:
        return "SCALE THE WEDGE"
    if score >= 68:
        return "VALIDATE AGGRESSIVELY"
    if score >= 54:
        return "NICHE DOWN"
    if score >= 40:
        return "REBUILD THE ANGLE"
    if score >= 25:
        return "PROVE DEMAND FIRST"
    return "DROP OR REINVENT"


def main() -> int:
    payload = json.loads(FIXTURES.read_text(encoding="utf-8"))
    fixtures = payload.get("fixtures") or []
    failures = 0

    for fixture in fixtures:
        idea = fixture["idea"]
        expect = fixture.get("expect") or {}
        result = predict({"idea": idea})
        score = int(round(float(result["successProbability"]) * 100))
        decision = decision_from_score(score)
        sector = result.get("features", {}).get("sector_group")
        advice_blob = " ".join(
            [
                json.dumps(result.get("comparables") or {}),
                json.dumps(result.get("scoreDrivers") or {}),
                json.dumps(result.get("features", {}).get("textSignals") or {}),
            ]
        ).lower()

        errors = []
        if "minScore" in expect and score < int(expect["minScore"]):
            errors.append(f"score {score} < minScore {expect['minScore']}")
        if "maxScore" in expect and score > int(expect["maxScore"]):
            errors.append(f"score {score} > maxScore {expect['maxScore']}")
        if expect.get("sector") and sector != expect["sector"]:
            errors.append(f"sector {sector} != {expect['sector']}")
        allowed = expect.get("decisionIncludes") or []
        if allowed and not any(token in decision for token in allowed):
            errors.append(f"decision {decision} not in {allowed}")
        needles = [n.lower() for n in (expect.get("adviceMustMentionAny") or [])]
        # Fixtures check retrieval/text side here; Node templates are covered separately in app demos.
        if needles and not any(n in advice_blob or n in idea.lower() for n in needles):
            # Soft check: at least sector keywords or failure names should appear in comparables.
            comps = json.dumps(result.get("comparables") or {}).lower()
            if not any(n in comps for n in needles):
                errors.append(f"comparables missing any of {needles}")

        status = "PASS" if not errors else "FAIL"
        if errors:
            failures += 1
        print(f"[{status}] {fixture['id']}: score={score} decision={decision} sector={sector}")
        for err in errors:
            print(f"         - {err}")

    print(f"\n{len(fixtures) - failures}/{len(fixtures)} passed")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
