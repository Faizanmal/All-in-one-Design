import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ForgotPasswordPage from './page';

const post = vi.fn();
vi.mock('@/lib/api', () => ({ default: { post: (...args: unknown[]) => post(...args) } }));

describe('forgot password page', () => {
  beforeEach(() => post.mockReset());

  it('requests a reset link and shows the non-enumerating response', async () => {
    post.mockResolvedValue({ data: { message: 'If an account with that email exists, a reset link has been sent.' } });
    render(<ForgotPasswordPage />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'person@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByRole('status')).toHaveTextContent('If an account with that email exists');
    expect(post).toHaveBeenCalledWith('/accounts/password/reset/', { email: 'person@example.com' });
  });
});
