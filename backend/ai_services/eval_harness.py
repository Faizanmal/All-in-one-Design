"""Offline deterministic AI quality/cost regression harness.

Runs the real editable generation and layout pipeline with replayed semantic
provider responses. It never contacts providers and requires no API keys.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

from django.conf import settings

if not settings.configured:
    settings.configure(CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}})

from django.core.cache import cache

from .enhanced_generation_engine import DesignCategory, EnhancedGenerationEngine, GenerationConfig
from .structured_design import editable_geometry_score, visible_overlap_count
from projects.design_schema import CURRENT_SCHEMA_VERSION, validate_design_data

BASE = Path(__file__).parent
CORPUS_PATH = BASE / "fixtures" / "text_to_design_eval_v1.json"
PROMPT_VERSIONS_PATH = BASE / "fixtures" / "prompt_versions_v1.json"
DEFAULT_BASELINE_PATH = BASE / "fixtures" / "eval_baseline_v1.json"


class ReplayGateway:
    """Substitutes only the provider boundary with fixture semantics."""

    def __init__(self, case: dict[str, Any]):
        self.case = case
        self.calls = 0
        self.estimated_token_units = 0
        self.prompt_digests: set[str] = set()

    def generate_json_response(self, system_prompt: str, user_prompt: str, *_args, **_kwargs):
        self.calls += 1
        full_prompt = system_prompt + "\0" + user_prompt
        self.prompt_digests.add(hashlib.sha256(full_prompt.encode("utf-8")).hexdigest())
        case = self.case
        if case["category"] == "logo":
            response = {"brand": case["brand"], "mark": case["mark"]}
        elif case["category"] in {"social", "marketing"}:
            response = {
                "format": case["format"], "brand": case["brand"],
                "headline": case["headline"],
                "subhead": "Made with care for the moments that matter.",
                "cta": case["cta"], "media_label": "Product image",
            }
        else:
            response = {
                "shell": case["shell"], "brand": case["title"], "page_title": "Overview",
                "nav": ["Overview", "Projects", "Activity", "Settings"],
                "sections": [
                    {"type": "stat_row", "items": [
                        {"label": "Revenue", "value": "$12.4k", "trend": "+8%"},
                        {"label": "Orders", "value": "248", "trend": "+5%"},
                        {"label": "Visitors", "value": "8.2k", "trend": "+12%"},
                    ]},
                    {"type": "chart", "title": "Performance", "series": [0.3, 0.6, 0.45, 0.8, 0.7]},
                    {"type": "list", "title": "Recent activity", "items": [
                        {"title": "New project created", "meta": "Today"},
                        {"title": "Payment received", "meta": "Yesterday"},
                    ]},
                ],
            }
        # Character-based estimate, not a provider bill or tokenizer result.
        self.estimated_token_units += math.ceil((len(full_prompt) + len(json.dumps(response))) / 4)
        return response


def load_corpus(path: Path = CORPUS_PATH) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    try:
        corpus = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"Evaluation corpus is missing or corrupted: {path}") from exc
    cases = corpus.get("cases") if isinstance(corpus, dict) else None
    if not isinstance(cases, list) or not cases or any(not isinstance(case, dict) for case in cases):
        raise ValueError("Evaluation corpus must contain a non-empty cases array of objects.")
    ids = [case.get("id") for case in cases]
    if any(not isinstance(case_id, str) or not case_id for case_id in ids) or len(ids) != len(set(ids)):
        raise ValueError("Evaluation case ids must be non-empty and unique.")
    return corpus, cases


def render_case(case: dict[str, Any]) -> tuple[dict[str, Any], int, int, set[str]]:
    cache.clear()
    gateway = ReplayGateway(case)
    categories = {
        "logo": DesignCategory.LOGO,
        "social": DesignCategory.GRAPHIC,
        "marketing": DesignCategory.GRAPHIC,
        "ui": DesignCategory.UI_UX,
    }
    if case.get("category") not in categories:
        raise ValueError(f"Unsupported evaluation category: {case.get('category')}")
    # Bypass the gateway factory entirely: the only gateway instance this
    # offline runner can use is the deterministic replay adapter above.
    engine = EnhancedGenerationEngine.__new__(EnhancedGenerationEngine)
    engine.gateway = gateway
    engine.default_model = "offline-fixture"
    result = engine.generate_design(GenerationConfig(
        category=categories[case["category"]],
        prompt=case.get("prompt", ""),
        canvas_width=1080 if case["category"] in {"logo", "social", "marketing"} else 1440,
        canvas_height=1080 if case["category"] in {"logo", "social", "marketing"} else 900,
    ))
    return result, gateway.calls, gateway.estimated_token_units, gateway.prompt_digests


def evaluate_corpus(corpus_path: Path = CORPUS_PATH) -> dict[str, Any]:
    corpus, cases = load_corpus(corpus_path)
    categories: dict[str, dict[str, int]] = defaultdict(lambda: {
        "cases": 0, "schema_valid": 0, "required_content": 0, "editable": 0,
        "components": 0, "overlaps": 0,
    })
    prompt_digests: dict[str, set[str]] = defaultdict(set)
    failures: list[dict[str, Any]] = []
    schema_valid = required_content = required_content_denominator = editable = total_components = total_overlaps = call_units = token_units = 0

    for case in cases:
        result, calls, estimated_tokens, digests = render_case(case)
        call_units += calls
        token_units += estimated_tokens
        prompt_digests[case["category"]].update(digests)
        category = categories[case["category"]]
        category["cases"] += 1
        valid_schema = True
        try:
            validate_design_data(result)
        except (TypeError, ValueError) as exc:
            valid_schema = False
            failures.append({"case": case["id"], "kind": "schema", "detail": str(exc)})
        if valid_schema:
            schema_valid += 1
            category["schema_valid"] += 1

        score = editable_geometry_score(result)
        overlaps = visible_overlap_count(result)
        total_components += int(score["components"])
        total_overlaps += overlaps
        category["components"] += int(score["components"])
        category["overlaps"] += overlaps
        if score["editable"]:
            editable += 1
            category["editable"] += 1

        # Only corpus values explicitly specified as mandatory copy are measured;
        # UI `title` describes the request, not a strict display-copy assertion.
        required_fields = [case[key] for key in ("brand", "headline", "cta") if key in case]
        if required_fields:
            required_content_denominator += 1
            serialized = json.dumps(result, ensure_ascii=False, sort_keys=True)
            content_ok = all(str(required) in serialized for required in required_fields)
            if content_ok:
                required_content += 1
                category["required_content"] += 1
            else:
                failures.append({"case": case["id"], "kind": "required_content"})
        if not score["editable"]:
            failures.append({"case": case["id"], "kind": "editable_geometry", "score": score})
        if overlaps:
            failures.append({"case": case["id"], "kind": "overlap", "count": overlaps})

    try:
        prompts = json.loads(PROMPT_VERSIONS_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"Prompt version manifest is missing or corrupted: {PROMPT_VERSIONS_PATH}") from exc

    return {
        "scorecard_version": "ai-eval-scorecard-v1",
        "corpus_version": corpus.get("version"),
        "corpus_sha256": hashlib.sha256(corpus_path.read_bytes()).hexdigest(),
        "schema_version": CURRENT_SCHEMA_VERSION,
        "prompt_set_version": prompts.get("version"),
        "prompt_versions": prompts.get("prompts"),
        "prompt_hashes": {key: sorted(value) for key, value in sorted(prompt_digests.items())},
        "metrics": {
            "case_count": len(cases),
            "schema_valid_cases": schema_valid,
            "required_content_cases": required_content,
            "required_content_denominator": required_content_denominator,
            "editable_cases": editable,
            "editable_rate": round(editable / len(cases), 4),
            "required_content_rate": round(required_content / required_content_denominator, 4) if required_content_denominator else 1.0,
            "component_count": total_components,
            "overlap_count": total_overlaps,
            # Call units are a deterministic cost proxy. The replay gateway makes
            # no provider requests and incurs zero monetary cost.
            "simulated_provider_call_units": call_units,
            "estimated_token_units": token_units,
            "provider_cost_usd": 0.0,
        },
        "by_category": {key: dict(value) for key, value in sorted(categories.items())},
        "failures": failures,
        "evaluation_trace_id": "eval_" + hashlib.sha256(json.dumps({
            "corpus_sha256": hashlib.sha256(corpus_path.read_bytes()).hexdigest(),
            "prompt_hashes": {key: sorted(value) for key, value in sorted(prompt_digests.items())},
            "metrics": {
                "case_count": len(cases), "schema_valid_cases": schema_valid,
                "required_content_cases": required_content, "editable_cases": editable,
                "overlap_count": total_overlaps, "simulated_provider_call_units": call_units,
                "estimated_token_units": token_units,
            },
        }, sort_keys=True).encode("utf-8")).hexdigest()[:24],
    }


def compare_scorecard(scorecard: dict[str, Any], baseline: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if scorecard.get("scorecard_version") != baseline.get("scorecard_version"):
        errors.append("Scorecard schema version changed.")
    for key in ("corpus_version", "corpus_sha256", "schema_version", "prompt_set_version", "prompt_versions"):
        if scorecard.get(key) != baseline.get(key):
            errors.append(f"{key} changed: expected {baseline.get(key)!r}, got {scorecard.get(key)!r}.")
    if scorecard.get("prompt_hashes") != baseline.get("prompt_hashes"):
        errors.append("Prompt content hash changed; register a new prompt version and baseline after review.")
    current = scorecard.get("metrics", {})
    previous = baseline.get("metrics", {})
    if current.get("case_count") != previous.get("case_count"):
        errors.append("Evaluation case count changed; review and version the corpus.")
    for key in ("schema_valid_cases", "required_content_cases"):
        if current.get(key, 0) < previous.get(key, 0):
            errors.append(f"Quality regression: {key} fell from {previous.get(key)} to {current.get(key)}.")
    for key in ("editable_rate", "required_content_rate"):
        if current.get(key, 0) < previous.get(key, 0):
            errors.append(f"Quality regression: {key} fell from {previous.get(key)} to {current.get(key)}.")
    if current.get("overlap_count", 0) > previous.get("overlap_count", 0):
        errors.append(f"Quality regression: overlap_count rose from {previous.get('overlap_count')} to {current.get('overlap_count')}.")
    for key in ("simulated_provider_call_units", "estimated_token_units"):
        prior_cost = previous.get(key, 0)
        current_cost = current.get(key, 0)
        if current_cost > prior_cost * 1.2:
            errors.append(f"Cost proxy regression: {key} rose from {prior_cost} to {current_cost} (>20%).")
    if scorecard.get("failures"):
        errors.append(f"Evaluation has {len(scorecard['failures'])} failing case(s).")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, default=DEFAULT_BASELINE_PATH)
    parser.add_argument("--output", type=Path, help="Write the current scorecard JSON to this path.")
    parser.add_argument("--no-gate", action="store_true", help="Generate a scorecard without comparing to the locked baseline.")
    args = parser.parse_args(argv)
    try:
        scorecard = evaluate_corpus()
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(json.dumps(scorecard, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        if args.no_gate:
            errors: list[str] = []
        else:
            baseline = json.loads(args.baseline.read_text(encoding="utf-8"))
            errors = compare_scorecard(scorecard, baseline)
        print(json.dumps({"scorecard": scorecard, "gate": "FAIL" if errors else "PASS", "errors": errors}, indent=2, sort_keys=True))
        return 1 if errors else 0
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(json.dumps({"gate": "FAIL", "error": str(exc)}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
