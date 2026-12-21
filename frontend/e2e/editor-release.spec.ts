import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

type TestProject = {
  id: number;
  name: string;
  project_type: string;
  canvas_width: number;
  canvas_height: number;
  content_revision: number;
  design_data: Record<string, unknown> & { objects: Array<Record<string, unknown>> };
};

async function installApi(page: Page, mode: 'normal' | 'retry' | 'forbidden' = 'normal') {
  let project: TestProject = {
    id: 7101,
    name: 'Browser release design',
    project_type: 'graphic',
    canvas_width: 800,
    canvas_height: 600,
    content_revision: 0,
    design_data: { version: '5.3.0', objects: [], background: '#FFFFFF' },
  };
  let projectReads = 0;
  let projectCreates = 0;
  let campaign: {
    id: string; editable: boolean;
    shared_copies: Array<{ id: string; label: string; text: string }>;
    variants: Array<{ project_id: number; name: string; format: string; is_source: boolean; width: number; height: number; content_revision: number }>;
  } | null = null;
  const saveBodies: TestProject['design_data'][] = [];
  const generatedHtml = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Bridge fixture</title>\n<link rel="stylesheet" href="styles.css">\n</head>\n<body>\n<main class="design-canvas" aria-label="Design preview">\n  <div class="layer layer-000" aria-hidden="true"></div>\n  <div class="layer layer-001" aria-hidden="true"></div>\n  <div class="layer layer-002">Editable design</div>\n</main>\n</body>\n</html>\n`;
  const generatedCss = `*, *::before, *::after { box-sizing: border-box; }\nhtml, body { margin: 0; padding: 0; }\n.design-canvas {\n  position: relative;\n  overflow: hidden;\n  width: 320px;\n  height: 180px;\n  background: #ffffff;\n}\n.layer-000 {\n  position: absolute;\n  left: 16px;\n  top: 16px;\n  width: 288px;\n  height: 148px;\n  background-color: #f1f5f9;\n  border-radius: 12px;\n}\n.layer-001 {\n  position: absolute;\n  left: 32px;\n  top: 32px;\n  width: 24px;\n  height: 24px;\n  background-color: #2563eb;\n  border-radius: 50%;\n}\n.layer-002 {\n  position: absolute;\n  left: 32px;\n  top: 72px;\n  width: 240px;\n  height: 40px;\n  color: #111827;\n  border-radius: 0px;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n  font-size: 20px;\n  font-family: "Arial";\n  font-weight: 700;\n  text-align: left;\n}\n`;

  await page.addInitScript(() => {
    localStorage.setItem('access_token', 'e2e-access-token');
    localStorage.setItem('refresh_token', 'e2e-refresh-token');
    localStorage.setItem('user', JSON.stringify({
      id: 91,
      email: 'browser-test@example.invalid',
      username: 'browser-test',
      name: 'Browser Test',
    }));
  });

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const json = async (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) });

    if (url.pathname.endsWith('/token/verify/') && method === 'POST') {
      return json({ valid: true });
    }
    if (url.pathname.endsWith('/v1/auth/users/me/')) {
      return json({ id: 91, email: 'browser-test@example.invalid', username: 'browser-test', name: 'Browser Test' });
    }
    if (url.pathname.endsWith('/v1/projects/my_projects/')) {
      return json([]);
    }
    if (url.pathname.endsWith('/v1/projects/resize/presets/') && method === 'GET') {
      return json({ categories: [{ id: 'social', name: 'Social Media' }], presets: { facebook_cover: { name: 'Facebook Cover', width: 820, height: 312, category: 'social' } } });
    }
    if (url.pathname.endsWith('/v1/projects/resize/preview/') && method === 'POST') {
      return json({ design_data: project.design_data, target_width: 820, target_height: 312, format: 'facebook_cover', warnings: [] });
    }
    if (url.pathname.endsWith('/v1/projects/resize/7101/') && method === 'POST') {
      const textNodes = project.design_data.objects.filter(item => ['textbox', 'i-text', 'itext', 'text'].includes(String(item.type).toLowerCase()));
      const copyId = 'copy-e2e';
      textNodes.forEach(item => { item.campaign_shared_copy_id = copyId; });
      campaign = {
        id: 'campaign-e2e', editable: true,
        shared_copies: textNodes.map(item => ({ id: copyId, label: String(item.name || item.text || 'Campaign copy'), text: String(item.text || '') })),
        variants: [
          { project_id: 7101, name: project.name, format: 'source', is_source: true, width: project.canvas_width, height: project.canvas_height, content_revision: project.content_revision },
          { project_id: 7102, name: 'Facebook Cover', format: 'facebook_cover', is_source: false, width: 820, height: 312, content_revision: 0 },
        ],
      };
      return json({ created_projects: [{ id: 7102, name: 'Facebook Cover', format: 'facebook_cover', width: 820, height: 312 }], campaign });
    }
    if (url.pathname.endsWith('/v1/projects/7101/campaign-variants/') && method === 'GET') {
      return json({ campaigns: campaign ? [campaign] : [] });
    }
    if (url.pathname.endsWith('/v1/projects/campaign-variants/campaign-e2e/shared-copy/') && method === 'POST') {
      const body = request.postDataJSON() as { copy_id: string; text: string; expected_revisions: Record<string, number> };
      if (!campaign || !campaign.editable || Object.entries(body.expected_revisions).some(([id, revision]) => campaign?.variants.find(item => String(item.project_id) === id)?.content_revision !== revision)) {
        return json({ code: 'campaign_revision_conflict', trace_id: 'e2e-campaign-conflict' }, 409);
      }
      const linked = project.design_data.objects.filter(item => item.campaign_shared_copy_id === body.copy_id);
      if (!linked.length) return json({ code: 'shared_copy_not_found', trace_id: 'e2e-copy-missing' }, 404);
      linked.forEach(item => { item.text = body.text; });
      project.content_revision += 1;
      campaign.variants.forEach(item => { item.content_revision += 1; });
      campaign.shared_copies.forEach(item => { if (item.id === body.copy_id) item.text = body.text; });
      return json({ updated_projects: [{ id: project.id, content_revision: project.content_revision, design_data: project.design_data }] });
    }
    if (url.pathname.endsWith('/v1/projects/') && method === 'POST') {
      const input = request.postDataJSON() as Partial<TestProject>;
      projectCreates += 1;
      project = { ...project, ...input, id: 7101, design_data: project.design_data };
      return json(project, 201);
    }
    if (url.pathname.endsWith('/v1/projects/7101/') && method === 'GET') {
      projectReads += 1;
      if (mode === 'forbidden') {
        return json({ detail: 'Not found.' }, 404, { 'x-request-id': 'e2e-private-project-denied' });
      }
      if (mode === 'retry' && projectReads <= 2) {
        return json({ code: 'upstream_timeout', detail: 'The project service timed out.', trace_id: 'e2e-project-timeout-504' }, 504, { 'x-request-id': 'e2e-project-timeout-504' });
      }
      return json(project);
    }
    if (url.pathname.endsWith('/v1/projects/7101/save_design/') && method === 'POST') {
      const body = request.postDataJSON() as { design_data?: TestProject['design_data'] };
      if (!body.design_data || !Array.isArray(body.design_data.objects)) {
        return json({ code: 'design_data_invalid_type' }, 400);
      }
      saveBodies.push(body.design_data);
      project = { ...project, design_data: body.design_data, content_revision: project.content_revision + 1 };
      return json(project);
    }
    if (url.pathname.endsWith('/v1/projects/projects/7101/export-code/') && method === 'POST') {
      return json({ export_id: 73, format: 'html_css', supported_layers: 3, review_items: [], files: { 'index.html': generatedHtml, 'styles.css': generatedCss, 'REVIEW.md': '# Design-to-code review\n\nSupported editable layers: 3/3.\n' } });
    }
    return json({ detail: 'No browser fixture matches this request.' }, 404);
  });

  return {
    get project() { return project; },
    get projectReads() { return projectReads; },
    get projectCreates() { return projectCreates; },
    saveBodies,
  };
}

