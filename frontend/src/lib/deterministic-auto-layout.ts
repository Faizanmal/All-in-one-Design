/** Deterministic editable-object layout rules. Coordinates are canvas design pixels. */
export const AUTO_LAYOUT_VERSION = 1 as const;
const MAX_COORDINATE = 1_000_000;

export interface LayoutBox { id: string; x: number; y: number; width: number; height: number; metadata?: Record<string, unknown> }
export interface LayoutRule {
  version: typeof AUTO_LAYOUT_VERSION;
  direction: 'row' | 'column';
  gap: number;
  padding: number;
  align: 'start' | 'center' | 'end' | 'stretch';
  justify: 'start' | 'center' | 'end' | 'space-between';
  breakpoints?: Array<{ id: string; minWidth: number; maxWidth?: number; direction?: 'row' | 'column'; gap?: number; padding?: number; align?: LayoutRule['align']; justify?: LayoutRule['justify'] }>;
}
export interface LayoutResult { breakpointId: string | null; boxes: LayoutBox[] }

export function layoutBoxes(children: LayoutBox[], container: { width: number; height: number }, rule: LayoutRule, viewportWidth: number): LayoutResult {
  validateLayoutInputs(children, container, rule, viewportWidth);
  const breakpoint = [...(rule.breakpoints ?? [])]
    .filter((point) => viewportWidth >= point.minWidth && (point.maxWidth === undefined || viewportWidth <= point.maxWidth))
    .sort((a, b) => a.minWidth - b.minWidth || a.id.localeCompare(b.id))
    .at(-1);
  const effective = { ...rule, ...breakpoint };
  const horizontal = effective.direction === 'row';
  const mainExtent = Math.max(0, (horizontal ? container.width : container.height) - 2 * effective.padding);
  const crossExtent = Math.max(0, (horizontal ? container.height : container.width) - 2 * effective.padding);
  const mainSizes = children.map((child) => horizontal ? child.width : child.height);
  const used = mainSizes.reduce((sum, size) => sum + size, 0) + effective.gap * Math.max(0, children.length - 1);
  let cursor = effective.padding;
  if (effective.justify === 'center') cursor += Math.max(0, (mainExtent - used) / 2);
  if (effective.justify === 'end') cursor += Math.max(0, mainExtent - used);
  const gap = effective.justify === 'space-between' && children.length > 1 ? Math.max(effective.gap, (mainExtent - mainSizes.reduce((sum, size) => sum + size, 0)) / (children.length - 1)) : effective.gap;
  const boxes = children.map((child, index) => {
    const mainSize = mainSizes[index];
    const crossSize = horizontal ? child.height : child.width;
    const crossOffset = effective.align === 'center' ? (crossExtent - crossSize) / 2
      : effective.align === 'end' ? crossExtent - crossSize : 0;
    const cross = effective.align === 'stretch' ? crossExtent : crossSize;
    const result: LayoutBox = horizontal
      ? { ...child, x: cursor, y: effective.padding + crossOffset, width: mainSize, height: cross }
      : { ...child, x: effective.padding + crossOffset, y: cursor, width: cross, height: mainSize };
    cursor += mainSize + gap;
    return result;
  });
  return { breakpointId: breakpoint?.id ?? null, boxes };
}

export function validateLayoutInputs(children: LayoutBox[], container: { width: number; height: number }, rule: LayoutRule, viewportWidth: number): void {
  if (!Array.isArray(children) || !children.length) throw new Error('Auto layout needs at least one child');
  if (!isFiniteBound(container.width) || !isFiniteBound(container.height) || !isFiniteBound(viewportWidth)) throw new Error('Invalid or unbounded layout dimensions');
  if (!rule || rule.version !== AUTO_LAYOUT_VERSION || !['row', 'column'].includes(rule.direction) || !['start', 'center', 'end', 'stretch'].includes(rule.align) || !['start', 'center', 'end', 'space-between'].includes(rule.justify) || !isFiniteBound(rule.gap) || rule.gap < 0 || !isFiniteBound(rule.padding) || rule.padding < 0) throw new Error('Invalid auto-layout rule');
  const ids = new Set<string>();
  for (const child of children) {
    if (!child.id || ids.has(child.id) || !isFiniteBound(child.x) || !isFiniteBound(child.y) || !isFiniteBound(child.width) || !isFiniteBound(child.height) || child.width < 0 || child.height < 0) throw new Error('Invalid or duplicate layout child');
    ids.add(child.id);
  }
  if (rule.breakpoints?.some((point) => !point.id || !isFiniteBound(point.minWidth) || (point.maxWidth !== undefined && (!isFiniteBound(point.maxWidth) || point.maxWidth < point.minWidth)) || (point.gap !== undefined && (!isFiniteBound(point.gap) || point.gap < 0)) || (point.padding !== undefined && (!isFiniteBound(point.padding) || point.padding < 0)))) throw new Error('Invalid auto-layout breakpoint');
}

function isFiniteBound(value: number): boolean { return Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE; }
