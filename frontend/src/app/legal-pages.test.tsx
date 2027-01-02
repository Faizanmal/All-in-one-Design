import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import TermsPage from './terms/page';
import PrivacyPage from './privacy/page';

describe('public legal information pages', () => {
  it('renders the terms and privacy pages linked from signup', () => {
    render(<><TermsPage /><PrivacyPage /></>);
    expect(screen.getByRole('heading', { name: 'Terms of Service' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Privacy Policy' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy');
  });
});
