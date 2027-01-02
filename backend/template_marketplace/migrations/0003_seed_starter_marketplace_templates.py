from django.db import migrations
from django.utils import timezone


TEMPLATES = [
    {
        "title": "Cobalt Product Launch",
        "slug": "cobalt-product-launch",
        "description": "A clean, editable product announcement layout with a strong headline, supporting copy, and a call-to-action.",
        "short_description": "A polished product launch announcement.",
        "category": ("Graphics", "graphic"),
        "tags": ["product", "launch", "social", "blue"],
        "canvas_width": 1200,
        "canvas_height": 675,
        "template_data": {
            "schema_version": 1,
            "text_style_schema_version": 1,
            "width": 1200,
            "height": 675,
            "background": "#F8FAFC",
            "objects": [
                {"type": "rect", "name": "Cobalt panel", "left": 48, "top": 48, "width": 1104, "height": 579, "rx": 28, "fill": "#EAF1FF", "stroke": "#D5E2FF", "strokeWidth": 2},
                {"type": "i-text", "name": "Eyebrow", "text": "INTRODUCING", "left": 100, "top": 115, "fontFamily": "Arial", "fontSize": 18, "fontWeight": 700, "fill": "#175CD3"},
                {"type": "i-text", "name": "Headline", "text": "Meet your next\nbig idea", "left": 100, "top": 165, "fontFamily": "Arial", "fontSize": 56, "fontWeight": 700, "fill": "#102A56"},
                {"type": "i-text", "name": "Description", "text": "Thoughtful tools for the work ahead.", "left": 104, "top": 315, "fontFamily": "Arial", "fontSize": 22, "fill": "#344054"},
                {"type": "rect", "name": "Call to action", "left": 100, "top": 400, "width": 190, "height": 58, "rx": 12, "fill": "#175CD3"},
                {"type": "i-text", "name": "Button label", "text": "Explore now", "left": 128, "top": 418, "fontFamily": "Arial", "fontSize": 18, "fontWeight": 700, "fill": "#FFFFFF"},
                {"type": "circle", "name": "Decorative accent", "left": 820, "top": 200, "radius": 120, "fill": "#B2CCFF"},
            ],
            "metadata": {"source": "platform-starter-template", "editable": True},
        },
    },
    {
        "title": "Minimal Studio Logo",
        "slug": "minimal-studio-logo",
        "description": "A simple, fully editable studio identity composition that is easy to personalize with your own name and colors.",
        "short_description": "A minimal identity starter for a creative studio.",
        "category": ("Logos", "logo"),
        "tags": ["logo", "studio", "minimal", "identity"],
        "canvas_width": 1080,
        "canvas_height": 1080,
        "template_data": {
            "schema_version": 1,
            "text_style_schema_version": 1,
            "width": 1080,
            "height": 1080,
            "background": "#FFFFFF",
            "objects": [
                {"type": "circle", "name": "Logo mark", "left": 440, "top": 250, "radius": 100, "fill": "#101828"},
                {"type": "rect", "name": "Mark cutout", "left": 505, "top": 300, "width": 68, "height": 68, "rx": 18, "fill": "#FFFFFF"},
                {"type": "i-text", "name": "Studio name", "text": "NORTH STUDIO", "left": 355, "top": 490, "fontFamily": "Arial", "fontSize": 34, "fontWeight": 700, "fill": "#101828"},
                {"type": "i-text", "name": "Studio descriptor", "text": "DESIGN · STRATEGY · DIGITAL", "left": 330, "top": 550, "fontFamily": "Arial", "fontSize": 16, "fill": "#667085"},
            ],
            "metadata": {"source": "platform-starter-template", "editable": True},
        },
    },
    {
        "title": "SaaS Dashboard Starter",
        "slug": "saas-dashboard-starter",
        "description": "An editable dashboard wireframe with navigation, metric cards, and a chart area to customize for a product concept.",
        "short_description": "A structured dashboard wireframe for product concepts.",
        "category": ("UI/UX", "ui_ux"),
        "tags": ["dashboard", "saas", "ui", "wireframe"],
        "canvas_width": 1440,
        "canvas_height": 900,
        "template_data": {
            "schema_version": 1,
            "text_style_schema_version": 1,
            "width": 1440,
            "height": 900,
            "background": "#F8FAFC",
            "objects": [
                {"type": "rect", "name": "Sidebar", "left": 0, "top": 0, "width": 250, "height": 900, "fill": "#101828"},
                {"type": "i-text", "name": "Brand", "text": "NORTHSTAR", "left": 32, "top": 38, "fontFamily": "Arial", "fontSize": 21, "fontWeight": 700, "fill": "#FFFFFF"},
                {"type": "i-text", "name": "Navigation", "text": "Overview\nProjects\nReports\nSettings", "left": 32, "top": 130, "fontFamily": "Arial", "fontSize": 18, "fill": "#D0D5DD", "lineHeight": 2.2},
                {"type": "i-text", "name": "Page title", "text": "Overview", "left": 300, "top": 48, "fontFamily": "Arial", "fontSize": 34, "fontWeight": 700, "fill": "#101828"},
                {"type": "i-text", "name": "Page subtitle", "text": "A snapshot of your workspace", "left": 302, "top": 96, "fontFamily": "Arial", "fontSize": 17, "fill": "#667085"},
                {"type": "rect", "name": "Metric one", "left": 300, "top": 160, "width": 330, "height": 145, "rx": 14, "fill": "#FFFFFF", "stroke": "#E4E7EC", "strokeWidth": 1},
                {"type": "i-text", "name": "Metric label", "text": "ACTIVE PROJECTS", "left": 325, "top": 185, "fontFamily": "Arial", "fontSize": 14, "fontWeight": 700, "fill": "#667085"},
                {"type": "i-text", "name": "Metric value", "text": "24", "left": 325, "top": 220, "fontFamily": "Arial", "fontSize": 40, "fontWeight": 700, "fill": "#101828"},
                {"type": "rect", "name": "Chart card", "left": 300, "top": 340, "width": 1080, "height": 470, "rx": 14, "fill": "#FFFFFF", "stroke": "#E4E7EC", "strokeWidth": 1},
                {"type": "i-text", "name": "Chart title", "text": "Performance", "left": 330, "top": 370, "fontFamily": "Arial", "fontSize": 22, "fontWeight": 700, "fill": "#101828"},
                {"type": "line", "name": "Chart baseline", "left": 350, "top": 735, "x1": 0, "y1": 0, "x2": 970, "y2": 0, "stroke": "#D0D5DD", "strokeWidth": 2},
                {"type": "line", "name": "Chart trend", "left": 380, "top": 620, "x1": 0, "y1": 115, "x2": 900, "y2": -170, "stroke": "#175CD3", "strokeWidth": 5},
            ],
            "metadata": {"source": "platform-starter-template", "editable": True},
        },
    },
]


