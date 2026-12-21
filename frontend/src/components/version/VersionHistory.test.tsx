import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VersionHistory } from './VersionHistory';

const hooks = vi.hoisted(() => ({
  restore: vi.fn(),
  versions: vi.fn(),
  create: vi.fn(),
  diff: vi.fn(),
  branches: vi.fn(),
  createBranch: vi.fn(),
}));

vi.mock('@/hooks/use-new-features', () => ({
  useProjectVersions: hooks.versions,
  useCreateSnapshot: hooks.create,
  useRestoreVersion: hooks.restore,
  useVersionDiff: hooks.diff,
  useProjectBranches: hooks.branches,
  useCreateBranch: hooks.createBranch,
}));

const snapshot = {
  id: 7,
  version_number: 1,
  version_label: 'Editable first draft',
  change_summary: 'Added a red shape',
  change_type: 'manual',
  created_by_username: 'owner',
  created_at: '2026-01-02T00:00:00Z',
  components_count: 1,
  is_branch_head: false,
  thumbnail_url: null,
};

describe('version history restore workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.confirm = vi.fn(() => true);
    hooks.versions.mockReturnValue({ data: { versions: [snapshot] }, isLoading: false, isError: false, refetch: vi.fn() });
    hooks.branches.mockReturnValue({ data: [{ name: 'main', snapshot_count: 1 }], isError: false, refetch: vi.fn() });
    hooks.restore.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false });
    hooks.create.mockReturnValue({ mutateAsync: vi.fn(), isPending: false });
    hooks.diff.mockReturnValue({ mutateAsync: vi.fn(), isPending: false, data: undefined });
    hooks.createBranch.mockReturnValue({ mutateAsync: vi.fn(), isPending: false });
  });

  it('flushes pending edits, restores the selected revision, and reports completion', async () => {
    const beforeRestore = vi.fn().mockResolvedValue(undefined);
    const onRestored = vi.fn().mockResolvedValue(undefined);
    render(<VersionHistory projectId="12" beforeRestore={beforeRestore} onRestored={onRestored} />);

    fireEvent.click(screen.getByRole('button', { name: /restore/i }));

    await waitFor(() => expect(onRestored).toHaveBeenCalledOnce());
    expect(beforeRestore).toHaveBeenCalledOnce();
    expect(hooks.restore.mock.results[0].value.mutateAsync).toHaveBeenCalledWith({
      projectId: '12', versionNumber: 1, createBackup: true,
    });
    expect(screen.getByRole('status')).toHaveTextContent('previous design is saved in history');
  });

  it('surfaces a restore failure and keeps the canvas callback from applying stale data', async () => {
    const applyCanvas = vi.fn();
    hooks.restore.mockReturnValue({ mutateAsync: vi.fn().mockRejectedValue(new Error('Network timeout; retry')), isPending: false });
    render(<VersionHistory projectId="12" onRestored={applyCanvas} />);

    fireEvent.click(screen.getByRole('button', { name: /restore/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Network timeout; retry');
    expect(applyCanvas).not.toHaveBeenCalled();
  });
});
