'use client';
import { useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import api from '@/lib/design-api';
import { setAccessToken, REFRESH_TOKEN_KEY } from '@/lib/auth-token';
import { MainHeader } from '@/components/layout/MainHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

type Data = Record<string, string | boolean | number>;
const notificationFields = ['email_notifications', 'push_notifications', 'notify_on_comment', 'notify_on_mention', 'notify_on_share', 'weekly_digest', 'marketing_emails'];
const preferenceFields = ['theme', 'language', 'auto_save', 'auto_save_interval'];
function failure(error: unknown) {
  const data = (error as { response?: { data?: unknown } })?.response?.data;
  if (data && typeof data === 'object' && 'errors' in data && Array.isArray(data.errors)) return data.errors.map((item: { attr?: string; detail?: string }) => `${item.attr ?? ''}: ${item.detail ?? 'Check the entered value.'}`).join(' ');
  return data && typeof data === 'object' ? Object.entries(data).map(([key, value]) => `${key.replace(/_/g, ' ')}: ${Array.isArray(value) ? value.join(' ') : String(value)}`).join(' ') : 'Unable to complete the request. Please retry.';
}

export default function SettingsWorkspace() {
  const { setTheme } = useTheme();
  const [profile, setProfile] = useState<Data>({ first_name: '', last_name: '', email: '', company: '', avatar_url: '' });
  const [preferences, setPreferences] = useState<Data>({ theme: 'system', language: 'en', auto_save: true, auto_save_interval: 30 });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [password, setPassword] = useState({ current: '', next: '', confirm: '' });
  useEffect(() => {
    let active = true;
    Promise.all([api.get('/v1/auth/users/me/'), api.get('/v1/auth/preferences/')]).then(([account, prefs]) => {
      if (active) { setProfile(account.data); setPreferences(prefs.data); setLoaded(true); }
    }).catch(error => { if (active) setError(failure(error)); });
    return () => { active = false; };
  }, []);
  async function save(section: 'profile' | 'preferences' | 'notifications' | 'privacy') {
    setBusy(true); setError(''); setNotice('');
    try {
      const fields = section === 'profile' ? ['first_name', 'last_name', 'company', 'avatar_url'] : section === 'notifications' ? notificationFields : section === 'privacy' ? ['product_analytics_opt_out'] : preferenceFields;
      const source = section === 'profile' ? profile : preferences;
      await api.patch(section === 'profile' ? '/v1/auth/users/me/' : '/v1/auth/preferences/', Object.fromEntries(fields.map(key => [key, source[key]])));
      if (section === 'preferences') setTheme(String(preferences.theme));
      setNotice(section === 'privacy' && preferences.product_analytics_opt_out
        ? 'Privacy choice saved. Existing optional analytics history has been cleared; AI usage records needed for billing remain.'
        : 'Settings saved successfully.');
    } catch (error) { setError(failure(error)); } finally { setBusy(false); }
  }
  async function changePassword(event: React.FormEvent) {
    event.preventDefault(); setNotice(''); setError('');
    if (password.next !== password.confirm) { setError('The new passwords do not match.'); return; }
    setBusy(true);
    try {
      const response = await api.post('/v1/auth/password/change/', { current_password: password.current, new_password: password.next });
      if (response.data.tokens?.access) setAccessToken(response.data.tokens.access);
      if (response.data.tokens?.refresh) localStorage.setItem(REFRESH_TOKEN_KEY, response.data.tokens.refresh);
      setPassword({ current: '', next: '', confirm: '' }); setNotice('Password changed successfully.');
    } catch (error) { setError(failure(error)); } finally { setBusy(false); }
  }
  async function exportAnalytics() {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await api.get('/v1/analytics/privacy/export/');
      const blob = new Blob([JSON.stringify(response.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = 'product-analytics.json'; link.click();
      URL.revokeObjectURL(url);
      setNotice('Your analytics export is ready.');
    } catch (error) { setError(failure(error)); } finally { setBusy(false); }
  }
  async function deleteAnalytics() {
    if (!window.confirm('Delete your optional product analytics history? AI usage records needed for billing will remain.')) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await api.delete('/v1/analytics/privacy/data/');
      setPreferences({ ...preferences, product_analytics_opt_out: true });
      setNotice('Analytics history deleted. Optional product analytics is now off; AI usage records needed for billing remain.');
    } catch (error) { setError(failure(error)); } finally { setBusy(false); }
  }
  const button = (section: 'profile' | 'preferences' | 'notifications' | 'privacy') => <Button disabled={busy || !loaded} onClick={() => void save(section)}>{busy ? 'Saving…' : section === 'privacy' ? 'Save privacy choice' : 'Save Changes'}</Button>;
  function field(key: string, source: Data, update: (data: Data) => void) {
    const value = source[key] ?? '';
    return <div key={key} className="space-y-2"><Label htmlFor={key} className="capitalize">{key.replace(/_/g, ' ')}</Label>{typeof value === 'boolean' ? <input id={key} className="ml-3" type="checkbox" checked={value} onChange={event => update({ ...source, [key]: event.target.checked })} /> : key === 'theme' ? <select id={key} className="block rounded border bg-background p-2" value={String(value)} onChange={event => update({ ...source, [key]: event.target.value })}>{['system', 'light', 'dark'].map(theme => <option key={theme}>{theme}</option>)}</select> : key === 'language' ? <select id={key} className="block rounded border bg-background p-2" value={String(value)} onChange={event => update({ ...source, [key]: event.target.value })}>{Object.entries({ en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch', ja: '日本語', zh: '中文' }).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select> : <Input id={key} type={key === 'avatar_url' ? 'url' : typeof value === 'number' ? 'number' : 'text'} value={String(value)} readOnly={key === 'email'} onChange={event => update({ ...source, [key]: typeof value === 'number' ? Number(event.target.value) : event.target.value })} />}</div>;
  }
  return <div className="min-h-screen bg-background"><MainHeader /><main className="mx-auto max-w-3xl space-y-6 p-6"><h1 className="text-3xl font-bold">Settings</h1><p className="text-muted-foreground">Manage your account and saved preferences.</p>{error && <p role="alert" className="text-destructive">{error}</p>}{notice && <p role="status">{notice}</p>}
    <Tabs defaultValue="profile"><TabsList>{['Profile', 'Notifications', 'Preferences', 'Privacy', 'Security'].map(label => <TabsTrigger key={label} value={label.toLowerCase()}>{label}</TabsTrigger>)}</TabsList>
      <TabsContent value="profile" className="space-y-4 rounded-xl border p-5"><h2 className="text-xl font-semibold">Profile Information</h2>{['first_name', 'last_name', 'company', 'avatar_url', 'email'].map(key => field(key, profile, setProfile))}{button('profile')}</TabsContent>
      <TabsContent value="notifications" className="space-y-4 rounded-xl border p-5"><h2 className="text-xl font-semibold">Notification Preferences</h2>{notificationFields.map(key => field(key, preferences, setPreferences))}{button('notifications')}</TabsContent>
      <TabsContent value="preferences" className="space-y-4 rounded-xl border p-5"><h2 className="text-xl font-semibold">App Preferences</h2>{preferenceFields.map(key => field(key, preferences, setPreferences))}{button('preferences')}</TabsContent>
      <TabsContent value="privacy" className="space-y-4 rounded-xl border p-5"><h2 className="text-xl font-semibold">Product analytics</h2><p className="text-sm text-muted-foreground">Optional event history and daily activity summaries help show your usage trends. Turning this off clears those existing analytics records and stops future collection. AI request totals needed for quotas and billing remain.</p>{field('product_analytics_opt_out', preferences, setPreferences)}{button('privacy')}<div className="flex flex-wrap gap-3"><Button variant="outline" disabled={busy || !loaded} onClick={() => void exportAnalytics()}>Export my analytics data</Button><Button variant="destructive" disabled={busy || !loaded} onClick={() => void deleteAnalytics()}>Delete analytics data</Button></div></TabsContent>
      <TabsContent value="security" className="rounded-xl border p-5"><form onSubmit={event => void changePassword(event)} className="space-y-4"><h2 className="text-xl font-semibold">Change Password</h2>{(['current', 'next', 'confirm'] as const).map(key => <div className="space-y-2" key={key}><Label htmlFor={`password-${key}`}>{key === 'current' ? 'Current Password' : key === 'next' ? 'New Password' : 'Confirm New Password'}</Label><Input id={`password-${key}`} type="password" autoComplete={key === 'current' ? 'current-password' : 'new-password'} required minLength={key === 'current' ? undefined : 8} value={password[key]} onChange={event => setPassword({ ...password, [key]: event.target.value })} /></div>)}<Button disabled={busy || !loaded} type="submit">Update Password</Button></form></TabsContent>
    </Tabs></main></div>;
}
