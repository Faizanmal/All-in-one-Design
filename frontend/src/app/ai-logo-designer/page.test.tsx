import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  generateLogo: vi.fn(),
  createProject: vi.fn(),
  push: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/lib/design-api', () => ({
  aiAPI: { generateLogo: mocks.generateLogo },
  projectsAPI: { create: mocks.createProject },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

import AILogoDesignerPage from './page';

const logoResult = (style = 'modern') => ({
  components: [
    { type: 'rectangle', subtype: 'background', content: '', position: { x: 0, y: 0 }, size: { width: 1024, height: 1024 }, style: { fill: '#FFFFFF' }, layer: 0 },
    { type: 'circle', subtype: 'circle', content: '', position: { x: 400, y: 180 }, size: { width: 224, height: 224 }, style: { fill: '#111827' }, layer: 2 },
    { type: 'text', subtype: 'wordmark', content: 'North & Pine', position: { x: 300, y: 460 }, size: { width: 424, height: 65 }, style: { fill: '#111827', fontSize: 48, fontFamily: 'Inter, Arial, sans-serif', fontWeight: 'bold', textAlign: 'center' }, layer: 5 },
  ],
  metadata: {
    category: 'logo', logotype: 'combination', style: 'letter', variant_style: style, brand: 'North & Pine',
    canvas_width: 1024, canvas_height: 1024, color_palette: ['#111827', '#64748B', '#FFFFFF'],
    asset_kind: 'editable_vector', fallback_used: false, font_embedded: false,
    font_license_status: 'system-font-fallback; no font file is bundled', trademark_clearance: 'not_included',
  },
});

async function generateConcepts() {
  const user = userEvent.setup();
  render(<AILogoDesignerPage />);
  await user.type(screen.getByLabelText('Company Name'), 'North & Pine');
  await user.type(screen.getByLabelText('Additional Preferences'), 'Friendly outdoor identity');
  await user.click(screen.getByRole('button', { name: /generate logo concepts/i }));
  return user;
}

describe('Logo identity lab workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.generateLogo.mockImplementation((params: { style?: string }) => Promise.resolve(logoResult(params.style)));
    mocks.createProject.mockResolvedValue({ id: 77 });
  });

  it('generates editable variants, passes the creator vision, and shows 16–32 px symbol previews', async () => {
    await generateConcepts();
    expect(await screen.findAllByText(/editable vector composition/i)).toHaveLength(3);
    expect(document.querySelector('svg[aria-label="16-pixel letter logo symbol preview"]')).toBeInTheDocument();
    expect(document.querySelector('svg[aria-label="32-pixel letter logo symbol preview"]')).toBeInTheDocument();
    expect(screen.getAllByText(/system-font-fallback/i).length).toBe(3);
    expect(mocks.generateLogo).toHaveBeenCalledTimes(3);
    expect(mocks.generateLogo.mock.calls.every(([params]) => params.vision === 'Friendly outdoor identity')).toBe(true);
  });

  it('selects background context, exports SVG, and opens an editable project', async () => {
    const user = await generateConcepts();
    await screen.findAllByText(/editable vector composition/i);
    await user.selectOptions(screen.getByLabelText('Preview/export background'), 'dark');
    expect(screen.getAllByText(/low-contrast color\(s\) adjusted/i)).toHaveLength(3);
    const created: Blob[] = [];
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      created.push(blob as Blob);
      return 'blob:logo-export';
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await user.click(screen.getByRole('button', { name: /export selected logo as dark background svg/i }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(await created[0].text()).toContain('<text');
    expect(await created[0].text()).toContain('#111827');
    expect(click).toHaveBeenCalled();
    createUrl.mockRestore();
    click.mockRestore();

    await user.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/editor?project=77'));
    expect(mocks.createProject).toHaveBeenCalledWith(expect.objectContaining({
      name: expect.stringContaining('North & Pine'),
      design_data: expect.objectContaining({ components: expect.any(Array) }),
    }));
  });

  it('reports provider fallback clearly with a trace id and applies no fake concept', async () => {
    mocks.generateLogo.mockResolvedValue({
      components: [], trace_id: 'logo-trace-17',
      metadata: { status: 'fallback', fallback_used: true, message: 'Providers unavailable', license_status: 'no_logo_asset_generated' },
    });
    await generateConcepts();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Generation failed', description: expect.stringContaining('Providers unavailable Trace: logo-trace-17'),
    })));
    expect(screen.queryByText(/editable vector composition/i)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Providers unavailable');
  });

  it('cancels in-flight variant requests and announces that no design was applied', async () => {
    mocks.generateLogo.mockImplementation((_params: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const user = userEvent.setup();
    render(<AILogoDesignerPage />);
    await user.type(screen.getByLabelText('Company Name'), 'North & Pine');
    await user.click(screen.getByRole('button', { name: /generate logo concepts/i }));
    await user.click(await screen.findByRole('button', { name: 'Cancel generation' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Logo generation canceled'));
    expect(screen.queryByText(/editable vector composition/i)).not.toBeInTheDocument();
  });
});
