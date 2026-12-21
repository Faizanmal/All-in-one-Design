/** Deterministic brand-policy compilation and node-level auditing. */
export interface CompiledBrandPolicy {
  systemId: string;
  lockColors: boolean;
  lockTypography: boolean;
  requireApproval: boolean;
  colors: string[];
  fonts: string[];
  errors: string[];
}

export interface BrandViolation {
  nodeId: string;
  nodePath: string;
  property: 'fill' | 'stroke' | 'fontFamily' | 'fontSize' | 'fontWeight';
  actual: string | number;
  allowed: string[];
  message: string;
}

type RecordValue = Record<string, unknown>;
const COLOR_PROPERTIES = ['fill', 'stroke'] as const;
const FONT_PROPERTIES = ['fontFamily'] as const;
const MAX_AUDIT_NODES = 100_000;

export function compileBrandPolicy(document: unknown): CompiledBrandPolicy | null {
  if (!isRecord(document)) return null;
  const pages = Array.isArray(document.pages) ? document.pages.filter(isRecord) : [];
  const sources = [document.brandKit, ...pages.map(page => page.brandKit)].filter(isRecord);
  if (sources.length === 0) return null;

  const first = sources[0];
  const systemIds = unique(sources.map(source => String(source.systemId ?? '')));
  const tokens = sources.flatMap(source => Array.isArray(source.tokens) ? source.tokens.filter(isRecord) : []);
  const enforcement = sources.reduce<RecordValue>((merged, source) => ({
    ...merged,
    ...(isRecord(source.enforcement) ? source.enforcement : {}),
  }), {});
  const colors = unique(tokens.filter(token => isColorToken(token)).flatMap(token => stringValues(token.value, ['hex', 'value', 'color'])));
  const fonts = unique(tokens.filter(token => isFontToken(token)).flatMap(token => stringValues(token.value, ['fontFamily', 'font_family', 'family', 'value'])));
  const lockColors = enforcement.lock_color_picker === true;
  const lockTypography = enforcement.lock_typography === true;
  const errors = [
    ...(!String(first.systemId ?? '').trim() ? ['Brand catalog has no stable system identifier.'] : []),
    ...(Array.isArray(document.pages) && document.pages.some(page => !isRecord(page)) ? ['Project contains malformed page data.'] : []),
    ...(systemIds.length > 1 ? ['Project pages reference different brand systems; apply one system consistently before generating or exporting.'] : []),
    ...(lockColors && colors.length === 0 ? ['Color locking is enabled but the catalog has no usable color tokens.'] : []),
    ...(lockTypography && fonts.length === 0 ? ['Typography locking is enabled but the catalog has no usable font tokens.'] : []),
  ];
  return {
    systemId: String(first.systemId ?? ''),
    lockColors,
    lockTypography,
    requireApproval: enforcement.require_approval === true,
    colors: colors.map(normalizeColor),
    fonts: fonts.map(value => value.trim().toLowerCase()),
    errors,
  };
}

export function auditBrandDocument(document: unknown, policy = compileBrandPolicy(document)): BrandViolation[] {
  if (!isRecord(document) || !policy) return [];
  const findings: BrandViolation[] = [];
  let checked = 0;
  const visit = (value: unknown, path: string, depth: number) => {
    if (!isRecord(value)) return;
    if (depth > 64) throw new Error('Design nesting exceeds the safe brand audit limit.');
    checked += 1;
    if (checked > MAX_AUDIT_NODES) throw new Error('Design exceeds the safe brand audit node limit.');
    const stableId = typeof value.id === 'string' || typeof value.id === 'number' ? String(value.id) : path;
    const props = isRecord(value.style) ? { ...value, ...value.style } : value;
    if (policy.lockColors) {
      for (const property of COLOR_PROPERTIES) {
        const actual = props[property];
        if (typeof actual === 'string' && !policy.colors.includes(normalizeColor(actual))) findings.push(violation(stableId, path, property, actual, policy.colors));
      }
    }
    if (policy.lockTypography) {
      for (const property of FONT_PROPERTIES) {
        const actual = props[property];
        if (typeof actual === 'string' && !policy.fonts.includes(actual.trim().toLowerCase())) findings.push(violation(stableId, path, property, actual, policy.fonts));
      }
    }
    if (Array.isArray(value.objects)) value.objects.forEach((child, index) => visit(child, `${path}.objects[${index}]`, depth + 1));
  };
  if (Array.isArray(document.pages)) {
    if (document.pages.some(page => !isRecord(page))) throw new Error('Project contains malformed page data; brand preflight cannot verify every node.');
    document.pages.forEach((page, index) => visit(page, `pages[${index}]`, 0));
  }
  else visit(document, 'objects', 0);
  return findings;
}

