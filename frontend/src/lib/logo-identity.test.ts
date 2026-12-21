import { describe, expect, it } from 'vitest';
import {
  buildLogoSvg,
  buildLogoSymbolSvg,
  contrastRatio,
  type LogoConceptData,
} from './logo-identity';

const concept: LogoConceptData = {
  metadata: {
    brand: 'North & Pine',
    style: 'letter',
    canvas_width: 1024,
    canvas_height: 1024,
    color_palette: ['#0F172A', '#94A3B8', '#FFFFFF'],
    font_license_status: 'system-font-fallback; no font file is bundled',
  },
  components: [
    { type: 'rectangle', subtype: 'background', position: { x: 0, y: 0 }, size: { width: 1024, height: 1024 }, style: { fill: '#FFFFFF' }, layer: 0 },
    { type: 'circle', subtype: 'circle', position: { x: 400, y: 150 }, size: { width: 224, height: 224 }, style: { fill: '#0F172A' }, layer: 2 },
    { type: 'text', subtype: 'wordmark', content: 'North & Pine', position: { x: 300, y: 450 }, size: { width: 424, height: 65 }, style: { fill: '#0F172A', fontFamily: 'Inter, Arial, sans-serif', fontSize: 48, fontWeight: 'bold', textAlign: 'center' }, layer: 5 },
  ],
};

describe('logo identity previews and export', () => {
  it('keeps lockup text editable and omits background for transparent SVG', () => {
    const output = buildLogoSvg(concept, 'transparent');
    expect(output.svg).toContain('<text');
    expect(output.svg).toContain('North &amp; Pine');
    expect(output.svg).not.toContain('width="1024" height="1024" fill="#FFFFFF"');
    expect(output.svg).toContain('editable-vector-logo');
    expect(output.svg).toContain('fontLicense');
    expect(output.svg).toContain('Trademark clearance is not included');
    expect(output.unsupported).toBe(0);
  });

  it.each(['light', 'dark'] as const)('exports with explicit %s background and readable text', (background) => {
    const output = buildLogoSvg(concept, background);
    const expectedBackground = background === 'light' ? '#FFFFFF' : '#111827';
    expect(output.svg).toContain(`fill="${expectedBackground}"`);
    expect(output.svg).toContain('<text');
    expect(contrastRatio(background === 'dark' ? '#FFFFFF' : '#0F172A', expectedBackground)).toBeGreaterThan(4.5);
  });

  it.each([16, 24, 32] as const)('creates a visible, labeled %d px symbol preview', (size) => {
    const svg = buildLogoSymbolSvg(concept, size, 'dark');
    expect(svg).toContain(`width="${size}" height="${size}"`);
    expect(svg).toContain('aria-label');
    expect(svg).toContain('<text');
    expect(svg).toContain('font-size=');
  });

  it('reports omitted raster/unsupported elements instead of claiming complete vector output', () => {
    const output = buildLogoSvg({ ...concept, components: [...concept.components, { type: 'image', src: 'data:image/png;base64,abc', position: { x: 0, y: 0 }, size: { width: 40, height: 40 } }] });
    expect(output.unsupported).toBe(1);
    expect(output.svg).not.toContain('data:image');
    expect(output.svg).toContain('unsupportedElementsOmitted');
  });

  it('refuses empty and fallback-only outputs', () => {
    expect(() => buildLogoSvg({ components: [] })).toThrow(/editable logo concept/i);
    expect(() => buildLogoSvg({ components: [], metadata: { status: 'fallback' } })).toThrow(/fallback/i);
  });
});
