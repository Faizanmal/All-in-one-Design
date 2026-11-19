import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FeatureWorkspace, type WorkspaceConfig } from '@/components/workspace/FeatureWorkspace';
import api from '@/lib/design-api';
vi.mock('@/lib/design-api', () => ({ default: { get: vi.fn(), options: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
vi.mock('@/components/layout/MainHeader', () => ({ MainHeader: () => <header>Design tools</header> }));
vi.mock('@/components/layout/DashboardSidebar', () => ({ DashboardSidebar: () => <nav>Navigation</nav> }));
const config: WorkspaceConfig = { title: 'Saved presets', description: 'Manage your presets', resources: [{ label: 'Presets', endpoint: '/v1/smart-tools/resize-presets/' }] };
const schema = { name: { type: 'string', label: 'Name', required: true }, width: { type: 'integer', label: 'Width', required: true }, id: { type: 'integer', read_only: true } };

describe('feature workspaces', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.get).mockResolvedValue({ data: [] });
    vi.mocked(api.options).mockResolvedValue({ data: { actions: { POST: schema, PATCH: schema } } });
  });

  it('creates a validated record and reloads the saved list', async () => {
    render(<FeatureWorkspace config={config} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    fireEvent.change(await screen.findByLabelText('Name *'), { target: { value: 'Mobile' } });
    fireEvent.change(screen.getByLabelText('Width *'), { target: { value: '375' } });
    vi.mocked(api.post).mockResolvedValue({ data: { id: 4, name: 'Mobile', width: 375 } });
    vi.mocked(api.get).mockResolvedValue({ data: [{ id: 4, name: 'Mobile', width: 375 }] });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved successfully.');
    expect(api.post).toHaveBeenCalledWith('/v1/smart-tools/resize-presets/', { name: 'Mobile', width: 375 }, undefined);
    expect(screen.getByRole('heading', { name: 'Mobile' })).toBeInTheDocument();
  });

  it('keeps the form open and reports field errors when saving fails', async () => {
    render(<FeatureWorkspace config={config} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    fireEvent.change(await screen.findByLabelText('Name *'), { target: { value: 'Duplicate' } });
    fireEvent.change(screen.getByLabelText('Width *'), { target: { value: '300' } });
    vi.mocked(api.post).mockRejectedValue({ response: { data: { name: ['A preset with this name already exists.'] } } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A preset with this name already exists.');
    expect(screen.getByLabelText('Name *')).toHaveValue('Duplicate');
    expect(screen.queryByText('Saved successfully.')).not.toBeInTheDocument();
  });

  it('uses detail data and PATCH metadata when editing existing records', async () => {
    vi.mocked(api.get).mockImplementation(async url => ({ data: url.endsWith('/1/') ? { id: 1, name: 'Old', width: 200 } : [{ id: 1, name: 'Old', width: 200 }] }));
    render(<FeatureWorkspace config={config} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(await screen.findByLabelText('Name *'), { target: { value: 'Updated' } });
    vi.mocked(api.patch).mockResolvedValue({ data: { id: 1, name: 'Updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/v1/smart-tools/resize-presets/1/', { name: 'Updated', width: 200 }, undefined));
  });

  it('keeps paginated requests on the configured authenticated API', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { results: [{ id: 1, name: 'First' }], next: 'https://api.example.com/api/v1/smart-tools/resize-presets/?page=2', previous: null } });
    render(<FeatureWorkspace config={config} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/v1/smart-tools/resize-presets/?page=2'));
  });

  it('does not offer editing actions on read-only reports', async () => {
    render(<FeatureWorkspace config={{ ...config, resources: [{ ...config.resources[0], readOnly: true }] }} />);
    await screen.findByText('No presets yet.');
    expect(screen.queryByRole('button', { name: 'Create' })).not.toBeInTheDocument();
  });

  it('does not report successful actions when an API rejects them', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: [{ id: 1, name: 'Report' }] });
    vi.mocked(api.post).mockRejectedValue({ response: { data: { error: 'Choose a valid project.' } } });
    render(<FeatureWorkspace config={{ ...config, resources: [{ ...config.resources[0], actions: [{ label: 'Run', path: 'run/', detail: true }] }] }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a valid project.');
    expect(screen.queryByText('Run completed.')).not.toBeInTheDocument();
  });

  it('submits structured list fields as JSON arrays', async () => {
    vi.mocked(api.options).mockResolvedValue({ data: { actions: { POST: { events: { type: 'field', label: 'Events', required: true } } } } });
    vi.mocked(api.post).mockResolvedValue({ data: { id: 1 } });
    render(<FeatureWorkspace config={config} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    fireEvent.change(await screen.findByLabelText('Events *'), { target: { value: '["project.updated"]' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved successfully.');
    expect(api.post).toHaveBeenCalledWith('/v1/smart-tools/resize-presets/', { events: ['project.updated'] }, undefined);
  });

  it('converts local date/time entries into an explicit timestamp', async () => {
    vi.mocked(api.options).mockResolvedValue({ data: { actions: { POST: { started_at: { type: 'datetime', label: 'Started at', required: true } } } } });
    vi.mocked(api.post).mockResolvedValue({ data: { id: 1 } });
    render(<FeatureWorkspace config={config} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
    fireEvent.change(await screen.findByLabelText('Started at *'), { target: { value: '2026-11-14T10:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved successfully.');
    expect(api.post).toHaveBeenCalledWith('/v1/smart-tools/resize-presets/', { started_at: new Date('2026-11-14T10:30').toISOString() }, undefined);
  });
});
