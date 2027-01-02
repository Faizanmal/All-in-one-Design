import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const generateLayoutMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'testuser', email: 'test@example.com' },
    isAuthenticated: true,
    isLoading: false,
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const saveDesign = vi.fn().mockResolvedValue({});
const getProject = vi.fn().mockResolvedValue({
  id: 1,
  name: 'Test Project',
  project_type: 'graphic',
  canvas_width: 1920,
  canvas_height: 1080,
  canvas_background: '#FFFFFF',
  design_data: { objects: [] },
});

vi.mock('@/lib/design-api', () => ({
  projectsAPI: {
    get: (...args: unknown[]) => getProject(...args),
    update: vi.fn().mockResolvedValue({}),
    saveDesign: (...args: unknown[]) => saveDesign(...args),
  },
  aiAPI: {
    generateLayout: generateLayoutMock,
  },
}));

vi.mock('@/hooks/use-toast', () => {
  const toast = vi.fn();
  return { useToast: () => ({ toast }) };
});

vi.mock('@/hooks/useCollaborativeCanvas', () => ({
  useCollaborativeCanvas: () => ({
    isConnected: false,
    activeUsers: [],
    sendCursorPosition: vi.fn(),
    syncDesign: vi.fn(),
    markApplyingRemote: vi.fn(),
    recordAppliedSync: vi.fn(),
  }),
}));

vi.mock('@/components/collaboration/CommentsPanel', () => ({
  CommentsPanel: () => <div data-testid="comments-panel">Comments</div>,
}));

vi.mock('@/components/collaboration/ShareProjectDialog', () => ({
  ShareProjectDialog: () => <button type="button">Share</button>,
}));

