"""Behavioral tests for editable text-to-design output and targeted updates."""
import json
from copy import deepcopy
from pathlib import Path

import pytest

from .enhanced_generation_engine import EnhancedGenerationEngine, GenerationConfig, DesignCategory
from .structured_design import (
    TargetedRegenerationError,
    editable_geometry_score,
    merge_targeted_regeneration,
    prepare_targeted_regeneration,
    visible_overlap_count,
)


CORPUS = Path(__file__).parent / "fixtures" / "text_to_design_eval_v1.json"


def _render_case(case):
    # Drive the real generation engine with a replayed semantic response; the
    # deterministic fixture replaces only the external provider boundary.
    from django.conf import settings
    if not settings.configured:
        settings.configure(CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}})
    from django.core.cache import cache
    cache.clear()
    class FixtureGateway:
        def generate_json_response(self, *_args, **_kwargs):
            if case["category"] == "logo":
                return {"brand": case["brand"], "mark": case["mark"]}
            if case["category"] in {"social", "marketing"}:
                return {"format": case["format"], "brand": case["brand"],
                        "headline": case["headline"], "subhead": "Made with care for the moments that matter.",
                        "cta": case["cta"], "media_label": "Product image"}
            return {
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

    categories = {
        "logo": DesignCategory.LOGO,
        "social": DesignCategory.GRAPHIC,
        "marketing": DesignCategory.GRAPHIC,
        "ui": DesignCategory.UI_UX,
    }
    engine = EnhancedGenerationEngine()
    engine.gateway = FixtureGateway()
    return engine.generate_design(GenerationConfig(
        category=categories[case["category"]], prompt=case["prompt"],
        canvas_width=1080 if case["category"] in {"logo", "social", "marketing"} else 1440,
        canvas_height=1080 if case["category"] in {"logo", "social", "marketing"} else 900,
    ))


def test_twenty_prompt_evaluation_corpus_is_editable_with_geometry_and_overlap_metrics():
    corpus = json.loads(CORPUS.read_text(encoding="utf-8"))
    cases = corpus["cases"]
    assert len(cases) == 20
    assert {case["category"] for case in cases} == {"logo", "social", "marketing", "ui"}
    summary = {"cases": len(cases), "editable": 0, "components": 0, "overlaps": 0, "by_category": {}}
    failures = []
    for case in cases:
        result = _render_case(case)
        score = editable_geometry_score(result)
        overlaps = visible_overlap_count(result)
        summary["editable"] += int(score["editable"])
        summary["components"] += score["components"]
        summary["overlaps"] += overlaps
        category = summary["by_category"].setdefault(case["category"], {"cases": 0, "editable": 0, "components": 0, "overlaps": 0})
        category["cases"] += 1
        category["editable"] += int(score["editable"])
        category["components"] += score["components"]
        category["overlaps"] += overlaps
        if not score["editable"] or overlaps:
            failures.append((case["id"], score, overlaps))
    print("text-to-design evaluation:", json.dumps(summary, sort_keys=True))
    assert not failures, failures
    assert summary["editable"] == 20


def test_targeted_regeneration_preserves_locked_manual_and_unrelated_elements():
    current = {
        "version": "5.3.0", "background": "#fff", "owner_metadata": {"keep": True},
        "objects": [
            {"id": "locked-copy", "type": "textbox", "text": "Legal copy", "left": 10, "top": 20, "is_locked": True},
            {"id": "manual-card", "type": "rect", "fill": "#abc", "left": 40, "top": 50, "user_modified": True},
            {"id": "target-title", "type": "textbox", "text": "Old title", "left": 100, "top": 100},
            {"id": "other", "type": "circle", "radius": 14, "left": 300, "top": 300},
        ],
    }
    before = deepcopy(current)
    target_context = prepare_targeted_regeneration(current, ["locked-copy", "target-title"])
    assert [item["id"] for item in target_context["objects"]] == ["target-title"]
    result = merge_targeted_regeneration(
        current,
        {"components": [{"type": "text", "content": "New headline", "position": {"x": 90, "y": 80},
                         "size": {"width": 260, "height": 44}, "style": {"fontSize": 30}}]},
        ["locked-copy", "target-title"],
    )
    assert current == before  # input is not mutated
    by_id = {item["id"]: item for item in result["objects"]}
    assert by_id["locked-copy"] == before["objects"][0]
    assert by_id["manual-card"] == before["objects"][1]
    assert by_id["target-title"]["content"] == "New headline"
    assert by_id["target-title"]["id"] == "target-title"
    assert by_id["other"] == before["objects"][3]
    assert result["owner_metadata"] == {"keep": True}


@pytest.mark.parametrize("document,targets", [
    (None, ["x"]),
    ({"objects": []}, ["x"]),
    ({"objects": [{"id": "x"}]}, []),
    ({"objects": [{"id": "x"}]}, ["x", "x"]),
    ({"objects": [{"id": "x"}]}, ["missing"]),
    ({"objects": [{"id": "x", "is_locked": True}]}, ["x"]),
])
def test_targeted_regeneration_rejects_missing_corrupted_or_ambiguous_inputs(document, targets):
    with pytest.raises(TargetedRegenerationError):
        prepare_targeted_regeneration(document, targets)


def test_generated_payload_cannot_escape_requested_scope_or_run_arbitrary_content():
    current = {"objects": [{"id": "title", "type": "textbox", "text": "Safe"}]}
    with pytest.raises(TargetedRegenerationError):
        merge_targeted_regeneration(current, {"components": [{"id": "other", "type": "text"}]}, ["title"])

