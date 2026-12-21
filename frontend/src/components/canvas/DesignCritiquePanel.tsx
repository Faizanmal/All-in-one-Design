'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, ChevronDown, RotateCcw, ScanSearch, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { critiqueDesign, type CritiqueFinding, type CritiqueResult } from '@/lib/design-critique';

interface DesignCritiquePanelProps {
  canvasWidth: number;
  canvasHeight: number;
  readOnly?: boolean;
}

export function DesignCritiquePanel({ canvasWidth, canvasHeight, readOnly = false }: DesignCritiquePanelProps) {
  const [result, setResult] = useState<CritiqueResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Run a local critique to review explainable design findings.');
  const [undoAvailable, setUndoAvailable] = useState(false);
  const runTimer = useRef<number | null>(null);

  useEffect(() => () => { if (runTimer.current !== null) window.clearTimeout(runTimer.current); }, []);

  const runCritique = () => {
    setRunning(true); setError(''); setStatus('Checking the current canvas…'); setUndoAvailable(false);
    setResult(null);
    runTimer.current = window.setTimeout(() => {
      runTimer.current = null;
      try {
        const snapshot = window.canvasEditor?.getCanvasData?.();
        if (!snapshot) throw new Error('The canvas is not ready yet. Try again after it finishes loading.');
        const next = critiqueDesign(snapshot, canvasWidth, canvasHeight);
        setResult(next);
        setStatus(next.findings.length ? `${next.findings.length} finding${next.findings.length === 1 ? '' : 's'} found. Review evidence before applying any fix.` : `No findings for ruleset ${next.ruleset} v${next.version}.`);
      } catch (cause) {
        setResult(null);
        setError(cause instanceof Error ? cause.message : 'Critique could not analyze this canvas.');
        setStatus('Critique failed. The canvas was not changed.');
      } finally { setRunning(false); }
    }, 0);
  };

  const cancelCritique = () => {
    if (runTimer.current !== null) window.clearTimeout(runTimer.current);
    runTimer.current = null;
    setRunning(false); setStatus('Critique cancelled. The canvas was not changed.');
  };

  const applyFinding = (finding: CritiqueFinding) => {
    if (!finding.fix || readOnly) return;
    const response = window.canvasEditor?.applyCritiqueFix?.(finding.elementId, finding.fix);
    if (!response?.ok) {
      setError(response?.reason || 'This fix could not be applied. The canvas was not changed.');
      setStatus('Fix not applied. Re-run critique to refresh its evidence.');
      return;
    }
    setError(''); setUndoAvailable(true);
    const snapshot = window.canvasEditor?.getCanvasData?.();
    if (snapshot) setResult(critiqueDesign(snapshot, canvasWidth, canvasHeight));
    setStatus(`${finding.title} fix applied to ${finding.elementName}. Undo is available in the editor.`);
  };

  const undoFix = () => {
    window.canvasEditor?.undo?.();
    setUndoAvailable(false); setResult(null);
    setStatus('Fix undone. Run critique again to refresh findings.');
  };

  return <section className="space-y-3 rounded-md border p-3" aria-labelledby="design-critique-heading">
    <div className="flex items-center justify-between gap-2">
      <div><h3 id="design-critique-heading" className="font-semibold">Design critique</h3><p className="text-xs text-muted-foreground">Deterministic local rules · no AI upload</p></div>
      <Button size="sm" variant="outline" onClick={running ? cancelCritique : runCritique} aria-label={running ? 'Cancel critique' : 'Run design critique'}>
        {running ? <ScanSearch className="mr-1 h-4 w-4 animate-pulse" /> : <ScanSearch className="mr-1 h-4 w-4" />}
        {running ? 'Cancel' : 'Run'}
      </Button>
    </div>
    <p role="status" aria-live="polite" className="text-xs">{status}</p>
    {error && <div role="alert" className="rounded border border-destructive/40 p-2 text-xs text-destructive"><AlertCircle className="mr-1 inline h-3 w-3" />{error}</div>}
    {undoAvailable && <Button size="sm" variant="secondary" onClick={undoFix}><RotateCcw className="mr-1 h-3 w-3" />Undo last fix</Button>}
    {result && <>
      <p className="text-xs text-muted-foreground">{result.elementsChecked} elements · ruleset {result.ruleset} v{result.version}</p>
      <p className="text-xs text-muted-foreground">{result.notice}</p>
      {result.findings.length === 0 ? <p className="rounded bg-muted p-2 text-sm">No findings. Critique is limited to the listed local rules.</p> :
        <ul className="max-h-[45vh] space-y-2 overflow-y-auto" aria-label="Critique findings">
          {result.findings.map(finding => <li key={finding.id} className="rounded border p-2">
            <div className="flex items-start justify-between gap-2">
              <div><p className="text-sm font-medium">{finding.title}</p><p className="text-xs text-muted-foreground">{finding.elementName} · {finding.category}</p></div>
              {finding.fix && <Button size="sm" variant="outline" disabled={readOnly} onClick={() => applyFinding(finding)} aria-label={`Apply fix for ${finding.title}`}><Wand2 className="mr-1 h-3 w-3" />Fix</Button>}
            </div>
            <p className="mt-1 text-xs">{finding.message}</p>
            <details className="mt-1 text-xs"><summary className="flex cursor-pointer items-center gap-1 underline"><ChevronDown className="h-3 w-3" />Rule evidence</summary>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
                <dt>Rule</dt><dd>{finding.ruleId} · v{finding.version}</dd>
                <dt>Observed</dt><dd>{String(finding.evidence.observed)}</dd>
                <dt>Expected</dt><dd>{finding.evidence.expected}</dd>
                <dt>Basis</dt><dd>{finding.evidence.source}</dd>
              </dl>
              {finding.fixLimit && <p className="mt-2 text-muted-foreground">{finding.fixLimit}</p>}
            </details>
            {readOnly && finding.fix && <p className="mt-1 text-xs text-muted-foreground"><Check className="mr-1 inline h-3 w-3" />View-only project: fixes are disabled.</p>}
          </li>)}
        </ul>}
    </>}
  </section>;
}
