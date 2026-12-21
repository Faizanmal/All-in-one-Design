"""Constrained, non-executable design-to-code export for the supported subset."""
from __future__ import annotations

from dataclasses import dataclass
import html
import json
import math
import re
from typing import Any


MAX_LAYERS = 500
MAX_OUTPUT_BYTES = 2 * 1024 * 1024
TEXT_TYPES = {'text', 'i-text', 'itext', 'textbox'}
RECT_TYPES = {'rect', 'rectangle', 'background', 'bg'}
ELLIPSE_TYPES = {'circle', 'ellipse'}
SAFE_COLOR_NAMES = {'transparent', 'white', 'black', 'red', 'blue', 'green', 'gray', 'grey', 'currentcolor'}
COLOR_RE = re.compile(r'^#[0-9a-fA-F]{3,8}$')
RGB_RE = re.compile(r'^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$', re.I)
FONT_RE = re.compile(r'^[A-Za-z0-9 _,-]{1,80}$')
IDENTIFIER_RE = re.compile(r'^[A-Za-z][A-Za-z0-9]{0,63}$')
UNSAFE_TEXT_RE = re.compile(r'<\s*/?\s*[a-z!]|javascript\s*:|\{\{|\}\}|<\s*script|\bon\w+\s*=', re.I)


@dataclass
class NormalizedLayer:
    index: int
    kind: str
    text: str
    style: dict[str, str]


