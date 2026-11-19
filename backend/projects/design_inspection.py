"""Deterministic checks against persisted canvas elements."""
from copy import deepcopy
from ai_services.accessibility_service import ColorUtils


def project_nodes(project):
    data = project.design_data or {}
    if isinstance(data, list):
        roots = data
    else:
        roots = data.get('objects') or data.get('nodes') or data.get('components') or data.get('elements') or (data.get('canvas') or {}).get('objects', [])
    result = []

    def visit(items):
        for index, raw in enumerate(items):
            if not isinstance(raw, dict):
                continue
            node = {**deepcopy(raw.get('properties', {})), **deepcopy(raw)}
            node['id'] = str(node.get('id') or f'element-{len(result)}')
            node['type'] = str(node.get('type', node.get('component_type', 'shape'))).lower()
            if node['type'] in ('textbox', 'i-text', 'itext'):
                node['type'] = 'text'
            node['name'] = str(node.get('name') or node.get('text') or f"{node['type']} {index + 1}")[:255]
            result.append(node)
            visit(raw.get('objects') or raw.get('children') or [])
    visit(roots)
    if not result:
        for component in project.components.all():
            visit([{'id': str(component.id), 'type': component.component_type, **(component.properties or {})}])
    return result


def inspect_project(project):
    nodes = project_nodes(project)
    groups = {key: [] for key in ('performance', 'accessibility', 'usability', 'seo')}
    background = project.canvas_background or '#FFFFFF'
    def check(category, node, code, passed, message, fix=None):
        groups[category].append({'element_id': node['id'], 'element_name': node['name'], 'element_type': node['type'], 'code': code, 'passed': bool(passed), 'message': message, 'fix': fix})
    for node in nodes:
        kind = node['type']
        if kind == 'text':
            size = float(node.get('fontSize') or node.get('font_size') or 16)
            check('accessibility', node, 'text-size', size >= 12, 'Use at least 12px text for readable body content.', {'fontSize': 12})
            foreground = node.get('fill') or node.get('color') or '#000000'
            try:
                ratio = ColorUtils.get_contrast_ratio(foreground, node.get('backgroundColor') or background)
                required = 3 if size >= 24 else 4.5
                check('accessibility', node, 'contrast', ratio >= required, f'Text contrast is {ratio:.2f}:1; this text needs at least {required}:1.')
            except (ValueError, TypeError, AttributeError):
                check('accessibility', node, 'contrast', False, 'Use a supported solid text and background color to check contrast.')
            check('seo', node, 'text-content', bool(str(node.get('text', '')).strip()), 'Text elements should contain descriptive content.')
        if kind == 'image':
            alt = node.get('altText') or node.get('alt') or node.get('alt_text')
            check('accessibility', node, 'image-alt', bool(alt), 'Add descriptive alternative text to the image.')
            check('seo', node, 'image-alt', bool(alt), 'Provide image descriptions for accessible exported content.')
            check('performance', node, 'embedded-image', len(str(node.get('src', ''))) < 2_000_000, 'Reduce large embedded images or use an optimized asset URL.')
        width = float(node.get('width') or 0) * float(node.get('scaleX') or 1)
        height = float(node.get('height') or 0) * float(node.get('scaleY') or 1)
        left = float(node.get('left', node.get('x', 0)) or 0)
        top = float(node.get('top', node.get('y', 0)) or 0)
        check('usability', node, 'canvas-bounds', left >= 0 and top >= 0 and left + width <= project.canvas_width and top + height <= project.canvas_height, 'Keep visible elements within the canvas bounds.')
        if kind in ('button', 'input') or node.get('isInteractive'):
            check('accessibility', node, 'touch-target', width >= 44 and height >= 44, 'Use at least a 44×44px interactive target.')
    results = {}
    for category, checks in groups.items():
        failures = [item for item in checks if not item['passed']]
        results[category] = {'score': round(100 * (len(checks) - len(failures)) / len(checks), 1) if checks else None, 'checks_run': len(checks), 'issues': failures, 'method': 'static_canvas_checks'}
    scored = [item['score'] for item in results.values() if item['score'] is not None]
    return {'nodes': nodes, 'results': results, 'overall_score': round(sum(scored) / len(scored), 1) if scored else None, 'method': 'static_canvas_checks', 'notice': 'Static design checks do not measure browser performance, certify WCAG compliance, or predict conversions.'}
