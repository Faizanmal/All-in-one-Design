'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import api from '@/lib/api';
import { projectsAPI, type Project } from '@/lib/design-api';
import { applyBrandSystem, type BrandSystem, type BrandToken } from '@/lib/brand-kit-workflow';
import { FeatureWorkspace } from '@/components/workspace/FeatureWorkspace';
import { featureWorkspaces } from '@/lib/feature-workspaces';

interface DesignSystemSummary { id: string; name: string; version: string; token_count?: number }
interface AssetSummary { id: number }

function asArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === 'object' && Array.isArray((value as { results?: unknown }).results)) return (value as { results: T[] }).results;
  return [];
}

function traceId(error: unknown): string {
  const data = (error as { response?: { data?: { trace_id?: string } } })?.response?.data;
  return data?.trace_id || globalThis.crypto?.randomUUID?.() || `brand-${Date.now()}`;
}

function errorText(error: unknown): string {
  const status = (error as { response?: { status?: number } })?.response?.status;
  const code = (error as { code?: string })?.code;
  if (status === 403 || status === 404) return 'This project or brand system is unavailable to your account.';
  if (status === 409) return 'The project changed while applying tokens. Reload it and retry.';
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') return 'The request timed out. Check your connection and retry.';
  if (code === 'ERR_CANCELED') return 'Loading cancelled.';
  return error instanceof Error ? error.message : 'The brand kit could not be applied.';
}