export function auditAIComponents(components: unknown, policy: CompiledBrandPolicy): BrandViolation[] {
  if (!Array.isArray(components)) return [];
  const findings: BrandViolation[] = [];
  components.forEach((raw, index) => {
    if (!isRecord(raw)) return;
    const path = `components[${index}]`;
    const id = typeof raw.id === 'string' || typeof raw.id === 'number' ? String(raw.id) : path;
    const style = isRecord(raw.style) ? raw.style : {};
    if (policy.lockColors) for (const property of COLOR_PROPERTIES) {
      const actual = style[property];
      if (typeof actual === 'string' && !policy.colors.includes(normalizeColor(actual))) findings.push(violation(id, path, property, actual, policy.colors));
    }
    if (policy.lockTypography && typeof style.fontFamily === 'string' && !policy.fonts.includes(style.fontFamily.trim().toLowerCase())) {
      findings.push(violation(id, path, 'fontFamily', style.fontFamily, policy.fonts));
    }
  });
  return findings;
}

/** Catch explicit hex/font requests that conflict with locked catalog entries before sending a prompt. */
export function findPromptPolicyConflicts(prompt: string, policy: CompiledBrandPolicy): string[] {
  const conflicts: string[] = [];
  if (policy.lockColors) {
    const requestedColors = prompt.match(/#[\da-f]{3,8}\b/gi) ?? [];
    for (const color of unique(requestedColors)) {
      if (!policy.colors.includes(normalizeColor(color))) conflicts.push(`Requested color ${color} is outside the locked brand palette.`);
    }
  }
  if (policy.lockTypography) {
    const requestedFonts = policy.fonts.length
      ? prompt.match(/(?:font|typeface)\s+(?:family\s+)?["']([^"']+)["']/gi) ?? []
      : [];
    for (const match of requestedFonts) {
      const font = match.replace(/^(?:font|typeface)\s+(?:family\s+)?["']/i, '').replace(/["']$/, '').trim();
      if (!policy.fonts.includes(font.toLowerCase())) conflicts.push(`Requested font “${font}” is outside the locked brand typography.`);
    }
  }
  return conflicts;
}

function violation(nodeId: string, nodePath: string, property: BrandViolation['property'], actual: string | number, allowed: string[]): BrandViolation {
  return { nodeId, nodePath, property, actual, allowed, message: `${property} “${actual}” is outside the locked brand tokens.` };
}
function isRecord(value: unknown): value is RecordValue { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function isColorToken(token: RecordValue): boolean { return /color/i.test(`${token.category} ${token.token_type}`); }
function isFontToken(token: RecordValue): boolean { return /font|typography/i.test(`${token.category} ${token.token_type}`); }
function stringValues(value: unknown, keys: string[]): string[] {
  if (typeof value === 'string') return [value];
  if (!isRecord(value)) return [];
  return keys.map(key => value[key]).filter((item): item is string => typeof item === 'string');
}
function unique(values: string[]): string[] { return [...new Set(values.map(value => value.trim()).filter(Boolean))]; }
function normalizeColor(value: string): string { return value.trim().toLowerCase(); }
