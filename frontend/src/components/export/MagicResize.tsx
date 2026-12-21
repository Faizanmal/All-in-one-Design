"use client";

import React, { useState, useMemo, useRef, useEffect } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Share2, Megaphone, Printer, Presentation, Globe,
  Wand2, Loader2, Check, Copy, ArrowRight,
} from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient from '@/lib/api';
import { toast } from 'sonner';
import { ResponsiveVariantPreview, type VariantPreviewData } from '@/components/templates/ResponsiveVariantPreview';
import { scoreCampaignVariant, type CampaignVariantScorecard } from '@/lib/campaign-variants';
import { getErrorTraceId } from '@/lib/api-error';

interface MagicResizeProps {
  projectId: number;
  projectName: string;
  sourceWidth: number;
  sourceHeight: number;
  sourceDesignData?: Record<string, unknown>;
  onBeforeSharedCopyUpdate?: () => Promise<void>;
  onSharedCopyUpdated?: (updates: Array<{ id: number; content_revision: number; design_data: Record<string, unknown> }>) => Promise<void>;
  onResizeComplete?: (projects: CreatedProject[]) => void;
}

interface CreatedProject {
  id: number;
  name: string;
  format: string;
  width: number;
  height: number;
}

interface FormatPreset {
  name: string;
  width: number;
  height: number;
  category: string;
}

interface ResizePreviewResult {
  design_data: VariantPreviewData;
  target_width: number;
  target_height: number;
  format: string;
  warnings: { kind: string; elements: string[]; message: string }[];
}

interface CampaignGroup {
  id: string;
  editable: boolean;
  shared_copies: Array<{ id: string; label: string; text: string; stale?: boolean }>;
  variants: Array<{ project_id: number; name: string; format: string; is_source: boolean; width: number; height: number; content_revision: number }>;
}

const categoryIcons: Record<string, React.ReactNode> = {
  social: <Share2 className="w-4 h-4" />,
  ads: <Megaphone className="w-4 h-4" />,
  print: <Printer className="w-4 h-4" />,
  presentation: <Presentation className="w-4 h-4" />,
  web: <Globe className="w-4 h-4" />,
};

const categoryNames: Record<string, string> = {
  social: 'Social Media',
  ads: 'Display Ads',
  print: 'Print',
  presentation: 'Presentations',
  web: 'Web',
};

