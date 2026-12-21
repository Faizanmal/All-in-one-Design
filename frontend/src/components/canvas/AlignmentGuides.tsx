/**
 * Enterprise Alignment Guides Engine
 * High-performance smart snapping and alignment guides (Figma/Sketch style)
 */
'use client';

import { useEffect, useCallback, useRef } from 'react';
import type { FabricCanvas, FabricObject, FabricEvent } from '@/types/fabric';
import { findSnapCorrection, sceneDeltaToParent, snapThresholdInScene } from '@/lib/canvas-geometry';

// we need to access the top canvas context which isn't in the default
// FabricCanvas definition.  add a small helper type so we can avoid any.
type CanvasWithTopContext = FabricCanvas & { contextTop?: CanvasRenderingContext2D | null };

interface AlignmentGuidesProps {
  canvas: FabricCanvas | null;
  snapThreshold?: number;
  guideColor?: string;
  snapCenter?: boolean;
  snapEdges?: boolean;
  displayScale?: number;
}

interface GuideLine {
  type: 'vertical' | 'horizontal';
  position: number;
  start: number;
  end: number;
}

const applyGuideStyle = (ctx: CanvasRenderingContext2D, color: string) => {
  // Apply drawing style in a helper so this callback does not directly mutate a prop-like value
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash([0, 0]);
};

