import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ResetPasswordPage from './page';

const post = vi.fn();
const replace = vi.fn();
vi.mock('@/lib/api', () => ({ default: { post: (...args: unknown[]) => post(...args) } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }), useSearchParams: () => new URLSearchParams('token=valid-reset-token') }));

describe('reset password page', () => {
  beforeEach(() => { post.mockReset(); replace.mockReset(); });

  it('validates and submits a matching new password', async () => {
    post.mockResolvedValue({ data: { message: 'Password has been reset successfully.' } });
    render(<ResetPasswordPage />);
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'A-strong-test-password-47' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'A-strong-test-password-47' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login?password-reset=success'));
    expect(post).toHaveBeenCalledWith('/accounts/password/reset/confirm/', { token: 'valid-reset-token', new_password: 'A-strong-test-password-47' });
  });
});
