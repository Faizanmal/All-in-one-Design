'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/design-api';
import { MainHeader } from '@/components/layout/MainHeader';
import { DashboardSidebar } from '@/components/layout/DashboardSidebar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AIResultReport } from '@/components/ai/AIResultReport';

type RecordData = Record<string, unknown> & { id?: string | number };
type Field = { type: string; label?: string; required?: boolean; read_only?: boolean; help_text?: string; choices?: { value: string | number; display_name: string }[]; max_length?: number };
type Schema = Record<string, Field>;
export type WorkspaceAction = { label: string; path: string; endpoint?: string; detail?: boolean; method?: 'get' | 'post'; body?: Record<string, unknown> };
export type WorkspaceResource = { label: string; endpoint: string; fields?: string[]; actions?: WorkspaceAction[]; readOnly?: boolean; singleton?: boolean; references?: Record<string, string> };
export type WorkspaceConfig = { title: string; description: string; resources: WorkspaceResource[]; parent?: { key: string; label: string; endpoint: string } };

const references: Record<string, string> = {
  project: '/v1/projects/my_projects/', team: '/teams/teams/', agency: '/v1/whitelabel/agencies/',
  visible_projects: '/v1/projects/my_projects/',
  design_system: '/v1/design-systems/systems/', library: '/v1/font-assets/libraries/',
  rule_set: '/v1/qa/rule-sets/', component_set: '/v1/variants/sets/',
  property: '/v1/variants/properties/', variant: '/v1/variants/variants/',
  composition: '/v1/timeline/compositions/', layer: '/v1/timeline/layers/', track: '/v1/timeline/tracks/',
  data_source: '/v1/data-binding/sources/', variable: '/v1/data-binding/variables/', collection: '/v1/data-binding/collections/', thread: '/v1/comments/threads/',
  branch: '/v1/branches/branches/', parent_branch: '/v1/branches/branches/',
  source_branch: '/v1/branches/branches/', target_branch: '/v1/branches/branches/',
  role: '/v1/permissions/roles/', font: '/v1/font-assets/fonts/',
  task: '/v1/time-tracking/tasks/', provider: '/v1/advanced-integrations/providers/',
};
const hidden = /^(id|user|owner|created_by|updated_by|triggered_by|author|created_at|updated_at)$/;
const sensitive = /password|secret|access_token|refresh_token|(?:^|_)token$|portal_url|api_key|authorization/i;
const jsonField = /(^value$|_value$|config|parameters|properties|elements|_data$|_rules$|metadata|filters|mapping|tags|colors|frame_ids|permission_ids|allowed_domains|allowed_pages|test_categories|bezier|transform|style|^stops$|^schema$|variables|options|^fonts$|pairings|headers|body_params|animations|^events$|overrides|^permissions$|^constraints$|^data$|body_template|font_weights)/;
function safeReport(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeReport);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !sensitive.test(key)).map(([key, item]) => [key, safeReport(item)]));
  return value;
}
function inputValue(value: unknown, type: string): string {
  if (type === 'datetime' && value) {
    const date = new Date(String(value));
    if (Number.isFinite(date.getTime())) return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  return typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
}
export function listData(data: unknown): RecordData[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object' && 'results' in data && Array.isArray(data.results)) return data.results;
  throw new Error('The server returned an invalid list.');
}
function title(record: RecordData) { return String(record.name ?? record.title ?? record.label ?? record.subject ?? record.client_name ?? record.description ?? `Record ${record.id ?? ''}`); }
function message(error: unknown): string {
  const data = (error as { response?: { data?: unknown } })?.response?.data;
  if (data && typeof data === 'object' && 'errors' in data && Array.isArray(data.errors)) return data.errors.map((item: { attr?: string; detail?: string }) => `${item.attr ? `${item.attr.replace(/_/g, ' ')}: ` : ''}${item.detail ?? 'Check the entered value.'}`).join(' ');
  if (data && typeof data === 'object') return Object.entries(data).map(([key, value]) => `${key.replace(/_/g, ' ')}: ${Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? 'Check the entered values.' : String(value)}`).join(' ');
  return error instanceof Error ? error.message : 'The request could not be completed. Please retry.';
}
function relativePage(url: string) {
  if (!/^https?:\/\//.test(url)) return url;
  const parsed = new URL(url);
  return parsed.pathname.replace(/^\/api(?=\/)/, '') + parsed.search;
}
async function choicesFor(endpoint: string) {
  const result: RecordData[] = [];
  let next: string | null = endpoint;
  for (let page = 0; next && page < 10; page++) {
    const response: { data: unknown } = await api.get(relativePage(next));
    result.push(...listData(response.data));
    next = !Array.isArray(response.data) && response.data && typeof response.data === 'object' && 'next' in response.data ? response.data.next as string | null : null;
  }
  return result;
}

export function FeatureWorkspace({ config }: { config: WorkspaceConfig }) {
  const [tab, setTab] = useState(0);
  const [parents, setParents] = useState<RecordData[]>([]);
  const [parentId, setParentId] = useState('');
  const [parentError, setParentError] = useState('');
  const parentEndpoint = config.parent?.endpoint;
  const loadParents = useCallback(async () => {
    if (!parentEndpoint) return;
    try { const rows = await choicesFor(parentEndpoint); setParents(rows); setParentId(previous => previous || String(rows[0]?.id ?? '')); setParentError(''); }
    catch (error) { setParentError(message(error)); }
  }, [parentEndpoint]);
  useEffect(() => { void Promise.resolve().then(loadParents); }, [loadParents]);
  const resource = config.resources[tab];
  const endpoint = resource.endpoint.replace(/:parent/g, parentId);
  return <div className="flex min-h-screen bg-background"><DashboardSidebar /><div className="min-w-0 flex-1"><MainHeader /><main className="mx-auto max-w-6xl space-y-6 p-6">
    <header><h1 className="text-3xl font-bold">{config.title}</h1><p className="mt-2 text-muted-foreground">{config.description}</p></header>
    {config.parent && <div className="space-y-2"><Label htmlFor="workspace-parent">{config.parent.label}</Label><select id="workspace-parent" className="block w-full rounded-md border bg-background p-2" value={parentId} onChange={event => setParentId(event.target.value)}><option value="">Choose {config.parent.label.toLowerCase()}</option>{parents.map(row => <option key={String(row.id)} value={String(row.id)}>{title(row)}</option>)}</select><Button variant="outline" onClick={() => void loadParents()}>Refresh selection</Button>{parentError && <p role="alert">{parentError}</p>}</div>}
    <nav aria-label="Workspace sections" className="flex flex-wrap gap-2">{config.resources.map((item, index) => <Button key={item.label} variant={tab === index ? 'default' : 'outline'} onClick={() => { setTab(index); void loadParents(); }}>{item.label}</Button>)}</nav>
    {resource.endpoint.includes(':parent') && !parentId ? <p>Select {config.parent?.label.toLowerCase()} above, or create one in the first section.</p> : <ResourcePanel key={`${endpoint}:${tab}`} resource={{ ...resource, endpoint }} parentId={parentId} onChange={() => void loadParents()} />}
  </main></div></div>;
}

function ResourcePanel({ resource, parentId, onChange }: { resource: WorkspaceResource; parentId: string; onChange: () => void }) {
  const relationEndpoints = { ...references, ...resource.references };
  const [rows, setRows] = useState<RecordData[]>([]);
  const [schema, setSchema] = useState<Schema>({});
  const [next, setNext] = useState<string | null>(null);
  const [previous, setPrevious] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [form, setForm] = useState<RecordData | null>(null);
  const [formSchema, setFormSchema] = useState<Schema>({});
  const [editingId, setEditingId] = useState<string | number | null>(null);
  const [lookups, setLookups] = useState<Record<string, RecordData[]>>({});
  const [report, setReport] = useState<unknown>(null);
  const [clientInvitation, setClientInvitation] = useState<{ url: string; expiresAt?: string } | null>(null);
  const load = useCallback(async (page?: string) => {
    setError(''); setLoading(true);
    try {
      const [response, metadata] = await Promise.all([api.get(page ? relativePage(page) : resource.endpoint), api.options(resource.endpoint).catch(() => null)]);
      setRows(listData(response.data)); setNext(response.data?.next ?? null); setPrevious(response.data?.previous ?? null);
      setSchema(metadata?.data?.actions?.POST ?? {});
    } catch (failure) { setError(message(failure)); } finally { setLoading(false); }
  }, [resource.endpoint]);
  useEffect(() => { void load(); }, [load]);
  const visibleFields = (fields: Schema) => Object.entries(fields).filter(([key, field]) => !field.read_only && !hidden.test(key) && (!resource.fields || resource.fields.includes(key) || field.required));
  const openForm = async (record?: RecordData) => {
    setBusy(true); setError(''); setNotice(''); setReport(null);
    try {
      let fields = schema;
      let values: RecordData = {};
      if (record) {
        const endpoint = `${resource.endpoint}${record.id}/`;
        const [detail, metadata] = await Promise.all([api.get(endpoint), api.options(endpoint)]);
        values = detail.data; fields = metadata.data?.actions?.PATCH ?? metadata.data?.actions?.PUT ?? schema;
      }
      const entries = visibleFields(fields);
      const related = await Promise.all(entries.filter(([key]) => relationEndpoints[key]).map(async ([key]) => [key, await choicesFor(relationEndpoints[key])] as const));
      setLookups(Object.fromEntries(related)); setFormSchema(fields); setEditingId(record?.id ?? null);
      setForm(Object.fromEntries(entries.map(([key, field]) => [key, /file|image upload/.test(field.type) ? '' : values[key] ?? (field.type === 'boolean' ? false : '')])));
    } catch (failure) { setError(message(failure)); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!form) return;
    setBusy(true); setError('');
    try {
      const payload: RecordData = {};
      for (const [key, field] of visibleFields(formSchema)) {
        const value = form[key];
        if (value === '' || value === undefined || value === null) { if (field.required) throw new Error(`${field.label ?? key} is required.`); continue; }
        if (value instanceof File) payload[key] = value;
        else if (field.type === 'boolean') payload[key] = value;
        else if (relationEndpoints[key]) payload[key] = value;
        else if (field.type === 'datetime') { const date = new Date(String(value)); if (!Number.isFinite(date.getTime())) throw new Error(`${field.label ?? key} must be a valid date and time.`); payload[key] = date.toISOString(); }
        else if ((jsonField.test(key) || (field.type === 'field' && typeof value === 'string' && /^[\[{]/.test(value.trim()))) && !field.choices && field.type !== 'string' && field.type !== 'integer' && field.type !== 'float' && field.type !== 'decimal') {
          try { payload[key] = typeof value === 'string' ? JSON.parse(value) : value; } catch { throw new Error(`${field.label ?? key}: enter a valid structured value.`); }
        } else if (['integer', 'float', 'decimal'].includes(field.type)) { const number = Number(value); if (!Number.isFinite(number)) throw new Error(`${field.label ?? key} must be a number.`); payload[key] = number; }
        else payload[key] = value;
      }
      let body: RecordData | FormData = payload;
      if (Object.values(payload).some(value => value instanceof File)) {
        body = new FormData();
        for (const [key, value] of Object.entries(payload)) body.append(key, value instanceof File ? value : typeof value === 'object' ? JSON.stringify(value) : String(value));
      }
      const options = body instanceof FormData ? { headers: { 'Content-Type': 'multipart/form-data' } } : undefined;
      if (editingId !== null) await api.patch(`${resource.endpoint}${editingId}/`, body, options);
      else await api.post(resource.endpoint, body, options);
      setForm(null); setNotice('Saved successfully.'); await load(); onChange();
    } catch (failure) { setError(message(failure)); } finally { setBusy(false); }
  };
  const remove = async (record: RecordData) => {
    if (!window.confirm(`Delete “${title(record)}”?`)) return;
    setBusy(true); setError('');
    try { await api.delete(`${resource.endpoint}${record.id}/`); await load(); setNotice('Deleted successfully.'); onChange(); }
    catch (failure) { setError(message(failure)); } finally { setBusy(false); }
  };
  const run = async (action: WorkspaceAction, record?: RecordData) => {
    setBusy(true); setError(''); setNotice(''); setReport(null);
    try {
      if (action.path.includes('revoke_portal_link') && !window.confirm('Revoke this client review invitation? Anyone using the link will lose access.')) return;
      const url = action.endpoint ?? `${resource.endpoint}${record ? `${record.id}/` : ''}${action.path}`;
      const body = Object.fromEntries(Object.entries(action.body ?? {}).map(([key, value]) => [key, value === ':parent' ? parentId : value === ':id' ? record?.id : value]));
      if (Object.values(action.body ?? {}).includes(':parent') && !parentId) throw new Error('Choose a project before running this action.');
      const response = action.method === 'get' ? await api.get(url) : await api.post(url, body);
      if (typeof response.data?.authorization_url === 'string' && new URL(response.data.authorization_url).protocol === 'https:') { window.location.assign(response.data.authorization_url); return; }
      if (typeof response.data?.portal_url === 'string' && response.data.portal_url.startsWith('/client-portal/')) {
        setClientInvitation({ url: response.data.portal_url, expiresAt: response.data.expires_at });
        setReport(Object.fromEntries(Object.entries(response.data).filter(([key]) => !sensitive.test(key))));
      } else if (action.path.includes('revoke_portal_link')) {
        setClientInvitation(null); setReport(response.data);
      } else {
        setReport(response.data);
      }
      setNotice(`${action.label} completed.`); await load();
    } catch (failure) { setError(message(failure)); } finally { setBusy(false); }
  };
  return <section className="space-y-4" aria-label={resource.label}>
    <div className="flex flex-wrap items-center gap-3"><h2 className="mr-auto text-xl font-semibold">{resource.label}</h2><Button variant="outline" disabled={busy || loading} onClick={() => void load()}>Refresh</Button>{!resource.readOnly && (!resource.singleton || rows.length === 0) && Object.keys(schema).length > 0 && <Button disabled={busy || loading} onClick={() => void openForm()}>Create</Button>}{resource.actions?.filter(action => !action.detail).map(action => <Button key={action.label} disabled={busy} onClick={() => void run(action)}>{action.label}</Button>)}</div>
    {error && <p role="alert" className="rounded-md border border-destructive p-3 text-destructive">{error}</p>}{notice && <p role="status">{notice}</p>}
    {form && <form className="space-y-4 rounded-xl border bg-card p-5" onSubmit={event => { event.preventDefault(); void save(); }}><h3 className="text-lg font-semibold">{editingId === null ? 'Create' : 'Edit'} {resource.label.toLowerCase()}</h3><div className="grid gap-4 md:grid-cols-2">{visibleFields(formSchema).map(([key, field]) => {
      const label = field.label ?? key.replace(/_/g, ' '); const value = form[key]; const update = (value: unknown) => setForm(previous => ({ ...previous, [key]: value }));
      return <div key={key} className="space-y-2"><Label htmlFor={`field-${key}`}>{label}{field.required ? ' *' : ''}</Label>
        {field.type === 'boolean' ? <input id={`field-${key}`} type="checkbox" checked={Boolean(value)} onChange={event => update(event.target.checked)} /> : field.type === 'file upload' || field.type === 'file' || field.type === 'image upload' ? <Input id={`field-${key}`} type="file" required={field.required && editingId === null} onChange={event => update(event.target.files?.[0])} /> : key === 'visible_projects' ? <select id={`field-${key}`} aria-label={label} multiple className="block min-h-32 w-full rounded-md border bg-background p-2" value={Array.isArray(value) ? value.map(String) : []} onChange={event => update(Array.from(event.target.selectedOptions, option => option.value))}>{(lookups[key] ?? []).map(row => <option key={String(row.id)} value={String(row.id)}>{title(row)}</option>)}</select> : field.choices || relationEndpoints[key] ? <select id={`field-${key}`} className="block w-full rounded-md border bg-background p-2" value={typeof value === 'object' && value !== null && 'id' in value ? String(value.id) : String(value ?? '')} required={field.required} onChange={event => update(event.target.value)}><option value="">Choose {label.toLowerCase()}</option>{field.choices ? field.choices.map(choice => <option key={String(choice.value)} value={String(choice.value)}>{choice.display_name}</option>) : (lookups[key] ?? []).map(row => <option key={String(row.id)} value={String(row.id)}>{title(row)}</option>)}</select> : <Input id={`field-${key}`} type={sensitive.test(key) ? 'password' : ['integer', 'float', 'decimal'].includes(field.type) ? 'number' : /email/.test(key) ? 'email' : field.type === 'datetime' ? 'datetime-local' : field.type === 'date' ? 'date' : 'text'} step="any" maxLength={field.max_length} value={inputValue(value, field.type)} required={field.required} onChange={event => update(event.target.value)} />}
        {field.help_text && <p className="text-xs text-muted-foreground">{field.help_text}</p>}</div>;
    })}</div><div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button><Button type="button" variant="outline" disabled={busy} onClick={() => setForm(null)}>Cancel</Button></div></form>}
    <Input aria-label={`Search ${resource.label}`} placeholder={`Search ${resource.label.toLowerCase()} on this page`} value={query} onChange={event => setQuery(event.target.value)} />
    {loading ? <p role="status">Loading…</p> : rows.length === 0 ? <p className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">No {resource.label.toLowerCase()} yet.</p> : <div className="grid gap-4 md:grid-cols-2">{rows.filter(row => title(row).toLowerCase().includes(query.toLowerCase())).map(row => <article key={String(row.id)} className="space-y-3 rounded-xl border bg-card p-5"><h3 className="font-semibold">{title(row)}</h3><dl className="grid grid-cols-2 gap-2 text-sm">{Object.entries(row).filter(([key, value]) => !hidden.test(key) && !sensitive.test(key) && typeof value !== 'object' && ['status', 'description', 'source', 'category', 'duration', 'duration_seconds', 'is_active', 'is_public', 'priority', 'total_issues', 'overall_score', 'target_level', 'project_name', 'type', 'component_type', 'frame_rate'].includes(key)).slice(0, 8).map(([key, value]) => <div key={key}><dt className="capitalize text-muted-foreground">{key.replace(/_/g, ' ')}</dt><dd>{String(value ?? '—')}</dd></div>)}</dl><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={async () => { try { setReport((await api.get(`${resource.endpoint}${row.id}/`)).data); } catch (failure) { setError(message(failure)); } }}>Details</Button>{!resource.readOnly && Object.keys(schema).length > 0 && <><Button variant="outline" disabled={busy} onClick={() => void openForm(row)}>Edit</Button><Button variant="outline" disabled={busy} onClick={() => void remove(row)}>Delete</Button></>}{resource.actions?.filter(action => action.detail).map(action => <Button key={action.label} variant="outline" disabled={busy} onClick={() => void run(action, row)}>{action.label}</Button>)}</div></article>)}</div>}
    {(previous || next) && <div className="flex gap-2"><Button disabled={!previous || loading} variant="outline" onClick={() => previous && void load(previous)}>Previous</Button><Button disabled={!next || loading} variant="outline" onClick={() => next && void load(next)}>Next</Button></div>}
    {clientInvitation && <section aria-label="Client invitation" className="space-y-2 rounded-xl border border-primary/30 bg-muted/30 p-4"><h3 className="font-semibold">Client review invitation</h3><p className="break-all text-sm">{clientInvitation.url}</p>{clientInvitation.expiresAt && <p className="text-xs text-muted-foreground">Expires {new Date(clientInvitation.expiresAt).toLocaleString()}.</p>}<div className="flex gap-2"><Button variant="outline" onClick={() => { if (!navigator.clipboard?.writeText) { setError('Clipboard access is unavailable. Open the portal link and copy it from the address bar.'); return; } void navigator.clipboard.writeText(new URL(clientInvitation.url, window.location.origin).toString()).then(() => setNotice('Invitation link copied.')).catch(() => setError('Clipboard access failed. Open the portal link and copy it from the address bar.')); }}>Copy review link</Button><a className="inline-flex h-10 items-center rounded-md border px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={clientInvitation.url}>Open client portal</a></div><p className="text-xs text-muted-foreground">This link grants read-only access to the projects selected for this client until it expires or is revoked.</p></section>}
    {report !== null && <aside className="space-y-3 rounded-xl border p-5"><Button variant="outline" onClick={() => setReport(null)}>Close details</Button><AIResultReport value={safeReport(report)} /></aside>}
  </section>;
}
