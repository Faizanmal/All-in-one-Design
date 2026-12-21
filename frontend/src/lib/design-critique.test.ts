import { describe, expect, it } from 'vitest';
import { applyCritiqueFixToDocument, critiqueDesign, type CritiqueOperation } from './design-critique';

const fixture = () => ({
  backgroundColor: '#ffffff',
  metadata: { keep: 'document metadata' },
  objects: [
    { id: 'small-copy', type: 'i-text', text: 'Editable copy', fontSize: 9, fill: '#dddddd', left: -12, top: 20, width: 140, height: 24, manualTag: 'retain' },
    { id: 'locked-mark', type: 'rect', width: 40, height: 30, left: 220, top: 20, fill: '#f00', selectable: false, locked: true },
    { id: 'hero', type: 'rect', width: 80, height: 40, left: 220, top: 10, fill: '#abc', unknownExtension: { preserved: true } },
  ],
});

describe('deterministic design critique rules', () => {
  it('returns identical findings and rule evidence for the same document and ruleset', () => {
    const data = fixture();
    const first = critiqueDesign(data, 200, 100);
    const second = critiqueDesign(data, 200, 100);
    expect(first).toEqual(second);
    expect(first.ruleset).toBe('canvas-quality');
    expect(first.version).toBe(1);
    expect(first.findings.map(issue => issue.ruleId)).toContain('text-contrast-aa');
    expect(first.findings.every(issue => issue.id.includes('canvas-quality@1/'))).toBe(true);
  });

  it('suggests only scoped fixes and marks locked elements as manual-only', () => {
    const result = critiqueDesign(fixture(), 200, 100);
    const size = result.findings.find(issue => issue.elementId === 'small-copy' && issue.ruleId === 'minimum-text-size');
    const contrast = result.findings.find(issue => issue.elementId === 'small-copy' && issue.ruleId === 'text-contrast-aa');
    const bounds = result.findings.find(issue => issue.elementId === 'hero' && issue.ruleId === 'canvas-bounds');
    const lockedBounds = result.findings.find(issue => issue.elementId === 'locked-mark' && issue.ruleId === 'canvas-bounds');
    expect(size?.fix).toEqual([{ property: 'fontSize', expected: 9, value: 12 }]);
    expect(contrast?.evidence).toMatchObject({ property: 'fill', expected: 'contrast ratio ≥ 4.5:1', source: 'Solid sRGB hex colors; 4.5:1 rule threshold' });
    expect(contrast?.fix?.[0]).toMatchObject({ property: 'fill', expected: '#dddddd' });
    expect(bounds?.fix).toEqual([{ property: 'left', expected: 220, value: 120 }]);
    expect(lockedBounds?.fix).toBeNull();
    expect(lockedBounds?.fixLimit).toMatch(/locked/);
  });

  it('applies and reverses a fix without mutating the input or unrelated data', () => {
    const data = fixture();
    const before = structuredClone(data);
    const result = critiqueDesign(data, 200, 100);
    const finding = result.findings.find(issue => issue.elementId === 'small-copy' && issue.ruleId === 'minimum-text-size')!;
    const applied = applyCritiqueFixToDocument(data, finding.elementId, finding.fix!);
    expect(data).toEqual(before);
    expect((applied.document.objects as Array<Record<string, unknown>>)[0]).toMatchObject({ fontSize: 12, text: 'Editable copy', manualTag: 'retain' });
    expect((applied.document.objects as Array<Record<string, unknown>>)[1]).toEqual(before.objects[1]);
    expect((applied.document.objects as Array<Record<string, unknown>>)[2]).toEqual(before.objects[2]);
    const reverted = applyCritiqueFixToDocument(applied.document, finding.elementId, applied.inverse);
    expect(reverted.document).toEqual(before);
  });

  it('rejects locked, stale, malformed, cyclic, and invalid-dimension inputs without applying edits', () => {
    const lockedOp: CritiqueOperation[] = [{ property: 'fontSize', expected: 9, value: 12 }];
    expect(() => applyCritiqueFixToDocument(fixture(), 'locked-mark', [{ property: 'fill', expected: '#f00', value: '#000000' }])).toThrow(/locked/);
    expect(() => applyCritiqueFixToDocument(fixture(), 'small-copy', [{ property: 'fontSize', expected: 8, value: 12 }])).toThrow(/stale/);
    const unsupported = lockedOp.map(operation => ({ ...operation, property: 'opacity' as CritiqueOperation['property'] }));
    expect(() => applyCritiqueFixToDocument(fixture(), 'small-copy', unsupported)).toThrow(/[Uu]nsupported/);
    expect(() => critiqueDesign(null, 200, 100)).toThrow(/document object/);
    expect(() => critiqueDesign(fixture(), Number.POSITIVE_INFINITY, 100)).toThrow(/dimensions/);
    const cyclic = fixture();
    (cyclic.objects[0] as Record<string, unknown>).children = [cyclic.objects[0]];
    expect(() => critiqueDesign(cyclic, 200, 100)).toThrow(/cyclic/);
  });
});
