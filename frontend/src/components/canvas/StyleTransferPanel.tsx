'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DESIGN_STYLES, semanticStyleDiff, type DesignStyleId, type StyleTransferResult } from '@/lib/style-transfer';

interface StyleTransferPanelProps { readOnly?: boolean }

export function StyleTransferPanel({ readOnly = false }: StyleTransferPanelProps) {
  const [styleId, setStyleId] = useState<DesignStyleId>(DESIGN_STYLES[0].id);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Choose a style to preview a structured, editable variation.');
  const [receipt, setReceipt] = useState<StyleTransferResult | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  const apply = () => {
    setError('');
    setReceipt(null);
    setRunning(true);
    setStatus('Preparing an editable style variation…');
    timer.current = window.setTimeout(() => {
      timer.current = null;
      try {
        const result = window.canvasEditor?.applyDesignStyle?.(styleId);
        if (!result?.ok || !result.receipt) throw new Error(result?.reason || 'The canvas is not ready. Try again after it finishes loading.');
        setReceipt(result.receipt);
        setStatus(`${DESIGN_STYLES.find(item => item.id === styleId)?.label} style applied to ${result.receipt.changedElements} editable elements. Undo is available.`);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Style transfer failed. Your design was not changed.');
        setStatus('Style transfer failed. The design was not changed.');
      } finally { setRunning(false); }
    }, 0);
  };

  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setRunning(false);
    setStatus('Style transfer cancelled. The design was not changed.');
  };

  const undo = () => {
    window.canvasEditor?.undo?.();
    setReceipt(null);
    setStatus('Style variation undone. The original design is restored through editor history.');
  };

  const diff = receipt ? semanticStyleDiff(receipt) : [];
  return (
    <section aria-labelledby="style-transfer-title" className="mt-4 border-t pt-4">
      <h3 id="style-transfer-title" className="mb-2 font-semibold">Style variations</h3>
      <p className="mb-3 text-xs text-muted-foreground">Local color and font changes only. Text, object order, geometry, and unsupported assets remain editable and intact.</p>
      <label htmlFor="style-variation" className="mb-1 block text-xs font-medium">Choose from 10 styles</label>
      <select id="style-variation" value={styleId} onChange={event => setStyleId(event.target.value as DesignStyleId)} disabled={running} className="mb-2 w-full rounded border bg-background p-2 text-sm focus-visible:outline focus-visible:outline-2">
        {DESIGN_STYLES.map(style => <option value={style.id} key={style.id}>{style.label}</option>)}
      </select>
      <div className="flex gap-2">
        <Button type="button" size="sm" onClick={apply} disabled={running || readOnly} aria-label="Apply style variation">{running ? 'Applying…' : 'Apply style'}</Button>
        {running && <Button type="button" size="sm" variant="outline" onClick={cancel}>Cancel</Button>}
        {receipt && <Button type="button" size="sm" variant="outline" onClick={undo}>Undo style</Button>}
      </div>
      {readOnly && <p className="mt-2 text-xs text-muted-foreground">This project is view-only; style changes are disabled.</p>}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <p role="status" aria-live="polite" className="mt-2 text-xs text-muted-foreground">{status}</p>
      {receipt && <details className="mt-2 text-xs">
        <summary className="cursor-pointer focus-visible:outline focus-visible:outline-2">Semantic diff: {diff.length} property changes</summary>
        <ul className="mt-1 max-h-28 overflow-auto pl-4">
          {diff.slice(0, 20).map((change, index) => <li key={`${change.path}-${change.property}-${index}`}>Element {change.path}: {change.property} updated</li>)}
          {diff.length > 20 && <li>{diff.length - 20} more changes</li>}
        </ul>
        <p className="mt-1">{receipt.preservedText} text objects preserved; {receipt.skippedLocked} locked elements skipped.</p>
      </details>}
    </section>
  );
}
