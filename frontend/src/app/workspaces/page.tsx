'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { workspacesAPI, Workspace, WorkspaceMember, WorkspaceRole } from '@/lib/teams-api';

const inviteRoles: Exclude<WorkspaceRole, 'owner'>[] = ['admin', 'editor', 'commenter', 'viewer'];

export default function WorkspacesPage() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Exclude<WorkspaceRole, 'owner'>>('editor');
  const [inviteUrl, setInviteUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('Loading workspaces');

  const load = useCallback(async (preferredId?: string) => {
    setBusy(true);
    try {
      const result = await workspacesAPI.list() as Workspace[] | { results: Workspace[] };
      const items = Array.isArray(result) ? result : result.results;
      setWorkspaces(items);
      const requestedId = preferredId ?? selected;
      const activeId = items.some((item) => item.id === requestedId) ? requestedId : items[0]?.id ?? '';
      setSelected(activeId);
      if (activeId) {
        setMembers(await workspacesAPI.members(activeId));
        setStatusMessage(`${items.length} workspace${items.length === 1 ? '' : 's'} loaded`);
      } else {
        setMembers([]);
        setStatusMessage('No workspaces yet. Create one to start collaborating.');
      }
      setError('');
    } catch {
      setError('Could not load workspaces. Check your connection and try again.');
      setStatusMessage('Workspace loading failed');
    } finally { setBusy(false); }
  }, [selected]);

  useEffect(() => { void load(); }, [load]);

  async function createWorkspace(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { const created = await workspacesAPI.create(name); setName(''); setSelected(created.id); setStatusMessage('Workspace created'); await load(created.id); }
    catch { setError('Workspace could not be created. Check the name and try again.'); }
    finally { setBusy(false); }
  }

  async function inviteMember(event: FormEvent) {
    event.preventDefault(); if (!selected) return;
    setBusy(true); setError(''); setInviteUrl('');
    try {
      const myRole = workspaces.find((workspace) => workspace.id === selected)?.my_role;
      const inviteRole = role === 'admin' && myRole !== 'owner' ? 'editor' : role;
      const invitation = await workspacesAPI.invite(selected, email, inviteRole);
      setInviteUrl(`${window.location.origin}/accept-workspace-invite?id=${invitation.id}#token=${encodeURIComponent(invitation.token)}`);
      setEmail(''); setStatusMessage(`Invitation created for ${invitation.email}; copy the one-time link now.`);
    } catch { setError('Invitation failed. Check the email, role and workspace member limit, then retry.'); }
    finally { setBusy(false); }
  }

  async function removeMember(userId: number) {
    if (!selected) return;
    setBusy(true); setError('');
    try { await workspacesAPI.remove(selected, userId); setMembers(await workspacesAPI.members(selected)); setStatusMessage('Member access removed'); }
    catch { setError('Member could not be removed. Refresh and try again.'); }
    finally { setBusy(false); }
  }

  async function changeWorkspace(id: string) {
    setSelected(id); setInviteUrl(''); setError('');
    try { setMembers(await workspacesAPI.members(id)); }
    catch { setMembers([]); setError('Could not load members for this workspace.'); }
  }

  return <main className="mx-auto max-w-4xl space-y-6 p-6" aria-labelledby="workspace-title">
    <header><h1 id="workspace-title" className="text-2xl font-semibold">Workspaces</h1><p className="mt-1 text-sm text-gray-600">Manage shared access and roles. Personal projects remain in your personal space.</p></header>
    <p role="status" aria-live="polite" className="text-sm text-gray-700">{busy ? 'Working…' : statusMessage}</p>
    {error && <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-red-900"><p>{error}</p><button type="button" onClick={() => void load()} className="mt-2 rounded border px-3 py-1 focus-visible:outline focus-visible:outline-2">Retry</button></div>}

    <form onSubmit={createWorkspace} className="flex flex-wrap items-end gap-3 rounded border p-4">
      <label className="flex-1">Create shared workspace<input required maxLength={255} value={name} onChange={(event) => setName(event.target.value)} className="mt-1 block w-full rounded border p-2 focus-visible:outline focus-visible:outline-2" /></label>
      <button disabled={busy} className="rounded bg-blue-700 px-4 py-2 text-white focus-visible:outline focus-visible:outline-2 disabled:opacity-50">Create workspace</button>
    </form>

    {workspaces.length > 0 && <section className="space-y-4" aria-label="Workspace access">
      <label className="block">Current workspace<select value={selected} onChange={(event) => void changeWorkspace(event.target.value)} className="mt-1 block w-full rounded border p-2 focus-visible:outline focus-visible:outline-2">
        {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name} · {workspace.my_role}</option>)}
      </select></label>
      <p className="text-sm text-gray-600">{members.length} active members · limit {workspaces.find((item) => item.id === selected)?.max_members}</p>
      {(() => {
        const myRole = workspaces.find((item) => item.id === selected)?.my_role;
        const canManage = myRole === 'owner' || myRole === 'admin';
        const allowedInviteRoles = myRole === 'owner' ? inviteRoles : inviteRoles.filter((item) => item !== 'admin');
        return <>
      <ul className="divide-y rounded border" aria-label="Members">{members.map((member) => <li key={member.id} className="flex items-center justify-between gap-3 p-3">
        <span>{member.user.username} <span className="text-sm text-gray-600">({member.user.email}) · {member.role}</span></span>
        {canManage && member.role !== 'owner' && (myRole === 'owner' || member.role !== 'admin') && <button disabled={busy} type="button" onClick={() => void removeMember(member.user.id)} className="rounded border px-3 py-1 focus-visible:outline focus-visible:outline-2">Remove access</button>}
      </li>)}</ul>
      {canManage && <form onSubmit={inviteMember} className="grid gap-3 rounded border p-4 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <label>Invite by email<input required type="email" value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1 block w-full rounded border p-2 focus-visible:outline focus-visible:outline-2" /></label>
        <label>Role<select value={allowedInviteRoles.includes(role) ? role : 'editor'} onChange={(event) => setRole(event.target.value as typeof role)} className="mt-1 block rounded border p-2 focus-visible:outline focus-visible:outline-2">{allowedInviteRoles.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
        <button disabled={busy} className="rounded bg-blue-700 px-4 py-2 text-white focus-visible:outline focus-visible:outline-2 disabled:opacity-50">Create invite</button>
      </form>}
        </>;
      })()}
      {inviteUrl && <div className="break-all rounded bg-amber-50 p-3"><p className="font-medium">Copy this invitation link now. Its token is only shown once.</p><output>{inviteUrl}</output></div>}
    </section>}
  </main>;
}

