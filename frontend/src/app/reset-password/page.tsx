"use client";

import { FormEvent, Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import apiClient from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get('token') || '';
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const resetPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    if (!token) { setError('This reset link is missing its token. Request a new link.'); return; }
    if (password !== confirmPassword) { setError('Passwords do not match.'); return; }
    setLoading(true);
    try {
      await apiClient.post('/accounts/password/reset/confirm/', { token, new_password: password });
      router.replace('/login?password-reset=success');
    } catch (failure) {
      const data = (failure as { response?: { data?: { error?: string; new_password?: string[] } } })?.response?.data;
      setError(data?.error || data?.new_password?.[0] || 'We could not reset your password. Request a new link and try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Choose a new password</CardTitle>
          <CardDescription>Use a strong password you have not used elsewhere.</CardDescription>
        </CardHeader>
        <CardContent>
          {error ? <p role="alert" className="mb-4 text-sm text-destructive">{error}</p> : null}
          {!token ? <p className="mb-4 text-sm">This link is incomplete or expired. Request a new password reset link.</p> : null}
          <form onSubmit={resetPassword} className="space-y-4">
            <div className="space-y-2"><Label htmlFor="new-password">New password</Label><Input id="new-password" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} /></div>
            <div className="space-y-2"><Label htmlFor="confirm-password">Confirm new password</Label><Input id="confirm-password" type="password" autoComplete="new-password" minLength={8} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></div>
            <Button type="submit" className="w-full" disabled={loading || !token}>{loading ? 'Updating…' : 'Update password'}</Button>
          </form>
          <p className="mt-4 text-center text-sm"><Link className="text-primary hover:underline" href="/forgot-password">Request another reset link</Link></p>
        </CardContent>
      </Card>
    </main>
  );
}

export default function ResetPasswordPage() {
  return <Suspense fallback={<main className="min-h-screen p-6"><Skeleton className="mx-auto mt-24 h-72 max-w-md" /></main>}><ResetPasswordForm /></Suspense>;
}
