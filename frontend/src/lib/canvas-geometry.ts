export type AffineMatrix = readonly [number, number, number, number, number, number];
export interface CanvasPoint { x: number; y: number; }
export interface ObjectBounds { left: number; top: number; width: number; height: number; }

const determinant = ([a, b, c, d]: AffineMatrix) => a * d - b * c;

export function transformPoint(point: CanvasPoint, [a, b, c, d, e, f]: AffineMatrix): CanvasPoint {
  if (![point.x, point.y, a, b, c, d, e, f].every(Number.isFinite)) throw new RangeError('Canvas coordinates and transforms must be finite');
  return { x: a * point.x + c * point.y + e, y: b * point.x + d * point.y + f };
}

export function invertTransform(matrix: AffineMatrix): AffineMatrix {
  const [a, b, c, d, e, f] = matrix;
  const det = determinant(matrix);
  if (!matrix.every(Number.isFinite) || Math.abs(det) < 1e-12) throw new RangeError('Canvas transform must be finite and invertible');
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/** Convert points relative to the rendered canvas into Fabric scene coordinates. */
export function screenToScene(point: CanvasPoint, displayScale: number, viewport: AffineMatrix): CanvasPoint {
  if (!Number.isFinite(displayScale) || displayScale <= 0) throw new RangeError('Display scale must be positive and finite');
  return transformPoint({ x: point.x / displayScale, y: point.y / displayScale }, invertTransform(viewport));
}

export function sceneToScreen(point: CanvasPoint, displayScale: number, viewport: AffineMatrix): CanvasPoint {
  if (!Number.isFinite(displayScale) || displayScale <= 0) throw new RangeError('Display scale must be positive and finite');
  const rendered = transformPoint(point, viewport);
  return { x: rendered.x * displayScale, y: rendered.y * displayScale };
}

/** Convert a screen-constant snap radius to scene units across CSS and Fabric zoom. */
export function snapThresholdInScene(screenPixels: number, displayScale: number, viewport: AffineMatrix): number {
  if (!Number.isFinite(screenPixels) || screenPixels < 0) throw new RangeError('Snap threshold must be non-negative and finite');
  const zoom = Math.hypot(viewport[0], viewport[1]);
  if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(displayScale) || displayScale <= 0) {
    throw new RangeError('Canvas zoom must be positive and finite');
  }
  return screenPixels / (zoom * displayScale);
}

/** Translate an object by a scene-space delta when its left/top live in a transformed group. */
export function sceneDeltaToParent(delta: CanvasPoint, parentTransform?: AffineMatrix | null): CanvasPoint {
  if (!parentTransform) return delta;
  const inverse = invertTransform(parentTransform);
  return { x: inverse[0] * delta.x + inverse[2] * delta.y, y: inverse[1] * delta.x + inverse[3] * delta.y };
}

/** Choose nearest edge/center alignment correction, with distances measured in scene units. */
export function findSnapCorrection(
  moving: ObjectBounds,
  target: ObjectBounds,
  threshold: number,
  options: { edges?: boolean; center?: boolean } = {},
): CanvasPoint | null {
  const { edges = true, center = true } = options;
  const candidatesX = [
    ...(edges ? [[target.left, moving.left], [target.left + target.width, moving.left],
      [target.left, moving.left + moving.width], [target.left + target.width, moving.left + moving.width]] : []),
    ...(center ? [[target.left + target.width / 2, moving.left + moving.width / 2]] : []),
  ];
  const candidatesY = [
    ...(edges ? [[target.top, moving.top], [target.top + target.height, moving.top],
      [target.top, moving.top + moving.height], [target.top + target.height, moving.top + moving.height]] : []),
    ...(center ? [[target.top + target.height / 2, moving.top + moving.height / 2]] : []),
  ];
  const nearest = (pairs: number[][]) => pairs.map(([targetPoint, movingPoint]) => targetPoint - movingPoint)
    .filter(delta => Math.abs(delta) > 1e-9 && Math.abs(delta) <= threshold).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
  const x = nearest(candidatesX);
  const y = nearest(candidatesY);
  return x === undefined && y === undefined ? null : { x: x ?? 0, y: y ?? 0 };
}
