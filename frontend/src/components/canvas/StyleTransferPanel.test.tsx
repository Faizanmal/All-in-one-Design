import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { applyStyleTransfer, DESIGN_STYLES } from '@/lib/style-transfer';
import { StyleTransferPanel } from './StyleTransferPanel';

const design = { objects: [{ id: 'copy', type: 'i-text', text: 'Hello', fill: '#111111' }, { id: 'logo', type: 'rect', fill: '#222222' }] };
afterEach(() => { cleanup(); delete window.canvasEditor; });

describe('StyleTransferPanel', () => {
  it('offers ten variations, applies a semantic diff, and makes the operation undoable', async () => {
    const user = userEvent.setup();
    const receipt = applyStyleTransfer(design, 'editorial');
    const undo = vi.fn();
    window.canvasEditor = { applyDesignStyle: vi.fn(() => ({ ok: true, receipt })), undo };
    render(<StyleTransferPanel />);
    expect(screen.getByRole('combobox', { name: /choose from 10 styles/i }).querySelectorAll('option')).toHaveLength(10);
    await user.selectOptions(screen.getByRole('combobox'), DESIGN_STYLES[9].id);
    await user.click(screen.getByRole('button', { name: 'Apply style variation' }));
    expect(await screen.findByText(/semantic diff: \d+ property changes/i)).toBeInTheDocument();
    expect(window.canvasEditor.applyDesignStyle).toHaveBeenCalledWith('sunset');
    expect(screen.getByRole('status')).toHaveTextContent(/editable elements.*Undo is available/i);
    await user.click(screen.getByRole('button', { name: 'Undo style' }));
    expect(undo).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent(/original design is restored/i);
  });

  it('disables changes for view-only projects and reports errors without losing retry access', async () => {
    const user = userEvent.setup();
    const applyDesignStyle = vi.fn(() => ({ ok: false, reason: 'Canvas is unavailable.' }));
    window.canvasEditor = { applyDesignStyle };
    const { rerender } = render(<StyleTransferPanel readOnly />);
    expect(screen.getByRole('button', { name: 'Apply style variation' })).toBeDisabled();
    rerender(<StyleTransferPanel />);
    await user.click(screen.getByRole('button', { name: 'Apply style variation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Canvas is unavailable');
    expect(screen.getByRole('button', { name: 'Apply style variation' })).toBeEnabled();
    expect(applyDesignStyle).toHaveBeenCalledOnce();
  });

  it('cancels a queued transformation before it reaches the editor', async () => {
    const user = userEvent.setup();
    const applyDesignStyle = vi.fn();
    window.canvasEditor = { applyDesignStyle };
    render(<StyleTransferPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Apply style variation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('status')).toHaveTextContent(/cancelled.*not changed/i);
    expect(applyDesignStyle).not.toHaveBeenCalled();
  });
});
