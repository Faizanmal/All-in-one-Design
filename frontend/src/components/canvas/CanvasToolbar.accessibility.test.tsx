import React, { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { CanvasToolbar } from './CanvasToolbar';

type Item = { type: string; left: number };

function KeyboardDesign() {
  const [items, setItems] = useState<Item[]>([]);
  const [exported, setExported] = useState('');
  const add = (type: string) => setItems((current) => [...current, { type, left: current.length * 20 }]);
  const selected = items.length > 0;

  return (
    <main>
      <CanvasToolbar
        onAddText={() => add('text')}
        onAddRectangle={() => add('rectangle')}
        onAddCircle={() => add('circle')}
        onAddImage={() => add('image')}
        onDelete={() => setItems((current) => current.slice(0, -1))}
        onClone={() => add('duplicate')}
        onBringToFront={() => setItems((current) => [...current].reverse())}
        onSendToBack={() => setItems((current) => [...current].reverse())}
        onExportPNG={() => setExported('PNG')}
        onExportSVG={() => setExported('SVG')}
        onSave={() => setExported('saved')}
        onAIGenerate={() => setExported('generated')}
        onAlignCenter={() => setItems((current) => current.map((item) => ({ ...item, left: 100 })))}
        hasSelection={selected}
      />
      <ul aria-label="Design objects">
        {items.map((item, index) => <li key={`${item.type}-${index}`}>{item.type} at {item.left}</li>)}
      </ul>
      <output aria-label="Last action">{exported}</output>
    </main>
  );
}

describe('CanvasToolbar keyboard access', () => {
  it('supports keyboard-only create, edit, align and vector export', async () => {
    const user = userEvent.setup();
    render(<KeyboardDesign />);

    const addText = screen.getByRole('button', { name: 'Add text' });
    addText.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('text at 0')).toBeInTheDocument();

    screen.getByRole('button', { name: 'Add rectangle' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('rectangle at 20')).toBeInTheDocument();

    screen.getByRole('button', { name: 'Align and distribute' }).focus();
    await user.keyboard('{Enter}');
    const alignCenter = await screen.findByRole('button', { name: 'Align center' });
    alignCenter.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('text at 100')).toBeInTheDocument();

    screen.getByRole('button', { name: 'Export' }).focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByLabelText('Last action')).toHaveTextContent('SVG'));
  });

  it('has no axe critical or serious violations in its interactive controls', async () => {
    render(<KeyboardDesign />);
    const result = await axe.run(document.querySelector('main')!, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
    });
    const serious = result.violations.filter((violation) => ['critical', 'serious'].includes(violation.impact ?? ''));
    expect(serious, JSON.stringify(serious, null, 2)).toHaveLength(0);
  });
});
