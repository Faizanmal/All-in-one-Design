export type LogoBackground = 'transparent' | 'light' | 'dark';

export interface LogoConceptData {
  components: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

export interface LogoSvgResult {
  svg: string;
  unsupported: number;
  adjustedColors: number;
}

const escapeXml = (value: unknown) => String(value ?? '').replace(/[<>&'\"]/g, (char) => ({
  '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;',
}[char] || char));

const number = (value: unknown, fallback = 0) => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? Math.max(-100000, Math.min(100000, parsed)) : fallback;
};

const color = (value: unknown, fallback = '#111827') => {
  const candidate = String(value ?? '').trim();
  return /^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(candidate) ? candidate : fallback;
};

function luminance(hex: string) {
  const h = hex.slice(1);
  const full = h.length === 3 ? [...h].map((part) => part + part).join('') : h;
  const rgb = [0, 2, 4].map((index) => parseInt(full.slice(index, index + 2), 16) / 255)
    .map((part) => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

export function contrastRatio(foreground: string, background: string) {
  const values = [luminance(color(foreground)), luminance(color(background))].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

function fillForContext(raw: unknown, background: LogoBackground, text: boolean) {
  const base = color(raw);
  if (background === 'transparent') return { fill: base, adjusted: false };
  const canvas = background === 'dark' ? '#111827' : '#FFFFFF';
  const minimum = text ? 4.5 : 3;
  if (contrastRatio(base, canvas) >= minimum) return { fill: base, adjusted: false };
  const black = contrastRatio('#111827', canvas);
  const white = contrastRatio('#FFFFFF', canvas);
  return { fill: black > white ? '#111827' : '#FFFFFF', adjusted: true };
}

function dimensions(concept: LogoConceptData) {
  const metadata = concept.metadata || {};
  const width = Math.max(1, Math.min(8192, number(metadata.canvas_width, 1024)));
  const height = Math.max(1, Math.min(8192, number(metadata.canvas_height, 1024)));
  return { width, height };
}

function componentSvg(component: Record<string, unknown>, background: LogoBackground) {
  const position = (component.position || {}) as Record<string, unknown>;
  const size = (component.size || {}) as Record<string, unknown>;
  const style = (component.style || {}) as Record<string, unknown>;
  const x = number(position.x);
  const y = number(position.y);
  const width = Math.max(0, number(size.width));
  const height = Math.max(0, number(size.height));
  const kind = String(component.type || '').toLowerCase();
  const subtype = String(component.subtype || '').toLowerCase();
  const opacity = Math.max(0, Math.min(1, number(style.opacity, 1)));
  const rotation = number(style.rotation);
  const transform = rotation ? ` transform="rotate(${rotation} ${x + width / 2} ${y + height / 2})"` : '';
  const text = kind === 'text' || subtype === 'wordmark' || subtype === 'tagline';
  const selectedFill = fillForContext(style.fill || style.color, background, text);
  let markup = '';

  if (subtype === 'background' || kind === 'background') return { markup, supported: true, adjusted: false };
  if (kind === 'text' || subtype === 'wordmark' || subtype === 'tagline') {
    const align = String(style.textAlign || 'left');
    const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start';
    const tx = align === 'center' ? x + width / 2 : align === 'right' ? x + width : x;
    const family = String(style.fontFamily || 'Inter, Arial, sans-serif').replace(/[^\w ,.-]/g, '');
    markup = `<text x="${tx}" y="${y}" dominant-baseline="hanging" text-anchor="${anchor}" font-family="${escapeXml(family)}" font-size="${Math.max(1, number(style.fontSize, 16))}" font-weight="${escapeXml(style.fontWeight || 'normal')}" fill="${selectedFill.fill}" opacity="${opacity}"${transform}>${escapeXml(component.content)}</text>`;
  } else if (kind === 'circle' || subtype === 'circle' || subtype === 'ellipse') {
    markup = `<ellipse cx="${x + width / 2}" cy="${y + height / 2}" rx="${width / 2}" ry="${height / 2}" fill="${selectedFill.fill}" opacity="${opacity}"${transform}/>`;
  } else if (kind === 'shape' && subtype === 'triangle') {
    markup = `<polygon points="${x + width / 2},${y} ${x + width},${y + height} ${x},${y + height}" fill="${selectedFill.fill}" opacity="${opacity}"${transform}/>`;
  } else if (['rectangle', 'rect', 'container'].includes(kind)) {
    const radius = Math.max(0, number(style.borderRadius));
    const stroke = style.stroke ? ` stroke="${color(style.stroke)}" stroke-width="${Math.max(0, number(style.strokeWidth))}"` : '';
    markup = `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${selectedFill.fill}" opacity="${opacity}"${stroke}${transform}/>`;
  } else {
    return { markup: '', supported: false, adjusted: false };
  }
  return { markup, supported: true, adjusted: selectedFill.adjusted };
}

export function buildLogoSvg(concept: LogoConceptData, background: LogoBackground = 'transparent'): LogoSvgResult {
  if (concept?.metadata?.status === 'fallback') throw new Error('Fallback results cannot be exported as a logo.');
  if (!concept || !Array.isArray(concept.components) || !concept.components.length) {
    throw new Error('A generated editable logo concept is required.');
  }
  const { width, height } = dimensions(concept);
  let unsupported = 0;
  let adjustedColors = 0;
  const parts: string[] = [];
  if (background !== 'transparent') {
    parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${background === 'dark' ? '#111827' : '#FFFFFF'}"/>`);
  }
  for (const component of [...concept.components].sort((a, b) => number(a.layer) - number(b.layer))) {
    const rendered = componentSvg(component, background);
    if (!rendered.supported) unsupported += 1;
    else parts.push(rendered.markup);
    adjustedColors += Number(rendered.adjusted);
  }
  const metadata = {
    asset: 'editable-vector-logo',
    source: 'AI-generated semantic brief composed as SVG shapes and live text',
    font: 'Font is not embedded; installed Inter/Arial/system fallback will be used',
    fontLicense: 'No font file is distributed in this SVG; verify the license for any font you embed later',
    trademark: 'Trademark clearance is not included; verify brand name and mark rights before commercial use',
    background,
    unsupportedElementsOmitted: unsupported,
  };
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img"><title>${escapeXml(concept.metadata?.brand || 'Editable logo concept')}</title><metadata>${escapeXml(JSON.stringify(metadata))}</metadata>${parts.join('')}</svg>`,
    unsupported,
    adjustedColors,
  };
}

export function buildLogoSymbolSvg(concept: LogoConceptData, size: 16 | 24 | 32, background: LogoBackground = 'transparent') {
  const metadata = concept.metadata || {};
  const mark = String(metadata.style || 'abstract');
  const palette = Array.isArray(metadata.color_palette) ? metadata.color_palette.map((entry) => color(entry)) : ['#0F172A', '#64748B', '#FFFFFF'];
  const bg = background === 'transparent' ? null : background === 'dark' ? '#111827' : '#FFFFFF';
  const primary = fillForContext(palette[0], background, false).fill;
  const secondary = fillForContext(palette[1] || palette[0], background, false).fill;
  const pad = Math.max(1, Math.round(size * 0.1));
  const extent = size - pad * 2;
  let shape = '';
  if (mark === 'circle') {
    shape = `<circle cx="${size / 2}" cy="${size / 2}" r="${extent / 2}" fill="${primary}"/><circle cx="${size / 2}" cy="${size / 2}" r="${extent * 0.29}" fill="${secondary}"/>`;
  } else if (mark === 'mountain') {
    shape = `<path d="M ${pad} ${size - pad} L ${size * 0.43} ${pad} L ${size * 0.76} ${size - pad} Z" fill="${primary}"/><path d="M ${size * 0.43} ${size - pad} L ${size * 0.68} ${size * 0.34} L ${size - pad} ${size - pad} Z" fill="${secondary}"/>`;
  } else if (mark === 'hexagon') {
    shape = `<path d="M ${size / 2} ${pad} L ${size - pad} ${size * 0.28} L ${size - pad} ${size * 0.72} L ${size / 2} ${size - pad} L ${pad} ${size * 0.72} L ${pad} ${size * 0.28} Z" fill="${primary}"/><circle cx="${size / 2}" cy="${size / 2}" r="${extent * 0.2}" fill="${secondary}"/>`;
  } else if (mark === 'letter') {
    const initial = escapeXml(String(metadata.brand || 'B').trim().slice(0, 1).toUpperCase());
    shape = `<circle cx="${size / 2}" cy="${size / 2}" r="${extent / 2}" fill="${primary}"/><text x="${size / 2}" y="${size / 2}" text-anchor="middle" dominant-baseline="central" font-family="Inter, Arial, sans-serif" font-size="${Math.round(extent * 0.68)}" font-weight="700" fill="${secondary}">${initial}</text>`;
  } else {
    shape = `<rect x="${pad}" y="${pad}" width="${extent * 0.68}" height="${extent * 0.68}" rx="${extent * 0.16}" fill="${primary}"/><circle cx="${size * 0.65}" cy="${size * 0.48}" r="${extent * 0.28}" fill="${secondary}"/>`;
  }
  const bgShape = bg ? `<rect width="${size}" height="${size}" fill="${bg}"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${size}-pixel ${escapeXml(mark)} logo symbol preview">${bgShape}${shape}</svg>`;
}
