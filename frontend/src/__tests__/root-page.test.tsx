import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import Home from '@/app/page';

describe('Home (Landing Page)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders the hero headline and core product messaging', () => {
    render(<Home />);
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toBeInTheDocument();
    expect(heading.textContent).toMatch(/structured canvas/i);
  });

  it('shows Sign In and Start Designing CTAs when signed out', () => {
    localStorage.getItem = vi.fn().mockReturnValue(null);
    render(<Home />);
    expect(screen.getAllByRole('link', { name: /sign in/i }).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /start designing free/i })).toHaveAttribute('href', '/signup');
  });

  it('shows workspace CTAs when an auth token exists', () => {
    localStorage.getItem = vi.fn().mockReturnValue('test-token');
    render(<Home />);
    expect(screen.getByRole('link', { name: /open dashboard/i })).toHaveAttribute('href', '/dashboard');
    expect(screen.getByRole('link', { name: /open your workspace/i })).toHaveAttribute('href', '/dashboard');
  });

  it('renders key studio capabilities and AI failover providers', () => {
    render(<Home />);
    expect(screen.getByRole('heading', { name: /Structured Fabric\.js Canvas/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Text-to-Layout & AI UI\/UX/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Production-Ready Exports/i })).toBeInTheDocument();
    expect(screen.getByText('Groq')).toBeInTheDocument();
    expect(screen.getByText('Gemini')).toBeInTheDocument();
  });
});
