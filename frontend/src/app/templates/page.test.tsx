import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TemplatesPage from './page';

const get = vi.fn();
const post = vi.fn();
const push = vi.fn();
vi.mock('@/lib/api', () => ({ default: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args) } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/components/layout/MainHeader', () => ({ MainHeader: () => <div /> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe('template gallery cloning', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    push.mockReset();
  });

  const template = {
    id: 9, title: 'Spring Campaign', slug: 'spring-campaign', description: 'Editable', short_description: 'Editable copy',
    category: { id: 1, name: 'Marketing', slug: 'marketing' }, tags: ['spring'], thumbnail: '', preview_images: [],
    pricing_type: 'free', price: '0', sale_price: null, downloads: 0, views: 0, favorites: 0,
    average_rating: '0', rating_count: 0, is_featured: false, is_editors_choice: false,
    canvas_width: 800, canvas_height: 600, creator: 22, creator_name: 'designer', is_purchased: true,
    license_type: 'commercial', commercial_use: true,
  };

  it('creates a project copy from the slug endpoint and navigates to its editor', async () => {
    get.mockResolvedValue({ data: { results: [template] } });
    post.mockResolvedValue({ data: { project_id: 72, project_name: 'Spring Campaign - Copy' } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><TemplatesPage /></QueryClientProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Use Spring Campaign' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/editor?project=72'));
    expect(post).toHaveBeenCalledWith('/v1/marketplace/templates/spring-campaign/use/', undefined, {
      headers: { 'Idempotency-Key': expect.any(String) },
    });
  });

  it('renders legacy templates that do not include a tags array', async () => {
    const { tags: _tags, ...legacyTemplate } = template;
    get.mockResolvedValue({ data: { results: [legacyTemplate] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><TemplatesPage /></QueryClientProvider>);

    expect(await screen.findByRole('button', { name: 'Preview Spring Campaign' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use Spring Campaign' })).toBeInTheDocument();
  });

  it('keeps the local starter available when marketplace loading fails and retries the request', async () => {
    const user = userEvent.setup();
    get.mockRejectedValueOnce(new DOMException('The marketplace request timed out', 'TimeoutError')).mockResolvedValueOnce({ data: { results: [] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><TemplatesPage /></QueryClientProvider>);

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load marketplace templates');
    expect(screen.getByRole('link', { name: 'Open the starter' })).toHaveAttribute('href', '/editor?starter=first-edit');
    await user.click(screen.getByRole('button', { name: 'Retry loading templates' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('link', { name: 'Open the starter' })).toBeInTheDocument();
  });

  it('rejects a corrupted marketplace result without hiding the local starter', async () => {
    const user = userEvent.setup();
    get.mockResolvedValueOnce({ data: { results: { malformed: true } } }).mockResolvedValueOnce({ data: { results: [] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><TemplatesPage /></QueryClientProvider>);

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load marketplace templates');
    expect(screen.getByRole('link', { name: 'Open the starter' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry loading templates' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it('recovers from a transient template-copy failure using the actual retry action', async () => {
    const user = userEvent.setup();
    get.mockResolvedValue({ data: { results: [template] } });
    post.mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValueOnce({ data: { project_id: 73 } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><TemplatesPage /></QueryClientProvider>);

    await user.click(await screen.findByRole('button', { name: 'Use Spring Campaign' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Check your connection and retry');
    await user.click(screen.getByRole('button', { name: 'Retry template copy' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/editor?project=73'));
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][2].headers['Idempotency-Key']).toBe(post.mock.calls[1][2].headers['Idempotency-Key']);
  });

  it('shows license terms before cloning a template', async () => {
    const user = userEvent.setup();
    get.mockResolvedValue({ data: { results: [template] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><TemplatesPage /></QueryClientProvider>);
    await user.click(await screen.findByRole('button', { name: 'Preview Spring Campaign' }));
    expect(screen.getByLabelText('Template license')).toHaveTextContent('commercial use');
    expect(screen.getByLabelText('Template license')).toHaveTextContent('Commercial use allowed');
  });

  it('does not offer a fake checkout for a paid template without an existing entitlement', async () => {
    const user = userEvent.setup();
    get.mockResolvedValue({ data: { results: [{ ...template, id: 10, slug: 'paid-template', pricing_type: 'paid', is_purchased: false }] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><TemplatesPage /></QueryClientProvider>);
    const preview = await screen.findByRole('button', { name: 'Preview Spring Campaign' });
    await user.click(preview);
    expect(await screen.findByText('Paid checkout is not configured yet. This template cannot be purchased or copied.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Checkout unavailable' })).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
  });

  it('prevents a repeated template copy while the first request is pending', async () => {
    const user = userEvent.setup();
    get.mockResolvedValue({ data: { results: [template] } });
    let resolveCopy: ((result: { data: { project_id: number } }) => void) | undefined;
    post.mockImplementation(() => new Promise((resolve) => { resolveCopy = resolve; }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><TemplatesPage /></QueryClientProvider>);

    const useButton = await screen.findByRole('button', { name: 'Use Spring Campaign' });
    await user.dblClick(useButton);
    expect(screen.getByText('Creating an editable project copy…')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    resolveCopy?.({ data: { project_id: 74 } });
    await waitFor(() => expect(push).toHaveBeenCalledWith('/editor?project=74'));
  });

  it('handles revoked template scope without navigating and offers a safe local starter', async () => {
    const user = userEvent.setup();
    get.mockResolvedValue({ data: { results: [template] } });
    post.mockRejectedValue({ response: { status: 403, data: { trace_id: 'trace-revoked-template' } } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><TemplatesPage /></QueryClientProvider>);

    await user.click(await screen.findByRole('button', { name: 'Use Spring Campaign' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('do not have permission to copy this template');
    expect(alert).toHaveTextContent('Trace ID: trace-revoked-template');
    expect(screen.getByRole('link', { name: 'Use the built-in starter' })).toHaveAttribute('href', '/editor?starter=first-edit');
    await user.click(screen.getByRole('button', { name: 'Retry template copy' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(push).not.toHaveBeenCalled();
  });
});
