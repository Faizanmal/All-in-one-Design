export const DESIGN_CRITIQUE_RULESET = {
  id: 'canvas-quality',
  version: 1,
  minTextSize: 12,
  minContrast: 4.5,
} as const;

export type CritiqueProperty = 'fontSize' | 'fill' | 'left' | 'top';
export interface CritiqueOperation {
  property: CritiqueProperty;
  expected: number | string;
  value: number | string;
}
export interface CritiqueFinding {
  id: string;
  ruleId: string;
  ruleset: string;
  version: number;
  elementId: string;
  elementName: string;
  category: 'readability' | 'contrast' | 'canvas bounds' | 'content';
  severity: 'warning' | 'suggestion';
  title: string;
  message: string;
  evidence: { property: string; observed: number | string; expected: string; source: string };
  fix: CritiqueOperation[] | null;
  fixLimit?: string;
}
export interface CritiqueResult {
  ruleset: string;
  version: number;
  elementsChecked: number;
  findings: CritiqueFinding[];
  notice: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isLocked = (node: Record<string, unknown>) => node.locked === true || node.is_locked === true || node.isLocked === true || node.selectable === false || node.evented === false;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function hexRgb(color: unknown): [number, number, number] | null {
  if (typeof color !== 'string' || !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color)) return null;
  let hex = color.slice(1);
  if (hex.length === 3) hex = hex.split('').map(char => char + char).join('');
  return [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16)) as [number, number, number];
}

