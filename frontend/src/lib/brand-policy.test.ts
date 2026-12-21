import { describe, expect, it } from 'vitest';
import { auditAIComponents, auditBrandDocument, compileBrandPolicy, findPromptPolicyConflicts } from './brand-policy';

const document = {
  design_data: {},
  pages: [{ id: 'page-front', objects: [
    { id: 'node-title', type: 'i-text', fill: '#ABCDEF', fontFamily: 'Inter' },
    { id: 'node-cta', type: 'rect', fill: '#ff0000', brandTokenBindings: { fill: 'color.primary' }, objects: [{ id: 'node-icon', type: 'path', stroke: '#f00' }] },
  ], brandKit: {
    schemaVersion: 1, systemId: 'kit-1', tokens: [
      { name: 'primary', category: 'color', token_type: 'color', value: { hex: '#abcdef' } },
      { name: 'body', category: 'typography', token_type: 'font-family', value: { family: 'Inter' } },
    ], enforcement: { lock_color_picker: true, lock_typography: true },
  } }],
  vector_paths: [{ id: 'retain-me', path: 'M0 0 L2 2' }],
  whiteboard_elements: [{ id: 'also-retain-me' }],
};

describe('compiled brand policy corpus', () => {
  it('compiles versioned token constraints and reports stable node ids and nested paths', () => {
    const policy = compileBrandPolicy(document);
    expect(policy).toMatchObject({ systemId: 'kit-1', lockColors: true, lockTypography: true, colors: ['#abcdef'], fonts: ['inter'], errors: [] });
    expect(auditBrandDocument(document, policy)).toEqual([
      expect.objectContaining({ nodeId: 'node-cta', nodePath: 'pages[0].objects[1]', property: 'fill', actual: '#ff0000', allowed: ['#abcdef'] }),
      expect.objectContaining({ nodeId: 'node-icon', nodePath: 'pages[0].objects[1].objects[0]', property: 'stroke', actual: '#f00' }),
    ]);
  });

  it('blocks explicit conflicting prompts before a network request and rejects conflicting AI output', () => {
    const policy = compileBrandPolicy(document)!;
    expect(findPromptPolicyConflicts('Use #FF0000 for the button', policy)).toEqual(['Requested color #FF0000 is outside the locked brand palette.']);
    expect(auditAIComponents([{ id: 'ai-cta', style: { fill: '#ff0000', fontFamily: 'Comic Sans' } }], policy)).toMatchObject([
      { nodeId: 'ai-cta', property: 'fill', actual: '#ff0000' },
      { nodeId: 'ai-cta', property: 'fontFamily', actual: 'Comic Sans' },
    ]);
    expect(auditAIComponents([{ id: 'ai-cta', style: { fill: '#ABCDEF', fontFamily: 'Inter' } }], policy)).toEqual([]);
  });

  it('surfaces malformed or empty locked catalogs as a blocking policy error', () => {
    const policy = compileBrandPolicy({ brandKit: { systemId: 'kit-empty', tokens: [{ name: '', category: 'color', token_type: 'color', value: null }], enforcement: { lock_color_picker: true, lock_typography: true } } });
    expect(policy?.errors).toEqual([
      'Color locking is enabled but the catalog has no usable color tokens.',
      'Typography locking is enabled but the catalog has no usable font tokens.',
    ]);
  });

  it('does not mutate source document or discard legacy/unknown editable fields', () => {
    const before = JSON.stringify(document);
    auditBrandDocument(document);
    expect(JSON.stringify(document)).toBe(before);
    expect(document.vector_paths[0].id).toBe('retain-me');
    expect(document.whiteboard_elements[0].id).toBe('also-retain-me');
  });

  it('ignores malformed candidate items without throwing', () => {
    expect(auditAIComponents([null, 'broken', { style: null }], compileBrandPolicy(document)!)).toEqual([]);
    expect(compileBrandPolicy({ pages: [{ brandKit: null }] })).toBeNull();
  });

  it('fails closed for mixed brand systems and corrupted page arrays', () => {
    const mixed = compileBrandPolicy({ pages: [
      { brandKit: { systemId: 'one', tokens: [], enforcement: { lock_color_picker: true } } },
      { brandKit: { systemId: 'two', tokens: [] } },
    ] });
    expect(mixed?.errors).toContain('Project pages reference different brand systems; apply one system consistently before generating or exporting.');
    expect(() => auditBrandDocument({ pages: [null], brandKit: { systemId: 'one', tokens: [], enforcement: {} } })).toThrow('malformed page data');
  });

  it('fails closed for an over-deep node tree instead of silently skipping a possible violation', () => {
    let deep: Record<string, unknown> = { id: 'deepest', fill: '#ff0000' };
    for (let level = 0; level < 66; level += 1) deep = { id: `group-${level}`, objects: [deep] };
    expect(() => auditBrandDocument({ objects: [deep], brandKit: { systemId: 'kit-1', tokens: [{ name: 'brand', category: 'color', token_type: 'color', value: '#123456' }], enforcement: { lock_color_picker: true } } })).toThrow('safe brand audit limit');
  });
});
