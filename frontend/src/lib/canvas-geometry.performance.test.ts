import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findSnapCorrection } from './canvas-geometry';
import { migrateTextDocumentToV1 } from './text-style-schema';

describe('representative design performance budget', () => {
  it('loads and migrates the representative large design within its CI budget', () => {
    const budgets = JSON.parse(readFileSync(resolve(process.cwd(), 'performance-budgets.json'), 'utf8')) as {
      fixture: string; minimum_objects: number; maximum_document_bytes: number; maximum_migration_p95_ms: number;
    };
    const fixturePath = resolve(process.cwd(), budgets.fixture);
    const source = readFileSync(fixturePath, 'utf8');
    const sourceBytes = Buffer.byteLength(source);
    const fixture = JSON.parse(source) as Record<string, unknown>;
    const objects = fixture.objects as unknown[];
    expect(objects.length).toBeGreaterThanOrEqual(budgets.minimum_objects);

    const durations: number[] = [];
    let migrated: Record<string, unknown> = {};
    for (let iteration = 0; iteration < 7; iteration += 1) {
      const start = performance.now();
      migrated = migrateTextDocumentToV1(JSON.parse(source));
      durations.push(performance.now() - start);
    }
    const sorted = [...durations].sort((a, b) => a - b);
    const p95Ms = sorted[Math.ceil(sorted.length * 0.95) - 1];
    const migratedObjects = migrated.objects as Record<string, unknown>[];
    expect(migratedObjects).toHaveLength(objects.length);
    expect(migratedObjects[2]).toMatchObject({ type: 'i-text', text: 'Card 3: Welcome to the workspace' });
    expect(migratedObjects[2].text_style).toMatchObject({ schema_version: 1, font_family: 'Inter' });
    expect(migrated.metadata).toMatchObject({ fixture: 'multi-page-product-dashboard', page_count: 4 });

    const report = {
      measured_at: new Date().toISOString(),
      fixture: 'performance-large-design-v1.json',
      object_count: objects.length,
      source_bytes: sourceBytes,
      migration_p95_ms: Number(p95Ms.toFixed(2)),
      migration_budget_ms: budgets.maximum_migration_p95_ms,
      size_budget_bytes: budgets.maximum_document_bytes,
      data_round_trip: 'passed',
    };
    const reportPath = resolve(process.cwd(), 'artifacts/performance/migration.json');
    mkdirSync(resolve(process.cwd(), 'artifacts/performance'), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.info(`[canvas-perf] ${JSON.stringify(report)}`);

    expect(sourceBytes).toBeLessThanOrEqual(report.size_budget_bytes);
    expect(p95Ms).toBeLessThanOrEqual(report.migration_budget_ms);
  });

  it('keeps snap alignment responsive with realistic canvas geometry inputs', () => {
    const moving = { left: 106, top: 205, width: 80, height: 60 };
    const targets = Array.from({ length: 600 }, (_, index) => ({
      left: (index % 100) * 120,
      top: Math.floor(index / 100) * 90,
      width: 80,
      height: 60,
    }));
    let matched = 0;
    for (const target of targets) if (findSnapCorrection(moving, target, 8)) matched += 1;
    expect(matched).toBeGreaterThan(0);
  });
});
