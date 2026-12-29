import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('./api', () => ({ default: apiMock }));

import { teamsAPI } from './teams-api';

describe('teams API routes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('loads teams and invitations from the versioned backend routes', async () => {
    apiMock.get.mockResolvedValue({ data: { results: [] } });

    await teamsAPI.getTeams();
    await teamsAPI.getInvitations();

    expect(apiMock.get).toHaveBeenNthCalledWith(1, '/v1/teams/teams/');
    expect(apiMock.get).toHaveBeenNthCalledWith(2, '/v1/teams/invitations/');
  });
});
