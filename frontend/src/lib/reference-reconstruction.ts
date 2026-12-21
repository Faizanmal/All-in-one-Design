export type ReferenceRegionKind = 'text' | 'shape';

export interface ReferenceRegion {
  id: string;
  kind: ReferenceRegionKind;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  confidence?: number;
  origin?: 'detected' | 'manual';
}

export interface ReferenceDimensions { width: number; height: number; }
export interface ReferencePixels extends ReferenceDimensions { data: ArrayLike<number>; }

/** Local, conservative foreground-region proposal. This detects contrast blocks, not text or semantics. */
export function detectReferenceRegions(image: ReferencePixels, sourceId = 'reference'): ReferenceRegion[] {
  const { width, height } = validateReferenceDimensions(image);
  if (width * height > 512 * 512) throw new Error('Scale reference pixels to 512 × 512 or smaller before local detection.');
  if (!image.data || image.data.length !== width * height * 4) throw new Error('Reference pixels are missing or corrupted.');
  const gridWidth = width;
  const gridHeight = height;
  const colorAt = (x: number, y: number) => {
    const offset = (y * width + x) * 4;
    return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
  };
  const corners = [colorAt(0, 0), colorAt(width - 1, 0), colorAt(0, height - 1), colorAt(width - 1, height - 1)];
  const background = [0, 1, 2].map(channel => corners.reduce((total, color) => total + color[channel], 0) / corners.length);
  const active = new Uint8Array(gridWidth * gridHeight);
  for (let y = 0; y < gridHeight; y += 1) {
    for (let x = 0; x < gridWidth; x += 1) {
      const pixel = colorAt(x, y);
      const distance = Math.hypot(pixel[0] - background[0], pixel[1] - background[1], pixel[2] - background[2]);
      if (distance > 72) active[y * gridWidth + x] = 1;
    }
  }

  // Join nearby glyphs/edges with a one-cell dilation, then report the original ink bounds.
  const visited = new Uint8Array(active.length);
  const groups: Array<{ minX: number; minY: number; maxX: number; maxY: number; area: number }> = [];
  for (let y = 0; y < gridHeight; y += 1) for (let x = 0; x < gridWidth; x += 1) {
    const start = y * gridWidth + x;
    if (!active[start] || visited[start]) continue;
    const queue = [start]; visited[start] = 1;
    let minX = x; let maxX = x; let minY = y; let maxY = y; let area = 0;
    while (queue.length) {
      const current = queue.pop()!;
      const cx = current % gridWidth; const cy = Math.floor(current / gridWidth);
      minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minY = Math.min(minY, cy); maxY = Math.max(maxY, cy); area += 1;
      for (let ny = Math.max(0, cy - 1); ny <= Math.min(gridHeight - 1, cy + 1); ny += 1) {
        for (let nx = Math.max(0, cx - 1); nx <= Math.min(gridWidth - 1, cx + 1); nx += 1) {
          const neighbor = ny * gridWidth + nx;
          if (active[neighbor] && !visited[neighbor]) { visited[neighbor] = 1; queue.push(neighbor); }
        }
      }
    }
    const regionWidth = maxX - minX + 1; const regionHeight = maxY - minY + 1;
    const coverage = (regionWidth * regionHeight) / (width * height);
    if (area < 6 || coverage > 0.7) continue;
    groups.push({ minX, minY, maxX, maxY, area });
  }
  groups.sort((a, b) => a.minY - b.minY || a.minX - b.minX);
  return groups.slice(0, 80).map((group, index) => ({
    id: `${sourceId}-detected-${index + 1}`, kind: 'shape', origin: 'detected', confidence: 0.35,
    x: group.minX, y: group.minY, width: group.maxX - group.minX + 1, height: group.maxY - group.minY + 1,
  }));
}

export function renderDetectionOverlay(regions: ReferenceRegion[], dimensions: ReferenceDimensions): string {
  const { width, height } = validateReferenceDimensions(dimensions);
  const boxes = regions.map(region => {
    const safe = normalizeRegion(region, { width, height });
    return `<rect data-region="${safe.id}" x="${safe.x}" y="${safe.y}" width="${safe.width}" height="${safe.height}" fill="#3b82f633" stroke="#1d4ed8" stroke-width="1"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Low confidence region suggestions">${boxes}</svg>`;
}

export function validateReferenceDimensions(value: unknown): ReferenceDimensions {
  if (!value || typeof value !== 'object') throw new Error('Reference image is missing or unreadable.');
  const { width, height } = value as Record<string, unknown>;
  if (!Number.isFinite(width) || !Number.isFinite(height) || (width as number) < 1 || (height as number) < 1 || (width as number) > 12000 || (height as number) > 12000) {
    throw new Error('Reference dimensions are invalid or exceed the 12000 px limit.');
  }
  return { width: width as number, height: height as number };
}

export function normalizeRegion(region: ReferenceRegion, canvas: ReferenceDimensions): ReferenceRegion {
  const x = Math.max(0, Math.min(canvas.width, region.x));
  const y = Math.max(0, Math.min(canvas.height, region.y));
  const width = Math.max(1, Math.min(canvas.width - x, region.width));
  const height = Math.max(1, Math.min(canvas.height - y, region.height));
  return { ...region, x, y, width, height, text: region.kind === 'text' ? (region.text || '') : undefined };
}

export function buildReconstructedDocument(regions: ReferenceRegion[], dimensions: ReferenceDimensions, sourceName: string) {
  const safeDimensions = validateReferenceDimensions(dimensions);
  const normalized = regions.map(region => normalizeRegion(region, safeDimensions));
  if (normalized.length === 0) throw new Error('Add at least one corrected region before opening the editor.');
  return {
    components: normalized.map((region, index) => region.kind === 'text'
      ? { id: region.id, type: 'text', left: region.x, top: region.y, width: region.width, height: region.height, text: region.text || 'Replace with your text', fontSize: Math.max(12, Math.round(region.height * 0.55)), fill: '#1f2937', editable: true, z_index: index }
      : { id: region.id, type: 'rect', left: region.x, top: region.y, width: region.width, height: region.height, fill: '#dbeafe', stroke: '#2563eb', strokeWidth: 2, editable: true, z_index: index }),
    metadata: {
      source: 'reference-to-design-local-region-reconstruction',
      reference_filename: sourceName.slice(0, 255),
      reference_image_embedded: false,
      detection_status: normalized.some(region => region.origin === 'detected') ? 'local_contrast_low_confidence' : 'manual_low_confidence',
      provenance_note: 'Reference image was used locally as a visual guide and was not embedded. Contrast-based region suggestions are uncertain and require creator review; no OCR or semantic model detection is claimed.',
    },
  };
}
