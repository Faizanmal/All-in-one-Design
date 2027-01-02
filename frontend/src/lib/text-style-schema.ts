export const TEXT_STYLE_SCHEMA_VERSION = 1 as const;

export type TextDirection = 'ltr' | 'rtl' | 'inherit';
export type TextAlignment = 'left' | 'center' | 'right' | 'justify';

export interface TextStyleV1 extends Record<string, unknown> {
  schema_version: typeof TEXT_STYLE_SCHEMA_VERSION;
  font_family: string;
  font_size_px: number;
  font_weight: string | number;
  font_style: 'normal' | 'italic';
  text_align: TextAlignment;
  line_height: number;
  letter_spacing: number;
  direction: TextDirection;
  underline: boolean;
  linethrough: boolean;
  overline: boolean;
}

export type DesignJson = Record<string, unknown>;

const isRecord = (value: unknown): value is DesignJson => Boolean(value && typeof value === 'object' && !Array.isArray(value));
function isJsonValue(value: unknown, ancestors: Set<object>, count: { value: number }, depth: number): boolean {
  count.value += 1;
  if (depth > 64 || count.value > 100_000) return false;
  // Fabric's object serializers can retain optional own-properties with an
  // undefined value. JSON omits those fields, so permit them during validation
  // and validate the normalized JSON representation below.
  if (value === undefined || value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (ancestors.has(value)) return false;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  ancestors.add(value);
  const entries = Array.isArray(value) ? value : Object.values(value);
  const valid = entries.every(item => isJsonValue(item, ancestors, count, depth + 1));
  ancestors.delete(value);
  return valid;
}
const finite = (value: unknown, fallback: number, min: number, max: number, field: string): number => {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new TypeError(`Invalid text style ${field}`);
  }
  return value;
};

/** Convert native Fabric text fields or canonical v1 style metadata to the versioned editor contract. */
export function normalizeTextStyle(value: unknown, legacy: DesignJson = {}): TextStyleV1 {
  const style = isRecord(value) ? value : {};
  if (style.schema_version !== undefined && style.schema_version !== TEXT_STYLE_SCHEMA_VERSION) {
    throw new TypeError(`Unsupported text style schema version: ${String(style.schema_version)}`);
  }
  const familyValue = style.font_family ?? legacy.fontFamily ?? legacy.font_family ?? 'Arial';
  if (typeof familyValue !== 'string' || !familyValue.trim() || familyValue.length > 256 || /[\u0000-\u001f\u007f]/.test(familyValue)) throw new TypeError('Invalid text style font family');
  const weight = style.font_weight ?? legacy.fontWeight ?? legacy.font_weight ?? 'normal';
  if (!(typeof weight === 'string' && weight.trim().length > 0 && weight.length <= 32) && !(typeof weight === 'number' && Number.isFinite(weight) && weight >= 1 && weight <= 1000)) {
    throw new TypeError('Invalid text style font weight');
  }
  const fontStyle = style.font_style ?? legacy.fontStyle ?? legacy.font_style ?? 'normal';
  if (fontStyle !== 'normal' && fontStyle !== 'italic') throw new TypeError('Invalid text style font style');
  const align = style.text_align ?? legacy.textAlign ?? legacy.text_align ?? 'left';
  if (!['left', 'center', 'right', 'justify'].includes(String(align))) throw new TypeError('Invalid text style alignment');
  const direction = style.direction ?? legacy.direction ?? 'ltr';
  if (!['ltr', 'rtl', 'inherit'].includes(String(direction))) throw new TypeError('Invalid text style direction');

  return {
    ...style,
    schema_version: TEXT_STYLE_SCHEMA_VERSION,
    font_family: familyValue.trim(),
    font_size_px: finite(style.font_size_px ?? legacy.fontSize ?? legacy.font_size_px, 16, 1, 4096, 'font size'),
    font_weight: weight,
    font_style: fontStyle,
    text_align: align as TextAlignment,
    line_height: finite(style.line_height ?? legacy.lineHeight ?? legacy.line_height, 1.16, 0.1, 10, 'line height'),
    letter_spacing: finite(style.letter_spacing ?? legacy.charSpacing ?? legacy.letter_spacing, 0, -100_000, 100_000, 'letter spacing'),
    direction: direction as TextDirection,
    underline: Boolean(style.underline ?? legacy.underline),
    linethrough: Boolean(style.linethrough ?? legacy.linethrough),
    overline: Boolean(style.overline ?? legacy.overline),
  };
}

export function toFabricTextProps(style: TextStyleV1): DesignJson {
  return {
    fontFamily: style.font_family,
    fontSize: style.font_size_px,
    fontWeight: style.font_weight,
    fontStyle: style.font_style,
    textAlign: style.text_align,
    lineHeight: style.line_height,
    charSpacing: style.letter_spacing,
    direction: style.direction,
    underline: style.underline,
    linethrough: style.linethrough,
    overline: style.overline,
  };
}

