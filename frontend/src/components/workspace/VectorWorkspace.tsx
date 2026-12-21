'use client';
import { useEffect, useState } from 'react';
import { VectorEditor, type VectorPath } from '@/components/vector-editing/VectorEditor';
import { projectsAPI, type Project } from '@/lib/design-api';
import { MainHeader } from '@/components/layout/MainHeader';
import { Button } from '@/components/ui/button';
import { listData } from './FeatureWorkspace';
import { replaceVectorLayer } from '@/lib/vector-geometry';

export function VectorWorkspace() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    projectsAPI.myProjects().then(data => setProjects(listData(data) as unknown as Project[])).catch(() => setError('Unable to load projects. Reload this page to retry.'));
  }, []);
  return <div className="min-h-screen"><MainHeader /><main className="mx-auto max-w-6xl space-y-5 p-6"><h1 className="text-3xl font-bold">Vector Editor</h1><p>Draw and edit paths, then save them to a project.</p>{error && <p role="alert">{error}</p>}<label className="block">Project<select className="ml-3 rounded border bg-background p-2" value={projectId} onChange={event => setProjectId(event.target.value)}><option value="">Choose a project</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>{projectId ? <ProjectVectors key={projectId} id={Number(projectId)} /> : <p>Choose a project to load saved vector paths.</p>}</main></div>;
}

function ProjectVectors({ id }: { id: number }) {
  const [initial, setInitial] = useState<VectorPath[] | null>(null);
  const [paths, setPaths] = useState<VectorPath[]>([]);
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
      const saved = Array.isArray(project.design_data?.vector_paths) ? project.design_data.vector_paths as VectorPath[] : [];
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
      await projectsAPI.saveDesign(id, replaceVectorLayer(current.design_data || {}, paths), { base_revision: current.content_revision });
      setNotice('Vector paths saved.');
    } catch { setError('Unable to save vector paths. Please retry.'); }
    finally { setSaving(false); }
  };
  return <section className="space-y-4">{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}{readOnly ? <div role="alert" className="rounded border border-destructive p-4">{readOnlyReason}{traceId && <p className="mt-2 text-xs">Trace ID: {traceId}</p>}</div> : <><Button disabled={saving || initial === null} onClick={() => void save()}>{saving ? 'Saving…' : 'Save vector paths'}</Button>{initial === null ? <p>Loading saved paths…</p> : <VectorEditor initialPaths={initial} onPathChange={setPaths} />}</>}</section>;
}
