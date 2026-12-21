'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, RotateCcw, WandSparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { planSemanticEdit, SemanticEditError, type SemanticEditPlan } from '@/lib/semantic-edit-agent';

interface SemanticEditPanelProps { readOnly?: boolean }

export function SemanticEditPanel({ readOnly = false }: SemanticEditPanelProps) {
  const [instruction, setInstruction] = useState('');
  const [plan, setPlan] = useState<SemanticEditPlan | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Describe one small change to a named object. Your document stays editable.');
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  const preview = () => {
    setError(''); setPlan(null); setRunning(true); setStatus('Preparing a local edit preview…');
    timer.current = window.setTimeout(() => {
      timer.current = null;
      try {
        const document = window.canvasEditor?.getCanvasData?.();
        if (!document) throw new SemanticEditError('missing_document', 'The canvas is still loading. Retry after it finishes.');
        const next = planSemanticEdit(document, instruction);
        setPlan(next); setStatus(`Preview ready: ${next.changes.length} property change on ${next.targetName}. Review before applying.`);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : 'The edit could not be prepared.';
        setError(message); setStatus('Preview failed. The canvas was not changed.');
      } finally { setRunning(false); }
    }, 0);
  };

  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null; setRunning(false); setStatus('Preview cancelled. The canvas was not changed.');
  };

  const apply = () => {
    if (!plan || readOnly) return;
    const result = window.canvasEditor?.applySemanticEdit?.(plan);
    if (!result?.ok) {
      setError(result?.reason || 'The edit could not be applied. Refresh the preview and retry.');
      setStatus('Edit not applied. The canvas is unchanged.');
      setPlan(null);
      return;
    }
    setError(''); setPlan(null);
    setStatus(`Edit applied to ${plan.targetName}. Undo is available in the editor.`);
  };

  const undo = () => {
    window.canvasEditor?.undo?.();
    setStatus('Edit undone. The document is back to its previous state.');
  };

  return <section className="space-y-2 rounded-md border p-3" aria-labelledby="semantic-edit-heading">
    <div className="flex items-center justify-between gap-2">
      <div><h3 id="semantic-edit-heading" className="whitespace-nowrap font-semibold">Semantic edit</h3><p className="text-xs text-muted-foreground">Local, allowlisted edits · no code execution or model upload</p></div>
      {running ? <Button size="sm" variant="outline" onClick={cancel} aria-label="Cancel edit preview">Cancel</Button> :
        <Button size="sm" variant="outline" onClick={preview} disabled={readOnly || !instruction.trim()} aria-label="Preview semantic edit"><WandSparkles className="mr-1 h-3 w-3" />Preview</Button>}
    </div>
    <label htmlFor="semantic-edit-instruction" className="text-xs font-medium">One edit instruction</label>
    <textarea id="semantic-edit-instruction" className="min-h-16 w-full rounded border bg-background p-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2" value={instruction} onChange={event => { setInstruction(event.target.value); setPlan(null); }} maxLength={500} placeholder={'set Title font size to 32\nset Logo color to #123456\nchange Title text to "Summer sale"'} aria-describedby="semantic-edit-help" disabled={readOnly || running} />
    <p id="semantic-edit-help" className="text-xs text-muted-foreground">Supported: set a named node’s color, set a text node’s font size, or change text in quotes. Use an exact unique node name, text, or ID.</p>
    {readOnly && <p role="status" className="text-xs">Editing is unavailable for this view-only or access-blocked project.</p>}
    {plan && <div role="group" className="rounded border bg-muted/40 p-2" aria-label="Edit diff preview">
      <p className="text-xs font-semibold">Review edit · {plan.targetName} (ID {plan.targetId})</p>
      <p className="text-xs text-muted-foreground">Impact: {plan.isolation.changedNodes} node targeted; {plan.isolation.untouchedNodes} of {plan.isolation.totalNodes} other node(s) remain outside this edit.</p>
      {plan.changes.map((change, index) => <p key={`${change.property}-${index}`} className="break-words font-mono text-xs" aria-label={`${change.property} change`}>
        {change.property}: <span className="text-muted-foreground">{String(change.before)}</span> → <strong>{String(change.after)}</strong>
      </p>)}
      <div className="mt-2 flex gap-2">
        <Button size="sm" onClick={apply} disabled={readOnly}>Apply edit</Button>
        <Button size="sm" variant="ghost" onClick={() => { setPlan(null); setStatus('Preview dismissed. The canvas was not changed.'); }}>Cancel</Button>
      </div>
    </div>}
    {error && <div role="alert" className="rounded border border-destructive/40 p-2 text-xs text-destructive"><AlertCircle className="mr-1 inline h-3 w-3" />{error}</div>}
    <p role="status" aria-live="polite" className="text-xs">{status}</p>
    {/Edit applied/.test(status) && <Button size="sm" variant="secondary" onClick={undo}><RotateCcw className="mr-1 h-3 w-3" />Undo edit</Button>}
    {running && <p role="status" className="text-xs">Preparing preview…</p>}
  </section>;
}
