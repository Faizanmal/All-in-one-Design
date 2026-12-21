"use client";

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Canvas, IText, Textbox, Rect, Circle, Image as FabricImage, Triangle, Line, Point } from 'fabric';
import type { FabricObject } from 'fabric';
import { AdvancedCanvasRenderer } from './AdvancedCanvasRenderer';
import { getBearerAuthHeader } from '@/lib/auth-token';
import { EditorCommandBus, ReplaceDocumentCommand } from '@/lib/editor-command-bus';
import { AlignmentGuides } from './AlignmentGuides';
import { sceneDeltaToParent } from '@/lib/canvas-geometry';
import { addTextStyleMetadataToSvg, findMissingTextFonts, migrateTextDocumentToV1, normalizeTextStyle, syncTextStyleFromFabric, toFabricTextProps, TEXT_STYLE_SCHEMA_VERSION } from '@/lib/text-style-schema';
import { layoutBoxes, type LayoutBox } from '@/lib/deterministic-auto-layout';
import { ComponentLibrary } from './ComponentLibrary';
import type { CritiqueOperation, CritiqueProperty } from '@/lib/design-critique';
import { applyStyleTransfer, type StyleTransferResult } from '@/lib/style-transfer';
import { applySemanticEditToDocument, type SemanticEditPlan } from '@/lib/semantic-edit-agent';

const MAX_HISTORY = 50;

// Fabric 7 defaults originX/originY to center. The placement math here assumes
// top-left anchoring, so pin it rather than inherit the default.
const TOP_LEFT = { originX: 'left', originY: 'top' } as const;

// Fabric's native text properties remain the rendering source; this custom field
// carries the versioned editor contract through Fabric JSON and SVG round trips.
IText.customProperties = [...new Set([...IText.customProperties, 'text_style', 'campaign_shared_copy_id'])];
Textbox.customProperties = [...new Set([...Textbox.customProperties, 'text_style', 'campaign_shared_copy_id'])];

export interface CanvasExportOptions {
  format?: 'png' | 'jpeg' | 'jpg';
  multiplier?: number;
  quality?: number;
  includeBackground?: boolean;
  fileName?: string;
}

interface CanvasEditorProps {
  width?: number;
  height?: number;
  backgroundColor?: string;
  onSave?: (json: Record<string, unknown>) => void;
  initialData?: Record<string, unknown>;
  onCanvasReady?: (canvas: Canvas) => void;
  onSelectionChange?: (objects: FabricObject[]) => void;
}

interface FabricCanvasElement extends HTMLCanvasElement {
  fabric?: Canvas;
}

interface FabricCanvasState {
  disposed?: boolean;
  destroyed?: boolean;
  elements?: {
    lower?: {
      ctx?: CanvasRenderingContext2D | null;
    };
  };
}

const isCanvasDestroyed = (target?: Canvas | null): boolean => {
  if (!target) return true;
  const t = target as FabricCanvasState;
  return Boolean(t.disposed || t.destroyed);
};

const serializeCanvasDocument = (canvas: Canvas, source?: Record<string, unknown>) => migrateTextDocumentToV1({
  ...(source || {}),
  ...canvas.toJSON(),
  schema_version: typeof source?.schema_version === 'number' ? source.schema_version : 1,
  text_style_schema_version: TEXT_STYLE_SCHEMA_VERSION,
});

