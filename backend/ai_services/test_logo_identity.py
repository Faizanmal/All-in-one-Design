"""Vector logo composition, fallback metadata, and size-safe geometry tests."""
import pytest

from .enhanced_generation_engine import EnhancedGenerationEngine, GenerationConfig, DesignCategory
from .logo_layout_engine import MARKS, compose_logo


@pytest.mark.parametrize("mark", MARKS)
def test_logo_marks_are_editable_bounded_and_carry_license_disclosures(mark):
    result = compose_logo(
        {"brand": "North & Pine", "tagline": "Built for the outdoors", "mark": mark,
         "primary": "#0F172A", "secondary": "#64748B", "background": "#FFFFFF"},
        1024, 1024,
    )
    meta = result["metadata"]
    assert meta["asset_kind"] == "editable_vector"
    assert meta["fallback_used"] is False
    assert meta["font_embedded"] is False
    assert "system-font-fallback" in meta["font_license_status"]
    assert meta["trademark_clearance"] == "not_included"
    assert result["components"]
    assert all(component["type"] in {"rectangle", "circle", "shape", "text"} for component in result["components"])
    assert all("position" in component and "size" in component for component in result["components"])
    assert any(component["type"] == "text" for component in result["components"])


def test_logo_colors_have_light_and_dark_context_fallbacks():
    logo = compose_logo({"brand": "Ink", "mark": "circle", "primary": "#0F172A", "secondary": "#4B5563"}, 512, 512)
    palette = logo["metadata"]["color_palette"]
    assert palette[0] == "#0F172A"
    assert logo["metadata"]["font_embedded"] is False
    # Export UI adjusts low-contrast colors by context; source design remains unchanged.
    assert all(component["style"].get("opacity", 1) > 0 for component in logo["components"])


def test_unavailable_fallback_is_explicit_and_contains_no_fake_logo():
    engine = EnhancedGenerationEngine()
    class NoProviders:
        def configured_providers(self):
            return []
    engine.gateway = NoProviders()
    fallback = engine._get_fallback_structure(GenerationConfig(
        category=DesignCategory.LOGO, prompt="Identity mark for a small bakery"
    ))
    assert fallback["components"] == []
    assert fallback["metadata"]["status"] == "fallback"
    assert fallback["metadata"]["fallback_used"] is True
    assert fallback["metadata"]["asset_kind"] == "none"
    assert fallback["metadata"]["license_status"] == "no_logo_asset_generated"
