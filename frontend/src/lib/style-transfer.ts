/** Local, editable style transfer. It changes presentation properties only. */
export const DESIGN_STYLES = [
  { id: 'editorial', label: 'Editorial', colors: ['#172033', '#F4EFE6', '#AF4B35', '#D7A66A', '#64748B'], font: 'Georgia' },
  { id: 'minimal', label: 'Minimal', colors: ['#18181B', '#FAFAFA', '#27272A', '#71717A', '#A1A1AA'], font: 'Arial' },
  { id: 'playful', label: 'Playful', colors: ['#312E81', '#FFF7ED', '#F97316', '#22C55E', '#A855F7'], font: 'Trebuchet MS' },
  { id: 'nature', label: 'Nature', colors: ['#173B32', '#F2F5EC', '#477A5B', '#C28B46', '#93A98B'], font: 'Verdana' },
  { id: 'bold', label: 'Bold', colors: ['#111827', '#FFFFFF', '#DC2626', '#FACC15', '#2563EB'], font: 'Arial Black' },
  { id: 'pastel', label: 'Pastel', colors: ['#463B58', '#FFF9FC', '#C9A7D8', '#F2B6A0', '#A8C7D8'], font: 'Arial' },
  { id: 'retro', label: 'Retro', colors: ['#3A2419', '#F4E6C8', '#D65A31', '#E4AE3A', '#4C7766'], font: 'Georgia' },
  { id: 'ocean', label: 'Ocean', colors: ['#123047', '#F0F8FA', '#168AAD', '#52B69A', '#76C893'], font: 'Tahoma' },
  { id: 'mono', label: 'Monochrome', colors: ['#111111', '#FFFFFF', '#333333', '#777777', '#BBBBBB'], font: 'Courier New' },
  { id: 'sunset', label: 'Sunset', colors: ['#42213D', '#FFF5E8', '#E85D75', '#F4A259', '#7B6DAB'], font: 'Trebuchet MS' },
] as const;