export function MagicResize({ projectId, projectName, sourceWidth, sourceHeight, sourceDesignData, onBeforeSharedCopyUpdate, onSharedCopyUpdated, onResizeComplete }: MagicResizeProps) {
  const [selectedFormats, setSelectedFormats] = useState<string[]>([]);
  const [strategy, setStrategy] = useState('smart');
  const [activeCategory, setActiveCategory] = useState('social');
  const [previewResults, setPreviewResults] = useState<ResizePreviewResult[]>([]);
  const [previewError, setPreviewError] = useState('');
  const [previewPending, setPreviewPending] = useState(false);
  const [previewStatus, setPreviewStatus] = useState('Select formats to compare their editable scorecards.');
  const [copyDrafts, setCopyDrafts] = useState<Record<string, string>>({});
  const [copyStatus, setCopyStatus] = useState('');
  const [copyError, setCopyError] = useState('');
  const [savingCopy, setSavingCopy] = useState(false);
  const previewRequest = useRef<AbortController | null>(null);
  const resizeIdempotencyKey = useRef<string | null>(null);
  const queryClient = useQueryClient();

  // Fetch presets
  const { data: presetsData, isLoading: presetsLoading, isError: presetsError, refetch: retryPresets } = useQuery({
    queryKey: ['resize-presets'],
    queryFn: async () => {
      const response = await apiClient.get('/v1/projects/resize/presets/');
      return response.data;
    },
  });

  const { data: campaignData, isLoading: campaignsLoading, isError: campaignsError, refetch: refetchCampaigns } = useQuery({
    queryKey: ['campaign-variants', projectId],
    queryFn: async () => (await apiClient.get(`/v1/projects/${projectId}/campaign-variants/`)).data as { campaigns: CampaignGroup[] },
    retry: false,
  });

  useEffect(() => () => {
    previewRequest.current?.abort();
  }, []);

  const presets: Record<string, FormatPreset> = useMemo(
    () => presetsData?.presets || {},
    [presetsData]
  );
  const campaignVariantsEnabled = Boolean(presetsData) && presetsData?.campaign_variants_enabled !== false;
  const categories: { id: string; name: string }[] = useMemo(
    () => presetsData?.categories || [],
    [presetsData]
  );

  const filteredPresets = useMemo(() => {
    return Object.entries(presets).filter(([, preset]) => preset.category === activeCategory);
  }, [presets, activeCategory]);

  const createPreview = async () => {
    const formats = [...selectedFormats];
    if (!formats.length) return;
    previewRequest.current?.abort();
    const controller = new AbortController();
    previewRequest.current = controller;
    setPreviewPending(true);
    setPreviewError('');
    setPreviewResults([]);
    setPreviewStatus(`Comparing ${formats.length} format${formats.length === 1 ? '' : 's'}…`);
    try {
      const results = await Promise.allSettled(formats.map(async format => {
        const response = await apiClient.post('/v1/projects/resize/preview/', {
          project_id: projectId,
          target_format: format,
          strategy,
        }, { signal: controller.signal });
        if (!response.data?.design_data || !response.data?.format) throw new Error(`Preview response for ${format} is incomplete.`);
        return response.data as ResizePreviewResult;
      }));
      if (!controller.signal.aborted) {
        const fulfilled = results.filter((result): result is PromiseFulfilledResult<ResizePreviewResult> => result.status === 'fulfilled').map(result => result.value);
        setPreviewResults(fulfilled);
        const failures = results.filter(result => result.status === 'rejected');
        setPreviewError(failures.length ? `${failures.length} format preview(s) failed. Retry or remove those formats; successful previews remain available.` : '');
        setPreviewStatus(`${fulfilled.length} of ${formats.length} format previews ready.`);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const trace = (error as { response?: { data?: { trace_id?: string } } })?.response?.data?.trace_id;
        setPreviewError(`Could not generate the variation preview. Retry.${trace ? ` Trace ID: ${trace}` : ''}`);
        setPreviewStatus('Preview failed. Your source design is unchanged.');
      }
    } finally {
      if (previewRequest.current === controller) {
        previewRequest.current = null;
        setPreviewPending(false);
      }
    }
  };

  const toggleFormat = (formatKey: string) => {
    resizeIdempotencyKey.current = null;
    setPreviewResults([]);
    setSelectedFormats(prev =>
      prev.includes(formatKey)
        ? prev.filter(f => f !== formatKey)
        : [...prev, formatKey]
    );
  };

  const selectAll = () => {
    resizeIdempotencyKey.current = null;
    setPreviewResults([]);
    const categoryFormats = filteredPresets.map(([key]) => key);
    const allSelected = categoryFormats.every(f => selectedFormats.includes(f));
    if (allSelected) {
      setSelectedFormats(prev => prev.filter(f => !categoryFormats.includes(f)));
    } else {
      setSelectedFormats(prev => [...new Set([...prev, ...categoryFormats])]);
    }
  };

  // Resize mutation
  const resizeMutation = useMutation({
    mutationFn: async () => {
      const response = await apiClient.post(`/v1/projects/resize/${projectId}/`, {
        formats: selectedFormats,
        strategy,
        create_copies: true,
        create_campaign: campaignVariantsEnabled,
        ...(campaignVariantsEnabled ? { idempotency_key: resizeIdempotencyKey.current || (resizeIdempotencyKey.current = crypto.randomUUID()) } : {}),
      });
      return response.data;
    },
    onSuccess: (data) => {
      toast.success(
        `Created ${data.created_projects.length} resized designs!`
      );
      resizeIdempotencyKey.current = null;
      void queryClient.invalidateQueries({ queryKey: ['campaign-variants', projectId] });
      if (!data.campaign) onResizeComplete?.(data.created_projects);
      setSelectedFormats([]);
    },
    onError: (error) => {
      const traceId = getErrorTraceId(error);
      setPreviewError(`Campaign variant creation failed. No partial copies were saved. Retry.${traceId ? ` Trace ID: ${traceId}` : ''}`);
      toast.error('Failed to create campaign variants. Please retry.');
    },
  });

  const aspectRatio = (w: number, h: number) => {
    const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
    const d = gcd(w, h);
    return `${w / d}:${h / d}`;
  };

  const saveSharedCopy = async (campaign: CampaignGroup, copy: CampaignGroup['shared_copies'][number]) => {
    const text = copyDrafts[`${campaign.id}:${copy.id}`] ?? copy.text;
    if (text === copy.text) return;
    if (copy.stale) { setCopyError('This linked copy is stale because its source layer moved or changed. Refresh the campaign before editing it.'); return; }
    setSavingCopy(true); setCopyError(''); setCopyStatus('Synchronizing linked copy across variants…');
    try {
      await onBeforeSharedCopyUpdate?.();
      const refreshed = await refetchCampaigns();
      const latest = (refreshed.data as { campaigns?: CampaignGroup[] } | undefined)?.campaigns?.find(item => item.id === campaign.id);
      if (!latest) throw new Error('Campaign is no longer available to this account.');
      const expected_revisions = Object.fromEntries(latest.variants.map(variant => [String(variant.project_id), variant.content_revision]));
      const response = await apiClient.post(`/v1/projects/campaign-variants/${campaign.id}/shared-copy/`, { copy_id: copy.id, text, expected_revisions });
      await onSharedCopyUpdated?.(response.data.updated_projects || [response.data.source_project]);
      setCopyDrafts(previous => { const next = { ...previous }; delete next[`${campaign.id}:${copy.id}`]; return next; });
      await queryClient.invalidateQueries({ queryKey: ['campaign-variants'] });
      setCopyStatus('Shared copy updated. Format-specific layout edits were retained.');
    } catch (error) {
      const trace = getErrorTraceId(error);
      setCopyError(`Could not synchronize this copy. Your edits remain in the field; refresh and retry.${trace ? ` Trace ID: ${trace}` : ''}`);
      setCopyStatus('Copy synchronization failed.');
    } finally { setSavingCopy(false); }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="p-4 border-b">
        <div className="flex items-center gap-2 mb-2">
          <Wand2 className="w-5 h-5 text-primary" />
          <h2 className="text-lg font-semibold">Magic Resize</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          Resize &ldquo;{projectName}&rdquo; ({sourceWidth}×{sourceHeight}) to multiple formats
        </p>
      </div>

      {/* Strategy selector */}
      <div className="px-4 py-3 border-b">
        <label className="text-sm font-medium mb-1.5 block">Resize Strategy</label>
        <Select value={strategy} onValueChange={setStrategy}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="smart">Smart repositioning</SelectItem>
            <SelectItem value="scale">Scale (proportional)</SelectItem>
            <SelectItem value="center">Center (fit &amp; center)</SelectItem>
            <SelectItem value="fill">Fill (crop to fit)</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {presetsError && <div role="alert" className="mx-4 mt-3 rounded border border-destructive p-3 text-sm">Could not load format presets. <Button variant="outline" size="sm" onClick={() => void retryPresets()}>Retry</Button></div>}
      {presetsLoading && <p role="status" className="px-4 pt-3 text-sm">Loading resize formats…</p>}

      {/* Category tabs */}
      <Tabs value={activeCategory} onValueChange={setActiveCategory} className="flex-1 flex flex-col">
        <TabsList className="mx-4 mt-3 justify-start flex-wrap h-auto gap-1">
          {(categories.length > 0 ? categories : [
            { id: 'social', name: 'Social Media' },
            { id: 'ads', name: 'Ads' },
            { id: 'print', name: 'Print' },
            { id: 'presentation', name: 'Presentations' },
            { id: 'web', name: 'Web' },
          ]).map((cat) => (
            <TabsTrigger key={cat.id} value={cat.id} className="text-xs gap-1">
              {categoryIcons[cat.id]}
              {cat.name}
            </TabsTrigger>
          ))}
        </TabsList>

        <div className="px-4 py-2 flex justify-between items-center">
          <span className="text-xs text-muted-foreground">
            {selectedFormats.length} format{selectedFormats.length !== 1 ? 's' : ''} selected
          </span>
          <Button variant="ghost" size="sm" onClick={selectAll} className="text-xs h-7">
            Select all in {categoryNames[activeCategory] || activeCategory}
          </Button>
        </div>

        <ScrollArea className="flex-1 px-4">
          <div className="grid grid-cols-1 gap-2 pb-4">
            {filteredPresets.map(([key, preset]) => {
              const isSelected = selectedFormats.includes(key);
              return (
                <Card
                  key={key}
                  role="checkbox"
                  aria-checked={isSelected}
                  tabIndex={0}
                  onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleFormat(key); } }}
                  className={`cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isSelected ? 'border-primary bg-primary/5' : 'hover:border-muted-foreground/30'
                  }`}
                  onClick={() => toggleFormat(key)}
                >
                  <CardContent className="p-3 flex items-center gap-3">
                    <span aria-hidden="true" className="grid h-4 w-4 shrink-0 place-items-center rounded border">{isSelected && <Check className="h-3 w-3" />}</span>
                    {/* Mini preview */}
                    <div
                      className="border rounded bg-muted shrink-0"
                      style={{
                        width: Math.min(40, preset.width / Math.max(preset.width, preset.height) * 40),
                        height: Math.min(40, preset.height / Math.max(preset.width, preset.height) * 40),
                      }}
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{preset.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {preset.width}×{preset.height}px &middot; {aspectRatio(preset.width, preset.height)}
                      </p>
                    </div>
                    {isSelected && <Check className="w-4 h-4 text-primary shrink-0" />}
                  </CardContent>
                </Card>
              );
            })}
            {!presetsLoading && !presetsError && filteredPresets.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No formats in this category.</p>}
          </div>
        </ScrollArea>
      </Tabs>

      {/* Action bar */}
      <div className="p-4 border-t bg-background">
        <p className="mb-3 text-xs text-muted-foreground">Resizing creates editable project copies. Required content is retained; preview warnings identify possible clipping or overlap. Vector paths and nested groups are preserved but are not repositioned by this adapter.</p>
        {presetsData && !campaignVariantsEnabled && <p role="status" className="mb-3 rounded border p-2 text-sm">Campaign linking is turned off by configuration. Resize will create independent editable copies.</p>}
        {selectedFormats.length > 0 && (
          <div className="flex flex-wrap gap-1 mb-3">
            {selectedFormats.map(f => (
              <Badge key={f} variant="secondary" className="text-xs">
                {presets[f]?.name || f}
                <button
                  className="ml-1 hover:text-destructive focus-visible:outline-none focus-visible:ring-2"
                  aria-label={`Remove ${presets[f]?.name || f}`}
                  onClick={(e) => { e.stopPropagation(); toggleFormat(f); }}
                >
                  ×
                </button>
              </Badge>
            ))}
          </div>
        )}
        {previewError && <p role="alert" className="mb-2 text-sm text-destructive">{previewError}</p>}
        <div className="mb-3 flex gap-2">
          <Button variant="outline" className="flex-1" disabled={!selectedFormats.length || previewPending} onClick={() => void createPreview()}>
            {previewPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Previewing…</> : 'Compare selected formats'}
          </Button>
          {previewPending && <Button variant="outline" onClick={() => previewRequest.current?.abort()}>Cancel preview</Button>}
        </div>
        {previewResults.map(previewResult => {
          let score: CampaignVariantScorecard | null = null;
          let scoreError = '';
          try { if (sourceDesignData) score = scoreCampaignVariant(sourceDesignData, previewResult.design_data); }
          catch (error) { scoreError = error instanceof Error ? error.message : 'Scorecard could not inspect this document.'; }
          return <section key={previewResult.format} aria-label={`${presets[previewResult.format]?.name || previewResult.format} variant comparison`} className="mb-3 space-y-2 rounded border p-3">
            <p role="status" className="text-sm font-medium">{presets[previewResult.format]?.name || previewResult.format} · {previewResult.target_width} × {previewResult.target_height}px</p>
            <ResponsiveVariantPreview designData={previewResult.design_data} width={previewResult.target_width} height={previewResult.target_height} label={presets[previewResult.format]?.name || previewResult.format} />
            {score ? <dl className="grid grid-cols-2 gap-2 rounded bg-muted/40 p-2 text-xs" aria-label="Variant scorecard">
              <div><dt className="font-semibold">No-overlap</dt><dd>{score.noOverlap.overlaps.length ? `${score.noOverlap.overlaps.length} overlap(s): ${score.noOverlap.overlaps.map(pair => pair.join(' ↔ ')).join(', ')}` : 'No object overlaps detected'}{score.noOverlap.capped ? ' (analysis capped)' : ''}</dd></div>
              <div><dt className="font-semibold">Brand</dt><dd>{score.brand.message}{score.brand.violations.length > 0 && <ul className="list-disc pl-4">{score.brand.violations.slice(0, 10).map((violation, index) => <li key={`${violation.nodeId}-${violation.property}-${index}`}>{violation.nodeId}: {violation.property} — {violation.message}</li>)}</ul>}</dd></div>
              <div><dt className="font-semibold">Copy complete</dt><dd>{score.copy.complete}/{score.copy.total}{score.copy.missing.length ? ` · missing ${score.copy.missing.join(', ')}` : ''}</dd></div>
              <div><dt className="font-semibold">Editable layers</dt><dd>{score.editableLayers.variantCount}/{score.editableLayers.sourceCount} retained</dd></div>
            </dl> : <p className="text-xs text-amber-700">{scoreError || 'Source design unavailable; scorecard not calculated.'}</p>}
            {previewResult.warnings.length === 0 ? <p className="text-sm text-green-700">No clipping or overlap warnings from resize preflight.</p> : <ul className="list-disc pl-5 text-sm text-amber-700" aria-label="Layout warnings">{previewResult.warnings.map((warning, index) => <li key={`${warning.kind}-${index}`}>{warning.message} {warning.elements.length > 0 && `(${warning.elements.join(', ')})`}</li>)}</ul>}
          </section>;
        })}
        <p className="sr-only" role="status" aria-live="polite">{previewStatus}</p>
        {campaignsLoading && <p role="status" className="mb-3 text-sm">Loading campaign groups…</p>}
        {campaignsError && <div role="alert" className="mb-3 rounded border p-3 text-sm">Campaigns could not be loaded. <Button variant="outline" size="sm" onClick={() => void refetchCampaigns()}>Retry</Button></div>}
        {(campaignData?.campaigns || []).map(campaign => <section key={campaign.id} className="mb-3 space-y-3 rounded border p-3" aria-label="Campaign variants">
          <h3 className="font-semibold">Campaign variants</h3>
          <ul className="list-disc pl-5 text-sm">{campaign.variants.map(variant => <li key={variant.project_id}><Link className="underline focus-visible:outline-none focus-visible:ring-2" href={`/editor?project=${variant.project_id}`}>{variant.is_source ? 'Source' : variant.format}: {variant.name}</Link> · {variant.width} × {variant.height}</li>)}</ul>
          {campaign.shared_copies.length === 0 && <p className="text-sm text-muted-foreground">No text layers were linked. You can still edit each variant independently.</p>}
          {campaign.shared_copies.map(copy => <div key={copy.id} className="space-y-2">
            <label className="block text-sm font-medium" htmlFor={`copy-${campaign.id}-${copy.id}`}>{copy.label}{copy.stale ? ' (stale)' : ''}</label>
            <textarea id={`copy-${campaign.id}-${copy.id}`} className="min-h-16 w-full rounded border bg-background p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" maxLength={500} disabled={!campaignVariantsEnabled || !campaign.editable || copy.stale || savingCopy} value={copyDrafts[`${campaign.id}:${copy.id}`] ?? copy.text} onChange={event => setCopyDrafts(previous => ({ ...previous, [`${campaign.id}:${copy.id}`]: event.target.value }))} />
            <Button size="sm" disabled={!campaignVariantsEnabled || !campaign.editable || copy.stale || savingCopy || (copyDrafts[`${campaign.id}:${copy.id}`] ?? copy.text) === copy.text} onClick={() => void saveSharedCopy(campaign, copy)}>{savingCopy ? 'Synchronizing…' : 'Update linked copy'}</Button>
          </div>)}
          {!campaign.editable && <p className="text-xs text-muted-foreground">You can review these variants, but editing linked copy requires edit access to every project in this campaign.</p>}
        </section>)}
        {copyStatus && <p role="status" aria-live="polite" className="mb-2 text-sm">{copyStatus}</p>}
        {copyError && <p role="alert" className="mb-2 text-sm text-destructive">{copyError}</p>}
        {resizeMutation.isError && !resizeMutation.isPending && <p role="alert" className="mb-2 text-sm text-destructive">{previewError || 'Resize failed; no partial copies were saved. Try again.'}</p>}
        {resizeMutation.isPending && <progress aria-label="Creating responsive variants" className="mb-3 w-full" />}
        <Button
          className="w-full"
          size="lg"
          disabled={selectedFormats.length === 0 || resizeMutation.isPending}
          onClick={() => resizeMutation.mutate()}
        >
          {resizeMutation.isPending ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              Resizing {selectedFormats.length} format{selectedFormats.length > 1 ? 's' : ''}...
            </>
          ) : (
            <>
              <Copy className="w-4 h-4 mr-2" />
              {campaignVariantsEnabled ? 'Create campaign variants' : `Resize to ${selectedFormats.length} format${selectedFormats.length > 1 ? 's' : ''}`}
              <ArrowRight className="w-4 h-4 ml-2" />
            </>
          )}
        </Button>
        {resizeMutation.isError && <Button variant="outline" className="mt-2 w-full" onClick={() => resizeMutation.mutate()}>Retry resize</Button>}
      </div>
    </div>
  );
}
