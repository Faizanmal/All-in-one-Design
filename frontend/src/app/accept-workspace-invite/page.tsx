'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { workspacesAPI } from '@/lib/teams-api';

export default function AcceptWorkspaceInvitationPage() {
  const [id, setId] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Review the invitation and accept it with the account it was sent to.');
  const [error, setError] = useState('');

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setId(query.get('id') ?? '');
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    setToken(fragment.get('token') ?? '');
  }, []);

  async function accept() {
    if (!id || !token) { setError('This invitation link is missing its ID or token. Ask the workspace owner to create a new invite.'); return; }
    setBusy(true); setError(''); setMessage('Accepting invitation…');
    try { await workspacesAPI.acceptInvite(id, token); setMessage('Invitation accepted. You now have workspace access.'); }
    catch { setError('Invitation could not be accepted. It may be expired, revoked or addressed to another account. Ask the owner to send a new invite.'); setMessage('Invitation was not accepted'); }
    finally { setBusy(false); }
  }

  return <main className="mx-auto max-w-xl space-y-4 p-8" aria-labelledby="invite-title">
    <h1 id="invite-title" className="text-2xl font-semibold">Workspace invitation</h1>
    <p role="status" aria-live="polite">{message}</p>
    {error && <p role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-red-900">{error}</p>}
    {!error && <button disabled={busy} onClick={() => void accept()} className="rounded bg-blue-700 px-4 py-2 text-white focus-visible:outline focus-visible:outline-2 disabled:opacity-50">Accept invitation</button>}
    <Link className="block underline focus-visible:outline focus-visible:outline-2" href="/workspaces">Go to workspaces</Link>
  </main>;
}
