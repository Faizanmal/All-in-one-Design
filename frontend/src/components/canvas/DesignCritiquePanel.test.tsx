import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { applyCritiqueFixToDocument } from '@/lib/design-critique';
import { DesignCritiquePanel } from './DesignCritiquePanel';

const source = () => ({ objects: [
  { id: 'copy', type: 'i-text', text: 'Title', fontSize: 8, fill: '#000000', left: 10, top: 10, width: 100, height: 20 },
  { id: 'locked', type: 'rect', left: 210, top: 0, width: 40, height: 20, selectable: false, locked: true },
] });

afterEach(() => { cleanup(); delete window.canvasEditor; });

describe('DesignCritiquePanel', () => {
  it('shows rule evidence, applies a scoped fix, and undoes it through editor history', async () => {
    const user = userEvent.setup();
    let documentData: Record<string, unknown> = source();
    let inverse: ReturnType<typeof applyCritiqueFixToDocument>['inverse'] = [];
    let elementId = '';
    window.canvasEditor = {
      getCanvasData: () => structuredClone(documentData),
      applyCritiqueFix: (id, operations) => {
        try {
          const applied = applyCritiqueFixToDocument(documentData, id, operations);
          documentData = applied.document; inverse = applied.inverse; elementId = id;
          return { ok: true };
        } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : 'Fix failed.' }; }
      },
      undo: () => { documentData = applyCritiqueFixToDocument(documentData, elementId, inverse).document; },
    };
    render(<DesignCritiquePanel canvasWidth={200} canvasHeight={100} />);
    await user.click(screen.getByRole('button', { name: 'Run design critique' }));
    expect(await screen.findByText('Text may be too small')).toBeInTheDocument();
    await user.click(screen.getAllByText('Rule evidence')[0]);
    expect(screen.getByText('minimum-text-size', { exact: false })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Apply fix for Text may be too small' }));
    const objectsAfterFix = documentData.objects as Array<Record<string, unknown>>;
    expect(objectsAfterFix[0].fontSize).toBe(12);
    expect(objectsAfterFix[1].left).toBe(210);
    expect(await screen.findByRole('status')).toHaveTextContent(/fix applied.*Undo is available/i);
    await user.click(screen.getByRole('button', { name: /Undo last fix/i }));
    expect((documentData.objects as Array<Record<string, unknown>>)[0].fontSize).toBe(8);
    expect(await screen.findByRole('status')).toHaveTextContent(/Fix undone/i);
  });

  it('disables fixes for view-only projects and reports malformed snapshots without changing the canvas', async () => {
    const user = userEvent.setup();
    window.canvasEditor = { getCanvasData: () => ({ objects: [{ id: 'copy', type: 'i-text', text: 'Title', fontSize: 8 }] }), applyCritiqueFix: vi.fn(() => ({ ok: false })) };
    const { rerender } = render(<DesignCritiquePanel canvasWidth={200} canvasHeight={100} readOnly />);
    await user.click(screen.getByRole('button', { name: 'Run design critique' }));
    const fix = await screen.findByRole('button', { name: 'Apply fix for Text may be too small' });
    expect(fix).toBeDisabled();
    expect(window.canvasEditor.applyCritiqueFix).not.toHaveBeenCalled();

    window.canvasEditor.getCanvasData = () => ({ objects: [{ id: 'broken', type: 'text', fontSize: Number.NaN }] });
    rerender(<DesignCritiquePanel canvasWidth={200} canvasHeight={100} />);
    await user.click(screen.getByRole('button', { name: 'Run design critique' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid fontSize/);
    expect((await screen.findByRole('status')).textContent).toMatch(/Critique failed/);
  });

  it('cancels a queued critique before reading the document', () => {
    window.canvasEditor = { getCanvasData: vi.fn(() => source()) };
    render(<DesignCritiquePanel canvasWidth={200} canvasHeight={100} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run design critique' }));
    expect(screen.getByRole('button', { name: 'Cancel critique' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel critique' }));
    expect(screen.getByRole('status')).toHaveTextContent(/Critique cancelled/);
    expect(window.canvasEditor.getCanvasData).not.toHaveBeenCalled();
  });
});
