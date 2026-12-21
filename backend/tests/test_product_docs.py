"""
Product positioning docs must exist and separate shipped vs experimental claims.
"""
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
PRODUCT = ROOT / "docs" / "product"


REQUIRED_DOCS = ("PRD.md", "POSITIONING.md", "METRICS.md")


@pytest.mark.unit
def test_product_docs_exist():
    missing = [name for name in REQUIRED_DOCS if not (PRODUCT / name).is_file()]
    assert not missing, f"Missing product docs: {missing}"


@pytest.mark.unit
def test_positioning_names_primary_segment_and_non_goals():
    text = (PRODUCT / "POSITIONING.md").read_text(encoding="utf-8")
    assert "solo founder" in text.lower() or "indie" in text.lower()
    assert "Non-goals" in text or "non-goals" in text.lower()
    assert "Experimental" in text or "experimental" in text


@pytest.mark.unit
def test_prd_maps_features_to_jobs_and_apis():
    text = (PRODUCT / "PRD.md").read_text(encoding="utf-8")
    for needle in (
        "save_design",
        "generate-layout",
        "JTBD",
        "Experimental",
        "Shipped",
        "/editor",
    ):
        assert needle in text, f"PRD missing required marker: {needle}"


@pytest.mark.unit
def test_metrics_scorecard_covers_core_outcomes():
    text = (PRODUCT / "METRICS.md").read_text(encoding="utf-8").lower()
    for needle in (
        "first useful design",
        "prompt-to-edit",
        "export",
        "returning",
        "paid conversion",
        "fake-success",
    ):
        assert needle in text, f"METRICS missing scorecard item: {needle}"


@pytest.mark.unit
def test_docs_do_not_claim_figma_replacement_as_shipped():
    combined = "\n".join(
        (PRODUCT / name).read_text(encoding="utf-8") for name in REQUIRED_DOCS
    )
    lowered = combined.lower()
    # Positive false-claims only (negations / "don't say" guidance may mention phrases).
    banned_claims = [
        "is a complete figma replacement",
        "fully offline design suite already shipped",
        "all experimental apps are production-ready",
        "experimental apps are product pillars",
    ]
    for phrase in banned_claims:
        assert phrase not in lowered, f"Docs falsely claim: {phrase}"
    assert "experimental" in lowered
    assert "shipped" in lowered
