'use client';
import { useEffect, useState } from 'react';
import { WhiteboardCanvas, type WhiteboardElement } from '@/components/whiteboard/WhiteboardCanvas';
import { projectsAPI, type Project } from '@/lib/design-api';
import { MainHeader } from '@/components/layout/MainHeader';
import { Button } from '@/components/ui/button';
import { listData } from './FeatureWorkspace';

export function WhiteboardWorkspace() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    projectsAPI.myProjects().then(data => {
      const rows = listData(data) as unknown as Project[];
      setProjects(rows);
      const linked = new URLSearchParams(window.location.search).get('project');
      if (linked && rows.some(project => String(project.id) === linked)) setProjectId(linked);
    }).catch(() => setError('Unable to load projects. Reload this page to retry.'));
  }, []);
  return <div className="min-h-screen"><MainHeader /><main className="mx-auto max-w-6xl space-y-5 p-6"><h1 className="text-3xl font-bold">Whiteboard</h1><p>Add notes, shapes, and text, then save your board to a project.</p>{error && <p role="alert">{error}</p>}<label className="block">Project<select className="ml-3 rounded border bg-background p-2" value={projectId} onChange={event => setProjectId(event.target.value)}><option value="">Choose a project</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>{projectId ? <ProjectWhiteboard key={projectId} id={Number(projectId)} /> : <p>Choose a project to load your saved board.</p>}</main></div>;
}

function ProjectWhiteboard({ id }: { id: number }) {
  const [initial, setInitial] = useState<WhiteboardElement[] | null>(null);
  const [paths, setPaths] = useState<WhiteboardElement[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [readOnlyReason, setReadOnlyReason] = useState('');
  const [traceId, setTraceId] = useState('');
  useEffect(() => {
    projectsAPI.get(id).then(project => {
      if (project.design_compat?.editable === false) {
        setReadOnly(true);
        setReadOnlyReason(project.design_compat.message || 'This document uses an unsupported schema version.');
        setTraceId(project.design_compat.trace_id || '');
        return;
      }
      const saved = Array.isArray(project.design_data?.whiteboard_elements) ? project.design_data.whiteboard_elements as WhiteboardElement[] : [];
      setInitial(saved); setPaths(saved);
    }).catch(() => setError('Unable to load this project. Choose it again to retry.'));
  }, [id]);
  const save = async () => {
    setSaving(true); setError(''); setNotice('');
    try {
      const current = await projectsAPI.get(id);
      if (current.design_compat?.editable === false) {
        setReadOnly(true);
        setReadOnlyReason(current.design_compat.message || 'This document uses an unsupported schema version.');
        setTraceId(current.design_compat.trace_id || '');
        return;
      }
      await projectsAPI.update(id, { design_data: { ...(current.design_data || {}), whiteboard_elements: paths } });
      setNotice('Whiteboard saved.');
    } catch { setError('Unable to save whiteboard. Please retry.'); }
    finally { setSaving(false); }
  };
  return <section className="space-y-4">{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}{readOnly ? <div role="alert" className="rounded border border-destructive p-4">{readOnlyReason}{traceId && <p className="mt-2 text-xs">Trace ID: {traceId}</p>}</div> : <><Button disabled={saving || initial === null} onClick={() => void save()}>{saving ? 'Saving…' : 'Save whiteboard'}</Button>{initial === null ? <p>Loading your board…</p> : <div className="h-[75vh] overflow-hidden rounded-xl border"><WhiteboardCanvas initialElements={initial} onElementsChange={setPaths} onShare={() => { void navigator.clipboard.writeText(`${window.location.origin}/whiteboard?project=${id}`).then(() => setNotice('Board link copied. Recipients need access to this project.')).catch(() => setError('Unable to copy the link. Please check clipboard permissions.')); }} /></div>}</>}</section>;
}
