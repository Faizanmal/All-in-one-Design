import { describe, expect, it } from 'vitest';
import { applyStyleTransfer, DESIGN_STYLES, revertStyleTransfer } from './style-transfer';

function fixture() {
  return {
    version: 1,
    unknownMetadata: { plugin: 'preserve-me', nested: [1, 'x'] },
    objects: [
      { id: 'title', type: 'textbox', text: 'Required headline', mandatory: true, fill: '#101010', fontFamily: 'Old Sans', text_style: { schema_version: 1, font_family: 'Old Sans', creatorToken: 'keep' }, left: 12, top: 14, width: 200, height: 40 },
      { id: 'mark', type: 'rect', fill: '#101010', stroke: '#333333', left: 30, top: 60, width: 18, height: 18 },
      { id: 'locked', type: 'i-text', text: 'Manually styled', locked: true, fill: '#ABCDEF', fontFamily: 'Hand Set' },
      { id: 'group', type: 'group', objects: [{ id: 'nested-text', type: 'i-text', text: 'Body copy', fill: '#101010', fontFamily: 'Old Sans' }] },
      { id: 'photo', type: 'image', src: '/local/photo.png', alt: 'Product photo', metadata: { license: 'creator' } },
    ],
  };
}

describe('editable style transfer', () => {
  it('applies all ten styles while preserving mandatory copy, structure, geometry, assets, and unknown metadata', () => {
    const source = fixture();
    for (const style of DESIGN_STYLES) {
      const result = applyStyleTransfer(source, style.id);
      const transformed = result.document.objects as Array<Record<string, unknown>>;
      const original = source.objects as Array<Record<string, unknown>>;
      expect(transformed.map(item => [item.id, item.type])).toEqual(original.map(item => [item.id, item.type]));
      expect(transformed[0].text).toBe('Required headline');
      expect(transformed[0].mandatory).toBe(true);
      expect(transformed[0].left).toBe(original[0].left);
      expect(transformed[0].top).toBe(original[0].top);
      expect(transformed[0].width).toBe(original[0].width);
      expect(transformed[2]).toEqual(original[2]);
      expect(transformed[4]).toEqual(original[4]);
      expect(result.document.unknownMetadata).toEqual(source.unknownMetadata);
      expect(result.preservedText).toBe(3);
      expect(result.skippedLocked).toBe(1);
      expect(result.changedElements).toBeGreaterThan(0);
    }
  });

  it('reverts semantic edits to byte-equivalent serialized content, including nested text', () => {
    const source = fixture();
    const serializedSource = JSON.stringify(source);
    const transformed = applyStyleTransfer(source, 'ocean');
    const restored = revertStyleTransfer(transformed.document, transformed);
    expect(JSON.stringify(restored)).toBe(serializedSource);
    expect(JSON.stringify(source)).toBe(serializedSource);
  });

  it('rejects missing, malformed, cyclic, unsupported, and stale inputs without editing them', () => {
    expect(() => applyStyleTransfer(null, 'ocean')).toThrow(/document/i);
    expect(() => applyStyleTransfer({ version: 1 }, 'ocean')).toThrow(/editable element list/i);
    expect(() => applyStyleTransfer(fixture(), 'made-up')).toThrow(/supported design styles/i);
    const cyclic: Record<string, unknown> = { objects: [] };
    cyclic.loop = cyclic;
    expect(() => applyStyleTransfer(cyclic, 'ocean')).toThrow(/cycle/i);
    const result = applyStyleTransfer(fixture(), 'ocean');
    (result.document.objects as Array<Record<string, unknown>>)[0].fill = '#000000';
    expect(() => revertStyleTransfer(result.document, result)).toThrow(/stale/i);
  });
});
