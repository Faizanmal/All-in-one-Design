'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Check, Crown, Loader2, Sparkles, Zap } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/lib/auth-context';
import { subscriptionsApi, type SubscriptionTier } from '@/lib/subscription-api';
import { normalizeTiers } from '@/lib/subscription-tiers';

const icons = { free: Sparkles, pro: Zap, enterprise: Crown } as const;

function formatLimit(value: number, unit: string) {
  if (value === -1) return `Unlimited ${unit}`;
  if (unit === 'storage') return value === -1 ? 'Unlimited storage' : value >= 1024 ? `${value / 1024} GB storage` : `${value} MB storage`;
  return `${value.toLocaleString()} ${unit}`;
}

function planLimits(tier: SubscriptionTier) {
  return [
    formatLimit(tier.max_projects, 'projects'),
    formatLimit(tier.max_ai_requests_per_month, 'AI requests/month'),
    formatLimit(tier.max_storage_mb, 'storage'),
    formatLimit(tier.max_collaborators_per_project, 'collaborators/project'),
  ];
}

export default function SubscriptionPage() {
  const [isYearly, setIsYearly] = useState(false);
  const [tiers, setTiers] = useState<SubscriptionTier[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const { isAuthenticated } = useAuth();

  const loadTiers = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const response = await subscriptionsApi.tiers();
      setTiers(normalizeTiers(response.data));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadTiers(); }, [loadTiers]);

  return (
    <main className="min-h-screen bg-linear-to-br from-background via-background to-primary/5">
      <div className="container mx-auto space-y-10 p-6">
        <header className="space-y-4 text-center">
          <h1 className="text-4xl font-bold sm:text-5xl">Plans and limits</h1>
          <p className="mx-auto max-w-2xl text-lg text-muted-foreground">
            Compare the current project, AI request, storage, and collaborator limits. Prices and limits are loaded from the active subscription configuration.
          </p>
          <div className="flex items-center justify-center gap-3">
            <span id="billing-period-label">Monthly</span>
            <Switch aria-labelledby="billing-period-label yearly-label" checked={isYearly} onCheckedChange={setIsYearly} />
            <span id="yearly-label">Yearly</span>
            <span className="text-sm text-muted-foreground">Billed yearly</span>
          </div>
        </header>

        {loading && (
          <div role="status" aria-live="polite" className="flex justify-center gap-2 py-12 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> Loading active plans…
          </div>
        )}
        {error && (
          <div role="alert" className="mx-auto max-w-xl rounded-lg border border-destructive/40 p-6 text-center">
            <p>Plans could not be loaded. Pricing and limits may have changed.</p>
            <Button className="mt-4" variant="outline" onClick={() => void loadTiers()}>Retry loading plans</Button>
          </div>
        )}
        {!loading && !error && tiers.length === 0 && (
          <p role="status" className="py-12 text-center text-muted-foreground">No plans are currently available. Please check back later.</p>
        )}

        {!loading && !error && tiers.length > 0 && (
          <section aria-label="Available subscription plans" className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {tiers.map((tier) => {
              const Icon = icons[tier.slug as keyof typeof icons] ?? Sparkles;
              const monthlyPrice = Number(tier.price_monthly);
              const yearlyPrice = Number(tier.price_yearly);
              const displayedPrice = isYearly ? yearlyPrice / 12 : monthlyPrice;
              const effectiveDiscount = monthlyPrice > 0 && yearlyPrice > 0
                ? Math.max(0, Math.round((1 - yearlyPrice / (monthlyPrice * 12)) * 100))
                : 0;
              const destination = isAuthenticated ? '/subscription-manage' : '/signup';

              return (
                <Card key={tier.slug} className="flex h-full flex-col">
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <Icon className="h-6 w-6" aria-hidden="true" />
                      {tier.is_featured && <Badge variant="secondary">Featured plan</Badge>}
                    </div>
                    <CardTitle className="text-2xl">{tier.name}</CardTitle>
                    <CardDescription>{tier.description}</CardDescription>
                  </CardHeader>
                  <CardContent className="flex-1 space-y-5">
                    <div>
                      <p className="text-4xl font-bold">${displayedPrice.toFixed(2)}<span className="text-base font-normal text-muted-foreground"> / month</span></p>
                      <p className="text-sm text-muted-foreground">Configured amount{isYearly ? ` · $${yearlyPrice.toFixed(2)} billed yearly` : ' · billed monthly'}</p>
                      {isYearly && effectiveDiscount > 0 && <p className="mt-1 text-sm">About {effectiveDiscount}% less than 12 monthly payments.</p>}
                    </div>
                    <ul className="space-y-3">
                      {planLimits(tier).map((limit) => (
                        <li key={limit} className="flex items-start gap-2 text-sm">
                          <Check className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden="true" />{limit}
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-muted-foreground">AI generation depends on provider availability and plan limits. Manual canvas editing and export do not require an AI provider.</p>
                  </CardContent>
                  <CardFooter>
                    <Button asChild className="w-full" variant={tier.is_featured ? 'default' : 'outline'}>
                      <Link href={destination}>{isAuthenticated ? 'Manage subscription' : 'Create account to continue'}</Link>
                    </Button>
                    <p className="mt-2 text-center text-xs text-muted-foreground">Review currency and final amount at checkout. New accounts can select a plan in subscription management.</p>
                  </CardFooter>
                </Card>
              );
            })}
          </section>
        )}

        <section aria-labelledby="design-data-heading" className="mx-auto max-w-3xl rounded-lg border p-6">
          <h2 id="design-data-heading" className="text-xl font-semibold">Your designs stay editable</h2>
          <p className="mt-2 text-muted-foreground">
            Canvas projects are saved as structured design data. SVG is a vector export; PNG and PDF are exported renderings and do not preserve the complete editor document for round-trip editing.
          </p>
          <p className="mt-2 text-sm text-muted-foreground">AI generation is optional. If an AI provider is unavailable, use the manual editor and existing export tools.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Button asChild variant="outline"><Link href={isAuthenticated ? '/dashboard' : '/signup'}>{isAuthenticated ? 'Open projects' : 'Start with an account'}</Link></Button>
            <Button asChild variant="ghost"><Link href="/help">Read product help</Link></Button>
          </div>
        </section>
      </div>
    </main>
  );
}
