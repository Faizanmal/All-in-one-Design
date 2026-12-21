import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SubscriptionPage from './page';
import { normalizeTiers } from '@/lib/subscription-tiers';

const mocks = vi.hoisted(() => ({ tiers: vi.fn(), authenticated: false }));

vi.mock('next/link', () => ({ default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => <a href={href} {...props}>{children}</a> }));
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ isAuthenticated: mocks.authenticated }) }));
vi.mock('@/lib/subscription-api', () => ({ subscriptionsApi: { tiers: mocks.tiers } }));

const plan = {
  id: 1, slug: 'pro', name: 'Pro', description: 'Configured tier description',
  price_monthly: 29.99, price_yearly: 299.99, max_projects: 50,
  max_storage_mb: 10240, max_ai_requests_per_month: 500,
  max_collaborators_per_project: 5, is_featured: true,
  features: ['50 projects', '500 AI requests/month'],
};

describe('public plan and trust copy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticated = false;
    mocks.tiers.mockResolvedValue({ data: [plan] });
  });

  it('shows configured limits and calculated annual savings without invented usage or guarantees', async () => {
    const user = userEvent.setup();
    render(<SubscriptionPage />);

    expect(await screen.findByText('50 projects')).toBeInTheDocument();
    expect(screen.getByText('10 GB storage')).toBeInTheDocument();
    expect(screen.getByText('500 AI requests/month')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create account to continue' })).toHaveAttribute('href', '/signup');
    expect(screen.queryByText(/12.*234.*145/)).not.toBeInTheDocument();
    expect(screen.queryByText(/SOC 2|HIPAA|Custom SLA|Global CDN|Priority Queue/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('switch'));
    expect(await screen.findByText(/About 17% less than 12 monthly payments/)).toBeInTheDocument();
    expect(screen.getByText(/299\.99 billed yearly/)).toBeInTheDocument();
  });

  it('offers a retry when plan configuration is unavailable', async () => {
    const user = userEvent.setup();
    mocks.tiers.mockRejectedValueOnce(new Error('network unavailable')).mockResolvedValue({ data: [plan] });
    render(<SubscriptionPage />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Pricing and limits may have changed');
    await user.click(screen.getByRole('button', { name: 'Retry loading plans' }));
    expect(await screen.findByText('50 projects')).toBeInTheDocument();
    expect(mocks.tiers).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed plan payloads and keeps the page in a recoverable error state', async () => {
    const user = userEvent.setup();
    mocks.tiers.mockResolvedValueOnce({ data: { results: null } }).mockResolvedValue({ data: [plan] });
    render(<SubscriptionPage />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Pricing and limits may have changed');
    expect(() => normalizeTiers([{ ...plan, max_projects: 'many' }])).toThrow('Subscription tier response is invalid');
    await user.click(screen.getByRole('button', { name: 'Retry loading plans' }));
    expect(await screen.findByText('50 projects')).toBeInTheDocument();
  });

  it('sends authenticated visitors to subscription management without asserting a plan they do not have', async () => {
    mocks.authenticated = true;
    render(<SubscriptionPage />);

    expect(await screen.findByRole('link', { name: 'Manage subscription' })).toHaveAttribute('href', '/subscription-manage');
    await waitFor(() => expect(screen.queryByText('Current Plan')).not.toBeInTheDocument());
  });
});
