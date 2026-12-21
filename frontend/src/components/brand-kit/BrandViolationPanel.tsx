'use client';

import type { BrandViolation } from '@/lib/brand-policy';

export function BrandViolationPanel({ findings, title = 'Brand policy review' }: { findings: BrandViolation[]; title?: string }) {
  if (findings.length === 0) return null;
  return <section role="alert" aria-labelledby="brand-violations-title" className="space-y-2 rounded-md border border-amber-600/50 bg-amber-50 p-4 text-sm text-amber-950 dark:bg-amber-950/20 dark:text-amber-100">
    <h2 id="brand-violations-title" className="font-semibold">{title}</h2>
    <p>{findings.length} locked brand rule violation{findings.length === 1 ? '' : 's'} found. The document was not changed.</p>
    <ul className="list-disc space-y-1 pl-5">{findings.map((finding, index) => <li key={`${finding.nodePath}:${finding.property}:${index}`}>
      <code>{finding.nodeId}</code> <span className="text-xs">({finding.nodePath})</span> · <strong>{finding.property}</strong> is <code>{finding.actual}</code>; allowed: {finding.allowed.length ? finding.allowed.map(value => <code key={value} className="mr-1">{value}</code>) : 'no valid tokens configured'}.
    </li>)}</ul>
  </section>;
}
