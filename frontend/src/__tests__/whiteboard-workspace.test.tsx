import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WhiteboardCanvas } from '@/components/whiteboard/WhiteboardCanvas';

describe('saved whiteboard canvas', () => {
  it('starts empty and reports newly added notes for project persistence', async () => {
    const changed = vi.fn();
    render(<WhiteboardCanvas initialElements={[]} onElementsChange={changed} />);
    expect(screen.queryByText('John Doe')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sticky Note' }));
    fireEvent.click(screen.getByRole('application', { name: 'Whiteboard canvas' }), { clientX: 200, clientY: 200 });
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith([expect.objectContaining({ type: 'sticky', position: { x: 100, y: 100 } })]));
  });

  it('renders saved content and keeps its data through edits', async () => {
    const changed = vi.fn();
    render(<WhiteboardCanvas initialElements={[{ id: 'saved', type: 'sticky', position: { x: 10, y: 10 }, size: { width: 200, height: 200 }, rotation: 0, zIndex: 1, isLocked: false, data: { type: 'sticky', content: 'Saved idea', color: '#FEF08A', author: 'Me', votes: 0, votedBy: [] } }]} onElementsChange={changed} />);
    fireEvent.doubleClick(screen.getByText('Saved idea'));
    const editor = screen.getByPlaceholderText('Type something...');
    fireEvent.change(editor, { target: { value: 'Edited idea' } });
    fireEvent.blur(editor, { target: { value: 'Edited idea' } });
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'saved', data: expect.objectContaining({ content: 'Edited idea' }) })]));
  });
});
