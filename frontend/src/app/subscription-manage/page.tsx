'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { subscriptionsApi, couponsApi, Subscription, SubscriptionUsage, SubscriptionTier, Coupon } from '@/lib/subscription-api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { 
  CreditCard, 
  Tag, 
  TrendingUp, 
  Check,
  Zap
} from 'lucide-react';

export default function SubscriptionPage() {
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [usage, setUsage] = useState<SubscriptionUsage | null>(null);
  const [tiers, setTiers] = useState<SubscriptionTier[]>([]);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [couponCode, setCouponCode] = useState('');
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [billingPeriod, setBillingPeriod] = useState<'monthly' | 'yearly'>('monthly');
  const [busyTier, setBusyTier] = useState<string | null>(null);
  const operationKeyRef = useRef<{ action: string; key: string } | null>(null);
  const { toast } = useToast();

  // Load subscription data
  const loadSubscription = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(false);
      const [subResult, usageResult, tiersResult] = await Promise.allSettled([
        subscriptionsApi.current(),
        subscriptionsApi.usage(),
        subscriptionsApi.tiers(),
      ]);
      if (subResult.status === 'fulfilled') setSubscription(subResult.value.data);
      else if ((subResult.reason as { response?: { status?: number } })?.response?.status === 404) setSubscription(null);
      else throw subResult.reason;
      if (usageResult.status === 'fulfilled') setUsage(usageResult.value.data);
      else if ((usageResult.reason as { response?: { status?: number } })?.response?.status === 404) setUsage(null);
      else throw usageResult.reason;
      if (tiersResult.status !== 'fulfilled') throw tiersResult.reason;
      const tierData = tiersResult.value.data as SubscriptionTier[] | { results: SubscriptionTier[] };
      setTiers(Array.isArray(tierData) ? tierData : tierData.results);
    } catch (error) {
      console.error(error);
      setLoadError(true);
      toast({
        title: 'Error',
        description: 'Failed to load subscription data',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  // Load available coupons
  const loadCoupons = useCallback(async () => {
    try {
      const response = await couponsApi.list();
      setCoupons(response.data);
    } catch (error) {
      console.error(error);
      toast({
        title: 'Error',
        description: 'Failed to load coupons',
        variant: 'destructive',
      });
    }
  }, [toast]);

  useEffect(() => {
    loadSubscription();
    loadCoupons();
  }, [loadSubscription, loadCoupons]);

  // Validate coupon
  const handleValidateCoupon = async () => {
    if (!couponCode.trim()) return;
    
    try {
      setValidatingCoupon(true);
      const response = await couponsApi.validate(couponCode);
      if (response.data.valid) {
        toast({
          title: 'Valid Coupon',
          description: `You'll save ${response.data.discount_amount}!`,
        });
      } else {
        toast({
          title: 'Invalid Coupon',
          description: response.data.error || 'Coupon is not valid',
          variant: 'destructive',
        });
      }
    } catch (error) {
      console.error(error);
      toast({
        title: 'Error',
        description: 'Failed to validate coupon',
        variant: 'destructive',
      });
    } finally {
      setValidatingCoupon(false);
    }
  };

  // Subscribe to tier
  const handleSubscribe = async (tier: string) => {
    setBusyTier(tier);
    try {
      if (tier === 'free') {
        if (subscription?.stripe_subscription_id) {
          await subscriptionsApi.cancel(false);
          toast({ title: 'Cancellation scheduled', description: 'Your paid entitlements remain active through the end of this billing period.' });
          await loadSubscription();
        } else if (!subscription) {
          await subscriptionsApi.create({ tier });
          toast({ title: 'Free plan activated', description: 'Your free plan is ready.' });
          await loadSubscription();
        }
        return;
      }
      const actionKey = `${subscription?.stripe_subscription_id ? 'update' : 'checkout'}:${tier}:${billingPeriod}`;
      if (!operationKeyRef.current || operationKeyRef.current.action !== actionKey) {
        operationKeyRef.current = {
          action: actionKey,
          key: globalThis.crypto?.randomUUID?.() ?? `billing-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        };
      }
      const idempotencyKey = operationKeyRef.current.key;
      if (subscription?.stripe_subscription_id && subscription.status === 'active') {
        await subscriptionsApi.update({ tier, billing_period: billingPeriod }, idempotencyKey);
        toast({ title: 'Plan change requested', description: 'Stripe is processing the change. Entitlements update after provider confirmation.' });
        await loadSubscription();
      } else {
        const response = await subscriptionsApi.createCheckoutSession({ tier, billing_period: billingPeriod }, idempotencyKey);
        window.location.assign(response.data.url);
      }
    } catch (error) {
      console.error(error);
      toast({
        title: 'Error',
        description: 'Could not start or update the plan. Your current entitlements remain unchanged; retry or use the billing portal.',
        variant: 'destructive',
      });
    } finally {
      setBusyTier(null);
    }
  };

  // Cancel subscription
  const handleCancelSubscription = async () => {
    setLoading(true);
    try {
      await subscriptionsApi.cancel();
      toast({ title: 'Cancellation scheduled', description: 'Your paid entitlements remain active through the end of this billing period.' });
      await loadSubscription();
    } catch (error) {
      console.error(error);
      toast({
        title: 'Error',
        description: 'Failed to cancel subscription',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  // Resume subscription
  const handleResumeSubscription = async () => {
    setLoading(true);
    try {
      await subscriptionsApi.resume();
      toast({
        title: 'Success',
        description: 'Subscription resumed',
      });
      await loadSubscription();
    } catch (error) {
      console.error(error);
      toast({
        title: 'Error',
        description: 'Failed to resume subscription',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleBillingPortal = async () => {
    setLoading(true);
    try {
      const response = await subscriptionsApi.billingPortal();
      window.location.assign(response.data.url);
    } catch {
      toast({ title: 'Billing portal unavailable', description: 'Try again in a moment. Your current plan remains unchanged.', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  // Get usage percentage
  const getUsagePercentage = (used: number, limit: number) => {
    if (limit === -1) return 0; // Unlimited
    return Math.min((used / limit) * 100, 100);
  };

  return (
    <div className="container mx-auto p-6">
      <div className="mb-6">
        <h1 className="text-3xl font-bold mb-2">Subscription</h1>
        <p className="text-muted-foreground">Manage your subscription and billing</p>
      </div>

      <Tabs defaultValue="current" className="w-full">
        {loadError && (
          <div role="alert" className="my-4 flex items-center justify-between rounded-md border border-destructive p-3 text-sm">
            <span>Subscription data could not be loaded. Your current plan is unchanged.</span>
            <Button variant="outline" onClick={() => void loadSubscription()}>Retry loading billing</Button>
          </div>
        )}
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="current">
            <CreditCard className="w-4 h-4 mr-2" />
            Current Plan
          </TabsTrigger>
          <TabsTrigger value="plans">
            <TrendingUp className="w-4 h-4 mr-2" />
            Available Plans
          </TabsTrigger>
          <TabsTrigger value="coupons">
            <Tag className="w-4 h-4 mr-2" />
            Coupons
          </TabsTrigger>
        </TabsList>

        <TabsContent value="current" className="space-y-4">
          {loading ? (
            <Card>
              <CardContent className="pt-6">
                <p role="status">Loading subscription...</p>
              </CardContent>
            </Card>
          ) : subscription ? (
            <>
              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <div>
                      <CardTitle className="capitalize">{subscription.tier_name || subscription.tier_slug} Plan</CardTitle>
                      <div className="text-sm text-muted-foreground">
                        Status: <Badge variant={subscription.status === 'active' ? 'default' : 'secondary'}>
                          {subscription.status}
                        </Badge>
                      </div>
                    </div>
                    {subscription.cancel_at_period_end ? (
                      <Button disabled={loading} onClick={handleResumeSubscription}>Resume</Button>
                    ) : (
                      <Button disabled={loading} variant="destructive" onClick={handleCancelSubscription}>
                        Cancel Subscription
                      </Button>
                    )}
                    {subscription.stripe_subscription_id && <Button disabled={loading} variant="outline" onClick={handleBillingPortal}>Billing portal</Button>}
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <span>Current Period:</span>
                      <span>
                        {subscription.current_period_start ? new Date(subscription.current_period_start).toLocaleDateString() : '—'} -{' '}
                        {subscription.current_period_end ? new Date(subscription.current_period_end).toLocaleDateString() : '—'}
                      </span>
                    </div>
                    {subscription.cancel_at_period_end && (
                      <p className="text-sm text-destructive">
                        Your subscription will be cancelled at the end of the current period.
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>

              {usage && (
                <Card>
                  <CardHeader>
                    <CardTitle>Usage Statistics</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div>
                      <div className="flex justify-between text-sm mb-1">
                        <span>Projects</span>
                        <span>{usage.projects_used} / {usage.projects_limit === -1 ? '∞' : usage.projects_limit}</span>
                      </div>
                      <Progress value={getUsagePercentage(usage.projects_used, usage.projects_limit)} />
                    </div>

                    <div>
                      <div className="flex justify-between text-sm mb-1">
                        <span>Storage</span>
                        <span>{(usage.storage_used / 1024 / 1024).toFixed(2)} MB / {usage.storage_limit === -1 ? '∞' : `${usage.storage_limit} MB`}</span>
                      </div>
                      <Progress value={getUsagePercentage(usage.storage_used, usage.storage_limit * 1024 * 1024)} />
                    </div>

                    <div>
                      <div className="flex justify-between text-sm mb-1">
                        <span>AI Requests</span>
                        <span>{usage.ai_requests_used} / {usage.ai_requests_limit === -1 ? '∞' : usage.ai_requests_limit}</span>
                      </div>
                      <Progress value={getUsagePercentage(usage.ai_requests_used, usage.ai_requests_limit)} />
                    </div>

                    <div>
                      <div className="flex justify-between text-sm mb-1">
                        <span>Team Members</span>
                        <span>{usage.team_members_used} / {usage.team_members_limit === -1 ? '∞' : usage.team_members_limit}</span>
                      </div>
                      <Progress value={getUsagePercentage(usage.team_members_used, usage.team_members_limit)} />
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          ) : (
            <Card>
              <CardContent className="pt-6">
                <p className="text-muted-foreground">No active subscription</p>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="plans" className="space-y-4">
          <label className="block max-w-xs text-sm font-medium">Billing period
            <select aria-label="Billing period" value={billingPeriod} onChange={(event) => setBillingPeriod(event.target.value as 'monthly' | 'yearly')} className="mt-1 block w-full rounded-md border bg-background p-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
              <option value="monthly">Monthly</option><option value="yearly">Yearly</option>
            </select>
          </label>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {tiers.map((tier) => (
              <Card key={tier.id} className={tier.is_featured ? 'border-primary' : ''}>
                <CardHeader>
                  <CardTitle className="capitalize">{tier.name}</CardTitle>
                  <CardDescription>
                    <span className="text-3xl font-bold">${billingPeriod === 'yearly' ? tier.price_yearly : tier.price_monthly}</span> / {billingPeriod === 'yearly' ? 'year' : 'month'}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-green-500" />
                      <span className="text-sm">{tier.max_projects === -1 ? 'Unlimited' : tier.max_projects} projects</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-green-500" />
                      <span className="text-sm">{tier.max_storage_mb === -1 ? 'Unlimited' : `${tier.max_storage_mb} MB`} storage</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-green-500" />
                      <span className="text-sm">{tier.max_ai_requests_per_month === -1 ? 'Unlimited' : tier.max_ai_requests_per_month} AI requests</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-green-500" />
                      <span className="text-sm">{tier.max_collaborators_per_project === -1 ? 'Unlimited' : tier.max_collaborators_per_project} collaborators per project</span>
                    </div>
                  </div>

                  <div className="space-y-1">
                    {tier.features.map((feature: string, index: number) => (
                      <div key={index} className="flex items-center gap-2">
                        <Zap className="w-3 h-3 text-yellow-500" />
                        <span className="text-xs">{feature}</span>
                      </div>
                    ))}
                  </div>

                  <Button 
                    className="w-full"
                    disabled={loading || busyTier !== null || subscription?.tier_slug === tier.slug || (subscription?.cancel_at_period_end && tier.slug !== 'free')}
                    onClick={() => handleSubscribe(tier.slug)}
                  >
                    {busyTier === tier.slug ? 'Working…' : subscription?.tier_slug === tier.slug ? 'Current Plan' : subscription?.stripe_subscription_id && tier.slug !== 'free' ? 'Change plan' : tier.slug === 'free' ? 'Choose Free' : 'Continue to checkout'}
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>

        <TabsContent value="coupons" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Apply Coupon</CardTitle>
              <CardDescription>Enter a coupon code to get a discount</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-2">
                <Input
                  placeholder="Enter coupon code"
                  value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value)}
                />
                <Button onClick={handleValidateCoupon} disabled={validatingCoupon}>
                  {validatingCoupon ? 'Validating...' : 'Validate'}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Available Coupons</CardTitle>
            </CardHeader>
            <CardContent>
              {coupons.length === 0 ? (
                <p className="text-muted-foreground">No coupons available</p>
              ) : (
                <div className="space-y-2">
                  {coupons.map((coupon) => (
                    <Card key={coupon.id}>
                      <CardContent className="pt-4">
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="font-semibold">{coupon.code}</p>
                            <p className="text-sm text-muted-foreground">
                              {coupon.discount_type === 'percentage' 
                                ? `${coupon.discount_value}% off`
                                : `$${coupon.discount_value} off`
                              }
                            </p>
                            <p className="text-xs text-muted-foreground">
                              Valid until {new Date(coupon.valid_until || '').toLocaleDateString()}
                            </p>
                          </div>
                          <Badge variant={coupon.is_active ? 'default' : 'secondary'}>
                            {coupon.is_active ? 'Active' : 'Inactive'}
                          </Badge>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