export const CanvasEditor: React.FC<CanvasEditorProps> = ({

  width = 1920,
  height = 1080,
  backgroundColor = '#FFFFFF',
  onSave,
  initialData,
  onCanvasReady,
  onSelectionChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fabricCanvasRef = useRef<Canvas | null>(null);
  const loadControllerRef = useRef<AbortController | null>(null);
  const [canvas, setCanvas] = useState<Canvas | null>(null);
  const [, setSelectedObject] = useState<FabricObject | null>(null);
  const rendererRef = useRef<AdvancedCanvasRenderer | null>(null);
  const commandBusRef = useRef<EditorCommandBus<Record<string, unknown>> | null>(null);
  const isUndoingRef = useRef<boolean>(false);
  const displayScaleRef = useRef(1);
  const zoomToFitRef = useRef<() => void>(() => {});
  const [displayScale, setDisplayScale] = useState(1);
  const [selectedObjectCount, setSelectedObjectCount] = useState(0);
  const [layoutStatus, setLayoutStatus] = useState('');
  const scaleOuterRef = useRef<HTMLDivElement>(null);
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;

  // Initialize canvas once (avoid repeated initializations)
  useEffect(() => {
    if (!canvasRef.current) return;

    const canvasElement = canvasRef.current as FabricCanvasElement;
    if (!canvasElement || !canvasElement.getContext) return;

    // Clean up any old Fabric instance attached to this element
    const existingFabric = canvasElement.fabric;
    if (existingFabric) {
      try {
        existingFabric.dispose();
      } catch (error) {
        console.warn('Error disposing existing fabric canvas on element:', error);
      }
    }

    if (fabricCanvasRef.current) {
      try {
        fabricCanvasRef.current.dispose();
      } catch (error) {
        console.warn('Error disposing existing fabric canvas ref:', error);
      }
      fabricCanvasRef.current = null;
    }

    // Set canvas dimensions explicitly
    canvasElement.width = width;
    canvasElement.height = height;

    const fabricCanvas = new Canvas(canvasElement, {
      width: width,
      height: height,
      backgroundColor: backgroundColor,
    });

    fabricCanvasRef.current = fabricCanvas;
    canvasElement.fabric = fabricCanvas;

    // Defensive overrides (avoid clearRect crash when context is missing due dispose race)
    const originalClearContext = fabricCanvas.clearContext.bind(fabricCanvas);
    fabricCanvas.clearContext = ((ctx: CanvasRenderingContext2D | null | undefined) => {
      if (!ctx || typeof ctx.clearRect !== 'function') {
        return;
      }
      try {
        originalClearContext(ctx);
      } catch (error) {
        console.warn('Fabric clearContext error (ignored):', error);
      }
    }) as unknown as typeof fabricCanvas.clearContext;

    const originalClear = fabricCanvas.clear.bind(fabricCanvas);
    fabricCanvas.clear = (() => {
      const extCanvas = fabricCanvas as FabricCanvasState;
      if (extCanvas.disposed || extCanvas.destroyed) {
        return;
      }
      const lowerContext = extCanvas.elements?.lower?.ctx;
      if (!lowerContext || typeof lowerContext.clearRect !== 'function') {
        return;
      }
      try {
        originalClear();
      } catch (error) {
        console.warn('Fabric clear() error (ignored):', error);
      }
    }) as unknown as typeof fabricCanvas.clear;

    const getSnapshot = () => serializeCanvasDocument(fabricCanvas, initialData);
    const dispatchHistoryState = () => window.dispatchEvent(new CustomEvent('canvas-history-change', {
      detail: {
        canUndo: commandBusRef.current?.canUndo ?? false,
        canRedo: commandBusRef.current?.canRedo ?? false,
        undoLabel: commandBusRef.current?.undoLabel ?? null,
        redoLabel: commandBusRef.current?.redoLabel ?? null,
      },
    }));
    const dispatchChange = (snapshot: Record<string, unknown>) => window.dispatchEvent(
      new CustomEvent('canvas-local-change', { detail: { design_data: snapshot } })
    );
    let lastMissingFontSignature = '';
    const checkFontAvailability = (snapshot = getSnapshot()) => {
      const missing = findMissingTextFonts(snapshot, document.fonts);
      const signature = missing.join('|');
      if (signature === lastMissingFontSignature) return;
      lastMissingFontSignature = signature;
      window.dispatchEvent(new CustomEvent('canvas-font-warning', { detail: { missingFonts: missing } }));
    };
    const recheckFonts = () => checkFontAvailability();
    window.addEventListener('canvas-font-recheck', recheckFonts);
    document.fonts?.addEventListener('loadingdone', recheckFonts);
    document.fonts?.addEventListener('loadingerror', recheckFonts);
    commandBusRef.current = new EditorCommandBus(getSnapshot(), MAX_HISTORY);

    const notifySelection = (objects: FabricObject[]) => {
      setSelectedObject(objects[0] || null);
      setSelectedObjectCount(objects.length);
      onSelectionChangeRef.current?.(objects);
      window.dispatchEvent(
        new CustomEvent('canvas-selection-change', {
          detail: { objects, hasSelection: objects.length > 0 },
        })
      );
    };

    // Event listeners
    const handleSelectionCreated = (e: { selected?: FabricObject[] }) => {
      notifySelection(e.selected || []);
    };

    const handleSelectionUpdated = (e: { selected?: FabricObject[] }) => {
      notifySelection(e.selected || []);
    };

    const handleSelectionCleared = () => {
      notifySelection([]);
    };
    fabricCanvas.on('selection:created', handleSelectionCreated);
    fabricCanvas.on('selection:updated', handleSelectionUpdated);
    fabricCanvas.on('selection:cleared', handleSelectionCleared);

    // Commit one reversible document snapshot for each completed Fabric operation.
    const saveHistory = () => {
      if (isUndoingRef.current || !commandBusRef.current) return;
      const snapshot = getSnapshot();
      const before = JSON.stringify(commandBusRef.current.current);
      commandBusRef.current.execute(new ReplaceDocumentCommand(snapshot));
      if (JSON.stringify(commandBusRef.current.current) === before) return;
      dispatchChange(snapshot);
      dispatchHistoryState();
      checkFontAvailability(snapshot);
    };

    // Capture intermediate pointer edits for autosave without flooding undo history.
    let lastTransientChange = 0;
    const saveTransientChange = () => {
      if (isUndoingRef.current) return;
      const now = Date.now();
      if (now - lastTransientChange < 150) return;
      lastTransientChange = now;
      dispatchChange(getSnapshot());
    };

    fabricCanvas.on('object:added', saveHistory);
    fabricCanvas.on('object:removed', saveHistory);
    fabricCanvas.on('object:modified', saveHistory);
    fabricCanvas.on('object:moving', saveTransientChange);
    fabricCanvas.on('object:scaling', saveTransientChange);
    fabricCanvas.on('object:rotating', saveTransientChange);
    dispatchHistoryState();

    // Property-panel and toolbar edits that do not produce a Fabric object event
    // still enter the same undo history. Our own snapshots carry design_data.
    const recordExternalChange = (event: Event) => {
      const detail = (event as CustomEvent<{ design_data?: unknown }>).detail;
      if (!detail?.design_data) saveHistory();
    };
    window.addEventListener('canvas-local-change', recordExternalChange);

    setCanvas(fabricCanvas);
    rendererRef.current = new AdvancedCanvasRenderer(fabricCanvas);
    onCanvasReady?.(fabricCanvas);

    return () => {
      window.removeEventListener('canvas-local-change', recordExternalChange);
      window.removeEventListener('canvas-font-recheck', recheckFonts);
      document.fonts?.removeEventListener('loadingdone', recheckFonts);
      document.fonts?.removeEventListener('loadingerror', recheckFonts);
      fabricCanvas.off('selection:created', handleSelectionCreated);
      fabricCanvas.off('selection:updated', handleSelectionUpdated);
      fabricCanvas.off('selection:cleared', handleSelectionCleared);
      fabricCanvas.off('object:added', saveHistory);
      fabricCanvas.off('object:removed', saveHistory);
      fabricCanvas.off('object:modified', saveHistory);
      fabricCanvas.off('object:moving', saveTransientChange);
      fabricCanvas.off('object:scaling', saveTransientChange);
      fabricCanvas.off('object:rotating', saveTransientChange);
      loadControllerRef.current?.abort();
      loadControllerRef.current = null;
      rendererRef.current = null;

      if (fabricCanvasRef.current) {
        try {
          fabricCanvasRef.current.dispose();
        } catch (error) {
          console.warn('Error disposing canvas on unmount:', error);
        }
        fabricCanvasRef.current = null;
      }
      if (canvasElement && canvasElement.fabric) {
        delete canvasElement.fabric;
      }
      setCanvas(null);
    };
  }, [width, height, backgroundColor, onCanvasReady]);

  // Update canvas dimensions and background when props change
  useEffect(() => {
    const fabricCanvas = fabricCanvasRef.current;
    if (!fabricCanvas || fabricCanvas.disposed) return;

    let needsRender = false;

    if (fabricCanvas.getWidth() !== width || fabricCanvas.getHeight() !== height) {
      fabricCanvas.setDimensions({ width, height });
      fabricCanvas.calcOffset();
      // Re-apply display scale so CSS transform stays in sync with design size
      const outer = scaleOuterRef.current;
      const next = displayScaleRef.current;
      const fabricRoot = fabricCanvas.getElement()?.parentElement as HTMLElement | null;
      if (outer) {
        outer.style.width = `${Math.round(width * next)}px`;
        outer.style.height = `${Math.round(height * next)}px`;
      }
      if (fabricRoot) {
        fabricRoot.style.transform = `scale(${next})`;
        fabricRoot.style.transformOrigin = '0 0';
        fabricRoot.style.width = `${width}px`;
        fabricRoot.style.height = `${height}px`;
      }
      needsRender = true;
    }

    if (fabricCanvas.backgroundColor !== backgroundColor) {
      fabricCanvas.set({ backgroundColor });
      needsRender = true;
    }

    if (needsRender) {
      fabricCanvas.renderAll();
    }
  }, [width, height, backgroundColor]);

  // Reload initial data when it changes (after mount)
  useEffect(() => {
    const fabricCanvas = fabricCanvasRef.current;
    if (!fabricCanvas || !initialData) return;

    const controller = new AbortController();
    loadControllerRef.current = controller;

    const components = initialData.components as unknown[] | undefined;
    const hasFabricObjects = Array.isArray(initialData.objects);
    const hasAIComponents = Array.isArray(components) && components.length > 0 && !hasFabricObjects;

    const apply = async () => {
      isUndoingRef.current = true;
      if (hasAIComponents) {
        const renderer = rendererRef.current ?? new AdvancedCanvasRenderer(fabricCanvas);
        rendererRef.current = renderer;
        renderer.renderAIResult(initialData as Parameters<AdvancedCanvasRenderer['renderAIResult']>[0]);
      } else {
        await fabricCanvas.loadFromJSON(migrateTextDocumentToV1(initialData), undefined, {
          signal: controller.signal,
        });
      }
      if (controller.signal.aborted || fabricCanvas.disposed) return;
      fabricCanvas.renderAll();
      commandBusRef.current?.reset(serializeCanvasDocument(fabricCanvas, initialData));
      // Open saved artboards at a usable scale; large documents otherwise render
      // centered at 1:1 and can begin entirely outside the editor viewport.
      requestAnimationFrame(() => {
        if (!controller.signal.aborted && !fabricCanvas.disposed) zoomToFitRef.current();
      });
      window.dispatchEvent(new CustomEvent('canvas-font-warning', {
        detail: { missingFonts: findMissingTextFonts(serializeCanvasDocument(fabricCanvas, initialData), document.fonts) },
      }));
      isUndoingRef.current = false;
      window.dispatchEvent(new CustomEvent('canvas-history-change', {
        detail: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
      }));
    };

    apply().catch((error) => {
      isUndoingRef.current = false;
      if (!controller.signal.aborted) {
        window.dispatchEvent(new CustomEvent('canvas-command-error', { detail: { message: 'Could not load this canvas state.' } }));
      }
    });

    return () => {
      controller.abort();
      loadControllerRef.current = null;
    };
  }, [initialData]);

  // Notify canvas ready callback when it or onCanvasReady changes
  useEffect(() => {
    const fabricCanvas = fabricCanvasRef.current;
    if (!fabricCanvas) return;
    onCanvasReady?.(fabricCanvas);
  }, [onCanvasReady]);

  // Save canvas state
  const handleSave = useCallback(() => {
    if (!canvas || isCanvasDestroyed(canvas) || !onSave) return;
    const json = serializeCanvasDocument(canvas, initialData);
    onSave(json);
  }, [canvas, initialData, onSave]);

  const applyHistorySnapshot = useCallback(async (snapshot: Record<string, unknown>) => {
    if (!canvas || isCanvasDestroyed(canvas)) return;
    isUndoingRef.current = true;
    try {
      await canvas.loadFromJSON(migrateTextDocumentToV1(snapshot));
      if (isCanvasDestroyed(canvas)) return;
      canvas.renderAll();
      const canonical = serializeCanvasDocument(canvas, snapshot);
      window.dispatchEvent(new CustomEvent('canvas-local-change', { detail: { design_data: canonical } }));
      window.dispatchEvent(new CustomEvent('canvas-history-change', {
        detail: {
          canUndo: commandBusRef.current?.canUndo ?? false,
          canRedo: commandBusRef.current?.canRedo ?? false,
          undoLabel: commandBusRef.current?.undoLabel ?? null,
          redoLabel: commandBusRef.current?.redoLabel ?? null,
        },
      }));
    } catch {
      commandBusRef.current?.reset(serializeCanvasDocument(canvas, initialData));
      window.dispatchEvent(new CustomEvent('canvas-command-error', { detail: { message: 'Undo or redo failed. The current canvas state was preserved.' } }));
    } finally {
      isUndoingRef.current = false;
    }
  }, [canvas, initialData]);

  // Undo
  const undo = useCallback(() => {
    if (!canvas || isCanvasDestroyed(canvas)) return;
    const snapshot = commandBusRef.current?.undo();
    if (snapshot) void applyHistorySnapshot(snapshot);
  }, [applyHistorySnapshot, canvas]);

  // Redo
  const redo = useCallback(() => {
    if (!canvas || isCanvasDestroyed(canvas)) return;
    const snapshot = commandBusRef.current?.redo();
    if (snapshot) void applyHistorySnapshot(snapshot);
  }, [applyHistorySnapshot, canvas]);

  // Get auto-position for new objects
  const getAutoPosition = useCallback((canvasInstance: Canvas) => {
    const selectable = canvasInstance.getObjects().filter((o: FabricObject) => o.selectable !== false);
    const count = selectable.length;
    const x = 100 + (count * 50) % (width - 200);
    const y = 100 + Math.floor((count * 50) / (width - 200)) * 150;
    return { x, y };
  }, [width]);

  // Add text
  const addText = useCallback((text: string = 'New Text', position?: { x: number; y: number }) => {
    if (!canvas) return;
    const { x, y } = position ?? getAutoPosition(canvas);
    const textObj = new IText(text, {
      ...TOP_LEFT,
      left: x, top: y,
      fontSize: 24, fontFamily: 'Arial', fill: '#000000',
    });
    const style = normalizeTextStyle(undefined, textObj as unknown as Record<string, unknown>);
    textObj.set({ ...toFabricTextProps(style), text_style: style });
    canvas.add(textObj as unknown as FabricObject);
    canvas.setActiveObject(textObj as unknown as FabricObject);
    canvas.renderAll();
  }, [canvas, getAutoPosition]);

  // Add rectangle
  const addRectangle = useCallback((position?: { x: number; y: number }) => {
    if (!canvas) return;
    const { x, y } = position ?? getAutoPosition(canvas);
    const rect = new Rect({ ...TOP_LEFT, left: x, top: y, width: 200, height: 100, fill: '#3B82F6', stroke: '#1E40AF', strokeWidth: 2 });
    canvas.add(rect as unknown as FabricObject);
    canvas.setActiveObject(rect as unknown as FabricObject);
    canvas.renderAll();
  }, [canvas, getAutoPosition]);

  // Add circle
  const addCircle = useCallback((position?: { x: number; y: number }) => {
    if (!canvas) return;
    const { x, y } = position ?? getAutoPosition(canvas);
    const circle = new Circle({ ...TOP_LEFT, left: x, top: y, radius: 50, fill: '#10B981', stroke: '#047857', strokeWidth: 2 });
    canvas.add(circle as unknown as FabricObject);
    canvas.setActiveObject(circle as unknown as FabricObject);
    canvas.renderAll();
  }, [canvas, getAutoPosition]);

  // Add triangle
  const addTriangle = useCallback((position?: { x: number; y: number }) => {
    if (!canvas) return;
    const { x, y } = position ?? getAutoPosition(canvas);
    const triangle = new Triangle({ ...TOP_LEFT, left: x, top: y, width: 150, height: 130, fill: '#F59E0B', stroke: '#D97706', strokeWidth: 2 });
    canvas.add(triangle as unknown as FabricObject);
    canvas.setActiveObject(triangle as unknown as FabricObject);
    canvas.renderAll();
  }, [canvas, getAutoPosition]);

  // Add line
  const addLine = useCallback((position?: { x: number; y: number }) => {
    if (!canvas) return;
    const { x, y } = position ?? getAutoPosition(canvas);
    const line = new Line([x, y, x + 200, y], { stroke: '#6B7280', strokeWidth: 3, selectable: true });
    canvas.add(line as unknown as FabricObject);
    canvas.setActiveObject(line as unknown as FabricObject);
    canvas.renderAll();
  }, [canvas, getAutoPosition]);

  // Add image from URL
  const addImage = useCallback((url?: string, position?: { x: number; y: number }) => {
    if (!canvas) return;

    let x: number, y: number;
    
    if (position) {
      // Use AI-provided position
      x = position.x;
      y = position.y;
    } else {
      // Use automatic positioning (only count selectable objects)
      const selectableObjects = canvas.getObjects().filter((obj: FabricObject) => obj.selectable !== false);
      const objectsCount = selectableObjects.length;
      x = 100 + (objectsCount * 50) % (width - 200); // Wrap horizontally
      y = 100 + Math.floor((objectsCount * 50) / (width - 200)) * 150; // Stack vertically
    }

    // No URL: insert a local placeholder rect instead of a broken external image host
    if (!url) {
      const placeholder = new Rect({
        ...TOP_LEFT,
        left: x,
        top: y,
        width: 200,
        height: 100,
        fill: '#E5E7EB',
        stroke: '#9CA3AF',
        strokeWidth: 1,
        rx: 4,
        ry: 4,
      });
      canvas.add(placeholder as unknown as FabricObject);
      canvas.setActiveObject(placeholder as unknown as FabricObject);
      canvas.renderAll();
      return;
    }

    FabricImage.fromURL(url).then((img: FabricImage) => {
      img.scale(0.5);
      img.set({
        ...TOP_LEFT,
        left: x,
        top: y,
      });
      canvas.add(img as unknown as FabricObject);
      canvas.setActiveObject(img as unknown as FabricObject);
      canvas.renderAll();
    }).catch(console.error);
  }, [canvas, width]);

  // Delete selected object
  const deleteSelected = useCallback(() => {
    if (!canvas) return;
    const active = canvas.getActiveObjects();
    if (!active.length) return;
    active.forEach((o) => canvas.remove(o));
    canvas.discardActiveObject();
    canvas.renderAll();
  }, [canvas]);

  // Clone selected object
  const cloneSelected = useCallback(() => {
    if (!canvas) return;
    const selectedObject = canvas.getActiveObject();
    if (!selectedObject) return;
    selectedObject.clone().then((cloned: FabricObject) => {
      cloned.set({ left: (cloned.left || 0) + 20, top: (cloned.top || 0) + 20 });
      canvas.add(cloned);
      canvas.setActiveObject(cloned);
      canvas.renderAll();
    }).catch(console.error);
  }, [canvas]);

  // Zoom controls — CSS transform on a wrapper (never touch Fabric backstore size).
  // setDimensions({ cssOnly }) previously corrupted layout for some Fabric 7 paths.

  const applyDisplayScale = useCallback((scale: number) => {
    if (!canvas) return;
    const next = Math.min(3, Math.max(0.1, scale));
    displayScaleRef.current = next;
    setDisplayScale(next);

    canvas.setZoom(1);
    canvas.setViewportTransform([1, 0, 0, 1, 0, 0]);
    if (canvas.getWidth() !== width || canvas.getHeight() !== height) {
      canvas.setDimensions({ width, height });
    }

    const outer = scaleOuterRef.current;
    const fabricRoot =
      (canvas.getElement()?.parentElement as HTMLElement | null) || null;

    // Outer = layout box at scaled size; inner Fabric root is design-sized + CSS scaled.
    if (outer) {
      outer.style.overflow = 'hidden';
      outer.style.width = `${Math.round(width * next)}px`;
      outer.style.height = `${Math.round(height * next)}px`;
    }
    if (fabricRoot) {
      fabricRoot.style.transform = `scale(${next})`;
      fabricRoot.style.transformOrigin = '0 0';
      fabricRoot.style.margin = '0';
    }
    canvas.requestRenderAll();
  }, [canvas, width, height]);

  const zoomIn = useCallback(() => {
    applyDisplayScale(displayScaleRef.current * 1.15);
  }, [applyDisplayScale]);

  const zoomOut = useCallback(() => {
    applyDisplayScale(displayScaleRef.current / 1.15);
  }, [applyDisplayScale]);

  const zoomToFit = useCallback(() => {
    if (!canvas) return;
    const canvasEl = canvas.getElement();
    const area =
      (canvasEl?.closest('.overflow-auto') as HTMLElement | null) ||
      (scaleOuterRef.current?.parentElement as HTMLElement | null);

    if (!area) {
      applyDisplayScale(1);
      return;
    }

    const pad = 64;
    const availW = Math.max(120, area.clientWidth - pad);
    const availH = Math.max(120, area.clientHeight - pad);
    const scale = Math.min(1, availW / width, availH / height);
    applyDisplayScale(scale);
  }, [canvas, width, height, applyDisplayScale]);
  zoomToFitRef.current = zoomToFit;

  // Group selected
  const groupSelected = useCallback(() => {
    if (!canvas) return;
    const active = canvas.getActiveObject();
    if (!active || active.type !== 'activeselection') return;
    // `toGroup` is not declared in current type defs, use type assertion
    (active as unknown as { toGroup(): void }).toGroup();
    canvas.requestRenderAll();
  }, [canvas]);

  // Ungroup selected
  const ungroupSelected = useCallback(() => {
    if (!canvas) return;
    const active = canvas.getActiveObject();
    if (!active || active.type !== 'group') return;
    (active as unknown as { toActiveSelection: () => FabricObject }).toActiveSelection();
    canvas.requestRenderAll();
  }, [canvas]);

  // Bring to front
  const bringToFront = useCallback(() => {
    if (!canvas) return;
    const selectedObject = canvas.getActiveObject();
    if (!selectedObject) return;
    canvas.bringObjectToFront(selectedObject);
    canvas.renderAll();
  }, [canvas]);

  // Send to back
  const sendToBack = useCallback(() => {
    if (!canvas) return;
    const selectedObject = canvas.getActiveObject();
    if (!selectedObject) return;
    canvas.sendObjectToBack(selectedObject);
    canvas.renderAll();
  }, [canvas]);

  const exportRaster = useCallback((opts: CanvasExportOptions = {}) => {
    if (!canvas || isCanvasDestroyed(canvas)) return;

    const format = opts.format === 'jpg' || opts.format === 'jpeg' ? 'jpeg' : 'png';
    const multiplier = opts.multiplier ?? 2;
    const quality = opts.quality ?? (format === 'jpeg' ? 0.9 : 1);
    const previousBg = canvas.backgroundColor;

    if (opts.includeBackground === false) {
      canvas.backgroundColor = 'transparent';
      canvas.renderAll();
    }

    const dataURL = canvas.toDataURL({
      format,
      quality,
      multiplier,
    });

    if (opts.includeBackground === false) {
      canvas.backgroundColor = previousBg;
      canvas.renderAll();
    }

    const link = document.createElement('a');
    link.download = opts.fileName || `design.${format === 'jpeg' ? 'jpg' : 'png'}`;
    link.href = dataURL;
    link.click();
  }, [canvas]);

  // Export as PNG
  const exportAsPNG = useCallback((opts?: CanvasExportOptions) => {
    exportRaster({ ...opts, format: 'png' });
  }, [exportRaster]);

  // Export as JPG
  const exportAsJPG = useCallback((opts?: CanvasExportOptions) => {
    exportRaster({ ...opts, format: 'jpeg' });
  }, [exportRaster]);

  // Export as SVG
  const exportAsSVG = useCallback(() => {
    if (!canvas || isCanvasDestroyed(canvas)) return;
    let url: string | undefined;
    try {
      const svg = addTextStyleMetadataToSvg(canvas.toSVG(), serializeCanvasDocument(canvas, initialData));
      const blob = new Blob([svg], { type: 'image/svg+xml' });
      url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = 'design.svg';
      link.href = url;
      link.click();
      window.dispatchEvent(new CustomEvent('canvas-exported', { detail: { format: 'svg' } }));
    } catch {
      window.dispatchEvent(new CustomEvent('canvas-command-error', {
        detail: { message: 'SVG export failed. Your editable canvas is unchanged; retry the export or save a JSON copy.' },
      }));
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }, [canvas, initialData]);

  // Export as PDF (backend first; fall back to high-res PNG so the user still gets an export)
  const exportAsPDF = useCallback(async (projectId: number) => {
    try {
      const response = await fetch(`/api/v1/projects/${projectId}/export_pdf/`, {
        method: 'POST',
        headers: {
          ...getBearerAuthHeader(),
        },
      });

      if (!response.ok) throw new Error('Export failed');

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = 'design.pdf';
      link.href = url;
      link.click();
      URL.revokeObjectURL(url);
      window.dispatchEvent(new CustomEvent('canvas-export-success', { detail: { format: 'pdf' } }));
    } catch (error) {
      console.error('PDF export failed, falling back to PNG:', error);
      exportAsPNG({ multiplier: 2, fileName: 'design-fallback.png' });
      window.dispatchEvent(
        new CustomEvent('canvas-export-fallback', {
          detail: {
            format: 'png',
            message: 'PDF export failed. Downloaded a PNG of your canvas instead.',
          },
        })
      );
    }
  }, [exportAsPNG]);

  const applyObjectProperty = useCallback((property: string, value: unknown) => {
    if (!canvas || isCanvasDestroyed(canvas)) return;
    if (typeof value === 'number' && !Number.isFinite(value)) {
      window.dispatchEvent(new CustomEvent('canvas-command-error', { detail: { message: 'Enter a finite value for this property.' } }));
      return;
    }
    if ((property === 'width' || property === 'height') && typeof value === 'number' && value <= 0) {
      window.dispatchEvent(new CustomEvent('canvas-command-error', { detail: { message: 'Width and height must be greater than zero.' } }));
      return;
    }
    const active = canvas.getActiveObjects();
    if (!active.length) return;

    const textStyleField: Record<string, string> = {
      fontFamily: 'font_family', fontSize: 'font_size_px', fontWeight: 'font_weight',
      fontStyle: 'font_style', textAlign: 'text_align', lineHeight: 'line_height',
      charSpacing: 'letter_spacing', direction: 'direction', underline: 'underline',
      linethrough: 'linethrough', overline: 'overline',
    };
    const canonicalField = textStyleField[property];
    if (canonicalField && typeof (active[0] as FabricObject & { text?: unknown }).text === 'string') {
      try {
        normalizeTextStyle({ ...syncTextStyleFromFabric(active[0] as unknown as Record<string, unknown>), [canonicalField]: value });
      } catch (error) {
        window.dispatchEvent(new CustomEvent('canvas-command-error', {
          detail: { message: error instanceof Error ? error.message : 'Invalid text style value.' },
        }));
        return;
      }
    }

    const propMap: Record<string, string> = {
      rotation: 'angle',
      borderRadius: 'rx',
      blendMode: 'globalCompositeOperation',
      letterSpacing: 'charSpacing',
      textColor: 'fill',
    };

    active.forEach((obj) => {
      if (property === 'opacity' && typeof value === 'number') {
        obj.set('opacity', value > 1 ? value / 100 : value);
      } else if ((property === 'x' || property === 'y') && typeof value === 'number') {
        const bounds = obj.getBoundingRect();
        const delta = property === 'x' ? { x: value - bounds.left, y: 0 } : { x: 0, y: value - bounds.top };
        const localDelta = sceneDeltaToParent(delta, obj.group?.calcTransformMatrix());
        obj.set({ left: (obj.left || 0) + localDelta.x, top: (obj.top || 0) + localDelta.y });
      } else if ((property === 'width' || property === 'height') && typeof value === 'number') {
        const base = property === 'width' ? obj.width : obj.height;
        if (base && base > 0) obj.set(property === 'width' ? 'scaleX' : 'scaleY', value / base);
      } else if (property === 'shadow') {
        obj.set('shadow', value as never);
      } else if (property === 'group') {
        // handled by toolbar
      } else {
        const fabricProp = propMap[property] || property;
        obj.set(fabricProp as keyof FabricObject, value as never);
        if (property === 'borderRadius') {
          obj.set('ry', value as never);
        }
      }
      obj.setCoords();
      if (typeof (obj as FabricObject & { text?: unknown }).text === 'string') {
        obj.set('text_style', syncTextStyleFromFabric(obj as unknown as Record<string, unknown>));
      }
    });
    canvas.requestRenderAll();
    window.dispatchEvent(new CustomEvent('canvas-local-change'));
  }, [canvas]);

  const getSelectedObjects = useCallback(() => {
    if (!canvas || isCanvasDestroyed(canvas)) return [];
    return canvas.getActiveObjects();
  }, [canvas]);

  const applyCritiqueFix = useCallback((elementId: string, operations: CritiqueOperation[]) => {
    if (!canvas || isCanvasDestroyed(canvas) || !elementId || !operations.length) return { ok: false, reason: 'Canvas is unavailable or this finding has no safe fix.' };
    const allowed = new Set<CritiqueProperty>(['fontSize', 'fill', 'left', 'top']);
    let target: (FabricObject & { id?: string; locked?: boolean; is_locked?: boolean; isLocked?: boolean }) | undefined;
    const seek = (objects: FabricObject[], prefix = '') => {
      for (let index = 0; index < objects.length; index += 1) {
        const object = objects[index] as FabricObject & { id?: string; getObjects?: () => FabricObject[] };
        const id = object.id || `${prefix}${index}`;
        if (id === elementId) { target = object; return true; }
        if (object.type === 'group' && object.getObjects && seek(object.getObjects(), `${id}.`)) return true;
      }
      return false;
    };
    seek(canvas.getObjects());
    if (!target) return { ok: false, reason: 'The finding is stale because its element no longer exists.' };
    if (target.locked || target.is_locked || target.isLocked || target.selectable === false || target.evented === false) return { ok: false, reason: 'This element is locked. Unlock it before applying the fix.' };
    for (const operation of operations) {
      if (!allowed.has(operation.property)) return { ok: false, reason: `Unsupported critique property: ${operation.property}.` };
      if ((target as unknown as Record<string, unknown>)[operation.property] !== operation.expected) return { ok: false, reason: `The ${operation.property} value changed after analysis. Run critique again before applying this fix.` };
      if (typeof operation.value === 'number' && !Number.isFinite(operation.value)) return { ok: false, reason: 'Fix values must be finite.' };
    }
    operations.forEach(operation => target!.set(operation.property as keyof FabricObject, operation.value as never));
    target.setCoords();
    if (typeof (target as FabricObject & { text?: unknown }).text === 'string') target.set('text_style', syncTextStyleFromFabric(target as unknown as Record<string, unknown>));
    canvas.requestRenderAll();
    // The editor records this change in its normal undo history and autosave queue.
    window.dispatchEvent(new CustomEvent('canvas-local-change'));
    return { ok: true as const };
  }, [canvas]);

  const applySemanticEdit = useCallback((plan: SemanticEditPlan) => {
    if (!canvas || isCanvasDestroyed(canvas)) return { ok: false, reason: 'Canvas is unavailable. Retry after it finishes loading.' };
    try {
      const source = serializeCanvasDocument(canvas, initialData);
      // Revalidate the complete diff against a fresh snapshot before touching Fabric.
      applySemanticEditToDocument(source, plan);
      let objects = canvas.getObjects();
      let target: (FabricObject & { id?: string }) | undefined;
      for (let index = 0; index < plan.targetPath.length; index += 1) {
        target = objects[plan.targetPath[index]] as (FabricObject & { id?: string }) | undefined;
        if (!target) return { ok: false, reason: 'The target moved after preview. Refresh the preview; no changes were made.' };
        if (index < plan.targetPath.length - 1) {
          const group = target as FabricObject & { getObjects?: () => FabricObject[] };
          objects = group.getObjects?.() || [];
        }
      }
      const id = target?.id || plan.targetPath.join('.');
      if (!target || id !== plan.targetId) return { ok: false, reason: 'The target changed after preview. Refresh the preview; no changes were made.' };
      const change = plan.changes[0];
      target.set(change.property as keyof FabricObject, change.after as never);
      target.setCoords();
      if (typeof (target as FabricObject & { text?: unknown }).text === 'string') {
        target.set('text_style', syncTextStyleFromFabric(target as unknown as Record<string, unknown>));
      }
      canvas.requestRenderAll();
      // Existing command history/autosave owns persistence and undo.
      window.dispatchEvent(new CustomEvent('canvas-local-change'));
      return { ok: true as const };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'The edit failed safely; the canvas was not changed.' };
    }
  }, [canvas, initialData]);

  const applyDesignStyle = useCallback((styleId: string): { ok: boolean; reason?: string; receipt?: StyleTransferResult } => {
    if (!canvas || isCanvasDestroyed(canvas)) return { ok: false, reason: 'Canvas is unavailable. Try again after it finishes loading.' };
    try {
      const snapshot = serializeCanvasDocument(canvas, initialData);
      if (!snapshot) return { ok: false, reason: 'The current design could not be read. No changes were made.' };
      const result = applyStyleTransfer(snapshot, styleId);
      const targets: FabricObject[] = [];
      for (const change of result.changes) {
        let objects = canvas.getObjects();
        let target: FabricObject | undefined;
        for (let depth = 0; depth < change.path.length; depth += 1) {
          target = objects[change.path[depth]];
          if (!target) return { ok: false, reason: 'The design changed while style transfer was being prepared. Run it again.' };
          if (depth < change.path.length - 1) {
            const group = target as FabricObject & { getObjects?: () => FabricObject[] };
            objects = group.getObjects?.() || [];
          }
        }
        const lockState = target as (FabricObject & { locked?: boolean; is_locked?: boolean; isLocked?: boolean }) | undefined;
        if (!target || lockState?.locked || lockState?.is_locked || lockState?.isLocked || target.selectable === false || target.evented === false) return { ok: false, reason: 'A target element is locked. No changes were made.' };
        targets.push(target);
      }
      result.changes.forEach((change, index) => {
        const target = targets[index];
        target.set(change.property as keyof FabricObject, change.after as never);
        if (change.property === 'fontFamily' && typeof (target as FabricObject & { text?: unknown }).text === 'string') {
          target.set('text_style', syncTextStyleFromFabric(target as unknown as Record<string, unknown>));
        }
        target.setCoords();
      });
      canvas.requestRenderAll();
      // One local-change event records a single reversible history snapshot and autosave.
      window.dispatchEvent(new CustomEvent('canvas-local-change'));
      return { ok: true, receipt: result };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'Style transfer failed before applying changes.' };
    }
  }, [canvas, initialData]);

  const applyAutoLayout = useCallback((direction: 'row' | 'column') => {
    if (!canvas || isCanvasDestroyed(canvas)) return;
    const selected = canvas.getActiveObjects();
    if (selected.length < 2) {
      setLayoutStatus('Select at least two objects to apply auto layout.');
      return;
    }
    try {
      const bounds = selected.map((object) => object.getBoundingRect());
      const left = Math.min(...bounds.map((box) => box.left));
      const top = Math.min(...bounds.map((box) => box.top));
      const right = Math.max(...bounds.map((box) => box.left + box.width));
      const bottom = Math.max(...bounds.map((box) => box.top + box.height));
      const children: LayoutBox[] = selected.map((object, index) => ({
        id: String(index), x: bounds[index].left - left, y: bounds[index].top - top,
        width: bounds[index].width, height: bounds[index].height,
      }));
      const result = layoutBoxes(children, { width: right - left, height: bottom - top }, {
        version: 1, direction, gap: 16, padding: 0, align: 'center', justify: 'start',
      }, width);
      result.boxes.forEach((box, index) => {
        const dx = left + box.x - bounds[index].left;
        const dy = top + box.y - bounds[index].top;
        const local = sceneDeltaToParent({ x: dx, y: dy }, selected[index].group?.calcTransformMatrix());
        selected[index].set({ left: (selected[index].left || 0) + local.x, top: (selected[index].top || 0) + local.y });
        selected[index].setCoords();
      });
      canvas.discardActiveObject();
      canvas.requestRenderAll();
      setLayoutStatus(`${selected.length} objects arranged in a ${direction}.`);
      window.dispatchEvent(new CustomEvent('canvas-local-change'));
    } catch (error) {
      const traceId = globalThis.crypto?.randomUUID?.() ?? `layout-${Date.now()}`;
      const message = error instanceof Error ? error.message : 'Auto layout could not be applied.';
      setLayoutStatus(`${message} Reference: ${traceId}`);
      window.dispatchEvent(new CustomEvent('canvas-command-error', { detail: { message, traceId } }));
    }
  }, [canvas, width]);

  // Helper function to convert hex to RGB
  const hexToRgb = useCallback((hex: string) => {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? {
      r: parseInt(result[1], 16) / 255,
      g: parseInt(result[2], 16) / 255,
      b: parseInt(result[3], 16) / 255,
    } : { r: 0, g: 0, b: 0 };
  }, []);

  // Export as Figma JSON
  const exportAsFigmaJSON = useCallback(() => {
    if (!canvas) return;

    const objects = canvas.getObjects();
    
    const figmaFormat = {
      name: "Exported Design",
      type: "FRAME",
      width: canvas.width,
      height: canvas.height,
      children: objects.map((obj) => {
        const baseNode = {
          name: obj.type || 'Object',
          x: obj.left || 0,
          y: obj.top || 0,
          width: (obj.width || 0) * (obj.scaleX || 1),
          height: (obj.height || 0) * (obj.scaleY || 1),
          rotation: obj.angle || 0,
          opacity: obj.opacity || 1,
        };

        const objWithProps = obj as unknown as Record<string, unknown>;
        
        if (obj.type === 'i-text' || obj.type === 'text') {
          return {
            ...baseNode,
            type: 'TEXT',
            characters: (objWithProps.text as string) || '',
            fontSize: (objWithProps.fontSize as number) || 16,
            fontFamily: (objWithProps.fontFamily as string) || 'Inter',
            fills: [{
              type: 'SOLID',
              color: hexToRgb((objWithProps.fill as string) || '#000000'),
            }],
          };
        } else if (obj.type === 'rect') {
          return {
            ...baseNode,
            type: 'RECTANGLE',
            fills: [{
              type: 'SOLID',
              color: hexToRgb((objWithProps.fill as string) || '#CCCCCC'),
            }],
            cornerRadius: (objWithProps.rx as number) || 0,
          };
        } else if (obj.type === 'circle') {
          return {
            ...baseNode,
            type: 'ELLIPSE',
            fills: [{
              type: 'SOLID',
              color: hexToRgb((objWithProps.fill as string) || '#CCCCCC'),
            }],
          };
        }

        return baseNode;
      }),
    };

    const json = JSON.stringify(figmaFormat, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = 'design-figma.json';
    link.href = url;
    link.click();
    URL.revokeObjectURL(url);
  }, [canvas, hexToRgb]);
  
  // Persistable canvas snapshot for save/reload
  const getCanvasData = useCallback(() => {
    if (!canvas || isCanvasDestroyed(canvas)) return null;
    return serializeCanvasDocument(canvas, initialData);
  }, [canvas, initialData]);

  const loadCanvasData = useCallback((data: Record<string, unknown>) => {
    if (!canvas || isCanvasDestroyed(canvas) || !data) return Promise.resolve();
    isUndoingRef.current = true;
    return canvas.loadFromJSON(migrateTextDocumentToV1(data))
      .then(() => {
        if (isCanvasDestroyed(canvas)) return;
        canvas.renderAll();
        const snapshot = serializeCanvasDocument(canvas, data);
        commandBusRef.current?.reset(snapshot);
        window.dispatchEvent(new CustomEvent('canvas-history-change', {
          detail: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
        }));
      })
      .catch((error) => {
        window.dispatchEvent(new CustomEvent('canvas-command-error', { detail: { message: 'Could not load the requested canvas state.' } }));
        throw error;
      })
      .finally(() => { isUndoingRef.current = false; });
  }, [canvas]);

  // Render AI-generated design onto the canvas
  const renderAIDesign = useCallback((aiResult: Record<string, unknown>) => {
    if (!canvas || isCanvasDestroyed(canvas)) {
      console.warn('Cannot render AI design: canvas not ready');
      return false;
    }

    const nested = aiResult.result as Record<string, unknown> | undefined;
    const normalized: Record<string, unknown> = {
      ...aiResult,
      components:
        (aiResult.components as unknown[]) ||
        (nested?.components as unknown[]) ||
        [],
    };

    const components = (normalized.components as unknown[]) || [];
    if (components.length === 0) {
      console.warn('No components to render from AI result');
      return false;
    }

    const renderer = rendererRef.current ?? new AdvancedCanvasRenderer(canvas);
    rendererRef.current = renderer;
    renderer.renderAIResult(normalized as Parameters<AdvancedCanvasRenderer['renderAIResult']>[0]);
    // Fit full artboard into the visible editor viewport
    requestAnimationFrame(() => {
      zoomToFit();
    });
    return true;
  }, [canvas, zoomToFit]);

  // Expose methods for external use
  useEffect(() => {
    if (canvas) {
      (window as unknown as { canvasEditor?: unknown }).canvasEditor = {
        canvas,
        addText,
        addRectangle,
        addCircle,
        addTriangle,
        addLine,
        addImage,
        deleteSelected,
        cloneSelected,
        bringToFront,
        sendToBack,
        groupSelected,
        ungroupSelected,
        zoomIn,
        zoomOut,
        zoomToFit,
        undo,
        redo,
        exportAsPNG,
        exportAsJPG,
        exportAsSVG,
        exportAsPDF,
        exportAsFigmaJSON,
        handleSave,
        getCanvasData,
        loadCanvasData,
        renderAIDesign,
        applyObjectProperty,
        getSelectedObjects,
        applyCritiqueFix,
        applySemanticEdit,
        applyDesignStyle,
      };
    }

    return () => {
      type WindowCanvasAPI = { zoomToFit?: () => void };
      const current = (window as unknown as { canvasEditor?: WindowCanvasAPI }).canvasEditor;
      if (current?.zoomToFit === zoomToFit) {
        delete (window as unknown as { canvasEditor?: WindowCanvasAPI }).canvasEditor;
      }
    };
  }, [canvas, addText, addRectangle, addCircle, addTriangle, addLine, addImage, deleteSelected, cloneSelected, bringToFront, sendToBack, groupSelected, ungroupSelected, zoomIn, zoomOut, zoomToFit, undo, redo, exportAsPNG, exportAsJPG, exportAsSVG, exportAsPDF, exportAsFigmaJSON, handleSave, getCanvasData, loadCanvasData, renderAIDesign, applyObjectProperty, getSelectedObjects, applyCritiqueFix, applySemanticEdit, applyDesignStyle]);

  return (
    <div className="canvas-editor relative" ref={scaleOuterRef} style={{ touchAction: 'none' }}>
      <canvas ref={canvasRef} tabIndex={0} role="application" aria-label="Design canvas" aria-describedby="design-canvas-keyboard-help" />
      <p id="design-canvas-keyboard-help" className="sr-only">
        Canvas editing area. Press T to add text, R to add a rectangle, or O to add a circle. Press Delete or Backspace to remove the selected object. Use Control or Command plus Z to undo, and Control or Command plus S to save. Use the Canvas tools toolbar and Properties panel for precise edits.
      </p>
      <details className="absolute left-2 top-2 z-20 w-64 max-h-[calc(100%-1rem)] overflow-auto rounded-md bg-background/95 p-2 shadow">
        <summary className="cursor-pointer select-none px-1 py-1 text-sm font-medium focus-visible:outline focus-visible:outline-2">Components</summary>
        <div className="mt-2 max-h-[70vh] overflow-auto">
          <ComponentLibrary canvas={canvas} />
        </div>
      </details>
      <div className="absolute right-2 top-2 z-20 flex gap-1 rounded-md bg-background/95 p-1 shadow" aria-label="Auto layout controls">
        <button type="button" onClick={() => applyAutoLayout('row')} disabled={selectedObjectCount < 2} className="rounded border px-2 py-1 text-xs disabled:opacity-50" aria-label="Arrange selected objects in a row">Arrange row</button>
        <button type="button" onClick={() => applyAutoLayout('column')} disabled={selectedObjectCount < 2} className="rounded border px-2 py-1 text-xs disabled:opacity-50" aria-label="Arrange selected objects in a column">Arrange column</button>
      </div>
      <span className="sr-only" role="status" aria-live="polite">{layoutStatus}</span>
      <AlignmentGuides canvas={canvas} displayScale={displayScale} />
    </div>
  );
};

export default CanvasEditor;
