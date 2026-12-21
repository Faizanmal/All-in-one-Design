import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
const canvasContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');

const mocks = vi.hoisted(() => ({ create: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/lib/design-api', () => ({ projectsAPI: { create: mocks.create } }));
import ReferenceToDesignPage from './page';

describe('reference reconstruction correction workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.create.mockResolvedValue({ id: 51 });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:reference');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    canvasContextSpy.mockReturnValue(null);
    class MockImage {
      naturalWidth = 500;
      naturalHeight = 300;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) { queueMicrotask(() => this.onload?.()); }
    }
    vi.stubGlobal('Image', MockImage);
  });

  it('lets a low-confidence import be manually marked, corrected and opened as editable content', async () => {
    const user = userEvent.setup();
    render(<ReferenceToDesignPage />);
    const file = new File(['image bytes'], 'poster.png', { type: 'image/png' });
    await user.upload(screen.getByLabelText('Choose reference image'), file);
    await screen.findByAltText('Local reference: poster.png');
    expect(await screen.findByText(/Suggestions use local contrast only/i)).toBeInTheDocument();
    expect(screen.getByText(/No reliable regions found/i)).toBeInTheDocument();

    const stage = document.querySelector('.touch-none') as HTMLDivElement;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 300, width: 500, height: 300, toJSON: () => ({}) });
    stage.setPointerCapture = vi.fn();
    fireEvent.pointerDown(stage, { clientX: 20, clientY: 30, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 240, clientY: 90, pointerId: 1 });
    await user.click((await screen.findAllByRole('button', { name: /replace with your text/i }))[0]);
    await user.clear(screen.getByLabelText('Text content'));
    await user.type(screen.getByLabelText('Text content'), 'Summer festival');
    await user.click(screen.getByRole('button', { name: 'Open editable reconstruction' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/editor?project=51'));
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      design_data: expect.objectContaining({
        components: [expect.objectContaining({ type: 'text', text: 'Summer festival', editable: true })],
        metadata: expect.objectContaining({ reference_image_embedded: false, detection_status: 'manual_low_confidence' }),
      }),
    }));
  });

  it('keeps marked work and provides a trace on denied project creation', async () => {
    mocks.create.mockRejectedValue({ response: { status: 403, data: { trace_id: 'ref-denied-3' } } });
    const user = userEvent.setup();
    render(<ReferenceToDesignPage />);
    await user.upload(screen.getByLabelText('Choose reference image'), new File(['image'], 'ref.png', { type: 'image/png' }));
    await screen.findByAltText('Local reference: ref.png');
    const stage = document.querySelector('.touch-none') as HTMLDivElement;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 300, width: 500, height: 300, toJSON: () => ({}) });
    stage.setPointerCapture = vi.fn();
    fireEvent.pointerDown(stage, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 100, clientY: 80, pointerId: 1 });
    await user.click(screen.getByRole('button', { name: 'Open editable reconstruction' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('permission or quota');
    expect(screen.getByRole('alert')).toHaveTextContent('ref-denied-3');
    expect(screen.getByRole('status')).toHaveTextContent('Your marked regions are still available');
  });

  it('coalesces repeated project-create submissions while the request is pending', async () => {
    let finish!: (value: { id: number }) => void;
    mocks.create.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const user = userEvent.setup();
    render(<ReferenceToDesignPage />);
    await user.upload(screen.getByLabelText('Choose reference image'), new File(['image'], 'repeat.png', { type: 'image/png' }));
    await screen.findByAltText('Local reference: repeat.png');
    await user.click(screen.getByRole('button', { name: 'Add centered region' }));
    await user.dblClick(screen.getByRole('button', { name: 'Open editable reconstruction' }));
    expect(mocks.create).toHaveBeenCalledTimes(1);
    finish({ id: 51 });
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/editor?project=51'));
  });

  it('preserves the reconstruction after a request timeout and retries on demand', async () => {
    mocks.create.mockRejectedValueOnce(new Error('Request timed out')).mockResolvedValueOnce({ id: 51 });
    const user = userEvent.setup();
    render(<ReferenceToDesignPage />);
    await user.upload(screen.getByLabelText('Choose reference image'), new File(['image'], 'retry.png', { type: 'image/png' }));
    await screen.findByAltText('Local reference: retry.png');
    await user.click(screen.getByRole('button', { name: 'Add centered region' }));
    await user.click(screen.getByRole('button', { name: 'Open editable reconstruction' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Request timed out');
    expect(screen.getByRole('status')).toHaveTextContent('Your marked regions are still available');
    await user.click(screen.getByRole('button', { name: 'Retry project creation' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/editor?project=51'));
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it('rejects a corrupted image type without attempting any upload or project write', async () => {
    const user = userEvent.setup();
    render(<ReferenceToDesignPage />);
    fireEvent.change(screen.getByLabelText('Choose reference image'), { target: { files: [new File(['bad'], 'broken.txt', { type: 'text/plain' })] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a PNG, JPEG, WebP, or GIF');
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
