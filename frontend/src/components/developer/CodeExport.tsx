'use client';

import React, { useState } from 'react';
import apiClient from '@/lib/api';
import { getErrorTraceId } from '@/lib/api-error';

type ExportResponse = {
  export_id: number;
  files: Record<string, string>;
  review_items: Array<{ code: string; layer: string; severity: string; message: string }>;
  supported_layers: number;
};

/** Export only the documented editable subset; unsupported layers stay in the source and are listed for review. */
export function CodeExport({ projectId, onExportComplete }: { projectId: string | number; onExportComplete?: (id: string) => void }) {
  const [format, setFormat] = useState<'react_typescript' | 'react' | 'html_css'>('react_typescript');
  const [componentName, setComponentName] = useState('Design');
  const [result, setResult] = useState<ExportResponse | null>(null);
  const [selectedFile, setSelectedFile] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; traceId?: string } | null>(null);
  const [downloadError, setDownloadError] = useState<{ message: string; traceId?: string } | null>(null);

  const generate = async () => {
    setBusy(true);
    setError(null);
    setDownloadError(null);
    try {
      const response = await apiClient.post<ExportResponse>(`/v1/projects/projects/${projectId}/export-code/`, {
        format,
        options: { component_name: componentName },
      });
      setResult(response.data);
      const firstFile = Object.keys(response.data.files)[0] || '';
      setSelectedFile(firstFile);
      onExportComplete?.(String(response.data.export_id));
    } catch (cause) {
      const apiError = cause as { response?: { data?: { detail?: string; trace_id?: string } }; message?: string };
      setError({
        message: apiError.response?.data?.detail || apiError.message || 'Code export failed. Your editable design is unchanged; retry or save the project.',
        traceId: getErrorTraceId(cause),
      });
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (!result) return;
    setDownloadError(null);
    try {
      const response = await apiClient.get(`/v1/projects/code-exports/${result.export_id}/download/`, { responseType: 'blob' });
      const url = URL.createObjectURL(response.data);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `design-export-${result.export_id}.zip`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setDownloadError({ message: 'Download failed. Retry the download; the generated files are still available here.', traceId: getErrorTraceId(cause) });
    }
  };

  return <section aria-labelledby="code-export-title" className="space-y-4">
    <div>
      <h2 id="code-export-title" className="text-lg font-semibold">Export editable code</h2>
      <p className="text-sm text-muted-foreground">Exports editable rectangles, ellipses, and text as HTML/CSS or React. Unsupported content is kept in your design and listed for review.</p>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-sm">Output format
        <select aria-label="Output format" value={format} onChange={event => setFormat(event.target.value as typeof format)} className="rounded border bg-background p-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
          <option value="react_typescript">React + TypeScript</option><option value="react">React + JavaScript</option><option value="html_css">HTML + CSS</option>
        </select>
      </label>
      {format !== 'html_css' && <label className="grid gap-1 text-sm">Component name
        <input aria-label="Component name" value={componentName} onChange={event => setComponentName(event.target.value)} className="rounded border bg-background p-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2" />
      </label>}
    </div>
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={() => void generate()} disabled={busy} className="rounded bg-primary px-4 py-2 text-primary-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60">{busy ? 'Generating…' : result ? 'Regenerate code' : 'Generate code'}</button>
      {result && <button type="button" onClick={() => void download()} className="rounded border px-4 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">Download ZIP</button>}
    </div>
    {busy && <p role="status" aria-live="polite">Generating a constrained editable project…</p>}
    {error && <div role="alert" className="rounded border border-destructive p-3 text-sm"><p>{error.message}</p>{error.traceId && <p className="mt-1">Trace ID: <code>{error.traceId}</code></p>}<button type="button" className="mt-2 underline focus-visible:outline focus-visible:outline-2" onClick={() => void generate()}>Retry</button></div>}
    {downloadError && <p role="alert">{downloadError.message}{downloadError.traceId && <> Trace ID: <code>{downloadError.traceId}</code></>}</p>}
    {result && <div className="space-y-3">
      <p role="status">Generated {result.supported_layers} editable layer(s); {result.review_items.length} review item(s).</p>
      {result.review_items.length > 0 && <section aria-labelledby="code-review-title" className="rounded border border-amber-500 p-3"><h3 id="code-review-title" className="font-semibold">Review before handoff</h3><ul className="mt-2 list-disc space-y-2 pl-5">{result.review_items.map((item, index) => <li key={`${item.code}-${index}`}><strong>{item.layer}</strong>: {item.message}</li>)}</ul><p className="mt-2 text-sm">Unsupported layers were not flattened or rasterized. Keep the source design as the editable authority.</p></section>}
      <label className="grid gap-1 text-sm">Generated file
        <select value={selectedFile} onChange={event => setSelectedFile(event.target.value)} className="rounded border bg-background p-2 focus-visible:outline focus-visible:outline-2">{Object.keys(result.files).map(name => <option key={name}>{name}</option>)}</select>
      </label>
      <pre aria-label={`Contents of ${selectedFile}`} tabIndex={0} className="max-h-96 overflow-auto rounded bg-muted p-4 text-xs focus-visible:outline focus-visible:outline-2"><code>{result.files[selectedFile] || 'No file selected.'}</code></pre>
    </div>}
  </section>;
}

export default CodeExport;
