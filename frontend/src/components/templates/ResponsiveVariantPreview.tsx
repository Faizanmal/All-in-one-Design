'use client';

import React from 'react';

export interface VariantPreviewData {
  objects?: Record<string, unknown>[];
  elements?: Record<string, unknown>[];
  [key: string]: unknown;
}

function number(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function ResponsiveVariantPreview({
  designData,
  width,
  height,
  label,
}: {
  designData: VariantPreviewData;
  width: number;
  height: number;
  label: string;
}) {
  const objects = designData.objects || designData.elements || [];
  return <svg role="img" aria-label={`${label} preview`} viewBox={`0 0 ${width} ${height}`} className="w-full max-h-80 rounded border bg-white">
    {objects.map((item, index) => {
      const position = typeof item.position === 'object' && item.position !== null ? item.position as Record<string, unknown> : {};
      const size = typeof item.size === 'object' && item.size !== null ? item.size as Record<string, unknown> : {};
      const x = number(position.x, number(item.left));
      const y = number(position.y, number(item.top));
      const w = number(size.width, number(item.width, 0) * number(item.scaleX, 1));
      const h = number(size.height, number(item.height, 0) * number(item.scaleY, 1));
      const style = typeof item.style === 'object' && item.style !== null ? item.style as Record<string, unknown> : {};
      const fill = String(item.fill || style.backgroundColor || style.fill || '#cbd5e1');
      const type = String(item.type || item.component_type || '');
      const key = String(item.id || index);
      if (['text', 'i-text', 'textbox'].includes(type)) {
        return <text key={key} x={x} y={y + Math.min(h || 18, 18)} fontSize={number(item.fontSize, number(style.fontSize, 16))} fill={String(item.fill || style.color || '#111827')}>{String(item.text || '')}</text>;
      }
      if (['circle', 'ellipse'].includes(type)) return <ellipse key={key} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} fill={fill} />;
      if (['rect', 'rectangle', 'button', 'background', 'bg'].includes(type)) return <rect key={key} x={x} y={y} width={w} height={h} fill={fill} />;
      return null;
    })}
  </svg>;
}

export default ResponsiveVariantPreview;
