import { describe, expect, it } from 'vitest';
import {
  findSnapCorrection,
  sceneDeltaToParent,
  sceneToScreen,
  screenToScene,
  snapThresholdInScene,
} from './canvas-geometry';

describe('precision canvas geometry', () => {
  it('converts canvas points through zoom and pan in both directions', () => {
    const viewport = [2, 0, 0, 2, 30, -10] as const;
    const screen = sceneToScreen({ x: 15, y: 20 }, 0.5, viewport);
    expect(screen).toEqual({ x: 30, y: 15 });
    expect(screenToScene(screen, 0.5, viewport)).toEqual({ x: 15, y: 20 });
  });

  it('keeps snapping tolerance visually constant across display and canvas zoom', () => {
    expect(snapThresholdInScene(8, 1, [1, 0, 0, 1, 0, 0])).toBe(8);
    expect(snapThresholdInScene(8, 0.5, [2, 0, 0, 2, 0, 0])).toBe(8);
    const moving = { left: 20, top: 20, width: 30, height: 30 };
    const target = { left: 55, top: 20, width: 30, height: 30 };
    expect(findSnapCorrection(moving, target, 8)).toEqual({ x: 5, y: 0 });
    expect(findSnapCorrection(moving, target, 4)).toBeNull();
  });

  it('converts scene movement to local coordinates inside translated, rotated and scaled groups', () => {
    const angle = Math.PI / 2;
    const scale = 2;
    const matrix = [Math.cos(angle) * scale, Math.sin(angle) * scale, -Math.sin(angle) * scale, Math.cos(angle) * scale, 120, 40] as const;
    const local = sceneDeltaToParent({ x: 0, y: 20 }, matrix);
    expect(local.x).toBeCloseTo(10);
    expect(local.y).toBeCloseTo(0);
    expect(sceneDeltaToParent({ x: 9, y: -4 })).toEqual({ x: 9, y: -4 });
  });

  it('rejects singular, non-finite and invalid zoom inputs instead of emitting corrupt coordinates', () => {
    expect(() => screenToScene({ x: 1, y: 2 }, 1, [0, 0, 0, 0, 0, 0])).toThrow(/invertible/);
    expect(() => screenToScene({ x: Infinity, y: 2 }, 1, [1, 0, 0, 1, 0, 0])).toThrow(/finite/);
    expect(() => snapThresholdInScene(8, 0, [1, 0, 0, 1, 0, 0])).toThrow(/positive/);
  });
});
