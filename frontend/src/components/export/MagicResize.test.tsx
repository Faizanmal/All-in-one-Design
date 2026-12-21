import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MagicResize } from './MagicResize';

const get = vi.fn();
const post = vi.fn();
vi.mock('@/lib/api', () => ({ default: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args) } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderPanel(props: Partial<React.ComponentProps<typeof MagicResize>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><MagicResize projectId={61} projectName="Campaign" sourceWidth={1920} sourceHeight={1080} {...props} /></QueryClientProvider>);
}

describe('responsive variant preview', () => {
  it('supports keyboard format selection and displays preview geometry and adaptation warnings', async () => {
    get.mockImplementation((url: string) => Promise.resolve({ data: url.includes('campaign-variants') ? { campaigns: [] } : { categories: [{ id: 'social', name: 'Social Media' }], presets: { facebook_cover: { name: 'Facebook Cover', width: 820, height: 312, category: 'social' } } } }));
    post.mockResolvedValue({ data: {
      design_data: { objects: [
        { id: 'box', type: 'rect', left: 5, top: 6, width: 200, height: 80, fill: '#ef4444' },
        { id: 'headline', type: 'textbox', left: 20, top: 40, width: 150, height: 20, text: 'Keep this title', fontSize: 16 },
      ] },
      target_width: 820,
      target_height: 312,
      format: 'facebook_cover',
      warnings: [{ kind: 'overlap', elements: ['box', 'headline'], message: 'Elements overlap in the adapted layout.' }],
    } });
    renderPanel();

    const format = await screen.findByRole('checkbox', { name: /Facebook Cover/ });
    fireEvent.keyDown(format, { key: 'Enter' });
    expect(format).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Compare selected formats' }));

    expect(await screen.findByRole('img', { name: 'Facebook Cover preview' })).toBeInTheDocument();
    expect(screen.getByText('Keep this title')).toBeInTheDocument();
    expect(screen.getByText(/Elements overlap/)).toBeInTheDocument();
    expect(screen.getByText(/No source design provided|Source design unavailable/)).toBeInTheDocument();
    await waitFor(() => expect(post).toHaveBeenCalledWith('/v1/projects/resize/preview/', {
      project_id: 61, target_format: 'facebook_cover', strategy: 'smart',
    }, expect.objectContaining({ signal: expect.any(AbortSignal) })));
  });

  it('saves shared copy with fresh revision tokens and reports linked project updates', async () => {
    const campaign = { id: 'campaign-uuid', editable: true, shared_copies: [{ id: 'copy-uuid', label: 'Headline', text: 'Spring sale' }], variants: [
      { project_id: 61, name: 'Source', format: 'source', is_source: true, width: 1920, height: 1080, content_revision: 2 },
      { project_id: 62, name: 'Cover', format: 'facebook_cover', is_source: false, width: 820, height: 312, content_revision: 4 },
    ] };
    get.mockImplementation((url: string) => Promise.resolve({ data: url.includes('campaign-variants') ? { campaigns: [campaign] } : { categories: [], presets: {} } }));
    post.mockResolvedValue({ data: { updated_projects: [{ id: 61, content_revision: 3, design_data: { objects: [] } }, { id: 62, content_revision: 5, design_data: { objects: [] } }] } });
    const onBefore = vi.fn().mockResolvedValue(undefined);
    const onUpdated = vi.fn().mockResolvedValue(undefined);
    renderPanel({ onBeforeSharedCopyUpdate: onBefore, onSharedCopyUpdated: onUpdated });

    const copyField = await screen.findByRole('textbox', { name: 'Headline' });
    fireEvent.change(copyField, { target: { value: 'Spring launch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update linked copy' }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 62 })])));
    expect(onBefore).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith('/v1/projects/campaign-variants/campaign-uuid/shared-copy/', {
      copy_id: 'copy-uuid', text: 'Spring launch', expected_revisions: { '61': 2, '62': 4 },
    });
    expect(await screen.findByText(/Format-specific layout edits were retained/)).toBeInTheDocument();
  });

  it('keeps a failed copy draft visible with trace context and allows retry', async () => {
    const campaign = { id: 'retry-campaign', editable: true, shared_copies: [{ id: 'copy-retry', label: 'Offer', text: 'Sale' }], variants: [
      { project_id: 61, name: 'Source', format: 'source', is_source: true, width: 1920, height: 1080, content_revision: 2 },
    ] };
    get.mockImplementation(() => Promise.resolve({ data: { campaigns: [campaign] } }));
    post.mockRejectedValueOnce({ response: { data: { trace_id: 'trace-campaign-503' } } }).mockResolvedValueOnce({ data: { updated_projects: [] } });
    renderPanel();

    const copyField = await screen.findByRole('textbox', { name: 'Offer' });
    fireEvent.change(copyField, { target: { value: 'Sale today' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update linked copy' }));
    const error = await screen.findByRole('alert');
    expect(error).toHaveTextContent('Trace ID: trace-campaign-503');
    expect(copyField).toHaveValue('Sale today');
    expect(screen.getByRole('button', { name: 'Update linked copy' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Update linked copy' }));
    expect(await screen.findByText(/Shared copy updated/)).toBeInTheDocument();
  });
});