async function waitForCanvas(page: Page) {
  await expect(page.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const editor = (window as unknown as { canvasEditor?: { getCanvasData?: () => Record<string, unknown> | null } }).canvasEditor;
    const objects = editor?.getCanvasData?.()?.objects;
    return Array.isArray(objects) ? objects.length : -1;
  })).toBeGreaterThanOrEqual(0);
}

test.beforeAll(async ({ request, baseURL }) => {
  // Compile both app routes before a browser hydrates them. This avoids a dev
  // HMR refresh racing Next's initial router setup while keeping the test on
  // the same real app code used by local runs.
  await request.get(`${baseURL}/dashboard`);
  await request.get(`${baseURL}/editor?project=7101`);
});

test('creates, edits, saves, reopens and exports an editable project', async ({ page }, testInfo) => {
  const api = await installApi(page);
  await page.goto('/dashboard');
  await expect(page.getByRole('status').filter({ hasText: 'No projects yet' })).toBeVisible();
  await page.getByRole('button', { name: 'Create Graphic Design' }).click();
  await expect(page).toHaveURL(/\/editor\?project=7101/);
  await waitForCanvas(page);
  await expect(page.getByText('1920 × 1080')).toBeVisible();
  expect(api.projectCreates).toBe(1);

  const toolbar = page.getByRole('toolbar', { name: 'Canvas tools' });
  await expect(toolbar).toHaveScreenshot('editor-toolbar.png', { animations: 'disabled', caret: 'hide' });
  await page.screenshot({ path: testInfo.outputPath('primary-flow-editor.png'), fullPage: true });

  await page.getByRole('button', { name: 'Add text' }).click();
  await page.getByRole('tab', { name: 'Text' }).click();
  const fontSize = page.getByRole('spinbutton').last();
  await expect(fontSize).toBeVisible();
  await fontSize.fill('42');
  await fontSize.press('Enter');
  await expect.poll(() => page.evaluate(() => {
    const editor = (window as unknown as { canvasEditor?: { getCanvasData?: () => Record<string, unknown> | null } }).canvasEditor;
    const objects = editor?.getCanvasData?.()?.objects;
    const first = Array.isArray(objects) ? objects[0] as { fontSize?: number } | undefined : undefined;
    return first?.fontSize;
  })).toBe(42);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => api.project.design_data.objects).toHaveLength(1);
  expect(api.project.design_data.objects[0]).toMatchObject({ text: 'New Text' });
  expect(api.project.design_data.objects[0]).toMatchObject({ text: 'New Text', fontSize: 42 });
  await expect(page.getByText(/Last saved:/)).toBeVisible();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('toolbar', { name: 'Canvas tools' }).getByRole('button', { name: /Export/ }).click();
  await page.getByRole('menuitem', { name: 'SVG Vector' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('design.svg');
  const svgPath = testInfo.outputPath('editable-design.svg');
  await download.saveAs(svgPath);
  const svg = await readFile(svgPath, 'utf8');
  expect(svg).toContain('<svg');
  expect(svg).toContain('New Text');

  await page.reload();
  await waitForCanvas(page);
  await expect.poll(() => page.evaluate(() => {
    const editor = (window as unknown as { canvasEditor?: { getCanvasData?: () => Record<string, unknown> | null } }).canvasEditor;
    const objects = editor?.getCanvasData?.()?.objects;
    const object = Array.isArray(objects) ? objects[0] as { text?: string; fontSize?: number } | undefined : undefined;
    return `${object?.text}:${object?.fontSize}`;
  })).toBe('New Text:42');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const renderedDarkPixels = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.canvas-editor canvas.lower-canvas')
      || document.querySelector<HTMLCanvasElement>('.canvas-editor canvas');
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return {
      darkPixelCount: 0,
      visibleDarkPixelCount: 0,
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
      width: 0,
      height: 0,
      rect: { x: 0, y: 0, width: 0, height: 0 },
    };
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let darkPixelCount = 0;
    let minX = canvas.width;
    let minY = canvas.height;
    let maxX = -1;
    let maxY = -1;
    let visibleDarkPixelCount = 0;
    const rect = canvas.getBoundingClientRect();
    const viewportRect = canvas.closest('.canvas-editor')?.parentElement?.getBoundingClientRect();
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] < 80 && pixels[index + 1] < 80 && pixels[index + 2] < 80 && pixels[index + 3] > 0) {
        darkPixelCount += 1;
        const pixel = index / 4;
        const x = pixel % canvas.width;
        const y = Math.floor(pixel / canvas.width);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        const screenX = rect.x + (x / canvas.width) * rect.width;
        const screenY = rect.y + (y / canvas.height) * rect.height;
        if (viewportRect && screenX >= viewportRect.left && screenX <= viewportRect.right && screenY >= viewportRect.top && screenY <= viewportRect.bottom) visibleDarkPixelCount += 1;
      }
    }
    return { darkPixelCount, visibleDarkPixelCount, minX, minY, maxX, maxY, width: canvas.width, height: canvas.height, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
  });
  console.log('Reopened canvas pixel evidence', renderedDarkPixels);
  expect(renderedDarkPixels.darkPixelCount).toBeGreaterThan(10);
  expect(renderedDarkPixels.visibleDarkPixelCount).toBeGreaterThan(10);
  await page.screenshot({ path: testInfo.outputPath('primary-flow-reopened.png'), fullPage: true });
  expect(api.projectReads).toBeGreaterThanOrEqual(2);
  expect(api.saveBodies.length).toBeGreaterThan(0);
});