export type DesignStyleId = (typeof DESIGN_STYLES)[number]['id'];
export interface StyleChange { path: number[]; property: 'fill' | 'stroke' | 'backgroundColor' | 'fontFamily' | 'text_style'; before: unknown; after: unknown }
export interface StyleTransferResult {
  document: Record<string, unknown>;
  changes: StyleChange[];
  styleId: DesignStyleId;
  preservedText: number;
  skippedLocked: number;
  changedElements: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const clone = <T,>(value: T): T => structuredClone(value);
const sameValue = (left: unknown, right: unknown) => Object.is(left, right) || JSON.stringify(left) === JSON.stringify(right);
const locked = (node: Record<string, unknown>) => node.locked === true || node.is_locked === true || node.isLocked === true || node.selectable === false || node.evented === false;
const isText = (node: Record<string, unknown>) => ['text', 'i-text', 'itext', 'textbox'].includes(String(node.type ?? '').toLowerCase());
const getRoots = (doc: Record<string, unknown>): unknown[] => {
  for (const key of ['objects', 'elements', 'components']) if (Array.isArray(doc[key])) return doc[key] as unknown[];
  throw new Error('This design has no supported editable element list.');
};

function validateAcyclic(value: unknown) {
  const active = new Set<object>();
  const visited = new Set<object>();
  const walk = (node: unknown, depth: number) => {
    if (depth > 64) throw new Error('Design nesting exceeds the supported depth.');
    if (!node || typeof node !== 'object') return;
    if (active.has(node)) throw new Error('This design contains a cycle and cannot be transformed safely.');
    if (visited.has(node)) return;
    active.add(node);
    if (Array.isArray(node)) node.forEach(child => walk(child, depth + 1));
    else Object.values(node).forEach(child => walk(child, depth + 1));
    active.delete(node);
    visited.add(node);
  };
  walk(value, 0);
}

export function applyStyleTransfer(documentData: unknown, styleId: string): StyleTransferResult {
  if (!isRecord(documentData)) throw new Error('A design document is required.');
  validateAcyclic(documentData);
  const style = DESIGN_STYLES.find(candidate => candidate.id === styleId);
  if (!style) throw new Error('Choose one of the supported design styles.');
  const result = clone(documentData);
  const roots = getRoots(result);
  if (roots.length > 5000) throw new Error('This design has too many elements for local style transfer.');
  const changes: StyleChange[] = [];
  let preservedText = 0;
  let skippedLocked = 0;
  const visit = (items: unknown[], parentPath: number[] = []) => items.forEach((raw, index) => {
    if (!isRecord(raw)) throw new Error('Design elements must be objects.');
    const path = [...parentPath, index];
    const text = isText(raw);
    const image = String(raw.type ?? '').toLowerCase() === 'image';
    const structural = ['group', 'frame', 'component'].includes(String(raw.type ?? '').toLowerCase());
    if (text) preservedText += 1;
    if (locked(raw)) skippedLocked += 1;
    else {
      const color = style.colors[(path.reduce((sum, part) => sum + part, 0) + (text ? 1 : 0)) % style.colors.length];
      const background = raw.isBackground === true || raw.name === 'Background' || raw.role === 'background';
      const props: Array<[StyleChange['property'], unknown]> = image || structural ? [] : background
        ? [['fill', style.colors[0]]]
        : text
          ? [['fill', style.colors[1]], ['fontFamily', style.font]]
          : [['fill', color], ...(raw.stroke !== undefined ? [['stroke', style.colors[2]] as [StyleChange['property'], unknown]] : [])];
      for (const [property, after] of props) {
        const before = raw[property];
        if (before === after) continue;
        changes.push({ path, property, before: clone(before), after });
        raw[property] = after;
      }
      if (text && isRecord(raw.text_style) && raw.fontFamily !== undefined) {
        const before = clone(raw.text_style);
        const after = { ...before, font_family: style.font };
        if (!Object.is(before.font_family, after.font_family)) {
          changes.push({ path, property: 'text_style', before, after });
          raw.text_style = after;
        }
      }
    }
    const children = Array.isArray(raw.objects) ? raw.objects : Array.isArray(raw.children) ? raw.children : null;
    if (children) visit(children, path);
  });
  visit(roots);
  return { document: result, changes, styleId: style.id, preservedText, skippedLocked, changedElements: new Set(changes.map(change => change.path.join('.'))).size };
}

/** Reverts only the properties in a style receipt and rejects stale edits. */
export function revertStyleTransfer(documentData: unknown, receipt: StyleTransferResult): Record<string, unknown> {
  if (!isRecord(documentData) || !receipt || !Array.isArray(receipt.changes)) throw new Error('A document and style receipt are required.');
  validateAcyclic(documentData);
  const result = clone(documentData);
  const roots = getRoots(result);
  for (const change of [...receipt.changes].reverse()) {
    let target: Record<string, unknown> | undefined;
    let list = roots;
    for (let depth = 0; depth < change.path.length; depth += 1) {
      const index = change.path[depth];
      const node = list[index];
      if (!isRecord(node)) throw new Error('Style receipt no longer matches this document.');
      target = node;
      const children = Array.isArray(node.objects) ? node.objects : Array.isArray(node.children) ? node.children : [];
      if (depth < change.path.length - 1) list = children;
    }
    if (!target || !sameValue(target[change.property], change.after)) throw new Error(`Style receipt is stale for ${change.property}; current edits were preserved.`);
    if (change.before === undefined) delete target[change.property];
    else target[change.property] = clone(change.before);
  }
  return result;
}

export function semanticStyleDiff(receipt: StyleTransferResult): Array<{ path: string; property: string; before: unknown; after: unknown }> {
  return receipt.changes.map(change => ({ path: change.path.join('.'), property: change.property, before: change.before, after: change.after }));
}
