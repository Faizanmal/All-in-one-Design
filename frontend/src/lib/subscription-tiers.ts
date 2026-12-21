import type { SubscriptionTier } from '@/lib/subscription-api';

export function normalizeTiers(payload: unknown): SubscriptionTier[] {
  const rows = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object' && Array.isArray((payload as { results?: unknown }).results)
      ? (payload as { results: unknown[] }).results
      : null;
  if (!rows || rows.some((row) => {
    if (!row || typeof row !== 'object') return true;
    const tier = row as Partial<SubscriptionTier>;
    const validAmount = (value: unknown) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value));
    return typeof tier.id !== 'number' || typeof tier.slug !== 'string' || typeof tier.name !== 'string'
      || typeof tier.description !== 'string' || typeof tier.is_featured !== 'boolean'
      || !validAmount(tier.price_monthly) || !validAmount(tier.price_yearly)
      || !Number.isFinite(tier.max_projects) || !Number.isFinite(tier.max_ai_requests_per_month)
      || !Number.isFinite(tier.max_storage_mb) || !Number.isFinite(tier.max_collaborators_per_project)
      || !Array.isArray(tier.features) || !tier.features.every((feature) => typeof feature === 'string');
  })) throw new Error('Subscription tier response is invalid');
  return rows as SubscriptionTier[];
}
