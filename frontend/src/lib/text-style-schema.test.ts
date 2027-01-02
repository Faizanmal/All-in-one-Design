import { describe, expect, it, vi } from 'vitest';
import {
  addTextStyleMetadataToSvg,
  findMissingTextFonts,
  migrateTextDocumentToV1,
  normalizeTextStyle,
  toFabricTextProps,
} from './text-style-schema';

describe('versioned editable text styles', () => {
  it('migrates legacy Fabric text to v1 and roundtrips styles, scripts, and unknown document metadata', () => {
    const legacy = {
      schema_version: 1,
      owner_extension: { preserve: ['unknown', 'metadata'] },
      objects: [
        { type: 'i-text', text: 'Latin headline', fontFamily: 'Arial', fontSize: 32, fontWeight: 'bold', left: 20, top: 24, styles: { 0: { 0: { fill: '#f00' } } } },
        { type: 'i-text', text: 'नमस्ते दुनिया', fontFamily: 'Nirmala UI', fontSize: 24, direction: 'ltr' },
        { type: 'i-text', text: 'العربية', fontFamily: 'Arial', fontSize: 26, direction: 'rtl', textAlign: 'right' },
        { type: 'textbox', text: '中文排版', fontFamily: 'Microsoft YaHei', fontSize: 18, lineHeight: 1.4, charSpacing: 5 },
        { type: 'group', objects: [{ type: 'i-text', text: 'Nested text', fontFamily: 'Georgia', fontSize: 17 }] },
      ],
    };

    const canonical = migrateTextDocumentToV1(legacy);
    expect(canonical.text_style_schema_version).toBe(1);
    expect(canonical.owner_extension).toEqual(legacy.owner_extension);
    const objects = canonical.objects as Record<string, unknown>[];
    expect((objects[0].text_style as Record<string, unknown>)).toMatchObject({ schema_version: 1, font_family: 'Arial', font_size_px: 32, font_weight: 'bold' });
    expect(objects[0].text).toBe('Latin headline');
    expect(objects[0].styles).toEqual(legacy.objects[0].styles);
    expect((objects[1].text_style as Record<string, unknown>).font_family).toBe('Nirmala UI');
    expect((objects[2].text_style as Record<string, unknown>)).toMatchObject({ direction: 'rtl', text_align: 'right' });
    expect((objects[3].text_style as Record<string, unknown>)).toMatchObject({ font_family: 'Microsoft YaHei', letter_spacing: 5 });
    expect(((objects[4].objects as Record<string, unknown>[])[0].text_style as Record<string, unknown>).font_family).toBe('Georgia');
    expect(migrateTextDocumentToV1(canonical)).toEqual(canonical);
  });

  it('converts canonical style back to native Fabric fields without changing the requested font', () => {
    const style = normalizeTextStyle({ schema_version: 1, font_family: 'Unavailable Brand Font', font_size_px: 22, font_weight: 600, direction: 'rtl' });
    expect(toFabricTextProps(style)).toMatchObject({ fontFamily: 'Unavailable Brand Font', fontSize: 22, fontWeight: 600, direction: 'rtl' });
  });

  it('warns about a missing font while leaving the editable requested family untouched', () => {
    const design = { objects: [{ type: 'i-text', text: 'नमस्ते', fontFamily: 'Unavailable Devanagari', fontSize: 20 }] };
    const original = structuredClone(design);
    const checker = { check: vi.fn(() => false) };
    expect(findMissingTextFonts(design, checker)).toEqual(['Unavailable Devanagari']);
    expect(checker.check).toHaveBeenCalledWith('20px "Unavailable Devanagari"', 'नमस्ते');
    expect(design).toEqual(original);
    expect(findMissingTextFonts(design)).toEqual([]); // no FontFaceSet means availability is unknown
  });

  it('rejects malformed style values and corrupted documents', () => {
    expect(() => normalizeTextStyle(undefined, { fontFamily: '', fontSize: 20 })).toThrow(/font family/);
    expect(() => normalizeTextStyle(undefined, { fontFamily: 'Arial', fontSize: Infinity })).toThrow(/font size/);
    expect(() => normalizeTextStyle({ schema_version: 99, font_family: 'Future font' })).toThrow(/Unsupported text style schema version/);
    expect(() => migrateTextDocumentToV1({ objects: {} })).toThrow(/objects must be an array/);
    expect(() => migrateTextDocumentToV1(null)).toThrow(/JSON object/);
    const cyclic: Record<string, unknown> = { objects: [] };
    cyclic.self = cyclic;
    expect(() => migrateTextDocumentToV1(cyclic)).toThrow(/malformed|valid JSON/);
    expect(() => migrateTextDocumentToV1({ objects: [], plugin: { value: NaN } })).toThrow(/malformed/);
  });

  it('normalizes Fabric optional undefined fields through its JSON representation', () => {
    const document = migrateTextDocumentToV1({
      optional_extension: undefined,
      objects: [{ type: 'i-text', text: 'Still editable', fontSize: undefined }],
    });
    expect(document).not.toHaveProperty('optional_extension');
    expect((document.objects as Record<string, unknown>[])[0].fontSize).toBe(16);
    expect((document.objects as Record<string, unknown>[])[0].text).toBe('Still editable');
  });

  it('pins legacy object coordinates to top-left while preserving explicit origins', () => {
    const migrated = migrateTextDocumentToV1({ objects: [
      { type: 'rect', left: 70, top: 40, width: 300, height: 200 },
      { type: 'circle', left: 100, top: 80, originX: 'center', originY: 'center' },
      { type: 'group', objects: [{ type: 'i-text', text: 'Nested', left: 20, top: 30 }] },
    ] });
    const objects = migrated.objects as Record<string, unknown>[];
    expect(objects[0]).toMatchObject({ originX: 'left', originY: 'top', left: 70, top: 40 });
    expect(objects[1]).toMatchObject({ originX: 'center', originY: 'center', left: 100, top: 80 });
    expect((objects[2].objects as Record<string, unknown>[])[0]).toMatchObject({ originX: 'left', originY: 'top' });
  });

  it('adds structured style metadata to editable SVG without replacing text nodes', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text font-family="Arial">नमस्ते &amp; hello</text></svg>';
    const exported = addTextStyleMetadataToSvg(svg, { objects: [{ type: 'i-text', text: 'नमस्ते', fontFamily: 'Arial', fontSize: 20, direction: 'ltr' }] });
    expect(exported).toContain('<text font-family="Arial">नमस्ते &amp; hello</text>');
    expect(exported).toContain('<metadata id="editable-text-style-schema">');
    expect(exported).toContain('"schema_version":1');
    expect(exported).toContain('"font_family":"Arial"');
  });
});