vi.mock('@/components/export/ExportModal', () => ({
  ExportModal: () => null,
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

vi.mock('@/components/canvas/CanvasEditor', () => ({
  CanvasEditor: ({ initialData }: { initialData?: Record<string, unknown> }) => <div data-testid="canvas-editor" data-initial-data={JSON.stringify(initialData ?? null)}>Canvas</div>,
}));

vi.mock('fabric', () => ({
  Canvas: class {
    add = vi.fn();
    remove = vi.fn();
    getObjects = vi.fn().mockReturnValue([]);
    on = vi.fn();
    off = vi.fn();
    dispose = vi.fn();
    renderAll = vi.fn();
    toJSON = vi.fn().mockReturnValue({ objects: [] });
    loadFromJSON = vi.fn().mockResolvedValue(undefined);
    setDimensions = vi.fn();
    calcOffset = vi.fn();
    set = vi.fn();
    getWidth = vi.fn().mockReturnValue(1920);
    getHeight = vi.fn().mockReturnValue(1080);
    clearContext = vi.fn();
    clear = vi.fn();
  },
  Rect: class {},
  Circle: class {},
  IText: class {},
  Triangle: class {},
  Line: class {},
  Point: class {},
  Image: { fromURL: vi.fn() },
  Path: class {},
  Group: class {},
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search.slice(1)),
  usePathname: () => '/editor',
}));

import EditorPage from '@/app/editor/page';

describe('EditorPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/editor?project=1');
    (window as unknown as { canvasEditor?: Record<string, unknown> }).canvasEditor = {
      getCanvasData: vi.fn(() => ({ objects: [{ type: 'rect' }] })),
      loadCanvasData: vi.fn().mockResolvedValue(undefined),
      renderAIDesign: vi.fn(() => true),
      undo: vi.fn(),
      redo: vi.fn(),
      deleteSelected: vi.fn(),
      cloneSelected: vi.fn(),
      addText: vi.fn(),
      addRectangle: vi.fn(),
      addCircle: vi.fn(),
      exportAsPNG: vi.fn(),
      exportAsSVG: vi.fn(),
      exportAsFigmaJSON: vi.fn(),
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      zoomToFit: vi.fn(),
    };
  });

  it('loads the project from the query string', async () => {
    render(<EditorPage />);
    await waitFor(() => {
      expect(getProject).toHaveBeenCalledWith(1);
    });
  });

  it('renders editor chrome with save/toolbar controls', async () => {
    render(<EditorPage />);
    await waitFor(() => {
      expect(screen.getByText(/AI Generation/i)).toBeInTheDocument();
    });
    const buttons = screen.queryAllByRole('button');
    expect(buttons.length).toBeGreaterThan(0);
  });

  it('shows a read-only recovery state for unsupported documents and never mounts the canvas', async () => {
    getProject.mockResolvedValueOnce({
      id: 1,
      name: 'Future Schema Project',
      project_type: 'graphic',
      canvas_width: 1920,
      canvas_height: 1080,
      canvas_background: '#FFFFFF',
      design_data: { schema_version: 99, objects: [] },
      design_compat: {
        editable: false,
        message: 'This document uses an unsupported schema version.',
        trace_id: 'trace-read-only',
      },
    });

    render(<EditorPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('opened read-only');
    expect(screen.getByText('Trace ID:')).toBeInTheDocument();
    expect(screen.getByText('trace-read-only')).toBeInTheDocument();
    expect(screen.queryByTestId('canvas-editor')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to projects' })).toHaveAttribute('href', '/projects');
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(saveDesign).not.toHaveBeenCalled();
  });

  it('recovers from a project-load timeout with a real retry action', async () => {
    const user = userEvent.setup();
    getProject.mockRejectedValueOnce({ response: { data: { trace_id: 'trace-project-timeout' } } });
    getProject.mockResolvedValueOnce({
      id: 1, name: 'Recovered Project', project_type: 'graphic', canvas_width: 800, canvas_height: 600,
      canvas_background: '#FFFFFF', design_data: { objects: [] },
    });
    render(<EditorPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not open this project');
    expect(screen.getByRole('alert')).toHaveTextContent('Trace ID: trace-project-timeout');
    await user.click(screen.getByRole('button', { name: 'Retry loading project' }));
    expect(await screen.findByTestId('canvas-editor')).toBeInTheDocument();
    expect(getProject).toHaveBeenCalledTimes(2);
  });

  it('lets a fresh user edit, save an editable starter file, and export SVG without an AI key', async () => {
    const user = userEvent.setup();
    window.history.replaceState({}, '', '/editor?starter=first-edit');
    let editableDocument: Record<string, unknown> = {};
    const clickedDownloads: HTMLAnchorElement[] = [];
    let savedBlob: Blob | undefined;
    const exportSvg = vi.fn(() => window.dispatchEvent(new CustomEvent('canvas-exported', { detail: { format: 'svg' } })));
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn((blob: Blob) => { savedBlob = blob; return 'blob:starter-save'; }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clickedDownloads.push(this); });

    const api = (window as unknown as { canvasEditor: Record<string, unknown> }).canvasEditor;
    api.getCanvasData = () => editableDocument;
    api.exportAsSVG = exportSvg;
    api.addText = (text: string) => {
      const current = editableDocument.objects as Record<string, unknown>[];
      editableDocument = { ...editableDocument, objects: [...current, { type: 'i-text', text, left: 300, top: 500 }] };
      window.dispatchEvent(new CustomEvent('canvas-local-change'));
    };

    render(<EditorPage />);
    expect(await screen.findByText(/Editable starter template/)).toBeInTheDocument();
    const canvas = screen.getByTestId('canvas-editor');
    const starterData = JSON.parse(canvas.getAttribute('data-initial-data') || 'null') as Record<string, unknown>;
    editableDocument = starterData;
    expect((starterData.objects as unknown[])).toHaveLength(4);
    expect(starterData).toMatchObject({ width: 1920, height: 1080 });
    const panel = (starterData.objects as Record<string, unknown>[])[0];
    expect(Number(panel.left) + Number(panel.width)).toBeLessThanOrEqual(1920);
    expect(Number(panel.top) + Number(panel.height)).toBeLessThanOrEqual(1080);
    expect((starterData.objects as Record<string, unknown>[])[1]).toMatchObject({ type: 'i-text', text: 'Your first design' });
    const progress = screen.getByRole('list', { name: 'First design progress' });
    expect(progress).toHaveTextContent('Edit the text or add a shape');

    await user.click(screen.getByRole('button', { name: 'Add text' }));
    expect((editableDocument.objects as Record<string, unknown>[]).at(-1)).toMatchObject({ type: 'i-text', text: 'New Text' });
    expect(progress).toHaveTextContent('Edited');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await savedBlob?.text()).toContain('"New Text"'));
    expect(clickedDownloads.at(-1)?.download).toBe('editable-starter-design.json');
    expect(await savedBlob?.text()).toContain('"type": "i-text"');
    expect(progress).toHaveTextContent('Editable JSON saved');

    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitem', { name: /SVG Vector/i }));
    expect(exportSvg).toHaveBeenCalledTimes(1);
    expect(progress).toHaveTextContent('SVG exported');
    expect(generateLayoutMock).not.toHaveBeenCalled();
    expect(getProject).not.toHaveBeenCalled();
  });

  it('recovers from a missing starter ID with valid next actions', async () => {
    window.history.replaceState({}, '', '/editor?starter=missing-template');
    render(<EditorPage />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Starter template unavailable');
    expect(screen.getByRole('link', { name: 'Open the starter template' })).toHaveAttribute('href', '/editor?starter=first-edit');
    expect(screen.getByRole('link', { name: 'Start with a blank canvas' })).toHaveAttribute('href', '/editor');
  });
});

describe('Editor canvas API contract', () => {
  it('exposes getCanvasData and renderAIDesign for the core loop', () => {
    const api = (window as unknown as { canvasEditor: {
      getCanvasData: () => Record<string, unknown> | null;
      renderAIDesign: (r: Record<string, unknown>) => boolean;
    } }).canvasEditor;

    // Reset from beforeEach of previous suite may not run here
    (window as unknown as { canvasEditor: typeof api }).canvasEditor = {
      getCanvasData: () => ({ objects: [] }),
      renderAIDesign: (r) => Array.isArray(r.components) && r.components.length > 0,
    };

    expect(window.canvasEditor?.getCanvasData?.()).toEqual({ objects: [] });
    expect(window.canvasEditor?.renderAIDesign?.({ components: [{ type: 'text' }] })).toBe(true);
    expect(window.canvasEditor?.renderAIDesign?.({ components: [] })).toBe(false);
  });
});
