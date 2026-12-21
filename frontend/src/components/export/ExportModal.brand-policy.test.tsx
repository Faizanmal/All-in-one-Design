import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ExportModal } from './ExportModal';

const { getProject, exportDesign } = vi.hoisted(() => ({ getProject: vi.fn(), exportDesign: vi.fn() }));
vi.mock('@/lib/design-api', () => ({ projectsAPI: { get: getProject, exportDesign } }));

const badProject = {
  id: 51,
  design_data: {
    objects: [{ id: 'node-heading', type: 'i-text', fill: '#ff0000' }],
    brandKit: {
      systemId: 'system-red',
      tokens: [{ name: 'primary', category: 'color', token_type: 'color', value: '#123456' }],
      enforcement: { lock_color_picker: true },
    },
  },
};

describe('brand policy export preflight', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getProject.mockResolvedValue(badProject);
    exportDesign.mockResolvedValue(new Blob(['export']));
  });

  it('shows the exact offending node and requires review before a policy-permitted export', async () => {
    render(<ExportModal open onOpenChange={() => undefined} projectId={51} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('node-heading');
    expect(screen.getByRole('alert')).toHaveTextContent('objects[0]');
    expect(screen.getByRole('alert')).toHaveTextContent('#ff0000');
    expect(exportDesign).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Review violations before export' }));
    const acknowledgement = screen.getByRole('checkbox', { name: /I reviewed these exact nodes/i });
    fireEvent.click(acknowledgement);
    fireEvent.click(screen.getByRole('button', { name: 'Export PNG' }));
    await waitFor(() => expect(exportDesign).toHaveBeenCalledWith(51, 'png'));
  });

  it('blocks export while approval is required by policy', async () => {
    getProject.mockResolvedValueOnce({
      ...badProject,
      design_data: { ...badProject.design_data, brandKit: { ...badProject.design_data.brandKit, enforcement: { lock_color_picker: true, require_approval: true } } },
    });
    render(<ExportModal open onOpenChange={() => undefined} projectId={51} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('node-heading');
    expect(screen.getByRole('status')).toHaveTextContent('Export remains blocked');
    fireEvent.click(screen.getByRole('button', { name: 'Export PNG' }));
    expect(await screen.findByText(/Export is blocked because this brand policy requires approval/)).toBeInTheDocument();
    expect(exportDesign).not.toHaveBeenCalled();
  });

  it('does not start an export when preflight cannot read the project scope', async () => {
    getProject.mockRejectedValueOnce({ response: { status: 404, data: { trace_id: 'trace-no-project-access' } } });
    render(<ExportModal open onOpenChange={() => undefined} projectId={51} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('trace-no-project-access');
    expect(screen.getByRole('button', { name: 'Export PNG' })).toBeDisabled();
    expect(exportDesign).not.toHaveBeenCalled();
  });
});