test('exports the supported fixture subset and matches its rendered target within tolerance', async ({ page }, testInfo) => {
  await installApi(page);
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Create Graphic Design' }).click();
  await waitForCanvas(page);
  await page.getByRole('button', { name: 'Code', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Output format').selectOption('html_css');
  await page.getByRole('button', { name: 'Generate code' }).click();
  await expect(page.getByText(/Generated 3 editable layer/)).toBeVisible();
  const filePicker = page.getByLabel('Generated file');
  await filePicker.selectOption('index.html');
  const generatedHtml = await page.locator('pre[aria-label^="Contents of"]').innerText();
  await filePicker.selectOption('styles.css');
  const generatedCss = await page.locator('pre[aria-label^="Contents of"]').innerText();
  const preview = await page.context().newPage();
  await preview.setContent(generatedHtml);
  await preview.addStyleTag({ content: generatedCss });
  await expect(preview.locator('.design-canvas')).toHaveScreenshot('design-to-code-fixture.png', { maxDiffPixelRatio: 0.01, animations: 'disabled' });
  await preview.screenshot({ path: testInfo.outputPath('generated-design-preview.png') });
  await preview.close();
});

test('semantic edit previews a one-node diff and preserves sibling canvas objects', async ({ page }, testInfo) => {
  await installApi(page);
  await page.goto('/editor?project=7101');
  await waitForCanvas(page);
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await page.getByRole('button', { name: 'Add text' }).click();
  await expect.poll(() => page.evaluate(() => {
    const editor = (window as unknown as { canvasEditor?: { getCanvasData?: () => { objects?: unknown[] } | null } }).canvasEditor;
    return editor?.getCanvasData?.()?.objects?.length || 0;
  })).toBe(2);
  const before = await page.evaluate(() => {
    const editor = (window as unknown as { canvasEditor?: { getCanvasData?: () => { objects?: Array<Record<string, unknown>> } | null } }).canvasEditor;
    return editor?.getCanvasData?.()?.objects || [];
  });
  const target = before.find(object => typeof object.text === 'string');
  expect(target).toBeTruthy();
  const selector = String(target?.text);
  const sibling = before.find(object => object.type === 'rect');
  await page.getByRole('textbox', { name: 'One edit instruction' }).fill(`set ${selector} font size to 48`);
  await page.getByRole('button', { name: 'Preview semantic edit' }).click();
  const diff = page.getByRole('group', { name: 'Edit diff preview' });
  await expect(diff).toContainText(`Review edit · ${selector}`);
  await expect(diff).toContainText(/fontSize:/);
  await expect(diff).toContainText(/1 node targeted; 1 of 2/);
  await diff.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('semantic-edit-diff.png'), fullPage: true });
  await page.getByRole('button', { name: 'Apply edit' }).click();
  await expect.poll(() => page.evaluate(() => {
    const editor = (window as unknown as { canvasEditor?: { getCanvasData?: () => { objects?: Array<Record<string, unknown>> } | null } }).canvasEditor;
    const objects = editor?.getCanvasData?.()?.objects || [];
    return objects.find(object => typeof object.text === 'string')?.fontSize;
  })).toBe(48);
  const after = await page.evaluate(() => {
    const editor = (window as unknown as { canvasEditor?: { getCanvasData?: () => { objects?: Array<Record<string, unknown>> } | null } }).canvasEditor;
    return editor?.getCanvasData?.()?.objects || [];
  });
  expect(after.find(object => object.type === 'rect')).toEqual(sibling);
});

