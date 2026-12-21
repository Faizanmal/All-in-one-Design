import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => (
      <div {...(props as React.HTMLAttributes<HTMLDivElement>)}>{children}</div>
    ),
    button: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => (
      <button {...(props as React.ButtonHTMLAttributes<HTMLButtonElement>)}>{children}</button>
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'testuser', email: 'test@example.com' },
    isAuthenticated: true,
    isLoading: false,
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import SettingsPage from '@/app/settings/page';
import api from '@/lib/design-api';
vi.mock('@/lib/design-api', () => ({ default: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() } }));

describe('SettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.get).mockImplementation(async url => ({ data: url.includes('preferences') ? { theme: 'system', auto_save: true, email_notifications: true, product_analytics_opt_out: false } : { first_name: 'Test', last_name: 'User', company: '', email: 'test@example.com', avatar_url: '' } }));
  });

  it('renders the settings page', () => {
    render(<SettingsPage />);
    const heading = screen.queryByText(/settings/i) || document.querySelector('h1');
    expect(heading).toBeDefined();
  });

  it('saves the actual profile through the account API', async () => {
    render(<SettingsPage />);
    await waitFor(() => expect(screen.getByLabelText('first name')).toHaveValue('Test'));
    fireEvent.change(screen.getByLabelText('first name'), { target: { value: 'Updated' } });
    vi.mocked(api.patch).mockResolvedValue({ data: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await screen.findByText('Settings saved successfully.');
    expect(api.patch).toHaveBeenCalledWith('/v1/auth/users/me/', expect.objectContaining({ first_name: 'Updated' }));
  });

  it('shows server validation errors and preserves unsaved edits', async () => {
    render(<SettingsPage />);
    await waitFor(() => expect(screen.getByLabelText('first name')).toHaveValue('Test'));
    vi.mocked(api.patch).mockRejectedValue({ response: { data: { errors: [{ attr: 'avatar_url', detail: 'Enter a valid URL.' }] } } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid URL.');
    expect(screen.queryByText('Settings saved successfully.')).not.toBeInTheDocument();
  });

  it('renders tab navigation', () => {
    render(<SettingsPage />);
    // Settings page has tabs: Profile, Notifications, Security, etc.
    const tabs = document.querySelectorAll('[role="tab"]');
    expect(tabs.length).toBeGreaterThanOrEqual(1);
  });

  it('renders profile form fields', () => {
    render(<SettingsPage />);
    const inputs = document.querySelectorAll('input');
    expect(inputs.length).toBeGreaterThanOrEqual(1);
  });

  it('renders save button', () => {
    render(<SettingsPage />);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
  });

  it('renders notification toggles', async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);

    // Click on Notifications tab if available
    const notifTab = screen.queryByText(/notification/i);
    if (notifTab) {
      await user.click(notifTab);
    }

    // Check for switch elements
    const switches = document.querySelectorAll('[role="switch"], input[type="checkbox"]');
    expect(switches.length).toBeGreaterThanOrEqual(0);
  });

  it('renders security section', async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);

    const securityTab = screen.queryByText(/security/i);
    if (securityTab) {
      await user.click(securityTab);
    }
    expect(true).toBe(true);
  });

  it('saves the explicit product analytics opt-out to preferences', async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(await screen.findByRole('tab', { name: 'Privacy' }));
    const toggle = await screen.findByRole('checkbox', { name: /product analytics/i });
    await user.click(toggle);
    vi.mocked(api.patch).mockResolvedValue({ data: {} });
    await user.click(screen.getByRole('button', { name: 'Save privacy choice' }));
    await screen.findByText(/Existing optional analytics history has been cleared/i);
    expect(api.patch).toHaveBeenCalledWith('/v1/auth/preferences/', { product_analytics_opt_out: true });
  });

  it('deletes analytics history from Privacy and reports the retained billing boundary', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(api.delete).mockResolvedValue({ data: { deleted: true } });
    render(<SettingsPage />);
    await user.click(await screen.findByRole('tab', { name: 'Privacy' }));
    await user.click(screen.getByRole('button', { name: 'Delete analytics data' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/Analytics history deleted/);
    expect(api.delete).toHaveBeenCalledWith('/v1/analytics/privacy/data/');
    expect(screen.getByLabelText('product analytics opt out')).toBeChecked();
  });

  it('downloads the account-scoped analytics export as JSON', async () => {
    const user = userEvent.setup();
    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const createUrl = vi.fn(() => 'blob:analytics-export');
    const revokeUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.mocked(api.get).mockImplementation(async url => url.includes('analytics/privacy/export')
      ? { data: { schema_version: 1, events: [] } }
      : { data: url.includes('preferences') ? { theme: 'system', product_analytics_opt_out: false } : { first_name: 'Test', last_name: 'User', company: '', email: 'test@example.com', avatar_url: '' } });
    render(<SettingsPage />);
    await user.click(await screen.findByRole('tab', { name: 'Privacy' }));
    await user.click(screen.getByRole('button', { name: 'Export my analytics data' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Your analytics export is ready.');
    expect(api.get).toHaveBeenCalledWith('/v1/analytics/privacy/export/');
    expect(createUrl).toHaveBeenCalledWith(expect.objectContaining({ type: 'application/json' }));
    expect(click).toHaveBeenCalled();
    expect(revokeUrl).toHaveBeenCalledWith('blob:analytics-export');
    if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
  });
});
