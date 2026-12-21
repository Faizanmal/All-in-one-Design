const fs = require('node:fs');
const path = require('node:path');
const { registerFont } = require('canvas');
const { StaticCanvas, IText } = require('fabric/node');
const sharp = require('sharp');

const cases = require('../src/lib/text-layout-fixtures.json');
const writeArtifacts = process.argv.includes('--artifacts');
const artifactDir = path.join(__dirname, '..', 'artifacts', 'typography');
const windowsFonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
const fonts = [
  ['arial.ttf', 'Arial'],
  ['Nirmala.ttc', 'Nirmala UI'],
  ['msyh.ttc', 'Microsoft YaHei'],
];
for (const [file, family] of fonts) {
  const fullPath = path.join(windowsFonts, file);
  if (fs.existsSync(fullPath)) registerFont(fullPath, { family });
}

const decodeDataUrl = dataUrl => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');

async function imageBytes(buffer) {
  return sharp(buffer).resize(640, 160, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
}

async function compareCase(testCase) {
  const fontAvailable = fonts.some(([file, family]) => family === testCase.fontFamily && fs.existsSync(path.join(windowsFonts, file)));
  const fontFamily = fontAvailable ? testCase.fontFamily : 'sans-serif';
  const canvas = new StaticCanvas(null, { width: 640, height: 160, backgroundColor: '#ffffff' });
  try {
    const text = new IText(testCase.text, {
      left: 24,
      top: 32,
      fontFamily,
      fontSize: 30,
      fontWeight: 'normal',
      fontStyle: 'normal',
      textAlign: 'left',
      direction: testCase.direction,
      lineHeight: 1.2,
      charSpacing: 0,
      fill: '#111111',
      originX: 'left',
      originY: 'top',
    });
    canvas.add(text);
    canvas.renderAll();

    const canvasImage = await imageBytes(decodeDataUrl(canvas.toDataURL({ format: 'png' })));
    const svg = canvas.toSVG();
    const svgBuffer = Buffer.from(svg);
    const svgPng = await sharp(svgBuffer).png().toBuffer();
    const svgImage = await imageBytes(svgPng);
    if (!svg.includes('<text') || !svg.includes(testCase.text) || !svg.includes(`font-family="${fontFamily}"`)) {
      throw new Error(`${testCase.id}: SVG export lost editable text or requested font styling`);
    }

    let differingPixels = 0;
    for (let i = 0; i < canvasImage.length; i += 4) {
      const difference = Math.abs(canvasImage[i] - svgImage[i]) +
        Math.abs(canvasImage[i + 1] - svgImage[i + 1]) +
        Math.abs(canvasImage[i + 2] - svgImage[i + 2]);
      if (difference > 48) differingPixels += 1;
    }
    const totalPixels = canvasImage.length / 4;
    const mismatchRatio = differingPixels / totalPixels;
    if (mismatchRatio > 0.02) {
      throw new Error(`${testCase.id}: rendered canvas and SVG differ at ${(mismatchRatio * 100).toFixed(3)}% of pixels`);
    }

    return {
      id: testCase.id,
      fontFamily,
      requestedFont: testCase.fontFamily,
      scriptText: testCase.text,
      direction: testCase.direction,
      editableSvgText: true,
      fabricLayout: { left: text.left, top: text.top, width: text.width, height: text.height },
      visualPixelMismatchPercent: Number((mismatchRatio * 100).toFixed(4)),
      canvasPng: decodeDataUrl(canvas.toDataURL({ format: 'png' })),
      svgPng,
    };
  } finally {
    await canvas.dispose();
  }
}

(async () => {
  const snapshots = [];
  for (const testCase of cases) snapshots.push(await compareCase(testCase));
  if (writeArtifacts) {
    fs.mkdirSync(artifactDir, { recursive: true });
    const header = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="32"><rect width="100%" height="100%" fill="#e2e8f0"/><text x="320" y="22" text-anchor="middle" font-family="Arial,sans-serif" font-size="15" fill="#334155">CANVAS RENDER</text><text x="960" y="22" text-anchor="middle" font-family="Arial,sans-serif" font-size="15" fill="#334155">EXPORTED SVG RENDER</text></svg>');
    const composite = [{ input: header, left: 0, top: 0 }];
    for (let index = 0; index < snapshots.length; index += 1) {
      const snapshot = snapshots[index];
      composite.push({ input: snapshot.canvasPng, left: 0, top: 32 + index * 160 });
      composite.push({ input: snapshot.svgPng, left: 640, top: 32 + index * 160 });
      delete snapshot.canvasPng;
      delete snapshot.svgPng;
    }
    await sharp({ create: { width: 1280, height: 32 + snapshots.length * 160, channels: 4, background: '#e2e8f0' } })
      .composite(composite).png().toFile(path.join(artifactDir, 'typography-layout-comparison.png'));
  } else {
    for (const snapshot of snapshots) { delete snapshot.canvasPng; delete snapshot.svgPng; }
  }
  process.stdout.write(`${JSON.stringify({ renderer: 'Fabric/node-canvas vs Fabric SVG rasterized by sharp', artifacts: writeArtifacts ? path.join(artifactDir, 'typography-layout-comparison.png') : undefined, snapshots }, null, 2)}\n`);
})().catch(error => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
