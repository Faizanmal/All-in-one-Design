import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ExportDialog from './ExportDialog';

const getTemplates = vi.fn();
const getExportJobs = vi.fn();
const retryExportJob = vi.fn();
const downloadExportJob = vi.fn();
const downloadBlob = vi.fn();

vi.mock('@/lib/export-api', () => ({
  exportAPI: {
    getTemplates: (...args: unknown[]) => getTemplates(...args),
    getExportJobs: (...args: unknown[]) => getExportJobs(...args),
    retryExportJob: (...args: unknown[]) => retryExportJob(...args),
    downloadExportJob: (...args: unknown[]) => downloadExportJob(...args),
    downloadBlob: (...args: unknown[]) => downloadBlob(...args),
  },
}));

const failedJob = {
  id: 91, user: 7, user_name: 'owner', status: 'failed' as const,
  status_display: 'Failed', format: 'svg', template_name: null,
  total_projects: 1, completed_projects: 0, failed_projects: 1,
  progress_percentage: 0, file_size: 0, duration: null,
  error_message: 'Export failed after automatic retries. Retry the job or contact support with its trace ID.',
  error_details: { code: 'export_failed', trace_id: 'trace-export-91', retryable: false },
  created_at: '2026-12-01T00:00:00Z', project_count: 1,
};

describe('export job operations panel', () => {
  beforeEach(() => {
    getTemplates.mockResolvedValue([]);
    getExportJobs.mockResolvedValue([failedJob]);
  });
  afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); });

  it('shows failed status, trace ID, and actionable retry; then shows queued recovery', async () => {
    retryExportJob.mockResolvedValue({ ...failedJob, status: 'pending', error_message: '', error_details: {} });
    render(<ExportDialog isOpen onClose={() => undefined} projectIds={[17]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export Jobs' }));

    expect(await screen.findByText(/Retry the job or contact support/)).toBeInTheDocument();
    expect(screen.getByText(/trace-export-91/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry export' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Export job 91 was queued again.');
    expect(screen.getByText('pending')).toBeInTheDocument();
    expect(retryExportJob).toHaveBeenCalledWith(91);
  });

  it('downloads completed jobs through the authenticated job endpoint', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch');
    getExportJobs.mockResolvedValue([{ ...failedJob, status: 'completed', error_message: '', error_details: {}, file_url: 'https://storage.example/private.zip' }]);
    const artifact = new Blob(['zip artifact'], { type: 'application/zip' });
    downloadExportJob.mockResolvedValue(artifact);
    render(<ExportDialog isOpen onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export Jobs' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download ZIP' }));

    await waitFor(() => expect(downloadBlob).toHaveBeenCalledWith(artifact, 'batch-export-91.zip'));
    expect(downloadExportJob).toHaveBeenCalledWith(91);
    expect(fetchSpy).not.toHaveBeenCalledWith('https://storage.example/private.zip');
  });
});