export function AlignmentGuides({
  canvas,
  snapThreshold = 8,
  guideColor = '#ff4b4b', // Figma-style red/pink
  snapCenter = true,
  snapEdges = true,
  displayScale = 1,
}: AlignmentGuidesProps) {
  const activeGuidesRef = useRef<GuideLine[]>([]);
  const isMovingRef = useRef(false);

  // High-performance direct context drawing
  const drawGuidesOnContext = useCallback(() => {
    if (!canvas || activeGuidesRef.current.length === 0) return;

    // We draw on the top context so it overlays everything
    // TypeScript might complain about contextTop, so we use type assertion
    const ctx = (canvas as CanvasWithTopContext).contextTop;
    const drawingCtx = ctx;
    if (!drawingCtx) return;

    drawingCtx.save();
    drawingCtx.beginPath();

    // Apply style through helper; avoids direct mutable prop-like assignments from the component body
    applyGuideStyle(drawingCtx, guideColor);

    // Scale to match retina displays if fabric does viewport scaling
    const vpt = canvas.viewportTransform;
    if (vpt) {
      // transform context according to canvas zoom/pan
      drawingCtx.transform(vpt[0], vpt[1], vpt[2], vpt[3], vpt[4], vpt[5]);
    }

    activeGuidesRef.current.forEach(guide => {
      if (guide.type === 'vertical') {
        drawingCtx.moveTo(guide.position + 0.5, guide.start);
        drawingCtx.lineTo(guide.position + 0.5, guide.end);
      } else {
        drawingCtx.moveTo(guide.start, guide.position + 0.5);
        drawingCtx.lineTo(guide.end, guide.position + 0.5);
      }
    });

    drawingCtx.stroke();
    drawingCtx.restore();
  }, [canvas, guideColor]);

  const clearGuides = useCallback(() => {
    activeGuidesRef.current = [];
    if (canvas) {
      // Trigger a re-render to clear the top context
      canvas.clearContext((canvas as CanvasWithTopContext).contextTop);
      canvas.renderAll();
    }
  }, [canvas]);

  const getObjBounds = (obj: FabricObject) => {
    obj.setCoords();
    const br = obj.getBoundingRect();
    return {
      left: br.left,
      right: br.left + br.width,
      center: br.left + br.width / 2,
      top: br.top,
      bottom: br.top + br.height,
      middle: br.top + br.height / 2,
      width: br.width,
      height: br.height
    };
  };

  const findSnapPoints = useCallback((movingObj: FabricObject) => {
    if (!canvas) return { x: undefined, y: undefined, guides: [] };

    const objects = canvas.getObjects().filter((obj) => obj !== movingObj && obj.visible);
    const threshold = snapThresholdInScene(snapThreshold, displayScale, canvas.viewportTransform || [1, 0, 0, 1, 0, 0]);
    const movingBounds = getObjBounds(movingObj);
    const guides: GuideLine[] = [];

    let snapX: number | undefined = undefined;
    let snapY: number | undefined = undefined;

    // Viewport bounds
    const canvasWidth = canvas.getWidth();
    const canvasHeight = canvas.getHeight();

    // Calculate global line spans
    const vLineStart = -10000;
    const vLineEnd = 10000;

    // Check canvas center snapping
    if (snapCenter) {
      const cx = canvasWidth / 2;
      const cy = canvasHeight / 2;

      if (Math.abs(movingBounds.center - cx) < threshold) {
        snapX = cx - movingBounds.width / 2;
        guides.push({ type: 'vertical', position: cx, start: vLineStart, end: vLineEnd });
      }
      if (Math.abs(movingBounds.middle - cy) < threshold) {
        snapY = cy - movingBounds.height / 2;
        guides.push({ type: 'horizontal', position: cy, start: vLineStart, end: vLineEnd });
      }
    }

    // Check object snapping
    objects.forEach((obj) => {
      const targetBounds = getObjBounds(obj);

      const correction = findSnapCorrection(movingBounds, targetBounds, threshold, { edges: snapEdges, center: snapCenter });
      if (correction && correction.x !== 0 && snapX === undefined) {
        snapX = movingBounds.left + correction.x;
        const pairs = [
          [targetBounds.left, movingBounds.left + correction.x],
          [targetBounds.right, movingBounds.left + movingBounds.width + correction.x],
          [targetBounds.center, movingBounds.center + correction.x],
        ];
        const position = pairs.sort((a, b) => Math.abs(a[0] - a[1]) - Math.abs(b[0] - b[1]))[0][0];
        guides.push({ type: 'vertical', position, start: Math.min(movingBounds.top, targetBounds.top) - 50, end: Math.max(movingBounds.bottom, targetBounds.bottom) + 50 });
      }
      if (correction && correction.y !== 0 && snapY === undefined) {
        snapY = movingBounds.top + correction.y;
        const pairs = [
          [targetBounds.top, movingBounds.top + correction.y],
          [targetBounds.bottom, movingBounds.top + movingBounds.height + correction.y],
          [targetBounds.middle, movingBounds.middle + correction.y],
        ];
        const position = pairs.sort((a, b) => Math.abs(a[0] - a[1]) - Math.abs(b[0] - b[1]))[0][0];
        guides.push({ type: 'horizontal', position, start: Math.min(movingBounds.left, targetBounds.left) - 50, end: Math.max(movingBounds.right, targetBounds.right) + 50 });
      }
    });

    return { x: snapX, y: snapY, guides };
  }, [canvas, snapThreshold, snapEdges, snapCenter, displayScale]);

  useEffect(() => {
    if (!canvas) return;

    const handleObjectMoving = (e: FabricEvent) => {
      if (!isMovingRef.current) return;

      const obj = e.target;
      // Exclude group scaling/rotation from snapping for stability
      if (!obj || obj.type === 'activeSelection') return;

      const { x, y, guides } = findSnapPoints(obj);

      let snapped = false;
      if (x !== undefined || y !== undefined) {
        const bounds = getObjBounds(obj);
        const worldDelta = { x: (x ?? bounds.left) - bounds.left, y: (y ?? bounds.top) - bounds.top };
        const parentMatrix = obj.group?.calcTransformMatrix();
        const localDelta = sceneDeltaToParent(worldDelta, parentMatrix as [number, number, number, number, number, number] | undefined);
        obj.set({ left: (obj.left || 0) + localDelta.x, top: (obj.top || 0) + localDelta.y });
        snapped = true;
      }

      activeGuidesRef.current = guides;

      if (snapped) {
        obj.setCoords();
      }

      // Trigger a re-render to execute after:render hook
      canvas.requestRenderAll();
    };

    const handleBeforeRender = () => {
      if (canvas) {
        canvas.clearContext((canvas as CanvasWithTopContext).contextTop);
      }
    };

    const handleAfterRender = () => {
      if (isMovingRef.current && activeGuidesRef.current.length > 0) {
        drawGuidesOnContext();
      }
    };

    const handleMouseDown = () => {
      isMovingRef.current = true;
    };

    const handleMouseUp = () => {
      isMovingRef.current = false;
      clearGuides();
    };

    // Attach high-performance events
    canvas.on('object:moving', handleObjectMoving);
    canvas.on('mouse:down', handleMouseDown);
    canvas.on('mouse:up', handleMouseUp);
    canvas.on('before:render', handleBeforeRender);
    canvas.on('after:render', handleAfterRender);

    return () => {
      canvas.off('object:moving', handleObjectMoving);
      canvas.off('mouse:down', handleMouseDown);
      canvas.off('mouse:up', handleMouseUp);
      canvas.off('before:render', handleBeforeRender);
      canvas.off('after:render', handleAfterRender);
      clearGuides();
    };
  }, [canvas, findSnapPoints, drawGuidesOnContext, clearGuides]);

  return null;
}