export function syncTextStyleFromFabric(value: unknown): TextStyleV1 {
  if (!isRecord(value)) throw new TypeError('Text object must be a JSON object');
  const previous = isRecord(value.text_style) ? value.text_style : {};
  return normalizeTextStyle({
    ...previous,
    font_family: value.fontFamily ?? previous.font_family,
    font_size_px: value.fontSize ?? previous.font_size_px,
    font_weight: value.fontWeight ?? previous.font_weight,
    font_style: value.fontStyle ?? previous.font_style,
    text_align: value.textAlign ?? previous.text_align,
    line_height: value.lineHeight ?? previous.line_height,
    letter_spacing: value.charSpacing ?? previous.letter_spacing,
    direction: value.direction ?? previous.direction,
    underline: value.underline ?? previous.underline,
    linethrough: value.linethrough ?? previous.linethrough,
    overline: value.overline ?? previous.overline,
  }, value);
}

export function addTextStyleMetadataToSvg(svg: string, document: unknown): string {
  const migrated = migrateTextDocumentToV1(document);
  const styles: TextStyleV1[] = [];
  const visit = (value: unknown) => {
    if (!isRecord(value)) return;
    if (typeof value.text === 'string') styles.push(normalizeTextStyle(value.text_style, value));
    if (Array.isArray(value.objects)) value.objects.forEach(visit);
  };
  if (Array.isArray(migrated.objects)) migrated.objects.forEach(visit);
  const metadata = JSON.stringify({ schema_version: TEXT_STYLE_SCHEMA_VERSION, text_styles: styles });
  const escaped = metadata.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return svg.replace(/(<svg\b[^>]*>)/i, root => `${root}<metadata id="editable-text-style-schema">${escaped}</metadata>`);
}

function adaptObject(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const object = { ...value };
  // Fabric 7 defaults missing origins to center. Older documents and this
  // editor's placement model use left/top coordinates, so make that contract
  // explicit when migrating legacy JSON. Preserve intentional saved origins.
  if (typeof object.type === 'string') {
    if (!['left', 'center', 'right'].includes(String(object.originX))) object.originX = 'left';
    if (!['top', 'center', 'bottom'].includes(String(object.originY))) object.originY = 'top';
  }
  if (Array.isArray(object.objects)) object.objects = object.objects.map(adaptObject);
  const textLike = typeof object.text === 'string' || ['text', 'i-text', 'textbox'].includes(String(object.type).toLowerCase());
  if (textLike) {
    const style = normalizeTextStyle(object.text_style, object);
    Object.assign(object, toFabricTextProps(style), { text_style: style });
  }
  return object;
}

/** Migrate legacy Fabric JSON to v1 without flattening text, deleting unknown fields, or changing requested fonts. */
export function migrateTextDocumentToV1(input: unknown): DesignJson {
  if (!isRecord(input)) throw new TypeError('Text document must be a JSON object');
  let encoded: string | undefined;
  try { encoded = JSON.stringify(input); } catch { throw new TypeError('Text document is not valid JSON'); }
  if (!encoded || encoded.length * 3 > 20 * 1024 * 1024 || !isJsonValue(input, new Set(), { value: 0 }, 0)) {
    throw new TypeError('Text document is malformed or exceeds safe limits');
  }
  const document = JSON.parse(encoded) as DesignJson;
  if (document.objects !== undefined && !Array.isArray(document.objects)) throw new TypeError('Text document objects must be an array');
  if (Array.isArray(document.objects)) document.objects = document.objects.map(adaptObject);
  document.text_style_schema_version = TEXT_STYLE_SCHEMA_VERSION;
  return document;
}

export interface FontFaceSetCheck {
  check(font: string, text?: string): boolean;
}

/** Detect missing requested families; this never mutates Fabric's family field, so fallback rendering stays editable. */
export function findMissingTextFonts(document: unknown, fontSet?: FontFaceSetCheck): string[] {
  if (!fontSet || !isRecord(document) || !Array.isArray(document.objects)) return [];
  const missing = new Set<string>();
  const visit = (value: unknown) => {
    if (!isRecord(value)) return;
    if (typeof value.text === 'string') {
      const family = typeof value.fontFamily === 'string' ? value.fontFamily : 'Arial';
      const size = typeof value.fontSize === 'number' && Number.isFinite(value.fontSize) ? value.fontSize : 16;
      try {
        if (!fontSet.check(`${size}px "${family.replaceAll('"', '')}"`, value.text || ' ')) missing.add(family);
      } catch {
        missing.add(family);
      }
    }
    if (Array.isArray(value.objects)) value.objects.forEach(visit);
  };
  document.objects.forEach(visit);
  return [...missing];
}