class SupportedCodeExportService:
    """Emit editable HTML/CSS or React files without evaluating design content."""

    supported_formats = {'html_css', 'react', 'react_typescript'}

    def export(self, document: Any, export_format: str, options: dict[str, Any] | None = None) -> dict[str, Any]:
        if export_format not in self.supported_formats:
            return {
                'files': {}, 'supported_layers': 0,
                'review_items': [{
                    'code': 'unsupported_format', 'layer': 'project', 'severity': 'review',
                    'message': 'This exporter currently supports HTML/CSS, React, and React TypeScript only. No code was generated.',
                }],
            }
        if not isinstance(document, dict):
            raise ValueError('Design document must be a JSON object.')
        options = options or {}
        if not isinstance(options, dict):
            raise ValueError('Export options must be a JSON object.')
        component_name = options.get('component_name', 'Design')
        if not isinstance(component_name, str) or not IDENTIFIER_RE.fullmatch(component_name):
            raise ValueError('Component name must be a 1–64 character identifier beginning with a letter.')

        roots, collection = self._get_roots(document)
        if len(roots) > MAX_LAYERS:
            raise ValueError(f'Design exceeds the {MAX_LAYERS}-layer export limit.')
        review: list[dict[str, str]] = []
        if document.get('objects') and document.get('elements'):
            review.append(self._review('secondary_layer_collection', 'document', 'The secondary objects collection was preserved in the source but is not included in this export.'))
        for field in ('vector_paths', 'whiteboard_elements', 'components', 'frames'):
            if field == collection:
                continue
            if document.get(field):
                review.append(self._review('unsupported_collection', field, f'The {field} collection was retained in the editable source and needs a separate handoff review.'))

        layout = document.get('layout', {})
        if not isinstance(layout, dict):
            raise ValueError('Design layout must be a JSON object.')
        canvas_width = self._dimension(options.get('canvas_width', document.get('width', layout.get('width', 1920))), 'canvas width')
        canvas_height = self._dimension(options.get('canvas_height', document.get('height', layout.get('height', 1080))), 'canvas height')
        background, background_valid = self._safe_color(options.get('canvas_background', document.get('background', '#ffffff')))
        if not background_valid:
            review.append(self._review('unsafe_background', 'canvas', 'The canvas background value was not a supported color; a white background was used.'))
            background = '#ffffff'

        layers: list[NormalizedLayer] = []
        for index, node in enumerate(roots):
            if not isinstance(node, dict):
                raise ValueError(f'Layer {index + 1} is malformed; correct the source design before exporting.')
            normalized = self._normalize_layer(node, index, review)
            if normalized:
                layers.append(normalized)

        files: dict[str, str] = {}
        review_file = self._review_markdown(review, len(layers), len(roots))
        if export_format == 'html_css':
            title = options.get('title', 'Design export')
            title = title if isinstance(title, str) else 'Design export'
            files['index.html'] = self._html_document(layers, html.escape(title, quote=True))
            files['styles.css'] = self._css(layers, canvas_width, canvas_height, background)
        else:
            files[f'{component_name}.tsx' if export_format == 'react_typescript' else f'{component_name}.jsx'] = self._react_component(layers, component_name)
            files[f'{component_name}.css'] = self._css(layers, canvas_width, canvas_height, background)
        files['REVIEW.md'] = review_file
        if sum(len(content.encode('utf-8')) for content in files.values()) > MAX_OUTPUT_BYTES:
            raise ValueError('Generated code exceeds the 2 MiB safe export limit.')
        return {'files': files, 'supported_layers': len(layers), 'review_items': review}

    @staticmethod
    def _get_roots(document: dict[str, Any]) -> tuple[list[Any], str]:
        empty_collection: tuple[list[Any], str] | None = None
        for key in ('elements', 'objects'):
            value = document.get(key)
            if isinstance(value, list):
                if value:
                    return value, key
                if empty_collection is None:
                    empty_collection = (value, key)
            elif value is not None:
                raise ValueError(f'Design {key} must be a list of editable layers.')
        if isinstance(document.get('components'), list):
            if document['components']:
                return document['components'], 'components'
            if empty_collection is None:
                empty_collection = (document['components'], 'components')
        if empty_collection is not None:
            return empty_collection
        raise ValueError('Design document has no supported elements or objects list.')

    @staticmethod
    def _review(code: str, layer: str, message: str) -> dict[str, str]:
        return {'code': code, 'layer': layer, 'severity': 'review', 'message': message}

    def _normalize_layer(self, node: dict[str, Any], index: int, review: list[dict[str, str]]) -> NormalizedLayer | None:
        layer_label = f'Layer {index + 1}'
        kind = str(node.get('type', node.get('component_type', 'unknown'))).lower()
        if kind not in TEXT_TYPES | RECT_TYPES | ELLIPSE_TYPES:
            review.append(self._review('unsupported_layer', layer_label, f'Layer type "{kind[:32]}" is preserved in the source but omitted from generated code.'))
            return None
        if node.get('objects') or node.get('children'):
            review.append(self._review('nested_layer', layer_label, 'Nested groups are not flattened or rasterized; review their child layout separately.'))
            return None

        source_style = node.get('style') if isinstance(node.get('style'), dict) else {}
        position = node.get('position') if isinstance(node.get('position'), dict) else {}
        size = node.get('size') if isinstance(node.get('size'), dict) else {}
        width = self._finite_number(size.get('width', node.get('width', 0)), 'width')
        height = self._finite_number(size.get('height', node.get('height', 0)), 'height')
        left = self._finite_number(position.get('x', node.get('left', 0)), 'left')
        top = self._finite_number(position.get('y', node.get('top', 0)), 'top')
        scale_x = self._finite_number(node.get('scaleX', 1), 'scaleX')
        scale_y = self._finite_number(node.get('scaleY', 1), 'scaleY')
        if any(abs(value) > 100000 for value in (left, top, width, height, scale_x, scale_y)) or width <= 0 or height <= 0:
            review.append(self._review('invalid_geometry', layer_label, 'Layer geometry is outside the supported positive, finite range and was omitted.'))
            return None
        origin_x = node.get('originX', 'left')
        origin_y = node.get('originY', 'top')
        if origin_x not in ('left', 'center') or origin_y not in ('top', 'center'):
            review.append(self._review('unsupported_origin', layer_label, 'This layer origin is unsupported; geometry needs visual review and the layer was omitted.'))
            return None
        width *= scale_x
        height *= scale_y
        if origin_x == 'center':
            left -= width / 2
        if origin_y == 'center':
            top -= height / 2

        style = {
            'left': f'{self._fmt(left)}px', 'top': f'{self._fmt(top)}px',
            'width': f'{self._fmt(width)}px', 'height': f'{self._fmt(height)}px',
        }
        rotation = node.get('rotation', node.get('angle', 0))
        rotation = self._finite_number(rotation, 'rotation')
        if abs(rotation) > 36000:
            review.append(self._review('invalid_rotation', layer_label, 'Layer rotation exceeded the supported range and was omitted.'))
            return None
        if rotation:
            style['transform'] = f'rotate({self._fmt(rotation)}deg)'

        opacity = self._finite_number(node.get('opacity', 1), 'opacity')
        if not 0 <= opacity <= 1:
            review.append(self._review('invalid_opacity', layer_label, 'Layer opacity was outside 0–1 and was omitted.'))
            return None
        if opacity != 1:
            style['opacity'] = self._fmt(opacity)

        color_value = node.get('fill', source_style.get('fill', source_style.get('color', '#000000' if kind in TEXT_TYPES else 'transparent')))
        color, valid_color = self._safe_color(color_value)
        if valid_color:
            style['color' if kind in TEXT_TYPES else 'background-color'] = color
        elif color_value is not None:
            review.append(self._review('unsafe_color', layer_label, 'A color value was not in the supported CSS color grammar and was omitted.'))

        stroke = node.get('stroke', source_style.get('stroke'))
        if stroke is not None:
            stroke_color, valid_stroke = self._safe_color(stroke)
            stroke_width = self._finite_number(node.get('strokeWidth', source_style.get('strokeWidth', 1)), 'stroke width')
            if valid_stroke and 0 <= stroke_width <= 100:
                style['border'] = f'{self._fmt(stroke_width)}px solid {stroke_color}'
            else:
                review.append(self._review('unsafe_stroke', layer_label, 'Stroke data was unsupported and was omitted.'))

        radius = self._finite_number(node.get('borderRadius', source_style.get('borderRadius', 0)), 'border radius')
        if kind in ELLIPSE_TYPES:
            style['border-radius'] = '50%'
        elif 0 <= radius <= 100000:
            style['border-radius'] = f'{self._fmt(radius)}px'
        elif radius:
            review.append(self._review('invalid_radius', layer_label, 'Border radius was outside the supported range and was omitted.'))

        text = ''
        if kind in TEXT_TYPES:
            value = node.get('text', '')
            if not isinstance(value, str):
                review.append(self._review('invalid_text', layer_label, 'Text layer content was not a string and the layer was omitted.'))
                return None
            text = value
            if UNSAFE_TEXT_RE.search(text) or any(ord(char) < 32 and char not in '\n\r\t' for char in text):
                review.append(self._review('unsafe_content', layer_label, 'Markup, template syntax, URL schemes, or control characters were escaped as literal text; review the visible result.'))
            style['white-space'] = 'pre-wrap'
            style['overflow-wrap'] = 'anywhere'
            font_size = self._finite_number(node.get('fontSize', source_style.get('fontSize', 16)), 'font size')
            if not 1 <= font_size <= 512:
                review.append(self._review('invalid_font_size', layer_label, 'Font size was outside the supported range; the default size was used.'))
                font_size = 16
            style['font-size'] = f'{self._fmt(font_size)}px'
            font_family = node.get('fontFamily', source_style.get('fontFamily', 'Arial'))
            if isinstance(font_family, str) and FONT_RE.fullmatch(font_family):
                style['font-family'] = f'"{font_family}"'
            else:
                review.append(self._review('unsafe_font_family', layer_label, 'Font family contains unsupported CSS syntax; Arial was used.'))
                style['font-family'] = 'Arial'
            weight = self._finite_number(node.get('fontWeight', source_style.get('fontWeight', 400)), 'font weight')
            if 100 <= weight <= 900 and weight % 100 == 0:
                style['font-weight'] = str(int(weight))
            align = node.get('textAlign', source_style.get('textAlign', 'left'))
            if align in ('left', 'center', 'right', 'justify'):
                style['text-align'] = align
            else:
                review.append(self._review('unsupported_text_alignment', layer_label, 'Text alignment was unsupported; left alignment was used.'))
                style['text-align'] = 'left'
        return NormalizedLayer(index=index, kind=kind, text=text, style=style)

    @staticmethod
    def _finite_number(value: Any, label: str) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError(f'Layer {label} must be a finite number.')
        return float(value)

    @staticmethod
    def _dimension(value: Any, label: str) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0 or value > 100000:
            raise ValueError(f'{label.capitalize()} must be a finite positive number no greater than 100000.')
        return float(value)

    @staticmethod
    def _fmt(value: float) -> str:
        return str(int(value)) if value.is_integer() else f'{value:.4f}'.rstrip('0').rstrip('.')

    @staticmethod
    def _safe_color(value: Any) -> tuple[str, bool]:
        if not isinstance(value, str):
            return '', False
        value = value.strip()
        if COLOR_RE.fullmatch(value) or RGB_RE.fullmatch(value) or value.lower() in SAFE_COLOR_NAMES:
            return value, True
        return '', False

    @staticmethod
    def _html_document(layers: list[NormalizedLayer], title: str) -> str:
        body = []
        for layer in layers:
            content = html.escape(layer.text, quote=False) if layer.kind in TEXT_TYPES else ''
            aria = '' if layer.kind in TEXT_TYPES else ' aria-hidden="true"'
            body.append(f'  <div class="layer layer-{layer.index:03d}"{aria}>{content}</div>')
        return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + title + '</title>\n<link rel="stylesheet" href="styles.css">\n</head>\n<body>\n<main class="design-canvas" aria-label="Design preview">\n' + '\n'.join(body) + '\n</main>\n</body>\n</html>\n'

    @staticmethod
    def _jsx_text(value: str) -> str:
        return html.escape(value, quote=False).replace('{', '&#123;').replace('}', '&#125;')

    def _react_component(self, layers: list[NormalizedLayer], component_name: str) -> str:
        children = []
        for layer in layers:
            text = self._jsx_text(layer.text) if layer.kind in TEXT_TYPES else ''
            aria = '' if layer.kind in TEXT_TYPES else ' aria-hidden="true"'
            children.append(f'      <div className="layer layer-{layer.index:03d}"{aria}>{text}</div>')
        return "import React from 'react';\nimport './" + component_name + ".css';\n\nexport default function " + component_name + "() {\n  return (\n    <main className=\"design-canvas\" aria-label=\"Design preview\">\n" + '\n'.join(children) + "\n    </main>\n  );\n}\n"

    @staticmethod
    def _css(layers: list[NormalizedLayer], width: float, height: float, background: str) -> str:
        lines = [
            '*, *::before, *::after { box-sizing: border-box; }',
            'html, body { margin: 0; padding: 0; }',
            '.design-canvas {', '  position: relative;', '  overflow: hidden;',
            f'  width: {SupportedCodeExportService._fmt(width)}px;',
            f'  height: {SupportedCodeExportService._fmt(height)}px;',
            f'  background: {background};', '}',
        ]
        for layer in layers:
            lines.extend([f'.layer-{layer.index:03d} {{', '  position: absolute;'])
            lines.extend(f'  {key}: {value};' for key, value in layer.style.items())
            lines.append('}')
        return '\n'.join(lines) + '\n'

    @staticmethod
    def _review_markdown(items: list[dict[str, str]], supported: int, total: int) -> str:
        lines = ['# Design-to-code review', '', f'Supported editable layers: {supported}/{total}.', '', '## Review items']
        if not items:
            lines.append('- No unsupported or unsafe layers were found in the supported subset.')
        else:
            for item in items:
                lines.append(f"- **{item['layer']}** (`{item['code']}`): {item['message']}")
        lines.extend(['', 'The source design remains authoritative. This export does not rasterize unsupported layers.'])
        return '\n'.join(lines) + '\n'
