'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock3, Loader2, RotateCw } from 'lucide-react';
import Image from 'next/image';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ClientApproval, ClientPortalData, ClientPortalRequestError, getClientApprovals, getClientPortal, submitClientApproval } from '@/lib/client-portal-api';

type Props = { token: string };

export function ClientApprovalPortal({ token }: Props) {
  const [portal, setPortal] = useState<ClientPortalData | null>(null);
  const [approvals, setApprovals] = useState<ClientApproval[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [selectedVersion, setSelectedVersion] = useState('');
  const [message, setMessage] = useState('');
  const [acknowledgedPreviewLimit, setAcknowledgedPreviewLimit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ClientPortalRequestError | Error | null>(null);
  const [notice, setNotice] = useState('');
  const activeRequest = useRef<AbortController | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const [data, audit] = await Promise.all([getClientPortal(token, signal), getClientApprovals(token, signal)]);
      setPortal(data);
      setApprovals(audit);
      setSelectedProjectId(current => data.projects.some(project => String(project.id) === current) ? current : String(data.projects[0]?.id ?? ''));
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) setError(failure instanceof Error ? failure : new Error('Portal could not be loaded.'));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const selectedProject = portal?.projects.find(project => String(project.id) === selectedProjectId);
  const revisions = selectedProject?.revisions ?? [];
  const selectedRevision = useMemo(() => revisions.find(revision => String(revision.version_number) === selectedVersion) ?? revisions[0], [revisions, selectedVersion]);
  useEffect(() => {
    setSelectedVersion(String(selectedProject?.revisions[0]?.version_number ?? ''));
    setAcknowledgedPreviewLimit(false);
  }, [selectedProjectId, portal, selectedProject]);

  const submitDecision = async (decision: 'approved' | 'changes_requested') => {
    if (!portal || !selectedProject || !selectedRevision || !portal.allow_approvals) return;
    if (!selectedRevision.thumbnail_url && !acknowledgedPreviewLimit) {
      setError(new Error('Confirm that you reviewed this exact revision using materials provided by the agency.'));
      return;
    }
    if (message.trim() && !portal.allow_comments) {
      setError(new Error('Comments are disabled for this review link. Clear the note to submit a decision.'));
      return;
    }
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    setSubmitting(true);
    setError(null);
    setNotice('Submitting your decision…');
    try {
      const saved = await submitClientApproval(token, { project_id: Number(selectedProject.id), snapshot_version: selectedRevision.version_number, decision, message: message.trim() }, controller.signal);
      setApprovals(current => [saved, ...current]);
      setMessage('');
      setAcknowledgedPreviewLimit(false);
      setNotice(`${decision === 'approved' ? 'Approved' : 'Changes requested'} for revision ${saved.snapshot_version} (${saved.revision_hash.slice(0, 12)}…).`);
    } catch (failure) {
      const requestError = failure instanceof Error ? failure : new Error('Decision could not be submitted.');
      setError(requestError);
      setNotice('Checking whether the decision was recorded…');
      try { setApprovals(await getClientApprovals(token)); } catch { /* Preserve error and trace. */ }
      setNotice('Refresh decision history before retrying; the server may have recorded the decision before the connection failed.');
    } finally {
      setSubmitting(false);
      activeRequest.current = null;
    }
  };

  if (loading && !portal) return <main className="mx-auto max-w-4xl p-8" role="status" aria-live="polite"><Loader2 className="inline h-4 w-4 animate-spin" /> Loading client review…</main>;
  if (error && !portal) return <main className="mx-auto max-w-2xl space-y-4 p-8" aria-labelledby="portal-error-title">
    <h1 id="portal-error-title" className="text-2xl font-semibold">Review link unavailable</h1>
    <p role="alert" className="text-destructive">{error.message}</p>
    {'traceId' in error && error.traceId && <p className="text-sm text-muted-foreground">Reference: <code>{error.traceId}</code></p>}
    <p className="text-sm text-muted-foreground">Ask your agency contact to issue a new invitation if this link expired or was revoked.</p>
    <Button variant="outline" onClick={() => void load()}><RotateCw className="mr-2 h-4 w-4" />Retry</Button>
  </main>;
  if (!portal) return null;

  const expires = new Date(portal.expires_at);
  return <main className="mx-auto max-w-5xl space-y-6 p-6 md:p-10" aria-labelledby="portal-title">
    <header className="space-y-2 border-b pb-5">
      <p className="text-sm text-muted-foreground">{portal.agency.name} · Client review</p>
      <h1 id="portal-title" className="text-3xl font-bold">{portal.client.name}</h1>
      {portal.welcome_message && <p>{portal.welcome_message}</p>}
      {Number.isFinite(expires.getTime()) && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Clock3 className="h-4 w-4" /> Invitation expires {expires.toLocaleString()}.</p>}
    </header>
    {error && <div role="alert" className="rounded-md border border-destructive p-3 text-destructive"><AlertCircle className="mr-2 inline h-4 w-4" />{error.message}{'traceId' in error && error.traceId && <span> Reference: <code>{error.traceId}</code></span>}</div>}
    {notice && <p role="status" aria-live="polite" className="rounded-md bg-muted p-3">{notice}</p>}
    {portal.projects.length === 0 ? <section className="rounded-xl border border-dashed p-8 text-center"><h2 className="font-semibold">No projects shared yet</h2><p className="mt-2 text-sm text-muted-foreground">Your agency will add a project when it is ready for review.</p></section> : <>
      <section className="grid gap-4 md:grid-cols-[minmax(12rem,1fr)_minmax(12rem,1fr)]">
        <label className="grid gap-2 text-sm font-medium">Shared project
          <select className="h-10 rounded-md border bg-background px-3" value={selectedProjectId} onChange={event => setSelectedProjectId(event.target.value)}>{portal.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select>
        </label>
        <label className="grid gap-2 text-sm font-medium">Saved revision
          <select className="h-10 rounded-md border bg-background px-3" value={selectedVersion} onChange={event => setSelectedVersion(event.target.value)} disabled={!revisions.length}>{revisions.map(revision => <option key={revision.version_number} value={revision.version_number}>v{revision.version_number}{revision.version_label ? ` · ${revision.version_label}` : ''}</option>)}</select>
        </label>
      </section>
      {selectedRevision ? <section className="space-y-3 rounded-xl border p-4" aria-label="Revision preview">
        <div><h2 className="text-lg font-semibold">{selectedProject?.name} · v{selectedRevision.version_number}</h2><p className="break-all font-mono text-xs text-muted-foreground">Revision hash: {selectedRevision.content_hash}</p></div>
        {selectedRevision.thumbnail_url ? <Image unoptimized width={1600} height={1200} src={selectedRevision.thumbnail_url} alt={`Read-only preview of ${selectedProject?.name}, revision ${selectedRevision.version_number}`} className="mx-auto max-h-[65vh] w-auto max-w-full rounded-md border object-contain" /> : <div className="space-y-3 rounded-md border border-dashed p-6 text-sm" role="status"><p>Visual preview unavailable. The saved design remains editable in the agency workspace, but this portal cannot display it.</p><label className="flex items-start gap-2"><input type="checkbox" checked={acknowledgedPreviewLimit} onChange={event => setAcknowledgedPreviewLimit(event.target.checked)} className="mt-1" /><span>I reviewed this exact revision using materials provided by the agency and understand the portal preview is unavailable.</span></label></div>}
        <p className="text-xs text-muted-foreground">This is a read-only preview. Your decision is recorded against the saved revision number and content hash.</p>
        {portal.allow_approvals ? <div className="space-y-3 border-t pt-4">
          {portal.allow_comments && <label className="grid gap-2 text-sm font-medium">Optional note<Textarea value={message} maxLength={5000} onChange={event => setMessage(event.target.value)} placeholder="Add context for the agency" rows={3} /></label>}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void submitDecision('approved')} disabled={submitting || (!selectedRevision.thumbnail_url && !acknowledgedPreviewLimit)}>{submitting ? 'Submitting…' : 'Approve this revision'}</Button>
            <Button variant="outline" onClick={() => void submitDecision('changes_requested')} disabled={submitting || (!selectedRevision.thumbnail_url && !acknowledgedPreviewLimit)}>Request changes</Button>
            {submitting && <Button type="button" variant="ghost" onClick={() => activeRequest.current?.abort()}>Cancel request</Button>}
          </div>
        </div> : <p role="status" className="border-t pt-4 text-sm">Approvals are disabled for this invitation.</p>}
      </section> : <section className="rounded-xl border border-dashed p-8 text-center"><h2 className="font-semibold">No saved revisions</h2><p className="mt-2 text-sm text-muted-foreground">The agency must save a revision before you can review it.</p></section>}
    </>}
    <section className="space-y-3" aria-labelledby="approval-history-title">
      <h2 id="approval-history-title" className="text-xl font-semibold">Decision history</h2>
      {approvals.length ? <ol className="space-y-2">{approvals.map(item => <li key={item.id} className="rounded-md border p-3 text-sm"><div className="flex items-center gap-2 font-medium"><CheckCircle2 className="h-4 w-4" />{item.decision === 'approved' ? 'Approved' : 'Changes requested'} · {item.project_name ?? portal.projects.find(project => project.id === String(item.project_id))?.name} · v{item.snapshot_version}</div><p className="mt-1 break-all font-mono text-xs text-muted-foreground">{item.revision_hash}</p>{item.message && <p className="mt-1">{item.message}</p>}<p className="mt-1 text-xs text-muted-foreground">{new Date(item.created_at).toLocaleString()} · reference {item.trace_id}</p></li>)}</ol> : <p className="text-sm text-muted-foreground">No decisions recorded yet.</p>}
    </section>
  </main>;
}
