import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { applySemanticEditToDocument } from '@/lib/semantic-edit-agent';
import { SemanticEditPanel } from './SemanticEditPanel';

const makeDocument = () => ({
  objects: [
    { id: 'title', name: 'Title', type: 'i-text', text: 'Campaign', fontSize: 12, fill: '#222222' },
    { id: 'shape', name: 'Shape', type: 'rect', fill: '#00AA00', left: 90 },
  ],
  vector_paths: [{ id: 'vector-kept', points: [[1, 2], [3, 4]] }],
  whiteboard_elements: [{ id: 'board-kept', data: 'untouched' }],
});

afterEach(() => { cleanup(); delete window.canvasEditor; });

describe('SemanticEditPanel', () => {
  it('previews, applies and undoes an editable text change while preserving non-target data', async () => {
    const user = userEvent.setup();
    let document: Record<string, unknown> = makeDocument();
    let prior: Record<string, unknown> | null = null;
    window.canvasEditor = {
      getCanvasData: () => structuredClone(document),
      applySemanticEdit: plan => {
        try { prior = structuredClone(document); document = applySemanticEditToDocument(document, plan); return { ok: true }; }
        catch (error) { return { ok: false, reason: error instanceof Error ? error.message : 'Apply failed.' }; }
      },
      undo: () => { if (prior) document = prior; },
    };
    render(<SemanticEditPanel />);
    await user.type(screen.getByRole('textbox', { name: 'One edit instruction' }), 'change Title text to "Summer launch"');
    await user.click(screen.getByRole('button', { name: 'Preview semantic edit' }));
    expect(await screen.findByRole('group', { name: 'Edit diff preview' })).toHaveTextContent('Campaign → Summer launch');
    await user.click(screen.getByRole('button', { name: 'Apply edit' }));
    const edited = document.objects as Array<Record<string, unknown>>;
    expect(edited[0].text).toBe('Summer launch');
    expect(edited[1]).toEqual(makeDocument().objects[1]);
    expect(document.vector_paths).toEqual(makeDocument().vector_paths);
    expect(document.whiteboard_elements).toEqual(makeDocument().whiteboard_elements);
    await user.click(screen.getByRole('button', { name: 'Undo edit' }));
    expect((document.objects as Array<Record<string, unknown>>)[0].text).toBe('Campaign');
  });

  it('disables semantic edits for access-blocked/read-only projects', async () => {
    const user = userEvent.setup();
    const original = makeDocument();
    let document: Record<string, unknown> = structuredClone(original);
    window.canvasEditor = { getCanvasData: () => document, applySemanticEdit: plan => { document = applySemanticEditToDocument(document, plan); return { ok: true }; } };
    render(<SemanticEditPanel readOnly />);
    const input = screen.getByRole('textbox', { name: 'One edit instruction' });
    expect(input).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Preview semantic edit' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Preview semantic edit' }));
    expect(document).toEqual(original);
  });

  it('surfaces unsupported requests and cancellation without mutating the canvas', async () => {
    const user = userEvent.setup();
    let reads = 0;
    const original = makeDocument();
    window.canvasEditor = { getCanvasData: () => { reads += 1; return structuredClone(original); } };
    render(<SemanticEditPanel />);
    await user.type(screen.getByRole('textbox', { name: 'One edit instruction' }), 'run arbitrary code');
    await user.click(screen.getByRole('button', { name: 'Preview semantic edit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/code execution and permission changes are never accepted/i);
    expect(reads).toBe(1);
    fireEvent.change(screen.getByRole('textbox', { name: 'One edit instruction' }), { target: { value: 'set Title font size to 40' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview semantic edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel edit preview' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/Preview cancelled/i);
    expect(reads).toBe(1);
    expect(original.objects[0].fontSize).toBe(12);
  });
});
