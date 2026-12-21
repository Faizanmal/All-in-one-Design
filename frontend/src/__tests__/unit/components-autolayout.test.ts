import { describe, expect, it } from 'vitest';
import { createComponentInstance, propagateDefinition, validateComponentGraph, type ComponentGraph } from '@/lib/component-graph';
import { layoutBoxes, type LayoutBox, type LayoutRule } from '@/lib/deterministic-auto-layout';
import componentFixture from '@/__fixtures__/components-autolayout-v1.json';

const initialGraph = (): ComponentGraph => ({
  schemaVersion: 1,
  definitions: [
    { id: 'button', version: 1, properties: { label: 'Go', color: 'blue', radius: 4 }, metadata: { source: 'legacy' } },
    { id: 'other-definition', version: 1, properties: {} },
  ],
  instances: [
    { ...createComponentInstance({ id: 'button', version: 1, properties: { label: 'Go', color: 'blue', radius: 4 } }, 'a'), overrides: { color: 'red' }, properties: { label: 'Go', color: 'red', radius: 4 } },
    { ...createComponentInstance({ id: 'button', version: 1, properties: { label: 'Go', color: 'blue', radius: 4 } }, 'b'), properties: { label: 'Go', color: 'blue', radius: 4 }, metadata: { plugin: { retained: true } } },
    { id: 'other', definitionId: 'other-definition', properties: {}, overrides: {} },
  ],
  metadata: { unknownField: { retained: true } },
});

const boxes: LayoutBox[] = [
  { id: 'first', x: 9, y: 8, width: 40, height: 20, metadata: { label: 'A' } },
  { id: 'second', x: 2, y: 1, width: 30, height: 30 },
  { id: 'third', x: 4, y: 5, width: 20, height: 16 },
];
const rule: LayoutRule = {
  version: 1, direction: 'row', gap: 8, padding: 10, align: 'center', justify: 'start',
  breakpoints: [{ id: 'phone', minWidth: 0, maxWidth: 599, direction: 'column', gap: 6 }, { id: 'desktop', minWidth: 600, direction: 'row', gap: 12 }],
};

describe('component graph propagation', () => {
  it('roundtrips the versioned fixture while preserving unknown metadata', () => {
    const serialized = JSON.stringify(componentFixture);
    const restored = JSON.parse(serialized) as ComponentGraph;
    validateComponentGraph(restored);
    expect(restored).toEqual(componentFixture);
    expect(propagateDefinition(restored, 'primary-button', { label: 'Proceed' }).instances[0].properties.fill).toBe('#7C3AED');
  });

  it('updates inherited properties, keeps instance overrides and unrelated instances immutable', () => {
    const graph = initialGraph();
    const before = structuredClone(graph);
    const result = propagateDefinition(graph, 'button', { label: 'Continue', color: 'green', emphasis: 'strong' });

    expect(graph).toEqual(before);
    expect(result.definitions[0]).toMatchObject({ version: 2, properties: { label: 'Continue', color: 'green', radius: 4, emphasis: 'strong' }, metadata: { source: 'legacy' } });
    expect(result.instances[0].properties).toEqual({ label: 'Continue', color: 'red', radius: 4, emphasis: 'strong' });
    expect(result.instances[1].properties).toEqual({ label: 'Continue', color: 'green', radius: 4, emphasis: 'strong' });
    expect(result.instances[1].metadata).toEqual({ plugin: { retained: true } });
    expect(result.instances[2]).toBe(graph.instances[2]);
    expect(result.metadata).toEqual({ unknownField: { retained: true } });
  });

  it('rejects missing definitions and cyclic component parent references', () => {
    const missing = initialGraph();
    missing.definitions = missing.definitions.filter((definition) => definition.id !== 'other-definition');
    expect(() => validateComponentGraph(missing)).toThrow(/definition/);
    const cyclic: ComponentGraph = {
      schemaVersion: 1,
      definitions: [{ id: 'card', version: 1, properties: {} }],
      instances: [
        { id: 'a', definitionId: 'card', parentId: 'b', properties: {}, overrides: {} },
        { id: 'b', definitionId: 'card', parentId: 'a', properties: {}, overrides: {} },
      ],
    };
    expect(() => validateComponentGraph(cyclic)).toThrow(/cycle/);
  });
});

describe('deterministic auto layout', () => {
  it('repeats exact layouts across reloads, resize and breakpoint transitions', () => {
    const desktop = layoutBoxes(boxes, { width: 800, height: 500 }, rule, 1024);
    const phone = layoutBoxes(boxes, { width: 360, height: 640 }, rule, 390);
    expect(layoutBoxes(structuredClone(boxes), { width: 800, height: 500 }, structuredClone(rule), 1024)).toEqual(desktop);
    expect(layoutBoxes(structuredClone(boxes), { width: 360, height: 640 }, structuredClone(rule), 390)).toEqual(phone);
    expect(desktop.breakpointId).toBe('desktop');
    expect(desktop.boxes.map(({ x, y }) => [x, y])).toEqual([[10, 240], [62, 235], [104, 242]]);
    expect(phone.breakpointId).toBe('phone');
    expect(phone.boxes.map(({ x, y }) => [x, y])).toEqual([[160, 10], [165, 36], [170, 72]]);
    expect(phone.boxes[0].metadata).toEqual({ label: 'A' });
  });

  it('preserves untouched geometry and detects malformed, missing, duplicate and unbounded inputs', () => {
    const result = layoutBoxes(boxes, { width: 800, height: 500 }, rule, 1024);
    expect(boxes[0]).toMatchObject({ x: 9, y: 8, width: 40, height: 20 });
    expect(() => layoutBoxes([], { width: 10, height: 10 }, rule, 10)).toThrow(/at least one child/);
    expect(() => layoutBoxes([{ ...boxes[0], id: '' }], { width: 10, height: 10 }, rule, 10)).toThrow(/child/);
    expect(() => layoutBoxes([boxes[0], boxes[0]], { width: 10, height: 10 }, rule, 10)).toThrow(/duplicate/);
    expect(() => layoutBoxes(boxes, { width: Number.POSITIVE_INFINITY, height: 10 }, rule, 10)).toThrow(/unbounded/);
    expect(() => layoutBoxes(boxes, { width: 10, height: 10 }, { ...rule, gap: -1 }, 10)).toThrow(/rule/);
    expect(result.boxes).not.toBe(boxes);
  });

  it('produces deterministic randomized resize and breakpoint transitions', () => {
    let seed = 81;
    const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 100; i += 1) {
      const width = 320 + Math.floor(random() * 1280);
      const height = 240 + Math.floor(random() * 900);
      const viewport = 320 + Math.floor(random() * 1280);
      const a = layoutBoxes(boxes, { width, height }, rule, viewport);
      const b = layoutBoxes(boxes, { width, height }, rule, viewport);
      expect(a).toEqual(b);
      expect(a.boxes.map((child) => child.id)).toEqual(boxes.map((child) => child.id));
    }
  });
});