test('campaign variant factory compares editable layouts and synchronizes shared copy', async ({ page }, testInfo) => {
  const api = await installApi(page);
  await page.goto('/editor?project=7101');
  await waitForCanvas(page);
  await page.getByRole('button', { name: 'Add text' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => api.project.design_data.objects).toHaveLength(1);

  await page.getByRole('button', { name: 'Responsive variants' }).click();
  const format = await page.getByRole('checkbox', { name: /Facebook Cover/ });
  await format.click();
  await page.getByRole('button', { name: 'Compare selected formats' }).click();
  await expect(page.getByRole('img', { name: 'Facebook Cover preview' })).toBeVisible();
  await expect(page.getByText('No-overlap')).toBeVisible();
  await expect(page.getByText('Editable layers')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('campaign-variant-scorecard.png'), fullPage: true });

  await page.getByRole('button', { name: 'Create campaign variants' }).click();
  const linkedCopy = page.getByRole('textbox').last();
  await expect(linkedCopy).toHaveValue('New Text');
  await linkedCopy.fill('Launch day offer');
  await page.getByRole('button', { name: 'Update linked copy' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Shared copy updated/ })).toBeVisible();
  await expect.poll(() => api.project.design_data.objects[0]?.text).toBe('Launch day offer');
  await expect.poll(() => api.project.content_revision).toBeGreaterThan(1);
  await page.screenshot({ path: testInfo.outputPath('campaign-copy-synchronized.png'), fullPage: true });
});

