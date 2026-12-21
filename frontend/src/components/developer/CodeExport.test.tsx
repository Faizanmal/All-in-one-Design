import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CodeExport } from './CodeExport';

const { post, get } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock('@/lib/api', () => ({ default: { post, get } }));

afterEach(() => vi.clearAllMocks());

describe('design-to-code handoff', () => {
  it('shows generated editable files and explicit unsupported review, then downloads the generated archive', async () => {
    post.mockResolvedValue({ data: {
      export_id: 71,
      supported_layers: 2,
      files: { 'Design.tsx': '<main>Editable title</main>', 'Design.css': '.layer { position: absolute }', 'REVIEW.md': 'Image layer needs handoff review' },
      review_items: [{ code: 'unsupported_layer', layer: 'Layer 3', severity: 'review', message: 'Image layer is preserved in the source and omitted.' }],
    } });
    get.mockResolvedValue({ data: new Blob(['zip']) });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:download');
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    render(<CodeExport projectId={7} />);

    fireEvent.click(screen.getByRole('button', { name: 'Generate code' }));
    expect(await screen.findByText(/Generated 2 editable layer/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review before handoff' })).toBeInTheDocument();
    expect(screen.getByText(/preserved in the source and omitted/)).toBeInTheDocument();
    expect(screen.getByLabelText('Contents of Design.tsx')).toHaveTextContent('Editable title');
    fireEvent.click(screen.getByRole('button', { name: 'Download ZIP' }));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/v1/projects/code-exports/71/download/', { responseType: 'blob' }));
    expect(anchorClick).toHaveBeenCalledOnce();
  });

  it('exposes a trace ID and a working retry when the server rejects generation', async () => {
    post.mockRejectedValueOnce({
      message: 'Request failed',
      response: { data: { detail: 'Fix the component name and retry.', trace_id: 'trace-bridge-5' } },
    }).mockResolvedValueOnce({ data: { export_id: 72, supported_layers: 0, files: { 'REVIEW.md': 'No supported layers' }, review_items: [] } });
    render(<CodeExport projectId="8" />);

    fireEvent.click(screen.getByRole('button', { name: 'Generate code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Fix the component name and retry.');
    expect(screen.getByRole('alert')).toHaveTextContent('trace-bridge-5');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Generated 0 editable layer/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('keeps an actionable timeout state and can retry without changing the design', async () => {
    post.mockRejectedValueOnce(new Error('timeout of 30000ms exceeded')).mockResolvedValueOnce({ data: {
      export_id: 73, supported_layers: 0, files: { 'REVIEW.md': 'Review source layers' }, review_items: [],
    } });
    render(<CodeExport projectId="8" />);

    fireEvent.click(screen.getByRole('button', { name: 'Generate code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('timeout of 30000ms exceeded');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Generated 0 editable layer/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(2);
  });
});
