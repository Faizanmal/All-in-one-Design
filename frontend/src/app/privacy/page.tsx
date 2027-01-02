import Link from 'next/link';

const sections = [
  {
    title: 'Information used by the service',
    body: 'The service uses account information such as your email address and profile details, the projects and assets you choose to save, and technical information needed to keep your account secure and operate the product. If you use collaboration, information you share with invited participants is available to them according to the access you grant.',
  },
  {
    title: 'How information is used',
    body: 'Information is used to provide sign-in, project editing and storage, collaboration, support, security, and requested exports. Optional product analytics can record activity events and daily summaries to show usage trends. Account, storage, and AI usage totals needed to run the service or enforce quotas may be retained separately from optional product analytics.',
  },
  {
    title: 'AI and service providers',
    body: 'Prompts and relevant design content may be sent to configured AI providers when you request AI features. Infrastructure, email, and other service providers may process information for the feature they support. Their handling is governed by their own terms and privacy notices. Avoid including sensitive information in prompts unless necessary and appropriate.',
  },
  {
    title: 'Choices and requests',
    body: 'You can turn off optional product analytics in account settings. The setting clears associated analytics records and stops future optional analytics collection. Settings also provide available export and deletion actions for product analytics. You may request help with your account through the Help page. Some operational, security, or billing records may need to remain for legitimate service needs or legal obligations.',
  },
  {
    title: 'Security and retention',
    body: 'Reasonable technical and organizational safeguards are used to protect information, but no online service can guarantee absolute security. Information is kept for as long as needed to provide the service, maintain security, resolve disputes, and meet applicable obligations, then deleted or de-identified where practical.',
  },
  {
    title: 'Children and policy updates',
    body: 'The service is intended for people aged 18 or older, or people using it with parent or guardian permission. This policy may be updated as the product changes. Material changes will be reflected on this page and take effect when published.',
  },
];

export default function PrivacyPage() {
  return (
    <main className="mx-auto min-h-screen w-full max-w-3xl px-4 py-12 sm:px-6">
      <Link href="/" className="text-sm text-primary hover:underline">AI Design Studio</Link>
      <article className="mt-8 space-y-8">
        <header className="space-y-3">
          <h1 className="text-3xl font-bold tracking-tight">Privacy Policy</h1>
          <p className="text-muted-foreground">This policy describes how AI Design Studio uses information when you use the service.</p>
        </header>
        {sections.map(section => (
          <section key={section.title} className="space-y-2">
            <h2 className="text-xl font-semibold">{section.title}</h2>
            <p className="leading-7 text-muted-foreground">{section.body}</p>
          </section>
        ))}
        <p className="border-t pt-5 text-sm text-muted-foreground">Questions about privacy? Visit the <Link href="/help" className="text-primary underline">Help page</Link>.</p>
      </article>
    </main>
  );
}