test('recovers from a reproduced project timeout and preserves the document', async ({ page }, testInfo) => {
  const api = await installApi(page, 'retry');
  await page.goto('/editor?project=7101');
  const alert = page.getByRole('alert').filter({ hasText: 'Could not open this project' });
  await expect(alert).toContainText('Could not open this project');
  await expect(alert).toContainText('Trace ID: e2e-project-timeout-504');
  await page.screenshot({ path: testInfo.outputPath('project-timeout-recovery.png'), fullPage: true });

  await page.getByRole('button', { name: 'Retry loading project' }).click();
  await waitForCanvas(page);
  expect(api.projectReads).toBe(3);
  await page.screenshot({ path: testInfo.outputPath('project-timeout-recovered.png'), fullPage: true });
});

test('does not reveal a project to an account receiving a not-found permission response', async ({ page }, testInfo) => {
  await installApi(page, 'forbidden');
  await page.goto('/editor?project=7101');
  const alert = page.getByRole('alert').filter({ hasText: 'Could not open this project' });
  await expect(alert).toContainText('Could not open this project');
  await expect(alert).toContainText('Your project has not been changed.');
  await expect(alert).not.toContainText('Browser release design');
  await page.screenshot({ path: testInfo.outputPath('private-project-denied.png'), fullPage: true });

  await page.getByRole('link', { name: 'Return to projects' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});
