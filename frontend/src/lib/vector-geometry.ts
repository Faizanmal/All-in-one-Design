/** Editable vector path geometry. Coordinates and handles are absolute design pixels. */
export interface VectorPoint { x: number; y: number; handleIn?: VectorPoint; handleOut?: VectorPoint; cornerRadius?: number }
export interface VectorPathGeometry { id: string; points: VectorPoint[]; closed: boolean }
export type VectorTransform = readonly [number, number, number, number, number, number];
const MAX_POINTS = 50_000;
const MAX_COORD = 1_000_000;

export function transformVectorPath<T extends VectorPathGeometry>(path: T, matrix: VectorTransform): T {
  validateVectorPath(path);
  if (!Array.isArray(matrix) || matrix.length !== 6 || !matrix.every(Number.isFinite) || matrix.some((value) => Math.abs(value) > MAX_COORD)) throw new Error('Transform must contain six bounded finite values');
  const [a, b, c, d, e, f] = matrix;
  const point = (value: VectorPoint): VectorPoint => ({ ...value, x: a * value.x + c * value.y + e, y: b * value.x + d * value.y + f });
  return {
    ...path,
    points: path.points.map((vertex) => ({
      ...point(vertex),
      ...(vertex.handleIn ? { handleIn: point(vertex.handleIn) } : {}),
      ...(vertex.handleOut ? { handleOut: point(vertex.handleOut) } : {}),
    })),
  };
}

export function validateVectorPath(path: VectorPathGeometry): void {
  if (!path || typeof path.id !== 'string' || !path.id || !Array.isArray(path.points) || path.points.length > MAX_POINTS || typeof path.closed !== 'boolean') throw new Error('Malformed vector path');
  for (const point of path.points) {
    for (const vertex of [point, point.handleIn, point.handleOut].filter(Boolean) as VectorPoint[]) {
      if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y) || Math.abs(vertex.x) > MAX_COORD || Math.abs(vertex.y) > MAX_COORD) throw new Error('Vector point is invalid or unbounded');
    }
    if (point.cornerRadius !== undefined && (!Number.isFinite(point.cornerRadius) || point.cornerRadius < 0 || point.cornerRadius > MAX_COORD)) throw new Error('Vector corner radius is invalid');
  }
  if (path.closed && path.points.length < 3) throw new Error('Closed paths need at least three points');
  if (!path.closed && path.points.length < 2) throw new Error('Open paths need at least two points');
}

/** Replaces only the vector layer, leaving every unrelated design-data key untouched. */
export function replaceVectorLayer<T extends Record<string, unknown>>(designData: T, paths: VectorPathGeometry[]): T & { vector_paths: VectorPathGeometry[] } {
  if (!designData || typeof designData !== 'object' || Array.isArray(designData) || !Array.isArray(paths)) throw new Error('Invalid design data or vector layer');
  paths.forEach(validateVectorPath);
  return { ...designData, vector_paths: paths.map((path) => structuredClone(path)) };
}

export function vectorPathToSvg(path: VectorPathGeometry): string {
  validateVectorPath(path);
  const [first, ...rest] = path.points;
  let data = `M ${num(first.x)} ${num(first.y)}`;
  for (let index = 0; index < rest.length; index += 1) {
    const previous = path.points[index];
    const current = rest[index];
    if (previous.handleOut && current.handleIn) data += ` C ${num(previous.handleOut.x)} ${num(previous.handleOut.y)} ${num(current.handleIn.x)} ${num(current.handleIn.y)} ${num(current.x)} ${num(current.y)}`;
    else data += ` L ${num(current.x)} ${num(current.y)}`;
  }
  if (path.closed) data += ' Z';
  return data;
}

/** Round-trip the supported M/L/C/Z editable subset. Unsupported SVG commands fail explicitly. */
export function svgToVectorPath(data: string, id = 'imported-path'): VectorPathGeometry {
  if (typeof data !== 'string' || data.length > 1_000_000) throw new Error('SVG path data is missing or too large');
  if (!data.trim()) throw new Error('SVG path data is missing');
  const tokens = data.match(/[MLCZmlcz]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g) || [];
  const remainder = data.replace(/[MLCZmlcz]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?|[\s,]/g, '');
  if (!tokens.length || remainder) throw new Error('SVG path contains unsupported or malformed commands');
  const points: VectorPoint[] = [];
  let index = 0;
  let command = '';
  let closed = false;
  const read = () => {
    const value = Number(tokens[index++]);
    if (!Number.isFinite(value) || Math.abs(value) > MAX_COORD) throw new Error('SVG coordinate is invalid or unbounded');
    return value;
  };
  while (index < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[index])) command = tokens[index++];
    const upper = command.toUpperCase();
    if (upper === 'Z') { closed = true; command = ''; continue; }
    const relative = command !== upper;
    const offset = () => relative && points.length ? points[points.length - 1] : { x: 0, y: 0 };
    if (upper === 'M' || upper === 'L') {
      const base = upper === 'M' ? { x: 0, y: 0 } : offset();
      points.push({ x: base.x + read(), y: base.y + read() });
      command = relative ? 'l' : 'L';
    } else if (upper === 'C') {
      const base = offset();
      const c1 = { x: base.x + read(), y: base.y + read() };
      const c2 = { x: base.x + read(), y: base.y + read() };
      const end = { x: base.x + read(), y: base.y + read() };
      if (!points.length) throw new Error('SVG cubic segment requires a starting point');
      points[points.length - 1] = { ...points[points.length - 1], handleOut: c1 };
      points.push({ ...end, handleIn: c2 });
    } else throw new Error(`SVG command ${command || '(missing)'} is unsupported`);
  }
  const path = { id, points, closed };
  validateVectorPath(path);
  return path;
}

function num(value: number): string { return Number(value.toFixed(6)).toString(); }
