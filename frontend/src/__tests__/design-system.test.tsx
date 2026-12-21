import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');
const block = (selector: string) => {
  const match = css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`Missing design token block: ${selector}`);
  return Object.fromEntries(
    Array.from(match[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g), ([, name, value]) => [name, value.trim()]),
  );
};
const light = block(':root');
const dark = block('\\.dark');
const hexRgb = (value: string) => {
  const match = value.match(/^#([\da-f]{6})$/i);
  if (!match) throw new Error(`Expected a 6-digit hex design token, got ${value}`);
  return [0, 2, 4].map(index => Number.parseInt(match[1].slice(index, index + 2), 16) / 255);
};
const luminance = (value: string) => {
  const [r, g, b] = hexRgb(value).map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
};

const textPairs = [
  ['--ds-foreground', '--ds-background'],
  ['--ds-card-foreground', '--ds-card'],
  ['--ds-muted-foreground', '--ds-background'],
  ['--ds-primary-foreground', '--ds-primary'],
  ['--ds-secondary-foreground', '--ds-secondary'],
  ['--ds-accent-foreground', '--ds-accent'],
  ['--ds-destructive-foreground', '--ds-destructive'],
] as const;

describe('premium design system', () => {
  it.each([['light', light], ['dark', dark]] as const)('%s theme meets WCAG AA text contrast', (themeName, tokens) => {
    for (const [foreground, background] of textPairs) {
      const ratio = contrast(tokens[foreground], tokens[background]);
      expect(ratio, `${themeName} ${foreground} on ${background}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
    const focusContrast = contrast(tokens['--ds-focus'], tokens['--ds-background']);
    expect(focusContrast, `${themeName} focus ring on background`).toBeGreaterThanOrEqual(3);
    const inputBoundaryContrast = contrast(tokens['--ds-input'], tokens['--ds-background']);
    expect(inputBoundaryContrast, `${themeName} input boundary on background`).toBeGreaterThanOrEqual(3);
  });

  it('keeps theme selection class-based instead of overriding explicit choice with OS preference', () => {
    expect(css).toContain('.dark {');
    expect(css).not.toContain('@media (prefers-color-scheme: dark)');
    expect(css).toContain('color-scheme: light;');
    expect(css).toContain('color-scheme: dark;');
  });

  it.each(['light', 'dark'] as const)('%s critical controls remain keyboard-focusable with visible focus styles', async theme => {
    const user = userEvent.setup();
    render(
      <div className={theme}>
        <Button>Save design</Button>
        <Input aria-label="Design name" />
      </div>,
    );
    expect(css).toContain('*:focus-visible');
    expect(css).toContain('outline: 2px solid var(--ds-focus)');
    await user.tab();
    const save = screen.getByRole('button', { name: 'Save design' });
    expect(save).toHaveFocus();
    expect(save.className).toContain('focus-visible:ring-2');
    await user.tab();
    const name = screen.getByRole('textbox', { name: 'Design name' });
    expect(name).toHaveFocus();
    expect(name.className).toContain('focus-visible:ring-2');
  });
});
