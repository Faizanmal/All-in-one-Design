import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DashboardSidebar } from '@/components/layout/DashboardSidebar';
import { MainHeader } from '@/components/layout/MainHeader';
import { MobileNavigation } from '@/components/layout/MobileNavigation';

const { currentPath } = vi.hoisted(() => ({ currentPath: vi.fn(() => '/dashboard') }));
vi.mock('next/navigation', () => ({
  usePathname: currentPath,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

describe('task-based sidebar navigation', () => {
  it('supports first use with keyboard search and gives a clear empty state', () => {
    render(<DashboardSidebar />);
    const search = screen.getByRole('searchbox', { name: 'Search navigation' });
    search.focus();
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: 'Editor' } });
    expect(screen.getByRole('link', { name: /Editor/ })).toHaveAttribute('href', '/editor');
    expect(screen.queryByRole('link', { name: /Projects/ })).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'Presentation Mode' } });
    expect(screen.getByRole('link', { name: /Presentation Mode/ })).toHaveAttribute('href', '/presentation-mode');
    expect(screen.getByRole('button', { name: /ANIMATION & PROTOTYPING/ })).toHaveAttribute('aria-expanded', 'true');
    fireEvent.change(search, { target: { value: 'nothing matches' } });
    expect(screen.getByRole('status')).toHaveTextContent('No navigation items match');
  });

  it('lets keyboard users collapse and reopen a section', async () => {
    const user = userEvent.setup();
    render(<DashboardSidebar />);
    const workspace = screen.getByRole('button', { name: /WORKSPACE/ });
    expect(workspace).toHaveAttribute('aria-expanded', 'true');
    workspace.focus();
    await user.keyboard('{Enter}');
    expect(workspace).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /Projects/ })).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('link', { name: /Projects/ })).toHaveAttribute('href', '/projects');
  });

  it('marks the exact current route and rejects shared prefixes', () => {
    currentPath.mockReturnValue('/dashboard');
    const { rerender } = render(<DashboardSidebar />);
    const dashboardLink = screen.getAllByRole('link').find(link => link.getAttribute('href') === '/dashboard');
    expect(dashboardLink).toHaveAttribute('aria-current', 'page');
    currentPath.mockReturnValue('/dashboarding');
    rerender(<DashboardSidebar />);
    expect(screen.getAllByRole('link').some(link => link.getAttribute('aria-current') === 'page')).toBe(false);
  });

  it('sends every sidebar item to a real page or supported dashboard filter', () => {
    render(<DashboardSidebar />);
    for (const sectionName of [
      'BRAND & DESIGN SYSTEMS', 'ANIMATION & PROTOTYPING', 'COLLABORATION',
      'EXPORT & PUBLISHING', 'INTEGRATIONS', 'ANALYTICS & OPTIMIZATION',
      'PRODUCTIVITY', 'AGENCY & WHITELABEL',
    ]) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(sectionName, 'i') }));
    }
    const links = screen.getAllByRole('link');
    const appRoot = process.cwd();
    for (const link of links) {
      const href = link.getAttribute('href');
      expect(href, 'every navigation item has a destination').toBeTruthy();
      const route = new URL(href!, 'http://localhost').pathname;
      const isDashboardFilter = route === '/dashboard' && href!.includes('?filter=');
      expect(isDashboardFilter || existsSync(join(appRoot, 'src', 'app', route.slice(1), 'page.tsx')), `${href} should resolve to an app page`).toBe(true);
    }
  });

  it('makes all header navigation destinations available in the mobile menu', async () => {
    const user = userEvent.setup();
    render(<MainHeader />);
    const toggle = screen.getByRole('button', { name: 'Open navigation menu' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Close navigation menu' })).toHaveAttribute('aria-expanded', 'true');

    const links = screen.getAllByRole('link');
    for (const link of links) {
      const href = link.getAttribute('href');
      if (!href?.startsWith('/')) continue;
      const route = new URL(href, 'http://localhost').pathname;
      expect(existsSync(join(process.cwd(), 'src', 'app', route.slice(1), 'page.tsx')), `${href} should resolve to an app page`).toBe(true);
    }
  });

  it('opens the compact mobile navigation with a named keyboard target', async () => {
    const user = userEvent.setup();
    render(<MobileNavigation />);
    await user.click(screen.getByRole('button', { name: 'Open mobile navigation' }));
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/dashboard');
    expect(screen.getByRole('link', { name: 'Projects' })).toHaveAttribute('href', '/projects');
    expect(screen.getByRole('link', { name: 'Design Hub' })).toHaveAttribute('href', '/design-hub');
    expect(screen.getByRole('link', { name: 'Analytics' })).toHaveAttribute('href', '/analytics-dashboard');
  });
});
