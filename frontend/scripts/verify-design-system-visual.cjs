const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const projectRoot = path.join(__dirname, '..');
const cssPath = path.join(projectRoot, 'src', 'app', 'globals.css');
const baselinePath = path.join(projectRoot, 'artifacts', 'design-system', 'design-token-reference.png');
const css = fs.readFileSync(cssPath, 'utf8');

function readTokens(selector) {
  const match = css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`Missing ${selector} token block in ${cssPath}`);
  return Object.fromEntries(Array.from(match[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g), ([, key, value]) => [key, value.trim()]));
}

const shared = readTokens(':root');
const themes = {
  light: shared,
  dark: { ...shared, ...readTokens('\\.dark') },
};
const required = [
  '--ds-background', '--ds-foreground', '--ds-card', '--ds-card-foreground',
  '--ds-primary', '--ds-primary-foreground', '--ds-secondary', '--ds-secondary-foreground',
  '--ds-muted', '--ds-muted-foreground', '--ds-accent', '--ds-accent-foreground',
  '--ds-destructive', '--ds-destructive-foreground', '--ds-border', '--ds-input', '--ds-focus',
  '--ds-type-title', '--ds-type-body', '--ds-type-caption', '--ds-line-body',
  '--ds-space-1', '--ds-space-2', '--ds-space-3', '--ds-space-4', '--ds-space-6', '--ds-space-8',
  '--ds-radius-md',
];
for (const [theme, tokens] of Object.entries(themes)) {
  for (const token of required) if (!tokens[token]) throw new Error(`${theme} theme is missing ${token}`);
  for (const token of required.slice(0, 17)) {
    if (!/^#[\da-f]{6}$/i.test(tokens[token])) throw new Error(`${theme} ${token} is not a six-digit hex color: ${tokens[token]}`);
  }
}

const px = value => {
  const match = value.match(/^([\d.]+)px$/);
  if (!match) throw new Error(`Expected a pixel token, got ${value}`);
  return Number(match[1]);
};
const rect = (x, y, width, height, fill, rx = 0, stroke = 'none') =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}" fill="${fill}" stroke="${stroke}"/>`;

function renderTheme(tokens, y) {
  const x = 20;
  const panelWidth = 920;
  const panelHeight = 250;
  const titleSize = px(tokens['--ds-type-title']);
  const bodySize = px(tokens['--ds-type-body']);
  const captionSize = px(tokens['--ds-type-caption']);
  const bodyLine = px(tokens['--ds-line-body']);
  const radius = px(tokens['--ds-radius-md']);
  const parts = [rect(x, y, panelWidth, panelHeight, tokens['--ds-background'], radius, tokens['--ds-border'])];
  parts.push(rect(x + 16, y + 16, panelWidth - 32, panelHeight - 32, tokens['--ds-card'], radius, tokens['--ds-border']));
  parts.push(rect(x + 32, y + 32, 196, titleSize, tokens['--ds-card-foreground'], Math.max(2, titleSize / 8)));
  parts.push(rect(x + 32, y + 32 + titleSize + 12, 290, bodySize, tokens['--ds-card-foreground'], 2));
  parts.push(rect(x + 32, y + 32 + titleSize + 12 + bodyLine, 210, captionSize, tokens['--ds-muted-foreground'], 2));
  const actionY = y + 124;
  parts.push(rect(x + 32, actionY, 140, 40, tokens['--ds-primary'], radius));
  parts.push(rect(x + 70, actionY + 16, 64, 8, tokens['--ds-primary-foreground'], 4));
  parts.push(rect(x + 188, actionY, 240, 40, tokens['--ds-background'], radius, tokens['--ds-input']));
  parts.push(rect(x + 204, actionY + 16, 100, 8, tokens['--ds-muted-foreground'], 4));
  parts.push(rect(x + 448, actionY, 140, 40, tokens['--ds-secondary'], radius));
  parts.push(rect(x + 486, actionY + 16, 64, 8, tokens['--ds-secondary-foreground'], 4));
  parts.push(rect(x + 608, actionY, 132, 40, tokens['--ds-destructive'], radius));
  parts.push(rect(x + 644, actionY + 16, 60, 8, tokens['--ds-destructive-foreground'], 4));
  const spacing = ['--ds-space-1', '--ds-space-2', '--ds-space-3', '--ds-space-4', '--ds-space-6', '--ds-space-8'];
  let cursorX = x + 32;
  const spacingY = y + 206;
  for (const token of spacing) {
    const width = px(tokens[token]) * 2;
    parts.push(rect(cursorX, spacingY, width, 8, tokens['--ds-accent'], 2));
    cursorX += width + 12;
  }
  parts.push(rect(x + 590, y + 186, 130, captionSize, tokens['--ds-muted-foreground'], 2));
  parts.push(rect(x + 590, y + 204, 176, bodySize, tokens['--ds-card-foreground'], 2));
  // Theme and section labels use vector bars so font rasterization differences do not make CI snapshots platform-specific.
  parts.push(rect(x + 780, y + 32, 78, 8, tokens['--ds-muted-foreground'], 4));
  parts.push(rect(x + 780, y + 48, 54, 6, tokens['--ds-muted-foreground'], 3));
  return parts.join('');
}

async function main() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><rect width="100%" height="100%" fill="#e2e8f0"/>${renderTheme(themes.light, 16)}${renderTheme(themes.dark, 274)}</svg>`;
  const image = await sharp(Buffer.from(svg)).png().toBuffer();
  if (process.argv.includes('--update')) {
    fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
    fs.writeFileSync(baselinePath, image);
    process.stdout.write(`Updated design token visual baseline: ${baselinePath}\n`);
    return;
  }
  if (!fs.existsSync(baselinePath)) throw new Error(`Missing visual baseline ${baselinePath}; review the design specimen and run npm run test:visual-design -- --update to create it.`);
  const [actual, expected] = await Promise.all([
    sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(baselinePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  if (actual.info.width !== expected.info.width || actual.info.height !== expected.info.height) {
    throw new Error(`Visual dimensions changed: actual ${actual.info.width}x${actual.info.height}, expected ${expected.info.width}x${expected.info.height}`);
  }
  let changedPixels = 0;
  for (let index = 0; index < actual.data.length; index += 4) {
    if (Math.max(Math.abs(actual.data[index] - expected.data[index]), Math.abs(actual.data[index + 1] - expected.data[index + 1]), Math.abs(actual.data[index + 2] - expected.data[index + 2])) > 0) changedPixels += 1;
  }
  const ratio = changedPixels / (actual.info.width * actual.info.height);
  const maxRatio = 0.0001;
  if (ratio > maxRatio) throw new Error(`Design system visual regression: ${(ratio * 100).toFixed(4)}% pixels changed (allowed ${(maxRatio * 100).toFixed(4)}%). Review ${baselinePath} and update it only for an intentional design change.`);
  process.stdout.write(`Design system visual regression passed: ${(ratio * 100).toFixed(4)}% changed pixels. Baseline: ${baselinePath}\n`);
}

main().catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
