'use client';

import { useEffect, useRef, useState } from 'react';
import { projectsAPI, type Project } from '@/lib/design-api';
import { exportAPI, type ExportTemplate } from '@/lib/export-api';
import { Button } from '@/components/ui/button';

type Format = 'png' | 'svg' | 'pdf';

export default function ExportPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [profiles, setProfiles] = useState<ExportTemplate[]>([]);
  const [profileName, setProfileName] = useState('');
  const [profileFormat, setProfileFormat] = useState<Format>('png');
  const [profileError, setProfileError] = useState('');
  const [projectId, setProjectId] = useState('');
  const [format, setFormat] = useState<Format>('png');
  const [scale, setScale] = useState('1');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    activeRequest.current = controller;
    projectsAPI.myProjects(controller.signal)
      .then(items => setProjects(items))
      .catch(() => { if (!controller.signal.aborted) setError('Could not load your projects. Retry the page to try again.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!projectId) { setProfiles([]); return; }
    const controller = new AbortController();
    let current = true;
    exportAPI.getTemplates(controller.signal).then((data: ExportTemplate[] | { results?: ExportTemplate[] }) => {
      if (current) setProfiles(Array.isArray(data) ? data : data.results || []);
    }).catch(() => { if (current && !controller.signal.aborted) setProfileError('Saved export profiles could not be loaded.'); });
    return () => { current = false; controller.abort(); };
  }, [projectId]);

  const saveProfile = async () => {
    if (!profileName.trim() || busy) return;
    setBusy(true);
    setProfileError('');
    try {
      const profile = await exportAPI.createTemplate({ name: profileName.trim(), format: profileFormat });
      setProfiles(current => [...current, profile]);
      setProfileName('');
      setMessage(`Saved export profile “${profile.name}”.`);
    } catch {
      setProfileError('Profile could not be saved. Check your access and retry.');
    } finally { setBusy(false); }
  };

  const handleProfileExport = async (profile: ExportTemplate) => {
    if (!projectId || busy) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setBusy(true);
    setProfileError('');
    setMessage(`Preparing profile “${profile.name}”…`);
    try {
      const blob = await exportAPI.useTemplate(profile.id, Number(projectId), controller.signal);
      if (!(blob instanceof Blob) || blob.size === 0) throw new Error('The export was empty.');
      const project = projects.find(item => item.id === Number(projectId));
      exportAPI.downloadBlob(blob, `${(project?.name || 'design').replace(/[\\/:*?"<>|]/g, '-')}.${profile.format}`);
      setMessage(`Profile “${profile.name}” downloaded.`);
    } catch {
      setProfileError('Profile export failed. Your project is unchanged; retry or choose another profile.');
      setMessage('');
    } finally { activeRequest.current = null; setBusy(false); }
  };

  const runExport = async () => {
    if (!projectId || busy) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setBusy(true);
    setError('');
    setMessage(`Preparing ${format.toUpperCase()}…`);
    try {
      const id = Number(projectId);
      const blob = format === 'png'
        ? await exportAPI.exportToPNG(id, Number(scale), controller.signal)
        : format === 'svg' ? await exportAPI.exportToSVG(id, controller.signal) : await exportAPI.exportToPDF(id, controller.signal);
      if (!(blob instanceof Blob) || blob.size === 0) throw new Error('The export was empty.');
      const project = projects.find(item => item.id === id);
      exportAPI.downloadBlob(blob, `${(project?.name || 'design').replace(/[\\/:*?"<>|]/g, '-')}.${format}`);
      setMessage(`${format.toUpperCase()} downloaded (${Math.ceil(blob.size / 1024)} KB).`);
    } catch (cause) {
      const detail = (cause instanceof Error ? cause.message : 'Export failed.').replace(/[.!?]+$/, '');
      let responseData: { trace_id?: unknown } | undefined;
      if (typeof cause === 'object' && cause !== null && 'response' in cause) {
        const data = (cause as { response?: { data?: unknown } }).response?.data;
        if (data instanceof Blob) {
          try { responseData = JSON.parse(await data.text()) as { trace_id?: unknown }; } catch { /* Non-JSON error response */ }
        } else if (typeof data === 'object' && data !== null) {
          responseData = data as { trace_id?: unknown };
        }
      }
      const trace = typeof responseData?.trace_id === 'string' ? ` Trace ID: ${responseData.trace_id}.` : '';
      setError(`${detail}.${trace} Your editable project remains unchanged.`);
      setMessage('');
    } finally {
      activeRequest.current = null;
      setBusy(false);
    }
  };

  return <main className="mx-auto max-w-3xl space-y-6 p-6" aria-labelledby="export-title">
    <header><h1 id="export-title" className="text-3xl font-bold">Export design</h1><p className="mt-2 text-muted-foreground">Download PNG, SVG, or PDF from an editable project.</p></header>
    {error && <p role="alert" className="rounded border border-red-400 p-3 text-red-700">{error}</p>}
    {message && <p role="status" aria-live="polite" className="rounded bg-muted p-3">{message}</p>}
    {loading ? <p role="status">Loading your projects…</p> : projects.length === 0 ? <section className="rounded border p-6"><h2 className="font-semibold">No projects to export</h2><p>Create or open a project first, then return here to export it.</p></section> : <section className="space-y-5 rounded border p-6" aria-busy={busy}>
      <label className="block space-y-2"><span>Project</span><select className="w-full rounded border bg-background p-2" value={projectId} onChange={event => setProjectId(event.target.value)} disabled={busy}><option value="">Choose a project</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
      <fieldset className="space-y-2"><legend className="mb-2 font-medium">Format</legend><div className="flex flex-wrap gap-2">{(['png', 'svg', 'pdf'] as Format[]).map(value => <label key={value} className="flex cursor-pointer items-center gap-2 rounded border px-3 py-2"><input type="radio" name="export-format" value={value} checked={format === value} onChange={() => setFormat(value)} disabled={busy} />{value.toUpperCase()}</label>)}</div><p className="text-sm text-muted-foreground">PNG is flattened. SVG and PDF preserve supported vector elements. Current export adapters read legacy text, rectangle, circle, and image components only; Fabric objects, vector paths, effects, and other unsupported layers are omitted. Your editable project remains unchanged.</p></fieldset>
      {format === 'png' && <label className="block space-y-2"><span>Scale</span><select className="rounded border bg-background p-2" value={scale} onChange={event => setScale(event.target.value)} disabled={busy}><option value="1">1×</option><option value="2">2×</option><option value="3">3×</option><option value="4">4×</option></select></label>}
      {busy && <progress aria-label="Preparing export" className="w-full" />}
      <div className="flex gap-2"><Button onClick={runExport} disabled={busy || !projectId}>{busy ? 'Preparing export…' : error ? `Retry ${format.toUpperCase()}` : `Download ${format.toUpperCase()}`}</Button>{activeRequest.current && <Button variant="outline" onClick={() => activeRequest.current?.abort()}>Cancel</Button>}</div>
      {projectId && <section className="space-y-3 border-t pt-4" aria-labelledby="profiles-heading">
        <h2 id="profiles-heading" className="text-lg font-semibold">Saved export profiles</h2>
        <p className="text-sm text-muted-foreground">Profiles save format settings for reuse. They do not change your editable source.</p>
        {profileError && <p role="alert">{profileError}</p>}
        <div className="flex flex-wrap gap-2"><label className="sr-only" htmlFor="profile-name">Profile name</label><input id="profile-name" className="min-w-40 rounded border bg-background p-2" value={profileName} onChange={event => setProfileName(event.target.value)} placeholder="Profile name" /><label className="sr-only" htmlFor="profile-format">Profile format</label><select id="profile-format" className="rounded border bg-background p-2" value={profileFormat} onChange={event => setProfileFormat(event.target.value as Format)}><option value="png">PNG</option><option value="svg">SVG</option><option value="pdf">PDF</option></select><Button variant="outline" onClick={saveProfile} disabled={busy || !profileName.trim()}>Save profile</Button></div>
        {profiles.length === 0 ? <p className="text-sm">No saved profiles yet.</p> : <ul className="space-y-2">{profiles.map(profile => <li key={profile.id} className="flex items-center justify-between gap-2 rounded border p-2"><span>{profile.name} · {profile.format.toUpperCase()}</span><Button variant="outline" onClick={() => handleProfileExport(profile)} disabled={busy}>Export with profile</Button></li>)}</ul>}
      </section>}
    </section>}
  </main>;
}
