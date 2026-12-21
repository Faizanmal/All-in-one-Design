import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ExportPage from './page';

const myProjects = vi.fn();
const exportToPNG = vi.fn();
const exportToSVG = vi.fn();
const exportToPDF = vi.fn();
const downloadBlob = vi.fn();
const getTemplates = vi.fn();
const createTemplate = vi.fn();
const useTemplate = vi.fn();

vi.mock('@/lib/design-api', () => ({ projectsAPI: { myProjects: (...args: unknown[]) => myProjects(...args) } }));
vi.mock('@/lib/export-api', () => ({ exportAPI: {
  exportToPNG: (...args: unknown[]) => exportToPNG(...args),
  exportToSVG: (...args: unknown[]) => exportToSVG(...args),
  exportToPDF: (...args: unknown[]) => exportToPDF(...args),
  getTemplates: (...args: unknown[]) => getTemplates(...args),
  createTemplate: (...args: unknown[]) => createTemplate(...args),
  useTemplate: (...args: unknown[]) => useTemplate(...args),
  downloadBlob: (...args: unknown[]) => downloadBlob(...args),
} }));

describe('export workflow', () => {
  afterEach(() => vi.clearAllMocks());
  beforeEach(() => getTemplates.mockResolvedValue([]));

  it('creates and uses a saved profile through the selected project flow', async () => {
    myProjects.mockResolvedValue([{ id: 17, name: 'Campaign', design_data: {} }]);
    getTemplates.mockResolvedValue([{ id: 3, name: 'Press', format: 'pdf' }]);
    createTemplate.mockResolvedValue({ id: 4, name: 'Web', format: 'svg' });
    useTemplate.mockResolvedValue(new Blob(['%PDF-'], { type: 'application/pdf' }));
    render(<ExportPage />);
    await screen.findByRole('option', { name: 'Campaign' });
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '17' } });
    await screen.findByText('Press · PDF');
    fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Web' } });
    fireEvent.change(screen.getByLabelText('Profile format'), { target: { value: 'svg' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText('Saved export profile “Web”.');
    fireEvent.click(screen.getAllByRole('button', { name: 'Export with profile' })[0]);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Profile “Press” downloaded.'));
    expect(createTemplate).toHaveBeenCalledWith(expect.objectContaining({ name: 'Web', format: 'svg' }));
    expect(useTemplate).toHaveBeenCalledWith(3, 17, expect.any(AbortSignal));
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'Campaign.pdf');
  });

  it('loads real project choices, downloads selected format, and announces completion', async () => {
    myProjects.mockResolvedValue([{ id: 42, name: 'Poster', design_data: { objects: [] } }]);
    const artifact = new Blob(['<svg/>'], { type: 'image/svg+xml' });
    exportToSVG.mockResolvedValue(artifact);
    render(<ExportPage />);

    const project = await screen.findByRole('option', { name: 'Poster' });
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('radio', { name: 'SVG' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download SVG' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/SVG downloaded/));
    expect(project).toBeInTheDocument();
    expect(exportToSVG).toHaveBeenCalledWith(42, expect.any(AbortSignal));
    expect(downloadBlob).toHaveBeenCalledWith(artifact, 'Poster.svg');
    expect(exportToPNG).not.toHaveBeenCalled();
  });

  it('reports an empty project list and makes no export action available', async () => {
    myProjects.mockResolvedValue([]);
    render(<ExportPage />);
    expect(await screen.findByText('No projects to export')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Download/ })).not.toBeInTheDocument();
  });

  it('keeps project data untouched and gives a retryable error after an export failure', async () => {
    myProjects.mockResolvedValue([{ id: 9, name: 'Editable', design_data: { objects: [{ id: 'kept' }] } }]);
    exportToPNG.mockRejectedValue(new Error('Network timeout'));
    render(<ExportPage />);
    await screen.findByRole('option', { name: 'Editable' });
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Download PNG' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Network timeout');
    expect(screen.getByRole('alert')).toHaveTextContent('editable project remains unchanged');
    expect(screen.getByRole('button', { name: 'Retry PNG' })).toBeEnabled();
  });

  it('surfaces a server trace ID returned as a download error blob', async () => {
    myProjects.mockResolvedValue([{ id: 4, name: 'Traceable', design_data: {} }]);
    const failure = Object.assign(new Error('Request failed'), {
      response: { data: new Blob([JSON.stringify({ trace_id: 'export-abc123' })], { type: 'application/json' }) },
    });
    exportToPNG.mockRejectedValue(failure);
    render(<ExportPage />);
    await screen.findByRole('option', { name: 'Traceable' });
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Download PNG' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Trace ID: export-abc123');
  });
});