def seed_templates(apps, schema_editor):
    Category = apps.get_model("template_marketplace", "TemplateCategory")
    Template = apps.get_model("template_marketplace", "MarketplaceTemplate")
    published_at = timezone.now()
    for item in TEMPLATES:
        category_name, category_slug = item["category"]
        category, _ = Category.objects.get_or_create(
            slug=category_slug,
            defaults={"name": category_name, "is_active": True},
        )
        Template.objects.get_or_create(
            slug=item["slug"],
            defaults={
                "creator": None,
                "title": item["title"],
                "description": item["description"],
                "short_description": item["short_description"],
                "category": category,
                "tags": item["tags"],
                "template_data": item["template_data"],
                "canvas_width": item["canvas_width"],
                "canvas_height": item["canvas_height"],
                "thumbnail": "",
                "preview_images": [],
                "pricing_type": "free",
                "status": "approved",
                "license_type": "commercial",
                "commercial_use": True,
                "is_featured": True,
                "published_at": published_at,
            },
        )


def remove_templates(apps, schema_editor):
    # Seed data can be used by projects after publication, so leave it in place
    # if this migration is ever reversed.
    pass


class Migration(migrations.Migration):
    dependencies = [("template_marketplace", "0002_templatepurchase_commercial_use_snapshot_and_more")]
    operations = [migrations.RunPython(seed_templates, remove_templates)]
