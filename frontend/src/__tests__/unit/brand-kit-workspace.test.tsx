import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrandKitWorkspace } from '@/components/brand-kit/BrandKitWorkspace';

const { apiGet, getProject, myProjects, saveDesign } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  getProject: vi.fn(),
  myProjects: vi.fn(),
  saveDesign: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ default: { get: apiGet } }));
vi.mock('@/lib/design-api', () => ({
  projectsAPI: { get: getProject, myProjects, saveDesign },
}));
vi.mock('@/components/workspace/FeatureWorkspace', () => ({ FeatureWorkspace: () => null }));

describe('brand-kit workspace access behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGet.mockImplementation((url: string) => {
      if (url === '/v1/design-systems/systems/') return Promise.resolve({ data: [{ id: 'system-1', name: 'Private kit', version: '1.0', token_count: 1 }] });
      if (url === '/v1/design-systems/systems/system-1/') return Promise.resolve({ data: { id: 'system-1', name: 'Private kit', version: '1.0', tokens: [{ name: 'primary', category: 'color', token_type: 'color', value: '#123456' }] } });
      if (url === '/v1/brand-kit/enforcement/') return Promise.resolve({ data: { lock_color_picker: true, lock_typography: false, require_approval: false } });
      if (url === '/v1/assets/') return Promise.resolve({ data: [] });
      throw new Error(`Unexpected API request ${url}`);
    });
    myProjects.mockResolvedValue([{ id: 72, name: 'My selected project', deleted_at: null }]);
    getProject.mockRejectedValue({ response: { status: 404 } });
  });

  it('shows a scoped unavailable message and never saves when the project read is denied', async () => {
    const user = userEvent.setup();
    render(<BrandKitWorkspace />);
    await screen.findByRole('combobox', { name: 'Target project' });
    await user.click(screen.getByRole('button', { name: 'Apply to project pages' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This project or brand system is unavailable to your account.');
    expect(screen.getByRole('alert')).not.toHaveTextContent('another account');
    expect(saveDesign).not.toHaveBeenCalled();
    expect(getProject).toHaveBeenCalledWith(72, expect.any(AbortSignal));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply to project pages' })).toBeEnabled());
  });

  it('saves the token-bound editable objects across every page in the selected project', async () => {
    const user = userEvent.setup();
    getProject.mockResolvedValueOnce({
      id: 72,
      content_revision: 4,
      design_data: {
        pages: [
          { id: 'page-a', objects: [{ id: 'title-a', type: 'i-text', text: 'A', fill: '#000000', brandTokenBindings: { fill: 'primary' } }] },
          { id: 'page-b', objects: [{ id: 'title-b', type: 'i-text', text: 'B', fill: '#000000', brandTokenBindings: { fill: 'color.primary' } }] },
        ],
      },
    });
    saveDesign.mockResolvedValueOnce({ content_revision: 5 });
    render(<BrandKitWorkspace />);
    await screen.findByRole('combobox', { name: 'Target project' });
    await user.click(screen.getByRole('button', { name: 'Apply to project pages' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Applied 1 catalog tokens to 2 pages; updated 2 bound properties. Project saved at revision 5.'));
    expect(saveDesign).toHaveBeenCalledTimes(1);
    expect(saveDesign.mock.calls[0][0]).toBe(72);
    expect(saveDesign.mock.calls[0][1].pages.map((page: { objects: Array<{ fill: string }> }) => page.objects[0].fill)).toEqual(['#123456', '#123456']);
    expect(saveDesign.mock.calls[0][1].pages[0].brandKit.enforcement).toMatchObject({ lock_color_picker: true, lock_typography: false });
    expect(saveDesign.mock.calls[0][2]).toMatchObject({ base_revision: 4 });
  });

  it('reports an API timeout with a trace reference and lets the creator retry', async () => {
    const user = userEvent.setup();
    getProject.mockRejectedValueOnce({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' });
    getProject.mockResolvedValueOnce({ id: 72, content_revision: 1, design_data: { objects: [] } });
    saveDesign.mockResolvedValueOnce({ content_revision: 2 });
    render(<BrandKitWorkspace />);
    await screen.findByRole('combobox', { name: 'Target project' });
    await user.click(screen.getByRole('button', { name: 'Apply to project pages' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The request timed out. Check your connection and retry.');
    expect(screen.getByRole('alert')).toHaveTextContent('Reference:');
    await user.click(screen.getByRole('button', { name: 'Retry apply' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Applied 1 catalog tokens to 1 page'));
    expect(getProject).toHaveBeenCalledTimes(2);
    expect(saveDesign).toHaveBeenCalledTimes(1);
  });

  it('prevents repeated clicks from starting concurrent project writes', async () => {
    const user = userEvent.setup();
    let finishProjectRead: ((project: unknown) => void) | undefined;
    getProject.mockReturnValueOnce(new Promise((resolve) => { finishProjectRead = resolve; }));
    saveDesign.mockResolvedValueOnce({ content_revision: 2 });
    render(<BrandKitWorkspace />);
    await screen.findByRole('combobox', { name: 'Target project' });
    const applyButton = screen.getByRole('button', { name: 'Apply to project pages' });
    await user.click(applyButton);
    await waitFor(() => expect(screen.getByRole('button', { name: /Preparing/ })).toBeDisabled());
    await user.click(screen.getByRole('button', { name: /Preparing/ }));
    expect(getProject).toHaveBeenCalledTimes(1);
    finishProjectRead?.({ id: 72, content_revision: 1, design_data: { objects: [] } });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Project saved at revision 2.'));
    expect(saveDesign).toHaveBeenCalledTimes(1);
  });
});