function luminance(rgb: [number, number, number]) {
  const channels = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function contrastRatio(foreground: unknown, background: unknown): number | null {
  const fg = hexRgb(foreground); const bg = hexRgb(background);
  if (!fg || !bg) return null;
  const values = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

function fallbackIds(data: unknown[], prefix = '') {
  const nodes: Array<{ node: Record<string, unknown>; id: string; nested: boolean }> = [];
  const seenObjects = new WeakSet<object>();
  const ids = new Set<string>();
  let visited = 0;
  const visit = (items: unknown[], parent: string, depth: number, nested: boolean) => {
    if (depth > 32) throw new Error('Design critique stopped: element nesting exceeds 32 levels.');
    items.forEach((raw, index) => {
      visited += 1;
      if (visited > 5000) throw new Error('Design critique stopped: documents are limited to 5000 elements per run.');
      if (!isRecord(raw)) throw new Error(`Design critique found a malformed element at ${parent || 'root'}[${index}].`);
      if (seenObjects.has(raw)) throw new Error('Design critique stopped: cyclic document data is not supported.');
      seenObjects.add(raw);
      const explicit = typeof raw.id === 'string' && raw.id ? raw.id : null;
      const id = explicit || `${parent ? `${parent}.` : prefix}${index}`;
      if (ids.has(id)) throw new Error(`Design critique stopped: duplicate element id "${id}".`);
      ids.add(id);
      for (const property of ['left', 'top', 'x', 'y', 'width', 'height', 'scaleX', 'scaleY', 'fontSize', 'font_size_px']) {
        if (raw[property] !== undefined && !finite(raw[property])) throw new Error(`Design critique found an invalid ${property} value on element "${id}".`);
      }
      const properties = isRecord(raw.properties) ? raw.properties : {};
      const node = { ...properties, ...raw };
      node.id = id;
      nodes.push({ node, id, nested });
      const children = Array.isArray(raw.objects) ? raw.objects : Array.isArray(raw.children) ? raw.children : [];
      if (children.length) visit(children, id, depth + 1, true);
    });
  };
  visit(data, '', 0, false);
  return nodes;
}

function makeFinding(elementId: string, elementName: string, ruleId: string, category: CritiqueFinding['category'], severity: CritiqueFinding['severity'], title: string, message: string, property: string, observed: number | string, expected: string, source: string, fix: CritiqueOperation[] | null, fixLimit?: string): CritiqueFinding {
  const { id: ruleset, version } = DESIGN_CRITIQUE_RULESET;
  return { id: `${ruleset}@${version}/${ruleId}/${encodeURIComponent(elementId)}`, ruleId, ruleset, version, elementId, elementName, category, severity, title, message, evidence: { property, observed, expected, source }, fix, ...(fixLimit ? { fixLimit } : {}) };
}

/** Stable, local-only critique. It reads a serialized canvas snapshot and never calls a model. */
export function critiqueDesign(documentData: unknown, canvasWidth: number, canvasHeight: number): CritiqueResult {
  if (!isRecord(documentData)) throw new Error('Design critique requires a document object.');
  if (!finite(canvasWidth) || !finite(canvasHeight) || canvasWidth <= 0 || canvasHeight <= 0 || canvasWidth > 100000 || canvasHeight > 100000) throw new Error('Canvas dimensions must be finite positive values below 100000 px.');
  const root = Array.isArray(documentData) ? documentData :
    (Array.isArray(documentData.objects) ? documentData.objects :
      Array.isArray(documentData.elements) ? documentData.elements :
        Array.isArray(documentData.components) ? documentData.components : []);
  const nodes = fallbackIds(root);
  const defaultBackground = documentData.backgroundColor ?? documentData.canvas_background ?? '#FFFFFF';
  const findings: CritiqueFinding[] = [];
  for (const { node, id, nested } of nodes) {
    const type = String(node.type ?? node.component_type ?? '').toLowerCase();
    const text = type === 'text' || type === 'i-text' || type === 'textbox' || type === 'itext';
    const name = String(node.name ?? node.text ?? `${text ? 'Text' : type || 'Element'} ${id}`).slice(0, 160);
    const locked = isLocked(node);
    if (text && finite(node.fontSize ?? node.font_size_px ?? node.font_size)) {
      const size = (node.fontSize ?? node.font_size_px ?? node.font_size) as number;
      if (size < DESIGN_CRITIQUE_RULESET.minTextSize) findings.push(makeFinding(id, name, 'minimum-text-size', 'readability', 'warning', 'Text may be too small', `Text is ${size}px; the local readability rule recommends at least ${DESIGN_CRITIQUE_RULESET.minTextSize}px.`, 'fontSize', size, `≥ ${DESIGN_CRITIQUE_RULESET.minTextSize}px`, 'Serialized text fontSize', locked ? null : [{ property: 'fontSize', expected: size, value: DESIGN_CRITIQUE_RULESET.minTextSize }], locked ? 'This element is locked; unlock it before applying changes.' : undefined));
      const fill = node.fill ?? node.color;
      const background = node.backgroundColor ?? defaultBackground;
      const ratio = contrastRatio(fill, background);
      if (ratio !== null && ratio < DESIGN_CRITIQUE_RULESET.minContrast) {
        const blackRatio = contrastRatio('#000000', background) ?? 1;
        const whiteRatio = contrastRatio('#FFFFFF', background) ?? 1;
        const safer = blackRatio >= whiteRatio ? '#000000' : '#FFFFFF';
        findings.push(makeFinding(id, name, 'text-contrast-aa', 'contrast', 'warning', 'Text contrast is low', `Measured ${ratio.toFixed(2)}:1 against ${String(background)}; this rule uses a 4.5:1 AA target for all text.`, 'fill', String(fill ?? ''), 'contrast ratio ≥ 4.5:1', 'Solid sRGB hex colors; 4.5:1 rule threshold', locked ? null : [{ property: 'fill', expected: String(fill ?? ''), value: safer }], locked ? 'This element is locked; unlock it before applying changes.' : 'Only solid hex colors are eligible for the automatic contrast suggestion.'));
      } else if (ratio === null && fill !== undefined) {
        findings.push(makeFinding(id, name, 'contrast-unsupported-color', 'contrast', 'suggestion', 'Contrast could not be measured', 'This rule supports solid 3- or 6-digit hex colors. Review gradients, opacity, images, and effects manually.', 'fill', String(fill), 'Solid hex foreground/background colors', 'Contrast parser supports solid hex only', null, 'Manual review required for gradients, alpha, and effects.'));
      }
    }
    if (!nested) {
      const left = finite(node.left) ? node.left : finite(node.x) ? node.x : 0;
      const top = finite(node.top) ? node.top : finite(node.y) ? node.y : 0;
      const width = finite(node.width) ? node.width * (finite(node.scaleX) ? node.scaleX : 1) : 0;
      const height = finite(node.height) ? node.height * (finite(node.scaleY) ? node.scaleY : 1) : 0;
      const nextLeft = width > 0 && width <= canvasWidth ? Math.max(0, Math.min(canvasWidth - width, left)) : left;
      const nextTop = height > 0 && height <= canvasHeight ? Math.max(0, Math.min(canvasHeight - height, top)) : top;
      if (left < 0 || top < 0 || left + width > canvasWidth || top + height > canvasHeight) {
        const fix = !locked && width <= canvasWidth && height <= canvasHeight
          ? [ ...(left !== nextLeft ? [{ property: 'left' as const, expected: left, value: nextLeft }] : []), ...(top !== nextTop ? [{ property: 'top' as const, expected: top, value: nextTop }] : []) ]
          : null;
        findings.push(makeFinding(id, name, 'canvas-bounds', 'canvas bounds', 'warning', 'Element extends beyond the canvas', `Bounds ${left}, ${top}, ${width}×${height} exceed the ${canvasWidth}×${canvasHeight} canvas.`, 'left/top/size', `${left},${top},${width},${height}`, `Within ${canvasWidth}×${canvasHeight}`, 'Serialized root element bounds; scale included', fix, locked ? 'This element is locked; unlock it before applying changes.' : width > canvasWidth || height > canvasHeight ? 'This element is larger than the canvas; resizing needs manual review.' : undefined));
      }
    }
    if (text && !String(node.text ?? '').trim()) findings.push(makeFinding(id, name, 'empty-text', 'content', 'suggestion', 'Text content is empty', 'Add and verify the copy manually. Critique never invents or replaces creator text.', 'text', '', 'Non-empty, creator-approved copy', 'Serialized editable text', null, 'Content changes require creator input.'));
    if (type === 'image' && !String(node.alt ?? node.altText ?? node.alt_text ?? '').trim()) findings.push(makeFinding(id, name, 'image-alt', 'content', 'suggestion', 'Image needs alternative text', 'Add a concise description of the image’s purpose. No description is inferred automatically.', 'alt', '', 'Creator-provided alternative text', 'Serialized image metadata', null, 'Manual description required.'));
  }
  const stableCompare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
  findings.sort((a, b) => stableCompare(a.elementId, b.elementId) || stableCompare(a.ruleId, b.ruleId));
  return { ruleset: DESIGN_CRITIQUE_RULESET.id, version: DESIGN_CRITIQUE_RULESET.version, elementsChecked: nodes.length, findings, notice: 'Deterministic local rules only. Contrast is approximate for solid colors; this is not a WCAG certification or visual/browser rendering audit.' };
}

/** Pure safe-fix operation used for evidence tests and previewing the exact scoped mutation. */
export function applyCritiqueFixToDocument(documentData: unknown, elementId: string, operations: CritiqueOperation[]): { document: Record<string, unknown>; inverse: CritiqueOperation[] } {
  if (!isRecord(documentData) || !Array.isArray(operations) || operations.length === 0) throw new Error('A document and at least one supported critique operation are required.');
  const allowed = new Set<CritiqueProperty>(['fontSize', 'fill', 'left', 'top']);
  const cloned = structuredClone(documentData);
  const roots = Array.isArray(cloned.objects) ? cloned.objects : Array.isArray(cloned.elements) ? cloned.elements : Array.isArray(cloned.components) ? cloned.components : [];
  fallbackIds(roots);
  const targetRef: { current: Record<string, unknown> | null } = { current: null };
  const seek = (items: unknown[], parent = '') => {
    for (let index = 0; index < items.length; index += 1) {
      const raw = items[index];
      if (!isRecord(raw)) continue;
      const id = typeof raw.id === 'string' && raw.id ? raw.id : `${parent}${index}`;
      if (id === elementId) { targetRef.current = raw; return true; }
      const children = Array.isArray(raw.objects) ? raw.objects : Array.isArray(raw.children) ? raw.children : [];
      if (seek(children, `${id}.`)) return true;
    }
    return false;
  };
  seek(roots);
  const target = targetRef.current;
  if (!target) throw new Error('This finding is stale because its element is no longer in the document.');
  const targetProperties = isRecord(target.properties) ? target.properties : {};
  if (isLocked({ ...targetProperties, ...target })) throw new Error('This element is locked. Unlock it before applying a critique fix.');
  const properties = isRecord(target.properties) ? target.properties : target;
  for (const operation of operations) {
    if (!allowed.has(operation.property)) throw new Error(`Unsupported critique property: ${operation.property}.`);
    if (properties[operation.property] !== operation.expected) throw new Error(`This finding is stale: ${operation.property} changed since analysis.`);
    if (typeof operation.value === 'number' && !finite(operation.value)) throw new Error('Critique fix values must be finite.');
    if (operation.property === 'fill' && !hexRgb(operation.value)) throw new Error('Critique contrast fixes require a solid hex color.');
  }
  for (const operation of operations) properties[operation.property] = operation.value;
  return { document: cloned, inverse: operations.slice().reverse().map(({ property, expected, value }) => ({ property, expected: value, value: expected })) };
}
