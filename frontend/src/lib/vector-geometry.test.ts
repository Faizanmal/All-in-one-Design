import { describe, expect, it } from 'vitest';
import { replaceVectorLayer, svgToVectorPath, transformVectorPath, validateVectorPath, vectorPathToSvg, type VectorPathGeometry } from '@/lib/vector-geometry';

const closedPath: VectorPathGeometry & { fill: string; stroke: string } = {
  id: 'bow-tie', closed: true, fill: '#f00', stroke: '#111',
  points: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 }],
};
const openCurve: VectorPathGeometry = {
  id: 'curve', closed: false,
  points: [{ x: 1, y: 2, handleOut: { x: 3, y: 4 } }, { x: 8, y: 9, handleIn: { x: 6, y: 7 } }],
};

describe('editable vector geometry', () => {
  it('applies affine transforms to vertices and bezier handles without losing metadata', () => {
    const transformed = transformVectorPath(openCurve, [2, 0, 0, 3, 5, -1]);
    expect(transformed.points).toEqual([
      { x: 7, y: 5, handleOut: { x: 11, y: 11 } },
      { x: 21, y: 26, handleIn: { x: 17, y: 20 } },
    ]);
    expect(transformed.closed).toBe(false);
    const restored = transformVectorPath(transformed, [0.5, 0, 0, 1 / 3, -2.5, 1 / 3]);
    restored.points.forEach((point, index) => {
      expect(point.x).toBeCloseTo(openCurve.points[index].x, 10);
      expect(point.y).toBeCloseTo(openCurve.points[index].y, 10);
    });
    expect(openCurve.points[0].x).toBe(1);
  });

  it('roundtrips closed/open paths and cubic handles through SVG path data', () => {
    const closedSvg = vectorPathToSvg(closedPath);
    const curveSvg = vectorPathToSvg(openCurve);
    expect(closedSvg.endsWith('Z')).toBe(true);
    expect(curveSvg).toContain(' C ');
    expect(svgToVectorPath(closedSvg, 'restored-closed')).toMatchObject({ id: 'restored-closed', closed: true, points: closedPath.points });
    expect(svgToVectorPath(curveSvg, 'restored-open')).toMatchObject({ id: 'restored-open', closed: false, points: openCurve.points });
  });

  it('preserves self-intersections as authored geometry without silently resolving them', () => {
    const restored = svgToVectorPath(vectorPathToSvg(closedPath));
    expect(restored.points).toEqual(closedPath.points);
    expect(vectorPathToSvg(restored)).toBe(vectorPathToSvg(closedPath));
  });

  it('property-checks deterministic bounded affine roundtrips over randomized open and closed paths', () => {
    let seed = 7301;
    const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    for (let run = 0; run < 150; run += 1) {
      const closed = run % 2 === 0;
      const count = closed ? 3 + Math.floor(random() * 8) : 2 + Math.floor(random() * 8);
      const path: VectorPathGeometry = {
        id: `random-${run}`, closed,
        points: Array.from({ length: count }, () => ({ x: Math.round(random() * 500), y: Math.round(random() * 500) })),
      };
      const matrix = [1 + random() * 3, random() - 0.5, random() - 0.5, 1 + random() * 3, random() * 30, random() * 30] as const;
      const next = transformVectorPath(path, matrix);
      const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2];
      const inverse: VectorTransformTuple = [matrix[3] / determinant, -matrix[1] / determinant, -matrix[2] / determinant, matrix[0] / determinant, (matrix[2] * matrix[5] - matrix[3] * matrix[4]) / determinant, (matrix[1] * matrix[4] - matrix[0] * matrix[5]) / determinant];
      const roundtrip = transformVectorPath(next, inverse);
      expect(next.closed).toBe(closed);
      expect(svgToVectorPath(vectorPathToSvg(path)).points).toEqual(path.points);
      roundtrip.points.forEach((point, index) => {
        expect(point.x).toBeCloseTo(path.points[index].x, 8);
        expect(point.y).toBeCloseTo(path.points[index].y, 8);
      });
    }
  });

  it('rejects corrupted, underspecified, unsupported and unbounded input', () => {
    expect(() => validateVectorPath({ ...closedPath, points: [{ x: 1, y: 2 }] })).toThrow(/three points/);
    expect(() => transformVectorPath(openCurve, [1, 0, 0, 1, Number.NaN, 0])).toThrow(/bounded/);
    expect(() => svgToVectorPath('M 0 0 A 2 2 0 0 0 4 4')).toThrow(/unsupported/);
    expect(() => svgToVectorPath('M 0 0 L 1000001 2')).toThrow(/unbounded/);
    expect(() => svgToVectorPath('')).toThrow(/missing/);
  });

  it('edits only vector_paths and preserves other design data and unrelated elements', () => {
    const document = { objects: [{ id: 'shape-1', fill: '#f00' }], whiteboard_elements: [{ id: 'note-1', text: 'keep' }], custom: { future: true }, vector_paths: [closedPath] };
    const updated = replaceVectorLayer(document, [openCurve]);
    expect(updated.vector_paths).toEqual([openCurve]);
    expect(updated.objects).toEqual(document.objects);
    expect(updated.whiteboard_elements).toEqual(document.whiteboard_elements);
    expect(updated.custom).toEqual(document.custom);
    expect(updated.vector_paths).not.toBe(document.vector_paths);
  });
});

type VectorTransformTuple = readonly [number, number, number, number, number, number];
