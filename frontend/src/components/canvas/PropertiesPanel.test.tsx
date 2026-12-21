import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { FabricObject } from '@/types/fabric';
import { PropertiesPanel } from './PropertiesPanel';

describe('PropertiesPanel canvas interactions', () => {
  it('edits scene position and dimensions through labeled keyboard-accessible controls', async () => {
    const user = userEvent.setup();
    const onPropertyChange = vi.fn();
    const selected = {
      left: 12, top: 18, width: 80, height: 40, scaleX: 1.5, scaleY: 2, angle: 0, opacity: 1,
      getBoundingRect: () => ({ left: 12, top: 18, width: 120, height: 80 }),
    } as unknown as FabricObject;
    render(<PropertiesPanel selectedElements={[selected]} onPropertyChange={onPropertyChange} />);

    expect(screen.getByLabelText('X')).toHaveValue(12);
    expect(screen.getByLabelText('W')).toHaveValue(120);
    screen.getByLabelText('X').focus();
    await user.keyboard('{Control>}a{/Control}42');
    expect(onPropertyChange).toHaveBeenCalledWith('x', 42);

    fireEvent.change(screen.getByLabelText('W'), { target: { value: '180' } });
    expect(onPropertyChange).toHaveBeenCalledWith('width', 180);
    expect(screen.getByRole('button', { name: 'Lock aspect ratio' })).toBeEnabled();

    await user.click(screen.getByRole('tab', { name: /Text/ }));
    await user.selectOptions(screen.getByLabelText('Font Family'), 'Nirmala UI');
    await user.selectOptions(screen.getByLabelText('Text direction'), 'rtl');
    expect(onPropertyChange).toHaveBeenCalledWith('fontFamily', 'Nirmala UI');
    expect(onPropertyChange).toHaveBeenCalledWith('direction', 'rtl');
  });

  it('ignores empty numeric edits instead of sending NaN into Fabric transforms', () => {
    const onPropertyChange = vi.fn();
    const selected = { left: 1, top: 2, width: 30, height: 20, getBoundingRect: () => ({ left: 1, top: 2, width: 30, height: 20 }) } as unknown as FabricObject;
    render(<PropertiesPanel selectedElements={[selected]} onPropertyChange={onPropertyChange} />);
    fireEvent.change(screen.getByLabelText('X'), { target: { value: '' } });
    expect(onPropertyChange).not.toHaveBeenCalled();
  });

  it('shows an actionable empty state when no canvas object is selected', () => {
    render(<PropertiesPanel selectedElements={[]} onPropertyChange={vi.fn()} />);
    expect(screen.getByText('Select an element to edit its properties')).toBeVisible();
  });
});
