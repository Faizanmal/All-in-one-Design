/** Versioned, editable brand-token application for Fabric documents. */
export const BRAND_KIT_SCHEMA_VERSION = 1 as const;

export interface BrandToken {
  id?: string | number;
  name: string;
  category: string;
  token_type: string;
  value: unknown;
  description?: string;
  group?: string;
  is_deprecated?: boolean;
}

export interface BrandSystem {
  id: string | number;
  name: string;
  version: string;
  tokens: BrandToken[];
  enforcement?: {
    lock_color_picker?: boolean;
    lock_typography?: boolean;
    require_approval?: boolean;
  };
}

export interface BrandApplyResult {
  designData: Record<string, unknown>;
  pageCount: number;
  boundObjectCount: number;
  missingAssetIds: string[];
}

const MAX_ITEMS = 100_000;

export function applyBrandSystem(
  source: Record<string, unknown>,
  system: BrandSystem,
  availableAssetIds?: ReadonlySet<string>,
): BrandApplyResult {
  if (!isRecord(source) || !system || (typeof system.id !== 'string' && typeof system.id !== 'number') || !String(system.id) || !Array.isArray(system.tokens)) {
    throw new Error('Invalid project document or brand system');
  }
  if (system.tokens.length > MAX_ITEMS) throw new Error('Brand token catalog is too large');
  const catalog = normalizeCatalog(system.tokens);
  const missingAssetIds = new Set<string>();
  let boundObjectCount = 0;
  const applyToPage = (page: Record<string, unknown>) => {
    const nextObjects = Array.isArray(page.objects)
      ? page.objects.map((object) => {
        const result = applyObject(object, catalog, availableAssetIds, missingAssetIds, 0);
        boundObjectCount += result.bound;
        return result.object;
      })
      : page.objects;
    return {
      ...page,
      ...(Array.isArray(page.objects) ? { objects: nextObjects } : {}),
      brandKit: {
        schemaVersion: BRAND_KIT_SCHEMA_VERSION,
        systemId: String(system.id),
        name: system.name,
        version: system.version,
        tokens: system.tokens.map((token) => ({ ...token })),
        enforcement: system.enforcement ? { ...system.enforcement } : undefined,
      },
    };
  };

  let designData: Record<string, unknown>;
  let pageCount: number;
  if (Array.isArray(source.pages)) {
    if (source.pages.length > 10_000 || source.pages.some((page) => !isRecord(page))) throw new Error('Project pages are malformed or exceed the supported limit');
    pageCount = source.pages.length;
    designData = { ...source, pages: source.pages.map((page) => applyToPage(page as Record<string, unknown>)) };
  } else {
    // Legacy projects store one Fabric canvas at the document root.
    pageCount = 1;
    const next = applyToPage(source);
    designData = { ...source, objects: next.objects, brandKit: next.brandKit };
  }

  return { designData, pageCount, boundObjectCount, missingAssetIds: [...missingAssetIds].sort() };
}

function normalizeCatalog(tokens: BrandToken[]): Map<string, BrandToken> {
  const catalog = new Map<string, BrandToken>();
  for (const token of tokens) {
    if (!isRecord(token) || typeof token.name !== 'string' || !token.name.trim() || typeof token.category !== 'string' || typeof token.token_type !== 'string' || token.is_deprecated) continue;
    const keys = [token.name, `${token.category}.${token.name}`, token.group ? `${token.group}.${token.name}` : ''];
    for (const key of keys) if (key) catalog.set(key, token);
  }
  return catalog;
}

function applyObject(
  value: unknown,
  catalog: Map<string, BrandToken>,
  availableAssets: ReadonlySet<string> | undefined,
  missingAssets: Set<string>,
  depth: number,
): { object: unknown; bound: number } {
  if (!isRecord(value)) return { object: value, bound: 0 };
  if (depth > 64) throw new Error('Canvas group nesting exceeds the safe limit');
  let bound = 0;
  const next: Record<string, unknown> = { ...value };
  const bindings = value.brandTokenBindings;
  if (isRecord(bindings)) {
    for (const [property, tokenKey] of Object.entries(bindings)) {
      if (!['fill', 'stroke', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'charSpacing'].includes(property) || typeof tokenKey !== 'string') continue;
      const token = catalog.get(tokenKey);
      if (!token) continue;
      const resolved = resolveTokenValue(token, property);
      if (resolved !== undefined) {
        next[property] = resolved;
        bound += 1;
      }
    }
  }

  const assetId = readAssetId(value);
  if (assetId && availableAssets && !availableAssets.has(assetId)) {
    missingAssets.add(assetId);
    // Keep the original src / reference so the user can relink or restore the asset.
    next.asset_recovery = { status: 'missing', assetId, message: 'Asset is unavailable. Original reference was preserved.' };
  } else if (assetId && availableAssets?.has(assetId) && isRecord(value.asset_recovery)) {
    next.asset_recovery = { ...value.asset_recovery, status: 'available' };
  }

  if (Array.isArray(value.objects)) {
    if (value.objects.length > MAX_ITEMS) throw new Error('Canvas object list is too large');
    next.objects = value.objects.map((child) => {
      const result = applyObject(child, catalog, availableAssets, missingAssets, depth + 1);
      bound += result.bound;
      return result.object;
    });
  }
  return { object: next, bound };
}

function resolveTokenValue(token: BrandToken, property: string): unknown {
  const value = token.value;
  if (typeof value === 'string' || typeof value === 'number') return value;
  if (!isRecord(value)) return undefined;
  const candidates = property === 'fill' || property === 'stroke'
    ? ['hex', 'value', 'color']
    : property === 'fontFamily' ? ['fontFamily', 'font_family', 'family', 'value']
      : property === 'fontSize' ? ['fontSize', 'font_size_px', 'size', 'value']
        : property === 'fontWeight' ? ['fontWeight', 'font_weight', 'weight', 'value']
          : property === 'lineHeight' ? ['lineHeight', 'line_height', 'value']
            : ['charSpacing', 'letter_spacing', 'value'];
  return candidates.map((key) => value[key]).find((candidate) => typeof candidate === 'string' || typeof candidate === 'number');
}

function readAssetId(value: Record<string, unknown>): string | null {
  const ref = isRecord(value.asset_ref) ? value.asset_ref.id : undefined;
  const id = value.asset_id ?? ref;
  return (typeof id === 'string' || typeof id === 'number') && String(id) ? String(id) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
