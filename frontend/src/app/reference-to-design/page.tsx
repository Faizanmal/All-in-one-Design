'use client';

import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { useRouter } from 'next/navigation';
import { projectsAPI } from '@/lib/design-api';
import { buildReconstructedDocument, detectReferenceRegions, validateReferenceDimensions, type ReferenceRegion, type ReferenceRegionKind } from '@/lib/reference-reconstruction';

interface DragStart { x: number; y: number; }

export default function ReferenceToDesignPage() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const activeUrl = useRef<string | null>(null);
  const creationInFlight = useRef(false);
  const [source, setSource] = useState<{ url: string; name: string; width: number; height: number } | null>(null);
  const [regions, setRegions] = useState<ReferenceRegion[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [kind, setKind] = useState<ReferenceRegionKind>('text');
  const [dragStart, setDragStart] = useState<DragStart | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Choose a reference image to start.');

  useEffect(() => () => { if (activeUrl.current) URL.revokeObjectURL(activeUrl.current); }, []);

  const loadReference = (file?: File) => {
    if (!file) return;
    setError('');
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 20 * 1024 * 1024) {
      setError('Choose a PNG, JPEG, WebP, or GIF smaller than 20 MB. Your file stays in this browser.');
      return;
    }
    const url = URL.createObjectURL(file);
    if (activeUrl.current) URL.revokeObjectURL(activeUrl.current);
    activeUrl.current = url;
    const image = new Image();
    image.onload = () => {
      if (activeUrl.current !== url) return;
      try {
        const dimensions = validateReferenceDimensions({ width: image.naturalWidth, height: image.naturalHeight });
        setSource({ url, name: file.name, ...dimensions });
        let suggestions: ReferenceRegion[] = [];
        try {
          const sampleScale = Math.min(1, 160 / Math.max(dimensions.width, dimensions.height));
          const sampleWidth = Math.max(1, Math.round(dimensions.width * sampleScale));
          const sampleHeight = Math.max(1, Math.round(dimensions.height * sampleScale));
          const sampleCanvas = document.createElement('canvas');
          sampleCanvas.width = sampleWidth;
          sampleCanvas.height = sampleHeight;
          const context = sampleCanvas.getContext('2d', { willReadFrequently: true });
          if (context) {
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, sampleWidth, sampleHeight);
            context.drawImage(image, 0, 0, sampleWidth, sampleHeight);
            const pixels = context.getImageData(0, 0, sampleWidth, sampleHeight);
            suggestions = detectReferenceRegions({ width: sampleWidth, height: sampleHeight, data: pixels.data }, 'reference');
            suggestions = suggestions.map(region => ({ ...region, x: region.x * dimensions.width / sampleWidth, y: region.y * dimensions.height / sampleHeight, width: region.width * dimensions.width / sampleWidth, height: region.height * dimensions.height / sampleHeight }));
          }
        } catch (samplingError) {
          setError(`Local contrast suggestions are unavailable; manual correction remains available. ${samplingError instanceof Error ? samplingError.message : ''}`.trim());
        }
        setRegions(suggestions);
        setSelectedId(suggestions[0]?.id ?? null);
        setStatus(suggestions.length
          ? `Loaded ${suggestions.length} low-confidence contrast region suggestion${suggestions.length === 1 ? '' : 's'}. Review, edit, or delete each suggestion.`
          : 'No reliable regions found. Draw regions manually or add a centered region.');
      } catch (cause) {
        URL.revokeObjectURL(url);
        setError(cause instanceof Error ? cause.message : 'Could not read this image.');
      }
    };
    image.onerror = () => { URL.revokeObjectURL(url); if (activeUrl.current === url) { activeUrl.current = null; setError('The image could not be decoded. Try another file.'); } };
    image.src = url;
  };

  const pointFor = (event: PointerEvent<HTMLDivElement>) => {
    if (!source || !stageRef.current) return null;
    const bounds = stageRef.current.getBoundingClientRect();
    const scaleX = source.width / bounds.width;
    const scaleY = source.height / bounds.height;
    return {
      x: Math.max(0, Math.min(source.width, (event.clientX - bounds.left) * scaleX)),
      y: Math.max(0, Math.min(source.height, (event.clientY - bounds.top) * scaleY)),
    };
  };

  const beginDraw = (event: PointerEvent<HTMLDivElement>) => {
    if (!source || (event.target as HTMLElement).closest('[data-region]')) return;
    const point = pointFor(event);
    if (point) { setDragStart(point); stageRef.current?.setPointerCapture(event.pointerId); }
  };

  const finishDraw = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragStart || !source) return;
    const end = pointFor(event);
    if (!end) return;
    const region: ReferenceRegion = {
      id: `region-${Date.now()}-${regions.length}`,
      kind,
      x: Math.min(end.x, dragStart.x),
      y: Math.min(end.y, dragStart.y),
      width: Math.max(1, Math.abs(end.x - dragStart.x)),
      height: Math.max(1, Math.abs(end.y - dragStart.y)),
      text: kind === 'text' ? 'Replace with your text' : undefined,
      origin: 'manual',
    };
    setRegions(items => [...items, region]);
    setSelectedId(region.id);
    setDragStart(null);
    setStatus(`${regions.length + 1} editable region${regions.length ? 's' : ''} marked.`);
  };

  const selected = regions.find(region => region.id === selectedId);
  const addCenteredRegion = () => {
    if (!source) return;
    const region: ReferenceRegion = {
      id: `region-${Date.now()}-${regions.length}`, kind,
      x: source.width * 0.2, y: source.height * 0.4,
      width: source.width * 0.6, height: source.height * 0.2,
      text: kind === 'text' ? 'Replace with your text' : undefined,
      origin: 'manual',
    };
    setRegions(items => [...items, region]);
    setSelectedId(region.id);
    setStatus('Centered region added. Correct its position and content in the editor.');
  };
  const openEditor = async () => {
    if (!source || regions.length === 0 || creationInFlight.current) return;
    creationInFlight.current = true;
    setBusy(true); setError(''); setStatus('Creating editable reconstruction…');
    try {
      const designData = buildReconstructedDocument(regions, { width: source.width, height: source.height }, source.name);
      const project = await projectsAPI.create({
        name: `Reconstruction — ${source.name.slice(0, 100)}`,
        description: 'Editable, manually corrected reconstruction from a local visual reference.',
        project_type: 'graphic', canvas_width: source.width, canvas_height: source.height,
        canvas_background: '#ffffff', design_data: designData,
      });
      setStatus('Project created. Opening editor.');
      router.push(`/editor?project=${project.id}`);
    } catch (cause: unknown) {
      const axiosError = cause as { response?: { status?: number; data?: { trace_id?: string; detail?: string } } };
      const trace = axiosError.response?.data?.trace_id;
      const message = axiosError.response?.status === 403
        ? 'You do not have permission or quota to create this project.'
        : axiosError.response?.data?.detail || (cause instanceof Error ? cause.message : 'Could not create the project.');
      setError(`${message}${trace ? ` Reference: ${trace}` : ''}`);
      setStatus('Project creation failed. Your marked regions are still available; retry when ready.');
    } finally { creationInFlight.current = false; setBusy(false); }
  };

  return <main className="mx-auto max-w-6xl space-y-5 p-6" aria-labelledby="reference-heading">
    <header><h1 id="reference-heading" className="text-2xl font-semibold">Reference to editable design</h1><p className="mt-1 text-sm text-muted-foreground">Use a local image as a guide, then draw and correct native text and shape regions. The image is not sent to the server or embedded in the project.</p></header>
    <div className="flex flex-wrap items-center gap-3">
      <input ref={fileRef} className="sr-only" type="file" accept="image/*" aria-label="Choose reference image" onChange={event => loadReference(event.target.files?.[0])} />
      <button className="rounded border px-4 py-2 focus-visible:outline focus-visible:outline-2" onClick={() => fileRef.current?.click()}>Choose reference</button>
      <label className="flex items-center gap-2 text-sm">Region type<select className="rounded border bg-background p-2" value={kind} onChange={event => setKind(event.target.value as ReferenceRegionKind)}><option value="text">Text</option><option value="shape">Shape</option></select></label>
      {source && <button className="rounded border px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2" onClick={addCenteredRegion}>Add centered region</button>}
      <span className="text-xs text-muted-foreground">Drag over the reference to mark a region, or use Add centered region from the keyboard. Select a marked region to edit it.</span>
    </div>
    <p role="status" aria-live="polite" className="text-sm">{status}</p>
    {error && <div role="alert" className="rounded border border-red-500/50 bg-red-50 p-3 text-sm text-red-900">{error}</div>}
    {!source ? <div className="rounded border border-dashed p-12 text-center text-sm text-muted-foreground">No reference loaded. Choose a PNG, JPEG, GIF, or WebP image (up to 20 MB).</div> : <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)]">
      <div className="overflow-auto rounded border bg-slate-100 p-3">
        <div ref={stageRef} className="relative mx-auto touch-none select-none" style={{ aspectRatio: `${source.width}/${source.height}`, maxWidth: '100%', width: `min(100%, ${source.width}px)` }} onPointerDown={beginDraw} onPointerUp={finishDraw}>
          <img src={source.url} alt={`Local reference: ${source.name}`} className="pointer-events-none absolute inset-0 h-full w-full object-fill" />
          {regions.map(region => <button type="button" data-region="true" key={region.id} aria-label={`${region.kind} region ${region.text || ''}`} aria-pressed={selectedId === region.id} className={`absolute border-2 ${selectedId === region.id ? 'border-blue-700 bg-blue-400/25' : 'border-blue-500 bg-blue-400/15'}`} style={{ left: `${region.x / source.width * 100}%`, top: `${region.y / source.height * 100}%`, width: `${region.width / source.width * 100}%`, height: `${region.height / source.height * 100}%` }} onClick={() => setSelectedId(region.id)} />)}
        </div>
      </div>
      <aside className="space-y-3 rounded border p-4" aria-label="Region correction panel">
        <h2 className="font-medium">Manual corrections</h2>
        <p className="text-sm text-muted-foreground">Suggestions use local contrast only and have low confidence. They do not recognize text or semantic objects. Review, edit, or delete every suggestion; manual drawing remains available.</p>
        {regions.length === 0 && <p className="text-sm">No regions yet. Drag on the reference to add one.</p>}
        {selected && <div className="space-y-2">
          <label className="block text-sm">Type<select className="mt-1 w-full rounded border bg-background p-2" value={selected.kind} onChange={event => setRegions(items => items.map(item => item.id === selected.id ? { ...item, kind: event.target.value as ReferenceRegionKind } : item))}><option value="text">Editable text</option><option value="shape">Editable shape</option></select></label>
          {source && <fieldset className="grid grid-cols-2 gap-2"><legend className="text-sm">Region bounds (pixels)</legend>{(['x', 'y', 'width', 'height'] as const).map(field => <label className="text-xs" key={field}>{field}<input className="mt-1 w-full rounded border bg-background p-2" type="number" min={field === 'x' || field === 'y' ? 0 : 1} max={field === 'x' || field === 'width' ? source.width : source.height} value={Math.round(selected[field])} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value)) setRegions(items => items.map(item => item.id === selected.id ? { ...item, [field]: value } : item)); }} /></label>)}</fieldset>}
          {selected.kind === 'text' && <label className="block text-sm">Text content<textarea className="mt-1 w-full rounded border bg-background p-2" value={selected.text || ''} onChange={event => setRegions(items => items.map(item => item.id === selected.id ? { ...item, text: event.target.value } : item))} /></label>}
          <button className="rounded border px-3 py-2 text-sm" onClick={() => { setRegions(items => items.filter(item => item.id !== selected.id)); setSelectedId(null); }}>Delete selected region</button>
        </div>}
        <ol className="max-h-48 space-y-1 overflow-auto text-sm">{regions.map((region, index) => <li key={region.id}><button className="underline" onClick={() => setSelectedId(region.id)}>{index + 1}. {region.kind === 'text' ? region.text || 'Text region' : 'Shape region'}</button></li>)}</ol>
        <button className="w-full rounded bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50" disabled={!regions.length || busy} onClick={openEditor}>{busy ? 'Creating project…' : error && regions.length ? 'Retry project creation' : 'Open editable reconstruction'}</button>
      </aside>
    </div>}
  </main>;
}
