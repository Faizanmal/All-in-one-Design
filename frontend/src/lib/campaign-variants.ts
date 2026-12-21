import { auditBrandDocument, compileBrandPolicy, type BrandViolation } from './brand-policy';

export interface CampaignVariantScorecard {
  noOverlap: { measured: number; overlaps: Array<[string, string]>; capped: boolean };
  brand: { status: 'pass' | 'fail' | 'not-configured'; violations: BrandViolation[]; message: string };
  copy: { complete: number; total: number; missing: string[] };
  editableLayers: { sourceCount: number; variantCount: number; retained: number; status: 'pass' | 'partial' | 'empty' };
}

type Node = { value: Record<string, unknown>; id: string; path: string; text: string | null };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function nodes(document: unknown): Node[] {
  if (!record(document)) throw new Error('Variant scorecard needs an editable document object.');
  const roots = Array.isArray(document.elements) ? document.elements : Array.isArray(document.objects) ? document.objects : Array.isArray(document.components) ? document.components : null;
  if (!roots) throw new Error('Variant scorecard found no supported editable object list.');
  const result: Node[] = [];
  const visit = (items: unknown[], parent: string, depth: number) => {
    if (depth > 32 || result.length > 5000) throw new Error('Variant scorecard reached the safe nesting or layer limit.');
    items.forEach((item, index) => {
      if (!record(item)) throw new Error(`Variant scorecard found malformed layer ${parent || 'root'}${index}.`);
      const path = parent ? `${parent}.${index}` : String(index);
      const id = typeof item.id === 'string' && item.id ? item.id : path;
      result.push({ value: item, id, path, text: typeof item.text === 'string' ? item.text : null });
      const children = Array.isArray(item.objects) ? item.objects : Array.isArray(item.children) ? item.children : [];
      if (children.length) visit(children, path, depth + 1);
    });
  };
  visit(roots, '', 0);
  return result;
}

function overlaps(variant: Node[]): { measured: number; overlaps: Array<[string, string]>; capped: boolean } {
  const boxes = variant.filter(({ value }) => {
    const type = String(value.type ?? value.component_type ?? '').toLowerCase();
    return !['background', 'bg'].includes(type) && value.isBackground !== true && value.name !== 'Background';
  }).map(({ value, id }) => {
    const position = record(value.position) ? value.position : {};
    const size = record(value.size) ? value.size : {};
    const n = (v: unknown, fallback: number) => typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    const x = n(position.x, n(value.left, 0));
    const y = n(position.y, n(value.top, 0));
    const width = n(size.width, n(value.width, 0)) * n(value.scaleX, 1);
    const height = n(size.height, n(value.height, 0)) * n(value.scaleY, 1);
    return { id, x, y, right: x + width, bottom: y + height, area: width > 0 && height > 0 };
  }).filter(box => box.area);
  const pairs: Array<[string, string]> = [];
  let measured = 0;
  for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) {
    measured += 1;
    if (measured > 25000) return { measured: pairs.length, overlaps: pairs, capped: true };
    const a = boxes[i]; const b = boxes[j];
    if (Math.min(a.right, b.right) > Math.max(a.x, b.x) && Math.min(a.bottom, b.bottom) > Math.max(a.y, b.y)) pairs.push([a.id, b.id]);
  }
  return { measured, overlaps: pairs, capped: false };
}

export function scoreCampaignVariant(sourceDocument: unknown, variantDocument: unknown): CampaignVariantScorecard {
  const sourceNodes = nodes(sourceDocument);
  const variantNodes = nodes(variantDocument);
  const sourceText = sourceNodes.filter(node => node.text !== null);
  const variantByIdentity = new Map(variantNodes.filter(node => node.text !== null).map(node => [String(node.value.id ?? node.path), node]));
  const missing = sourceText.filter(node => {
    const identity = String(node.value.id ?? node.path);
    const candidate = variantByIdentity.get(identity);
    return !candidate || !candidate.text?.trim();
  }).map(node => node.id);
  const complete = sourceText.length - missing.length;

  let brand: CampaignVariantScorecard['brand'];
  try {
    const policy = compileBrandPolicy(variantDocument);
    if (!policy) brand = { status: 'not-configured', violations: [], message: 'No brand policy is attached to this document.' };
    else {
      const violations = auditBrandDocument(variantDocument, policy);
      brand = { status: violations.length ? 'fail' : 'pass', violations, message: violations.length ? `${violations.length} brand rule violation(s).` : 'All compiled brand rules pass.' };
    }
  } catch (error) {
    brand = { status: 'fail', violations: [], message: error instanceof Error ? `Policy could not be checked: ${error.message}` : 'Policy could not be checked.' };
  }

  const editableExtras = (document: unknown) => {
    const value = document as Record<string, unknown>;
    return ['vector_paths', 'whiteboard_elements', 'components'].reduce((total, key) => total + (Array.isArray(value[key]) ? (value[key] as unknown[]).length : 0), 0);
  };
  const sourceEditable = sourceNodes.length + editableExtras(sourceDocument);
  const variantEditable = variantNodes.length + editableExtras(variantDocument);
  const retained = sourceEditable ? Math.min(1, variantEditable / sourceEditable) : variantEditable ? 1 : 0;
  return {
    noOverlap: overlaps(variantNodes),
    brand,
    copy: { complete, total: sourceText.length, missing },
    editableLayers: { sourceCount: sourceEditable, variantCount: variantEditable, retained, status: !variantEditable && sourceEditable ? 'empty' : retained >= 1 ? 'pass' : 'partial' },
  };
}
