import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SubscriptionPage from './page';

const mocks = vi.hoisted(() => ({
  current: vi.fn(), usage: vi.fn(), tiers: vi.fn(), cancel: vi.fn(), resume: vi.fn(),
  update: vi.fn(), createCheckoutSession: vi.fn(), create: vi.fn(), billingPortal: vi.fn(),
  couponsList: vi.fn(), validate: vi.fn(), toast: vi.fn(),
}));

vi.mock('@/lib/subscription-api', () => ({
  subscriptionsApi: {
    current: mocks.current, usage: mocks.usage, tiers: mocks.tiers,
    cancel: mocks.cancel, resume: mocks.resume, update: mocks.update,
    createCheckoutSession: mocks.createCheckoutSession, create: mocks.create,
    billingPortal: mocks.billingPortal,
  },
  couponsApi: { list: mocks.couponsList, validate: mocks.validate },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const free = { id: 1, tier: 1, tier_slug: 'free', tier_name: 'Free', status: 'active', billing_period: 'monthly', start_date: '2026-11-01', next_billing_date: '2026-12-01', end_date: null, auto_renew: true, current_period_start: '2026-11-01', current_period_end: '2026-12-01', cancel_at_period_end: false, stripe_subscription_id: 'sub_live' };
const pro = { id: 2, slug: 'pro', name: 'Pro', description: 'Pro tier', price_monthly: 20, price_yearly: 200, max_projects: 50, max_storage_mb: 5000, max_ai_requests_per_month: 500, max_collaborators_per_project: 5, is_featured: true, features: ['50 projects'] };
const usage = { projects_used: 2, projects_limit: 3, storage_used: 10, storage_limit: 1000, ai_requests_used: 1, ai_requests_limit: 10, team_members_used: 0, team_members_limit: 1 };

describe('subscription lifecycle UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.usage.mockResolvedValue({ data: usage });
    mocks.tiers.mockResolvedValue({ data: [pro] });
    mocks.couponsList.mockResolvedValue({ data: [] });
    mocks.cancel.mockResolvedValue({ data: {} });
    mocks.resume.mockResolvedValue({ data: {} });
    mocks.update.mockResolvedValue({ data: { status: 'pending_provider_confirmation' } });
  });

  it('shows a visible retry after a billing read failure and recovers', async () => {
    const user = userEvent.setup();
    mocks.current.mockRejectedValueOnce(new Error('request timeout')).mockResolvedValue({ data: free });
    render(<SubscriptionPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Subscription data could not be loaded');
    await user.click(screen.getByRole('button', { name: 'Retry loading billing' }));
    expect(await screen.findByText('Free Plan')).toBeInTheDocument();
    expect(mocks.current).toHaveBeenCalledTimes(2);
  });

  it('shows provider-confirmed upgrade after the signed state refreshes', async () => {
    const user = userEvent.setup();
    mocks.current.mockResolvedValueOnce({ data: free }).mockResolvedValue({ data: { ...free, tier: 2, tier_slug: 'pro', tier_name: 'Pro' } });
    render(<SubscriptionPage />);
    await screen.findByText('Free Plan');
    await user.click(screen.getByRole('tab', { name: /Available Plans/i }));
    await screen.findByLabelText('Billing period');
    await user.click(await screen.findByRole('button', { name: 'Change plan' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({ tier: 'pro', billing_period: 'monthly' }, expect.any(String)));
    await user.click(screen.getByRole('tab', { name: /Current Plan/i }));
    expect(await screen.findByText('Pro Plan')).toBeInTheDocument();
  });

  it('keeps the current plan usable through scheduled cancellation and exposes resume', async () => {
    const user = userEvent.setup();
    mocks.current.mockResolvedValueOnce({ data: free }).mockResolvedValue({ data: { ...free, auto_renew: false, end_date: '2026-12-01', cancel_at_period_end: true } });
    render(<SubscriptionPage />);
    await screen.findByText('Free Plan');
    await user.click(screen.getByRole('button', { name: 'Cancel Subscription' }));
    await waitFor(() => expect(mocks.cancel).toHaveBeenCalledWith());
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(screen.getByText(/Current Period:/)).toBeInTheDocument();
  });
});
