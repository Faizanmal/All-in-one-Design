import { describe, expect, it } from 'vitest';
import { scoreCampaignVariant } from './campaign-variants';

const source = () => ({
  brandKit: { systemId: 'brand-a', tokens: [{ name: 'navy', category: 'color', token_type: 'color', value: '#123456' }], enforcement: { lock_color_picker: true } },
  objects: [
    { id: 'background', name: 'Background', type: 'background', left: 0, top: 0, width: 1080, height: 1080, fill: '#FFFFFF' },
    { id: 'headline', type: 'textbox', text: 'Campaign title', left: 20, top: 20, width: 200, height: 60, fontSize: 30, fill: '#123456' },
    { id: 'body', type: 'textbox', text: 'Offer details', left: 20, top: 120, width: 200, height: 45, fontSize: 18, fill: '#123456' },
  ],
  vector_paths: [{ id: 'editable-vector' }],
});

describe('campaign variant scorecard', () => {
  it('measures overlap, brand compliance, copy completeness, and retained editable layers', () => {
    const variant = source();
    variant.objects[2].left = 30;
    variant.objects[2].top = 45;
    variant.objects[1].fill = '#ff0000';
    variant.objects[2].text = '';
    const score = scoreCampaignVariant(source(), variant);
    expect(score.noOverlap.measured).toBe(1);
    expect(score.noOverlap.overlaps).toContainEqual(['headline', 'body']);
    expect(score.brand.status).toBe('fail');
    expect(score.brand.violations.some(item => item.nodeId === 'headline')).toBe(true);
    expect(score.copy).toEqual({ complete: 1, total: 2, missing: ['body'] });
    expect(score.editableLayers).toMatchObject({ sourceCount: 4, variantCount: 4, retained: 1, status: 'pass' });
  });

  it('reports unconfigured brand policy explicitly and rejects corrupt inputs', () => {
    const noPolicy = { objects: [{ id: 'copy', type: 'i-text', text: 'Ready', left: 0, top: 0, width: 10, height: 10 }] };
    expect(scoreCampaignVariant(noPolicy, noPolicy).brand).toMatchObject({ status: 'not-configured', message: 'No brand policy is attached to this document.' });
    expect(() => scoreCampaignVariant(null, noPolicy)).toThrow(/editable document object/i);
    expect(() => scoreCampaignVariant(noPolicy, { objects: [null] })).toThrow(/malformed layer/i);
  });

  it('scores the active elements collection and counts retained vector, whiteboard, and component layers', () => {
    const sourceDocument = {
      elements: [{ id: 'active-copy', type: 'textbox', text: 'Primary copy', left: 0, top: 0, width: 20, height: 12 }],
      objects: [{ id: 'legacy-copy', type: 'textbox', text: 'Inactive legacy copy', left: 0, top: 0, width: 20, height: 12 }],
      vector_paths: [{ id: 'vector' }], whiteboard_elements: [{ id: 'note' }], components: [{ id: 'logo' }],
    };
    const variantDocument = structuredClone(sourceDocument);
    const score = scoreCampaignVariant(sourceDocument, variantDocument);
    expect(score.copy).toEqual({ complete: 1, total: 1, missing: [] });
    expect(score.editableLayers).toMatchObject({ sourceCount: 4, variantCount: 4, retained: 1, status: 'pass' });
  });
});
