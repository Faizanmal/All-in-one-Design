'use client';

import { GeneralAnalyticsDashboard } from '@/components/features/general-analytics/GeneralAnalyticsDashboard';

/** Compatibility export backed by the account-scoped analytics implementation. */
export function AnalyticsDashboard() {
  return <GeneralAnalyticsDashboard />;
}
