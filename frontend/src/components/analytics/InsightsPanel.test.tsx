import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InsightsPanel } from './InsightsPanel';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/api', () => ({ default: { get: mocks.get } }));

const savedInsight = {
  id: '42', type: 'accessibility', severity: 'info', title: 'Contrast check available',
  description: 'Run the project accessibility check to review contrast findings.',
  created_at: '2026-11-30T10:00:00Z',
};

describe('account insights trust and recovery states', () => {
  beforeEach(() => vi.clearAllMocks());

  it('does not substitute sample metrics on a service failure and retries into saved results', async () => {
    const user = userEvent.setup();
    mocks.get.mockRejectedValueOnce({ response: { status: 503, headers: { 'x-request-id': 'trace-insights-503' } } })
      .mockResolvedValueOnce({ data: { results: [savedInsight] } });
    render(<InsightsPanel />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Reference ID: trace-insights-503');
    expect(screen.queryByText(/25% more designs|40% of exports|234/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry loading insights' }));
    expect(await screen.findByText('Contrast check available')).toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledWith('/v1/analytics/insights/');
  });

  it('does not reveal another account insight after a denied or missing-scope response', async () => {
    mocks.get.mockRejectedValue({ response: { status: 404, headers: { 'x-request-id': 'trace-private-insight' } } });
    render(<InsightsPanel />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Insights are unavailable for this account');
    expect(screen.queryByText('Private account insight')).not.toBeInTheDocument();
    expect(screen.queryByText(/40% of exports|15 minutes per design/)).not.toBeInTheDocument();
  });

  it('shows a true empty state when the account has no saved insights', async () => {
    mocks.get.mockResolvedValue({ data: { results: [] } });
    render(<InsightsPanel />);

    expect(await screen.findByText('No saved insights yet. Analyze a project to see findings here.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Key Trends' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Recommendations' })).not.toBeInTheDocument();
  });
});