export function BrandKitWorkspace() {
  const [systems, setSystems] = useState<DesignSystemSummary[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [systemId, setSystemId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [loading, setLoading] = useState(true);
  const [phase, setPhase] = useState<'loading' | 'saving' | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [missingAssets, setMissingAssets] = useState<string[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const applyController = useRef<AbortController | null>(null);

  const loadOptions = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const [systemsResponse, projectRows] = await Promise.all([
        api.get('/v1/design-systems/systems/', { signal }),
        projectsAPI.myProjects(signal),
      ]);
      const nextSystems = asArray<DesignSystemSummary>(systemsResponse.data);
      setSystems(nextSystems);
      setProjects(projectRows.filter((project) => !project.deleted_at));
      setSystemId((current) => current && nextSystems.some((system) => system.id === current) ? current : nextSystems[0]?.id || '');
      setProjectId((current) => current && projectRows.some((project) => String(project.id) === current) ? current : projectRows.find((project) => !project.deleted_at)?.id?.toString() || '');
    } catch (loadError) {
      if (!signal.aborted) setError(`${errorText(loadError)} Reference: ${traceId(loadError)}`);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadOptions(controller.signal);
    return () => controller.abort();
  }, [loadOptions]);

  const apply = async () => {
    if (!systemId || !projectId || phase) return;
    const controller = new AbortController();
    applyController.current = controller;
    setPhase('loading');
    setError('');
    setStatus('Loading the selected project and brand token catalog…');
    setMissingAssets([]);
    try {
      const [project, systemResponse, assetResponse] = await Promise.all([
        projectsAPI.get(Number(projectId), controller.signal),
        api.get(`/v1/design-systems/systems/${encodeURIComponent(systemId)}/`, { signal: controller.signal }),
        api.get('/v1/assets/', { params: { project_id: Number(projectId) }, signal: controller.signal }),
      ]);
      if (project.id !== Number(projectId)) throw new Error('The selected project changed while loading. Retry from the project selector.');
      const enforcementResponse = await api.get('/v1/brand-kit/enforcement/', { params: { design_system_id: systemId }, signal: controller.signal });
      const systemData = { ...systemResponse.data, enforcement: enforcementResponse.data } as BrandSystem;
      const availableAssetIds = new Set(asArray<AssetSummary>(assetResponse.data).map((asset) => String(asset.id)));
      const result = applyBrandSystem(project.design_data || {}, systemData, availableAssetIds);
      setPhase('saving');
      setStatus(`Applying tokens to ${result.pageCount} page${result.pageCount === 1 ? '' : 's'}…`);
      const saved = await projectsAPI.saveDesign(Number(projectId), result.designData, {
        base_revision: project.content_revision,
      });
      setMissingAssets(result.missingAssetIds);
      setStatus(`Applied ${systemData.tokens.length} catalog tokens to ${result.pageCount} page${result.pageCount === 1 ? '' : 's'}; updated ${result.boundObjectCount} bound properties. Project saved at revision ${saved.content_revision ?? 'latest'}.`);
    } catch (applyError) {
      if (!controller.signal.aborted) setError(`${errorText(applyError)} Reference: ${traceId(applyError)}`);
      else setStatus('Application cancelled before saving.');
    } finally {
      if (applyController.current === controller) applyController.current = null;
      setPhase(null);
    }
  };

  const cancel = () => {
    if (phase === 'loading') applyController.current?.abort();
  };

  const retryLoad = () => {
    const controller = new AbortController();
    void loadOptions(controller.signal);
  };

  const selectedSystem = systems.find((system) => system.id === systemId);
  const selectedProject = projects.find((project) => String(project.id) === projectId);

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 p-6" aria-labelledby="brand-kit-title">
      <header>
        <h1 id="brand-kit-title" className="text-2xl font-semibold">Brand kit</h1>
        <p className="mt-1 text-sm text-muted-foreground">Apply an editable design token catalog to every page in one project. Only objects with explicit token bindings change.</p>
      </header>

      {error && <div role="alert" className="rounded border border-destructive/40 bg-destructive/5 p-3 text-sm">{error}<button type="button" className="ml-3 underline" onClick={retryLoad}>Retry</button></div>}
      {loading ? <p role="status" aria-live="polite">Loading your projects and brand systems…</p> : systems.length === 0 || projects.length === 0 ? (
        <section className="rounded-lg border p-6" aria-labelledby="brand-kit-empty">
          <h2 id="brand-kit-empty" className="font-medium">{systems.length === 0 ? 'No brand systems yet' : 'No projects available'}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{systems.length === 0 ? 'Create a design system and add tokens before applying a brand kit.' : 'Create or open a project owned by your account to apply brand tokens.'}</p>
          <a className="mt-3 inline-block underline" href={systems.length === 0 ? '/design-system' : '/projects'}>{systems.length === 0 ? 'Open design systems' : 'Open projects'}</a>
        </section>
      ) : (
        <section className="grid gap-6 rounded-lg border p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" aria-label="Apply brand system">
          <div className="space-y-4">
            <label className="block text-sm font-medium" htmlFor="brand-system">Brand system</label>
            <select id="brand-system" className="w-full rounded border bg-background p-2" value={systemId} onChange={(event) => setSystemId(event.target.value)}>
              {systems.map((system) => <option key={system.id} value={system.id}>{system.name} · v{system.version}</option>)}
            </select>
            <label className="block text-sm font-medium" htmlFor="brand-project">Target project</label>
            <select id="brand-project" className="w-full rounded border bg-background p-2" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              {projects.filter((project) => !project.deleted_at).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            <p className="text-xs text-muted-foreground">Project access is checked again by the API when reading and saving. Applying to one project never writes to another project.</p>
            <div className="flex gap-2">
              <button type="button" className="rounded bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50" disabled={!systemId || !projectId || phase !== null} onClick={() => void apply()}>{phase === 'saving' ? 'Saving…' : phase === 'loading' ? 'Preparing…' : 'Apply to project pages'}</button>
              {phase === 'loading' && <button type="button" className="rounded border px-3 py-2 text-sm" onClick={cancel}>Cancel</button>}
              {error && <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => void apply()} disabled={phase !== null}>Retry apply</button>}
            </div>
            <p className="text-sm" role="status" aria-live="polite">{status}</p>
            {missingAssets.length > 0 && <p className="rounded border border-amber-500/40 p-3 text-sm" role="status">{missingAssets.length} unavailable asset reference(s) were preserved and marked for recovery: {missingAssets.join(', ')}</p>}
          </div>
          <div className="rounded-md bg-muted/40 p-4">
            <h2 className="font-medium">Reusable token catalog</h2>
            {selectedSystem && <p className="mb-3 mt-1 text-sm text-muted-foreground">{selectedSystem.name} · version {selectedSystem.version} · {selectedSystem.token_count ?? '…'} catalog tokens</p>}
            <p className="text-sm text-muted-foreground">Tokens are stored with each page as editable metadata. Bind objects with <code>brandTokenBindings</code> such as <code>{'{"fill":"color.primary"}'}</code> to apply color or typography values.</p>
            {selectedProject && <p className="mt-3 text-xs text-muted-foreground">Target: {selectedProject.name} (project {selectedProject.id})</p>}
          </div>
        </section>
      )}
      <details className="rounded-lg border p-4" onToggle={(event) => setShowAdvanced(event.currentTarget.open)}>
        <summary className="cursor-pointer font-medium focus-visible:outline focus-visible:outline-2">Advanced brand records and enforcement</summary>
        {showAdvanced && <div className="mt-4"><FeatureWorkspace config={featureWorkspaces['brand-kit']} /></div>}
      </details>
    </main>
  );
}
