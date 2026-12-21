import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientApprovalPortal } from './ClientApprovalPortal';
import { getClientApprovals, getClientPortal, submitClientApproval } from '@/lib/client-portal-api';

vi.mock('@/lib/client-portal-api', () => ({
  getClientApprovals: vi.fn(),
  getClientPortal: vi.fn(),
  submitClientApproval: vi.fn(),
}));

const portal = {
  client: { name: 'Acme Reviewer', company: 'Acme' },
  agency: { name: 'North Studio' },
  welcome_message: 'Review the signed proof.',
  allow_comments: true,
  allow_approvals: true,
  expires_at: '2027-01-01T00:00:00Z',
  projects: [{ id: '81', name: 'Launch campaign', revisions: [
    { version_number: 8, version_label: 'Current', content_hash: 'hash-eight', thumbnail_url: 'https://assets.test/eight.png', created_at: '2026-11-01T00:00:00Z' },
    { version_number: 7, version_label: 'Previous', content_hash: 'hash-seven', thumbnail_url: 'https://assets.test/seven.png', created_at: '2026-10-31T00:00:00Z' },
  ] }],
};

describe('client approval portal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getClientPortal).mockResolvedValue(portal);
    vi.mocked(getClientApprovals).mockResolvedValue([]);
    vi.mocked(submitClientApproval).mockResolvedValue({
      id: 'approval-1', project_id: 81, snapshot_version: 8, revision_hash: 'hash-eight',
      decision: 'approved', message: '', reviewer_name: 'Acme Reviewer',
      created_at: '2026-11-30T00:00:00Z', trace_id: 'trace-1',
    });
  });

  it('approves the selected exact revision and shows the immutable receipt', async () => {
    render(<ClientApprovalPortal token="signed-token" />);
    expect(await screen.findByRole('heading', { name: 'Acme Reviewer' })).toBeInTheDocument();
    expect(screen.getByLabelText(/revision 8/i)).toHaveAttribute('data-src', 'https://assets.test/eight.png');
    fireEvent.click(screen.getByRole('button', { name: 'Approve this revision' }));

    await waitFor(() => expect(submitClientApproval).toHaveBeenCalledWith('signed-token', {
      project_id: 81, snapshot_version: 8, decision: 'approved', message: '',
    }, expect.any(AbortSignal)));
    expect(await screen.findByRole('status')).toHaveTextContent('Approved for revision 8 (hash-eight…).');
    expect(await screen.findByText(/reference trace-1/i)).toBeInTheDocument();
  });

  it('allows a decision without a visual preview only after explicit acknowledgement', async () => {
    vi.mocked(getClientPortal).mockResolvedValue({
      ...portal,
      projects: [{ ...portal.projects[0], revisions: [{ ...portal.projects[0].revisions[0], thumbnail_url: null }] }],
    });
    render(<ClientApprovalPortal token="signed-token" />);
    expect(await screen.findByText(/Visual preview unavailable/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve this revision' })).toBeDisabled();
    expect(submitClientApproval).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I reviewed this exact revision/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve this revision' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Approve this revision' }));
    await waitFor(() => expect(submitClientApproval).toHaveBeenCalledWith('signed-token', {
      project_id: 81, snapshot_version: 8, decision: 'approved', message: '',
    }, expect.any(AbortSignal)));
  });

  it('provides an expired-link error, trace reference, and retry', async () => {
    const error = Object.assign(new Error('This review link is unavailable or expired.'), { traceId: 'trace-expired' });
    vi.mocked(getClientPortal).mockRejectedValue(error);
    render(<ClientApprovalPortal token="old-token" />);
    expect(await screen.findByRole('heading', { name: 'Review link unavailable' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('expired');
    expect(screen.getByText('trace-expired')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => expect(getClientPortal).toHaveBeenCalledTimes(2));
  });
});
