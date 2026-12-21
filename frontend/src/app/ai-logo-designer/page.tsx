'use client';

import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { aiAPI, projectsAPI } from '@/lib/design-api';
import { useToast } from '@/hooks/use-toast';
import { Loader2 } from 'lucide-react';
import { buildLogoSvg, buildLogoSymbolSvg, type LogoBackground, type LogoConceptData } from '@/lib/logo-identity';

interface LogoConcept {
  id: string;
  label: string;
  style: string;
  components: Record<string, unknown>[];
  metadata?: Record<string, unknown>;
}

const BACKGROUND_OPTIONS: { value: LogoBackground; label: string }[] = [
  { value: 'transparent', label: 'Transparent' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const STYLE_GRADIENTS = [
  'from-blue-500 to-cyan-500',
  'from-purple-500 to-pink-500',
  'from-orange-500 to-red-500',
  'from-green-500 to-emerald-500',
  'from-indigo-500 to-purple-500',
  'from-pink-500 to-rose-500',
];

export default function AILogoDesignerPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [companyName, setCompanyName] = useState('');
  const [industry, setIndustry] = useState('');
  const [style, setStyle] = useState('modern');
  const [colors, setColors] = useState<string[]>([]);
  const [vision, setVision] = useState('');
  const [generatedLogos, setGeneratedLogos] = useState<LogoConcept[]>([]);
  const [loading, setLoading] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewBackground, setPreviewBackground] = useState<LogoBackground>('light');
  const [variantProgress, setVariantProgress] = useState({ complete: 0, total: 0 });
  const [generationMessage, setGenerationMessage] = useState('');
  const generationController = useRef<AbortController | null>(null);

  const selectedConcept = useMemo(
    () => generatedLogos.find((logo) => logo.id === selectedId) || null,
    [generatedLogos, selectedId]
  );

  const handleGenerate = async () => {
    if (!companyName.trim()) {
      toast({
        title: 'Company name required',
        description: 'Enter a company name to generate logo concepts.',
        variant: 'destructive',
      });
      return;
    }

    setLoading(true);
    setSelectedId(null);
    setGenerationMessage('Preparing logo variants…');
    const controller = new AbortController();
    generationController.current = controller;

    try {
      const baseParams = {
        company_name: companyName.trim(),
        industry: industry || undefined,
        colors: colors.length ? colors : undefined,
        vision: vision.trim() || undefined,
      };

      const stylesToTry = [style, 'minimalist', 'bold'].filter(
        (value, index, arr) => arr.indexOf(value) === index
      );

      setVariantProgress({ complete: 0, total: stylesToTry.length });
      let completed = 0;
      const results: PromiseSettledResult<unknown>[] = [];
      for (const variantStyle of stylesToTry) {
        if (controller.signal.aborted) break;
        try {
          const value = await aiAPI.generateLogo({
            ...baseParams,
            style: variantStyle,
            canvas_width: 1024,
            canvas_height: 1024,
          }, controller.signal);
          results.push({ status: 'fulfilled', value });
        } catch (reason) {
          results.push({ status: 'rejected', reason });
        } finally {
          completed += 1;
          setVariantProgress({ complete: completed, total: stylesToTry.length });
          setGenerationMessage(`Generated ${completed} of ${stylesToTry.length} logo variants`);
        }
      }
      if (controller.signal.aborted) {
        setGenerationMessage('Logo generation canceled. No concept was applied to your project.');
        return;
      }

      const concepts: LogoConcept[] = [];
      let fallbackMessage = '';
      let fallbackTraceId = '';
      results.forEach((result, index) => {
        if (result.status !== 'fulfilled') return;
        const payload = result.value as Record<string, unknown>;
        const nested = payload.result as Record<string, unknown> | undefined;
        const metadata =
          (payload.metadata as Record<string, unknown> | undefined) ||
          (nested?.metadata as Record<string, unknown> | undefined);
        if (metadata?.status === 'fallback') {
          fallbackMessage = String(metadata.message || 'Logo generation is unavailable.');
          fallbackTraceId = typeof payload.trace_id === 'string' ? payload.trace_id : '';
          setGenerationMessage(fallbackMessage);
          return;
        }

        const components =
          (payload.components as Record<string, unknown>[]) ||
          (nested?.components as Record<string, unknown>[]) ||
          [];
        if (!components.length) return;

        concepts.push({
          id: `logo-${Date.now()}-${index}`,
          label: `${stylesToTry[index]} concept`,
          style: stylesToTry[index],
          components,
          metadata,
        });
      });

      // If API returns a single rich result, still show it once
      if (!concepts.length && results[0]?.status === 'fulfilled') {
        const payload = results[0].value as Record<string, unknown>;
        const nested = payload.result as Record<string, unknown> | undefined;
        const metadata =
          (payload.metadata as Record<string, unknown> | undefined) ||
          (nested?.metadata as Record<string, unknown> | undefined);
        if (metadata?.status !== 'fallback') {
          const components =
            (payload.components as Record<string, unknown>[]) ||
            (nested?.components as Record<string, unknown>[]) ||
            [];
          if (components.length) {
            concepts.push({
              id: `logo-${Date.now()}`,
              label: `${style} concept`,
              style,
              components,
              metadata,
            });
          }
        }
      }

      if (!concepts.length) {
        const failed = results.find((item) => item.status === 'rejected') as PromiseRejectedResult | undefined;
        const failure = failed?.reason as { response?: { data?: { error?: string; trace_id?: string; message?: string } } } | undefined;
        const errorText = failure?.response?.data?.message || failure?.response?.data?.error;
        const traceText = failure?.response?.data?.trace_id
          ? ` Trace: ${failure.response.data.trace_id}`
          : fallbackTraceId ? ` Trace: ${fallbackTraceId}` : '';
        toast({
          title: 'Generation failed',
          description: `${errorText || fallbackMessage || 'No editable logo concepts were returned. Check provider availability and retry.'}${traceText}`,
          variant: 'destructive',
        });
        setGenerationMessage(fallbackMessage || 'No editable concepts returned. Your work was not changed; you can retry.');
        setGeneratedLogos([]);
        return;
      }

      setGeneratedLogos(concepts);
      setSelectedId(concepts[0].id);
      setGenerationMessage(`${concepts.length} editable logo variant${concepts.length === 1 ? '' : 's'} ready`);
      toast({
        title: 'Logos ready',
        description: `Generated ${concepts.length} concept${concepts.length === 1 ? '' : 's'}.`,
      });
    } catch (error: unknown) {
      console.error('Logo generation failed:', error);
      const axiosError = error as { response?: { data?: { error?: string } } };
      if (controller?.signal.aborted) {
        setGenerationMessage('Logo generation canceled. No concept was applied to your project.');
        return;
      }
      toast({
        title: 'Generation failed',
        description: axiosError.response?.data?.error || 'Could not reach the logo API.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
      generationController.current = null;
    }
  };

  const cancelGeneration = () => generationController.current?.abort();

  const openInEditor = async (concept: LogoConcept) => {
    setOpeningId(concept.id);
    try {
      const meta = concept.metadata || {};
      const canvasWidth =
        typeof meta.canvas_width === 'number' ? meta.canvas_width : 1024;
      const canvasHeight =
        typeof meta.canvas_height === 'number' ? meta.canvas_height : 1024;

      const project = await projectsAPI.create({
        name: `${companyName || 'Logo'} — ${concept.label}`,
        description: `AI logo concept (${concept.style})${vision ? `: ${vision}` : ''}`,
        canvas_width: canvasWidth,
        canvas_height: canvasHeight,
        canvas_background: '#FFFFFF',
        design_data: {
          components: concept.components,
          metadata: {
            source: 'ai-logo-designer',
            style: concept.style,
            company_name: companyName,
            industry,
            colors,
            canvas_width: canvasWidth,
            canvas_height: canvasHeight,
            ...concept.metadata,
            license_status: 'AI-generated vector composition; verify trademark rights and third-party font licensing before commercial use.',
          },
        },
      });

      toast({
        title: 'Opening editor',
        description: 'Your logo concept is ready to refine.',
      });
      router.push(`/editor?project=${project.id}`);
    } catch (error: unknown) {
      console.error('Failed to open logo in editor:', error);
      // Still allow editor navigation with components in session for local preview path
      try {
        sessionStorage.setItem(
          'pending-ai-design',
          JSON.stringify({ components: concept.components, companyName, style: concept.style })
        );
      } catch {
        // ignore storage errors
      }
      toast({
        title: 'Could not create project',
        description: 'Open the editor manually and use AI Generate with logo type.',
        variant: 'destructive',
      });
    } finally {
      setOpeningId(null);
    }
  };

  const download = (filename: string, content: string, type: string) => {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const exportSelected = () => {
    if (!selectedConcept) {
      toast({
        title: 'Select a concept',
        description: 'Choose a logo concept before exporting.',
        variant: 'destructive',
      });
      return;
    }
    try {
      const output = buildLogoSvg(selectedConcept as LogoConceptData, previewBackground);
      const filename = `${(companyName || 'logo').replace(/[^\w-]+/g, '-').toLowerCase()}-${previewBackground}.svg`;
      download(filename, output.svg, 'image/svg+xml;charset=utf-8');
      toast({
        title: output.unsupported ? 'Partial SVG exported' : 'Editable SVG exported',
        description: output.unsupported
          ? `${output.unsupported} unsupported element(s) were omitted. The JSON concept remains available.`
          : `SVG downloaded for ${previewBackground} context. Text remains live and editable; fonts are not embedded.`,
      });
    } catch (error) {
      toast({ title: 'SVG export failed', description: error instanceof Error ? error.message : 'Select a valid logo concept.', variant: 'destructive' });
    }
  };

  const exportConceptJson = () => {
    if (!selectedConcept) return;
    download(`${(companyName || 'logo').replace(/[^\w-]+/g, '-').toLowerCase()}-concept.json`, JSON.stringify(selectedConcept, null, 2), 'application/json');
  };

  return (
    <div className="h-screen flex flex-col bg-[#f6f6f8] dark:bg-[#101622]">
      <header className="flex items-center justify-between border-b border-[#232f48] bg-[#111722] px-6 py-3 shrink-0 z-20">
        <div className="flex items-center gap-4 text-white">
          <div className="size-8 flex items-center justify-center rounded-lg bg-[#2b6cee]/20 text-[#2b6cee]">
            <span className="material-symbols-outlined text-2xl">design_services</span>
          </div>
          <h2 className="text-white text-lg font-bold leading-tight tracking-[-0.015em]">LogoGen AI</h2>
        </div>

        <div className="flex flex-1 justify-end gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={exportSelected}
              disabled={!selectedConcept}
              aria-label={`Export selected logo as ${previewBackground} background SVG`}
              className="flex items-center justify-center rounded-lg h-10 px-4 bg-[#2b6cee] hover:bg-blue-600 disabled:opacity-50 text-white gap-2 text-sm font-bold transition-colors shadow-lg shadow-[#2b6cee]/20"
            >
              <span className="material-symbols-outlined text-lg">ios_share</span>
              <span className="truncate">Export SVG</span>
            </button>
            <button type="button" onClick={exportConceptJson} disabled={!selectedConcept} className="rounded-lg h-10 px-3 border border-[#324467] text-white text-sm disabled:opacity-50">Editable JSON</button>
          </div>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden relative">
        <aside className="w-full md:w-[400px] lg:w-[450px] flex flex-col border-r border-[#232f48] bg-[#111722] overflow-y-auto z-10 shadow-xl shrink-0">
          <div className="p-6 space-y-8">
            <div className="space-y-2">
              <h1 className="text-2xl font-bold text-white tracking-tight">Create New Logo</h1>
              <p className="text-[#92a4c9] text-sm">
                Define your brand identity and let AI generate unique concepts.
              </p>
            </div>

            <div className="space-y-6">
              <div className="space-y-2">
                <label htmlFor="logo-company-name" className="text-sm font-medium text-white">Company Name</label>
                <input
                  id="logo-company-name"
                  type="text"
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="Enter your company name"
                  className="w-full px-4 py-3 rounded-lg bg-[#192233] border border-[#324467] text-white placeholder-[#92a4c9] focus:border-[#2b6cee] focus:ring-2 focus:ring-[#2b6cee]/20 transition-all outline-none"
                />
              </div>

              <div className="space-y-2">
                <label htmlFor="logo-industry" className="text-sm font-medium text-white">Industry</label>
                <select
                  id="logo-industry"
                  value={industry}
                  onChange={(e) => setIndustry(e.target.value)}
                  className="w-full px-4 py-3 rounded-lg bg-[#192233] border border-[#324467] text-white focus:border-[#2b6cee] focus:ring-2 focus:ring-[#2b6cee]/20 transition-all outline-none"
                >
                  <option value="">Select industry</option>
                  <option value="technology">Technology</option>
                  <option value="finance">Finance</option>
                  <option value="healthcare">Healthcare</option>
                  <option value="education">Education</option>
                  <option value="retail">Retail</option>
                  <option value="food">Food & Beverage</option>
                </select>
              </div>

              <div className="space-y-3">
                <span className="text-sm font-medium text-white">Logo Style</span>
                <div className="grid grid-cols-2 gap-3">
                  {['modern', 'classic', 'minimal', 'playful'].map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setStyle(s === 'minimal' ? 'minimalist' : s)}
                      aria-pressed={(s === 'minimal' ? style === 'minimalist' : style === s)}
                      className={`px-4 py-3 rounded-lg border-2 text-sm font-medium transition-all ${
                        (s === 'minimal' ? style === 'minimalist' : style === s)
                          ? 'border-[#2b6cee] bg-[#2b6cee]/10 text-white'
                          : 'border-[#324467] bg-[#192233] text-[#92a4c9] hover:border-[#2b6cee]/50'
                      }`}
                    >
                      {s.charAt(0).toUpperCase() + s.slice(1)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                <span className="text-sm font-medium text-white">Preferred Colors</span>
                <div className="grid grid-cols-6 gap-2">
                  {['#2b6cee', '#8b5cf6', '#ec4899', '#06b6d4', '#f59e0b', '#10b981', '#ef4444', '#6366f1'].map(
                    (color) => (
                      <button
                        key={color}
                        type="button"
                          aria-label={`Toggle preferred color ${color}`}
                          aria-pressed={colors.includes(color)}
                        onClick={() => {
                          if (colors.includes(color)) {
                            setColors(colors.filter((c) => c !== color));
                          } else {
                            setColors([...colors, color]);
                          }
                        }}
                        className={`w-full aspect-square rounded-lg border-2 transition-all ${
                          colors.includes(color)
                            ? 'border-white scale-110'
                            : 'border-[#324467] hover:scale-105'
                        }`}
                        style={{ backgroundColor: color }}
                      />
                    )
                  )}
                </div>
              </div>

              <div className="space-y-3">
                <label htmlFor="logo-vision" className="text-sm font-medium text-white">Additional Preferences</label>
                <textarea
                  id="logo-vision"
                  value={vision}
                  onChange={(e) => setVision(e.target.value)}
                  placeholder="Describe your vision (optional)"
                  rows={4}
                  className="w-full px-4 py-3 rounded-lg bg-[#192233] border border-[#324467] text-white placeholder-[#92a4c9] focus:border-[#2b6cee] focus:ring-2 focus:ring-[#2b6cee]/20 transition-all outline-none resize-none"
                />
              </div>

              <button
                type="button"
                onClick={handleGenerate}
                disabled={loading}
                aria-label={loading ? 'Generating logo concepts' : 'Generate logo concepts'}
                aria-describedby="logo-generation-status"
                className="w-full py-4 rounded-lg bg-linear-to-r from-[#2b6cee] to-[#8b5cf6] text-white font-bold text-base shadow-lg shadow-[#2b6cee]/30 hover:shadow-[#2b6cee]/50 transition-all hover:-translate-y-0.5 flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {loading ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <span className="material-symbols-outlined">auto_awesome</span>
                )}
                {loading ? 'Generating…' : 'Generate Logo Concepts'}
              </button>
              {loading && (
                <button type="button" onClick={cancelGeneration} className="w-full py-2 rounded-lg border border-[#7183a3] text-white hover:bg-[#232f48]">
                  Cancel generation
                </button>
              )}
              <p id="logo-generation-status" role="status" aria-live="polite" className="min-h-5 text-xs text-[#c5d2ec]">
                {loading ? `${generationMessage} (${variantProgress.complete}/${variantProgress.total})` : generationMessage}
              </p>
              <p className="text-xs text-[#92a4c9]">Logo concepts use editable vector shapes and live text. No raster image is presented as an editable logo.</p>
              <p className="text-xs text-[#92a4c9]">Up to three variants are requested one at a time. Each is a separate AI request and may use generation credits.</p>
            </div>
          </div>
        </aside>

        <main className="flex-1 flex flex-col bg-[#101622] relative overflow-hidden">
          <div
            className="absolute inset-0 opacity-30"
            style={{
              backgroundImage: 'radial-gradient(#324467 1px, transparent 1px)',
              backgroundSize: '20px 20px',
            }}
          />

          <div className="relative z-10 flex-1 overflow-y-auto p-8">
            {generatedLogos.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center">
                <div className="w-24 h-24 rounded-full bg-[#192233] flex items-center justify-center mb-6">
                  <span className="material-symbols-outlined text-5xl text-[#92a4c9]">palette</span>
                </div>
                <h3 className="text-xl font-semibold text-white mb-2">Ready to Create Your Logo</h3>
                <p className="text-[#92a4c9] max-w-md">
                  Fill in the details on the left and click Generate to see AI-powered logo concepts
                </p>
              </div>
            ) : (
              <div>
                <div className="mb-6">
                  <h3 className="text-xl font-bold text-white mb-2">Generated Concepts</h3>
                  <p className="text-[#92a4c9] text-sm">
                    Choose a concept, inspect symbol sizes at 16–32 px, then edit or export SVG.
                  </p>
                  <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-white">
                    <label htmlFor="logo-preview-background">Preview/export background</label>
                    <select id="logo-preview-background" value={previewBackground} onChange={(event) => setPreviewBackground(event.target.value as LogoBackground)} className="rounded bg-[#192233] border border-[#324467] px-3 py-2">
                      {BACKGROUND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                    <span className="text-xs text-[#92a4c9]">Low-contrast colors are adjusted for light/dark exports; transparent SVG keeps the original palette.</span>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {generatedLogos.map((logo, index) => (
                    <LogoCard
                      key={logo.id}
                      concept={logo}
                      index={index}
                      companyName={companyName}
                      selected={selectedId === logo.id}
                      opening={openingId === logo.id}
                      background={previewBackground}
                      onSelect={() => setSelectedId(logo.id)}
                      onOpen={() => openInEditor(logo)}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

function LogoCard({
  concept,
  index,
  companyName,
  selected,
  opening,
  background,
  onSelect,
  onOpen,
}: {
  concept: LogoConcept;
  index: number;
  companyName: string;
  selected: boolean;
  opening: boolean;
  background: LogoBackground;
  onSelect: () => void;
  onOpen: () => void;
}) {
  const exported = buildLogoSvg(concept, background);
  const licenseNote = typeof concept.metadata?.font_license_status === 'string'
    ? concept.metadata.font_license_status
    : 'Font files are not embedded; confirm licensing for fonts you add.';

  return (
    <div
      className={`group rounded-xl border-2 transition-all ${
        selected ? 'border-[#2b6cee]' : 'border-transparent'
      }`}
      role="group"
      aria-label={`${concept.label}, ${selected ? 'selected' : 'not selected'}`}
    >
      <button type="button" onClick={onSelect} aria-pressed={selected} aria-label={`Select ${companyName || 'brand'} ${concept.style} logo concept`} className={`w-full aspect-square rounded-xl bg-linear-to-br ${STYLE_GRADIENTS[index % STYLE_GRADIENTS.length]} p-5 flex flex-col items-center justify-center mb-3 shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-white`}>
        <div className={`w-full min-h-0 flex-1 rounded-lg flex items-center justify-center p-2 ${background === 'dark' ? 'bg-[#111827]' : background === 'light' ? 'bg-white' : 'bg-[linear-gradient(45deg,#ddd_25%,transparent_25%),linear-gradient(-45deg,#ddd_25%,transparent_25%),linear-gradient(45deg,transparent_75%,#ddd_75%),linear-gradient(-45deg,transparent_75%,#ddd_75%)] bg-[length:16px_16px] bg-[position:0_0,0_8px,8px_-8px,-8px_0px]'}`}>
          <div className="w-full [&>svg]:h-auto [&>svg]:max-h-full [&>svg]:max-w-full" dangerouslySetInnerHTML={{ __html: exported.svg }} />
        </div>
        <span className="mt-2 text-white text-xs uppercase tracking-wide">{concept.style} · {concept.components.length} editable layers</span>
      </button>
      <div className="rounded-lg border border-[#324467] bg-[#111722] p-3 text-white">
        <p className="text-xs font-medium">Symbol-size checks · symbol only</p>
        <div className="mt-2 flex items-end gap-5">
          {([16, 24, 32] as const).map((size) => (
            <div key={size} className="flex flex-col items-center gap-1">
              <div className={`flex items-center justify-center p-1 ${background === 'dark' ? 'bg-[#111827]' : 'bg-white'}`} dangerouslySetInnerHTML={{ __html: buildLogoSymbolSvg(concept, size, background) }} />
              <span className="text-[10px] text-[#c5d2ec]">{size}px</span>
            </div>
          ))}
        </div>
        <p className="mt-2 text-[10px] text-[#92a4c9]">Use the symbol at 16–32 px; the full live wordmark is intended for larger placements.</p>
        <p className="mt-1 text-[10px] text-[#92a4c9]">{licenseNote} Verify trademark rights before commercial use.</p>
        {exported.unsupported > 0 && <p role="status" className="mt-1 text-xs text-amber-300">SVG export omits {exported.unsupported} unsupported layer(s).</p>}
        {exported.adjustedColors > 0 && background !== 'transparent' && <p className="mt-1 text-xs text-sky-200">{exported.adjustedColors} low-contrast color(s) adjusted for this background.</p>}
      </div>
      <div className="flex items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-medium text-white capitalize">{concept.label}</h4>
          <p className="text-xs text-[#92a4c9]">Editable vector composition</p>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
          disabled={opening}
          className="px-3 py-1.5 rounded-lg bg-[#192233] border border-[#324467] text-xs text-white hover:bg-[#232f48] disabled:opacity-50"
        >
          {opening ? 'Opening…' : 'Edit'}
        </button>
      </div>
    </div>
  );
}
