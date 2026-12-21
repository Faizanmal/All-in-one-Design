import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const { list, members, create, invite, remove } = vi.hoisted(() => ({
  list: vi.fn(), members: vi.fn(), create: vi.fn(), invite: vi.fn(), remove: vi.fn(),
}));
vi.mock('@/lib/teams-api', () => ({ workspacesAPI: { list, members, create, invite, remove } }));
import WorkspacesPage from './page';

describe('workspace membership workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    list.mockResolvedValue([{ id: 'space-a', name: 'Studio A', max_members: 5, member_count: 2, my_role: 'owner' }]);
    members.mockResolvedValue([
      { id: 1, role: 'owner', user: { id: 1, username: 'owner', email: 'owner@example.test' } },
      { id: 2, role: 'editor', user: { id: 2, username: 'designer', email: 'designer@example.test' } },
    ]);
    invite.mockResolvedValue({ id: 91, token: 'once-only-token', email: 'new@example.test' });
    remove.mockResolvedValue(undefined);
  });

  it('shows roles, creates a one-time invitation, and reflects a revoked member', async () => {
    render(<WorkspacesPage />);
    expect(await screen.findByText(/Studio A/)).toBeTruthy();
    expect(await screen.findByText(/designer@example.test/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Invite by email'), { target: { value: 'new@example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));
    expect(await screen.findByText(/Copy this invitation link now/)).toBeTruthy();
    expect(screen.getByText(/#token=once-only-token/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Remove access' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('space-a', 2));
  });

  it('provides retry guidance and does not claim a failed fetch succeeded', async () => {
    list.mockRejectedValueOnce(new Error('network unavailable'));
    render(<WorkspacesPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not load workspaces/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Studio A/)).toBeTruthy();
  });
});
