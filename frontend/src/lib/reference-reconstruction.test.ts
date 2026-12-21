import { describe, expect, it } from 'vitest';
import { buildReconstructedDocument, detectReferenceRegions, normalizeRegion, renderDetectionOverlay, validateReferenceDimensions, type ReferenceRegion } from './reference-reconstruction';

const region: ReferenceRegion = { id: 'title', kind: 'text', x: -5, y: 12, width: 300, height: 50, text: 'My title' };

describe('editable reference reconstruction', () => {
  it('constrains corrected boxes and preserves creator text as editable components', () => {
    const doc = buildReconstructedDocument([region], { width: 400, height: 300 }, 'poster.png');
    expect(doc.components[0]).toMatchObject({ type: 'text', left: 0, top: 12, text: 'My title', editable: true });
    expect(doc.metadata).toMatchObject({ reference_image_embedded: false, detection_status: 'manual_low_confidence' });
  });

  it('clamps boxes extending beyond the artboard without losing their content', () => {
    expect(normalizeRegion({ ...region, x: 390, y: 290, width: 80, height: 40 }, { width: 400, height: 300 })).toMatchObject({ x: 390, y: 290, width: 10, height: 10 });
  });

  it('rejects unreadable, unbounded and empty references or reconstructions', () => {
    expect(() => validateReferenceDimensions(null)).toThrow(/missing or unreadable/);
    expect(() => validateReferenceDimensions({ width: 12001, height: 20 })).toThrow(/12000 px/);
    expect(() => buildReconstructedDocument([], { width: 20, height: 20 }, 'broken.png')).toThrow(/at least one/);
  });

  it('matches golden local contrast regions within a one-pixel render tolerance', () => {
    const width = 64; const height = 48;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let index = 0; index < width * height; index += 1) {
      pixels[index * 4] = 255; pixels[index * 4 + 1] = 255; pixels[index * 4 + 2] = 255; pixels[index * 4 + 3] = 255;
    }
    const fill = (left: number, top: number, right: number, bottom: number) => {
      for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) {
        const offset = (y * width + x) * 4;
        pixels[offset] = 24; pixels[offset + 1] = 36; pixels[offset + 2] = 48;
      }
    };
    fill(5, 6, 17, 13);
    fill(40, 30, 55, 41);
    const found = detectReferenceRegions({ width, height, data: pixels }, 'golden');
    const expected = [
      { x: 5, y: 6, width: 12, height: 7 },
      { x: 40, y: 30, width: 15, height: 11 },
    ];
    expect(found).toHaveLength(expected.length);
    found.forEach((region, index) => {
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        expect(Math.abs(region[key] - expected[index][key])).toBeLessThanOrEqual(1);
      }
    });
    expect(found.every(region => region.confidence === 0.35 && region.origin === 'detected')).toBe(true);
    expect(renderDetectionOverlay(found, { width, height })).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 48" role="img" aria-label="Low confidence region suggestions"><rect data-region="golden-detected-1" x="5" y="6" width="12" height="7" fill="#3b82f633" stroke="#1d4ed8" stroke-width="1"/><rect data-region="golden-detected-2" x="40" y="30" width="15" height="11" fill="#3b82f633" stroke="#1d4ed8" stroke-width="1"/></svg>'
    );
  });

  it('rejects corrupt pixel data and bounds local image sampling work', () => {
    expect(() => detectReferenceRegions({ width: 2, height: 2, data: [] })).toThrow(/missing or corrupted/);
    expect(() => detectReferenceRegions({ width: 600, height: 600, data: [] })).toThrow(/512/);
  });
});
