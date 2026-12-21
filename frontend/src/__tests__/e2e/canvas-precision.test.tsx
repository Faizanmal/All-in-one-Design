import React from 'react';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { TestFabricCanvas, TestFabricObject, TestIText, TestTextbox, createdCanvases } = vi.hoisted(() => {
const createdCanvases: TestFabricCanvas[] = [];
class TestFabricObject {
  [key: string]: unknown;
  type = 'rect';
  group?: TestFabricObject;
  constructor(props: Record<string, unknown> = {}) { Object.assign(this, props); }
  set(key: string | Record<string, unknown>, value?: unknown) { Object.assign(this, typeof key === 'string' ? { [key]: value } : key); return this; }
  setCoords() {}
  calcTransformMatrix() { return [1, 0, 0, 1, Number(this.left || 0), Number(this.top || 0)]; }
  getBoundingRect() { return { left: Number(this.left || 0), top: Number(this.top || 0), width: Number(this.width || 0) * Number(this.scaleX || 1), height: Number(this.height || 0) * Number(this.scaleY || 1) }; }
  toObject() { return Object.fromEntries(Object.entries(this).filter(([key]) => key !== 'group')); }
  get(key: string) { return this[key]; }
}

class TestFabricCanvas {
  width: number;
  height: number;
  backgroundColor: unknown;
  viewportTransform = [1, 0, 0, 1, 0, 0];
  disposed = false;
  contextTop = null;
  objects: TestFabricObject[] = [];
  active: TestFabricObject[] = [];
  listeners = new Map<string, ((event: { target?: TestFabricObject }) => void)[]>();
  constructor(private element: HTMLCanvasElement, options: { width: number; height: number; backgroundColor: unknown }) {
    this.width = options.width; this.height = options.height; this.backgroundColor = options.backgroundColor;
    createdCanvases.push(this);
  }
  on(name: string, handler: (event: { target?: TestFabricObject }) => void) { this.listeners.set(name, [...(this.listeners.get(name) || []), handler]); }
  off(name: string, handler: (event: { target?: TestFabricObject }) => void) {
    const remaining = (this.listeners.get(name) || []).filter(item => item !== handler);
    if (remaining.length) this.listeners.set(name, remaining);
    else this.listeners.delete(name);
  }
  fire(name: string, event: { target?: TestFabricObject } = {}) { (this.listeners.get(name) || []).forEach(handler => handler(event)); }
  add(object: TestFabricObject) { this.objects.push(object); this.fire('object:added', { target: object }); }
  remove(object: TestFabricObject) { this.objects = this.objects.filter(item => item !== object); this.fire('object:removed', { target: object }); }
  getObjects() { return this.objects; }
  getWidth() { return this.width; }
  getHeight() { return this.height; }
  getElement() { return this.element; }
  clearContext() {}
  clear() { this.objects = []; }
  set(props: Record<string, unknown>) { Object.assign(this, props); }
  setDimensions(size: { width: number; height: number }) { this.width = size.width; this.height = size.height; }
  setZoom() {}
  setViewportTransform(matrix: number[]) { this.viewportTransform = matrix; }
  requestRenderAll() {}
  renderAll() {}
  calcOffset() {}
  dispose() { this.disposed = true; this.listeners.clear(); this.objects = []; this.active = []; }
  toJSON() { return { objects: this.objects.map(item => item.toObject()), background: this.backgroundColor }; }
  toSVG() {
    const text = this.objects.filter(object => typeof object.text === 'string')
      .map(object => `<text>${String(object.text)}</text>`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">${text}</svg>`;
  }
  async loadFromJSON(data: { objects?: Record<string, unknown>[] }) { this.objects = (data.objects || []).map(item => new TestFabricObject(item)); }
  setActiveObject(object: TestFabricObject) { this.active = [object]; }
  getActiveObject() { return this.active[0]; }
  getActiveObjects() { return this.active; }
  discardActiveObject() { this.active = []; }
  bringObjectToFront() {}
  sendObjectToBack() {}
}
class TestIText extends TestFabricObject {
  static customProperties: string[] = [];
  constructor(text: string, props: Record<string, unknown> = {}) { super({ ...props, type: 'i-text', text }); }
}
class TestTextbox extends TestFabricObject {
  static customProperties: string[] = [];
}
return { TestFabricCanvas, TestFabricObject, TestIText, TestTextbox, createdCanvases };
});

vi.mock('fabric', () => ({
  Canvas: TestFabricCanvas,
  Rect: TestFabricObject,
  Circle: TestFabricObject,
  Triangle: TestFabricObject,
  Line: TestFabricObject,
  IText: TestIText,
  Textbox: TestTextbox,
  Image: { fromURL: vi.fn() },
  Point: class {},
}));

import { CanvasEditor } from '@/components/canvas/CanvasEditor';
import { createStarterDesign } from '@/lib/starter-design';

interface CanvasApi {
  canvas: { getObjects: () => { left?: unknown }[]; setActiveObject: (object: unknown) => void; toSVG: () => string };
  addText: (text?: string, position?: { x: number; y: number }) => void;
  addRectangle: (position?: { x: number; y: number }) => void;
  applyObjectProperty: (property: string, value: unknown) => void;
  getCanvasData: () => { objects: Record<string, unknown>[]; plugin_data?: unknown; text_style_schema_version?: unknown } | null;
  handleSave: () => void;
  exportAsSVG: () => void;
  undo: () => void;
  redo: () => void;
}

const canvasApi = () => (window as unknown as { canvasEditor?: CanvasApi }).canvasEditor!;
const documentSnapshot = () => {
  const snapshot = canvasApi().getCanvasData();
  if (!snapshot) throw new Error('Canvas snapshot is unavailable');
  return snapshot;
};

describe('precision canvas browser interactions', () => {
  beforeEach(() => { delete (window as unknown as { canvasEditor?: CanvasApi }).canvasEditor; });

  it('keeps a large editable document usable across repeated open and close cycles', async () => {
    const budgets = JSON.parse(readFileSync(resolve(process.cwd(), 'performance-budgets.json'), 'utf8')) as {
      fixture: string; reopen_close_cycles: number;
    };
    const fixturePath = resolve(process.cwd(), budgets.fixture);
    const largeDocument = JSON.parse(readFileSync(fixturePath, 'utf8')) as Record<string, unknown>;
    const expectedObjectCount = (largeDocument.objects as unknown[]).length;
    const firstNewInstance = createdCanvases.length;
    let savedDocument: Record<string, unknown> | undefined;

    for (let cycle = 0; cycle < budgets.reopen_close_cycles; cycle += 1) {
      savedDocument = undefined;
      const view = render(<CanvasEditor width={1920} height={1080} initialData={largeDocument} onSave={(data) => { savedDocument = data; }} />);
      await waitFor(() => expect(canvasApi().getCanvasData()?.objects).toHaveLength(expectedObjectCount));
      expect(documentSnapshot().objects[2]).toMatchObject({ type: 'i-text', text: 'Card 3: Welcome to the workspace' });

      act(() => {
        canvasApi().canvas.setActiveObject(canvasApi().canvas.getObjects()[0]);
        canvasApi().applyObjectProperty('x', 250 + cycle);
      });
      expect(Number(documentSnapshot().objects[0]?.left)).toBe(250 + cycle);
      act(() => canvasApi().handleSave());
      const savedObjects = (savedDocument as { objects: Record<string, unknown>[] } | undefined)?.objects;
      expect(savedObjects).toHaveLength(expectedObjectCount);
      expect(savedObjects?.[0]?.left).toBe(250 + cycle);
      view.unmount();

      const instance = createdCanvases.at(-1);
      expect(instance?.disposed).toBe(true);
      expect(instance?.listeners.size).toBe(0);
      expect(instance?.objects).toHaveLength(0);
      expect((window as unknown as { canvasEditor?: unknown }).canvasEditor).toBeUndefined();
    }

    const cycleInstances = createdCanvases.slice(firstNewInstance);
    expect(cycleInstances).toHaveLength(budgets.reopen_close_cycles);
    expect(cycleInstances.filter((instance) => !instance.disposed)).toHaveLength(0);
    const reportDirectory = resolve(process.cwd(), 'artifacts/performance');
    mkdirSync(reportDirectory, { recursive: true });
    writeFileSync(resolve(reportDirectory, 'lifecycle.json'), `${JSON.stringify({
      fixture: 'performance-large-design-v1.json',
      lifecycle_cycles: cycleInstances.length,
      lifecycle_result: 'passed',
      disposed_instances: cycleInstances.filter((instance) => instance.disposed).length,
      retained_fabric_listeners: cycleInstances.reduce((sum, instance) => sum + instance.listeners.size, 0),
    }, null, 2)}\n`);
  });

  it('keeps canvas keyboard focusable and touch-action enabled while inspector edits survive undo/redo', async () => {
    render(<CanvasEditor width={800} height={600} initialData={{ schema_version: 1, objects: [], plugin_data: { keep: true } }} />);
    const canvas = await screen.findByRole('application', { name: /design canvas/i });
    await waitFor(() => expect(canvasApi()).toBeDefined());
    expect(canvas).toHaveAttribute('tabindex', '0');
    expect(canvas.parentElement).toHaveStyle({ touchAction: 'none' });

    canvas.focus();
    expect(canvas).toHaveFocus();
    act(() => canvasApi().addRectangle({ x: 10, y: 20 }));
    expect(documentSnapshot().objects).toHaveLength(1);

    act(() => canvasApi().applyObjectProperty('x', 45));
    expect(Number(documentSnapshot().objects[0]?.left)).toBe(45);
    act(() => canvasApi().undo());
    await waitFor(() => expect(Number(documentSnapshot().objects[0]?.left)).toBe(10));
    act(() => canvasApi().redo());
    await waitFor(() => expect(Number(documentSnapshot().objects[0]?.left)).toBe(45));
    expect(documentSnapshot().plugin_data).toEqual({ keep: true });
  });

  it('stores a versioned editable text style and warns on missing fonts without replacing the requested family', async () => {
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { check: () => false, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    const fontWarning = vi.fn();
    window.addEventListener('canvas-font-warning', fontWarning);
    render(<CanvasEditor width={800} height={600} initialData={{ objects: [] }} />);
    await screen.findByRole('application', { name: /design canvas/i });
    await waitFor(() => expect(canvasApi()).toBeDefined());
    act(() => canvasApi().addText('नमस्ते दुनिया', { x: 40, y: 50 }));

    const snapshot = documentSnapshot();
    const textObject = snapshot.objects[0] as Record<string, unknown>;
    expect(snapshot.text_style_schema_version).toBe(1);
    expect(textObject.text).toBe('नमस्ते दुनिया');
    expect(textObject.fontFamily).toBe('Arial');
    expect(textObject.text_style).toMatchObject({ schema_version: 1, font_family: 'Arial', font_size_px: 24 });
    await waitFor(() => expect(fontWarning).toHaveBeenCalled());
    await waitFor(() => expect((fontWarning.mock.calls.at(-1)?.[0] as CustomEvent).detail.missingFonts).toEqual(['Arial']));

    window.removeEventListener('canvas-font-warning', fontWarning);
  });

  it('edits the bundled starter and downloads an SVG that preserves editable text metadata', async () => {
    const anchorClicks: HTMLAnchorElement[] = [];
    let exportedBlob: Blob | undefined;
    const previousCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const previousRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn((blob: Blob) => { exportedBlob = blob; return 'blob:starter-svg'; }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { anchorClicks.push(this); });

    render(<CanvasEditor width={1200} height={1200} initialData={createStarterDesign()} />);
    await screen.findByRole('application', { name: /design canvas/i });
    await waitFor(() => expect(canvasApi()).toBeDefined());
    await waitFor(() => expect(documentSnapshot().objects).toHaveLength(4));

    act(() => canvasApi().addText('Edited without AI', { x: 200, y: 620 }));
    expect(documentSnapshot().objects.at(-1)).toMatchObject({ type: 'i-text', text: 'Edited without AI' });
    const exportError = vi.fn();
    window.addEventListener('canvas-command-error', exportError, { once: true });
    const brokenSvg = vi.spyOn(canvasApi().canvas, 'toSVG').mockImplementationOnce(() => { throw new Error('Blob creation failed'); });
    act(() => canvasApi().exportAsSVG());
    expect((exportError.mock.calls[0]?.[0] as CustomEvent).detail.message).toMatch(/canvas is unchanged; retry the export/i);
    expect(documentSnapshot().objects.at(-1)).toMatchObject({ type: 'i-text', text: 'Edited without AI' });
    brokenSvg.mockRestore();
    act(() => canvasApi().exportAsSVG());

    expect(anchorClicks.at(-1)?.download).toBe('design.svg');
    const svg = await exportedBlob?.text();
    expect(svg).toContain('editable-text-style-schema');
    expect(svg).toContain('Edited without AI');
    expect(documentSnapshot().objects.at(-1)).toMatchObject({ type: 'i-text', text: 'Edited without AI' });

    click.mockRestore();
    if (previousCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', previousCreateObjectURL);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (previousRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', previousRevokeObjectURL);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
  });
});
