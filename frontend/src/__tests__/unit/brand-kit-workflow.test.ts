import { describe, expect, it } from 'vitest';
import { applyBrandSystem, type BrandSystem } from '@/lib/brand-kit-workflow';
import fixture from '@/__fixtures__/brand-kit-workflow-v1.json';

const system = fixture as BrandSystem;

describe('editable brand kit application', () => {
  it('applies bound tokens to every page without rasterizing or losing metadata', () => {
    const document = {
      schema_version: 1,
      project_note: { opaque: 'keep' },
      pages: [
        { id: 'cover', objects: [{ id: 'title', type: 'i-text', text: 'Acme', fill: '#000', fontFamily: 'Arial', brandTokenBindings: { fill: 'color.primary', fontFamily: 'typography.body', fontSize: 'typography.heading' }, text_style: { font_size_px: 30 } }] },
        { id: 'details', objects: [{ id: 'body', type: 'textbox', text: 'Editable text', fontFamily: 'Arial', brandTokenBindings: { fontFamily: 'body' } }, { id: 'photo', type: 'image', src: '/media/photo.png', width: 100, height: 60 }] },
        { id: 'footer', objects: [{ id: 'vector-mark', type: 'path', path: [['M', 0, 0]], fill: '#111', brandTokenBindings: { fill: 'primary' }, privateMetadata: { retain: true } }] },
      ],
    };
    const result = applyBrandSystem(document, system);

    expect(result.pageCount).toBe(3);
    expect(result.boundObjectCount).toBe(5);
    expect(result.designData.project_note).toEqual({ opaque: 'keep' });
    expect(result.designData.pages).toEqual([
      expect.objectContaining({ id: 'cover', brandKit: expect.objectContaining({ schemaVersion: 1, systemId: system.id }) }),
      expect.objectContaining({ id: 'details', brandKit: expect.objectContaining({ name: 'Acme Brand' }) }),
      expect.objectContaining({ id: 'footer', brandKit: expect.objectContaining({ version: '2.4.0' }) }),
    ]);
    const pages = result.designData.pages as Array<{ objects: Array<Record<string, unknown>> }>;
    expect(pages[0].objects[0]).toMatchObject({ type: 'i-text', text: 'Acme', fill: '#155EEF', fontFamily: 'Inter', fontSize: 32, text_style: { font_size_px: 30 } });
    expect(pages[1].objects[0].fontFamily).toBe('Inter');
    expect(pages[2].objects[0].fill).toBe('#155EEF');
    expect(pages[1].objects[1]).toMatchObject({ type: 'image', src: '/media/photo.png', width: 100, height: 60 });
    expect(pages[2].objects[0].privateMetadata).toEqual({ retain: true });
    expect(JSON.stringify(result.designData)).not.toContain('data:image/');
    expect((document.pages[0].objects[0] as Record<string, unknown>).fill).toBe('#000');
  });

  it('scopes each application to the selected project and never shares mutable catalog state', () => {
    const projectA = { id: 101, project: 'A', pages: [{ id: 'a1', objects: [{ id: 'a', fill: '#000', brandTokenBindings: { fill: 'primary' } }] }] };
    const projectB = { id: 202, project: 'B', pages: [{ id: 'b1', objects: [{ id: 'b', fill: '#fff', brandTokenBindings: { fill: 'primary' } }] }] };
    const blue = applyBrandSystem(projectA, system);
    const red = applyBrandSystem(projectB, { ...system, id: 'other-system', tokens: [{ ...system.tokens[0], value: { hex: '#D92D20' } }] });

    expect(blue.designData.id).toBe(101);
    expect(red.designData.id).toBe(202);
    expect((blue.designData.pages as Array<{ objects: Array<{ fill: string }> }>)[0].objects[0].fill).toBe('#155EEF');
    expect((red.designData.pages as Array<{ objects: Array<{ fill: string }> }>)[0].objects[0].fill).toBe('#D92D20');
    expect((projectA.pages[0].objects[0] as Record<string, unknown>).fill).toBe('#000');
    expect((projectB.pages[0].objects[0] as Record<string, unknown>).fill).toBe('#fff');
  });

  it('preserves source references and records a safe missing state for deleted or replaced assets', () => {
    const document = {
      pages: [{ id: 'page-1', objects: [
        { id: 'old', type: 'image', asset_id: 17, src: '/media/old-logo.svg', width: 240, height: 80 },
        { id: 'replacement', type: 'image', asset_ref: { id: '18', url: '/media/new-logo.svg' }, src: '/media/new-logo.svg', asset_recovery: { status: 'missing', assetId: '18' } },
      ] }],
    };
    const result = applyBrandSystem(document, system, new Set(['18']));
    const [oldAsset, replacement] = (result.designData.pages as Array<{ objects: Array<Record<string, unknown>> }>)[0].objects;
    expect(result.missingAssetIds).toEqual(['17']);
    expect(oldAsset).toMatchObject({ asset_id: 17, src: '/media/old-logo.svg', width: 240, height: 80, asset_recovery: { status: 'missing', assetId: '17' } });
    expect(replacement.asset_recovery).toEqual({ status: 'available', assetId: '18' });
  });

  it('supports legacy single-canvas documents and rejects malformed or cyclic inputs safely', () => {
    const legacy = { objects: [{ type: 'i-text', text: 'Still editable', fontFamily: 'Arial', brandTokenBindings: { fontFamily: 'body' } }], unknown: ['kept'] };
    const migrated = applyBrandSystem(legacy, system);
    expect(migrated.pageCount).toBe(1);
    expect(migrated.designData.unknown).toEqual(['kept']);
    expect((migrated.designData.objects as Array<{ text: string; fontFamily: string }>)[0]).toMatchObject({ text: 'Still editable', fontFamily: 'Inter' });
    expect(() => applyBrandSystem({ pages: [null] }, system)).toThrow(/malformed/);
    expect(() => applyBrandSystem({ objects: null }, system)).not.toThrow();

    const cyclicObject: Record<string, unknown> = {};
    cyclicObject.objects = [cyclicObject];
    expect(() => applyBrandSystem({ objects: [cyclicObject] }, system)).toThrow(/nesting/);
  });
});
