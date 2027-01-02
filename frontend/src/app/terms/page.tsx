import Link from 'next/link';

const sections = [
  {
    title: 'Using the service',
    body: 'AI Design Studio provides browser-based design tools, project storage, templates, collaboration features, and optional AI-assisted tools. You must use the service lawfully, provide accurate account information, protect your sign-in credentials, and be at least 18 years old or have permission from a parent or guardian.',
  },
  {
    title: 'Your designs and content',
    body: 'You keep the rights you already have in content you upload or create. You give the service permission to host, process, and display that content only as needed to operate features you use, including collaboration and exports. You are responsible for having the rights needed to use uploaded content and for checking the licenses shown for marketplace templates before using them.',
  },
  {
    title: 'AI-assisted features',
    body: 'When you use an AI feature, your prompt and the design information needed for that feature may be processed by configured AI providers. Generated results can be incomplete or similar to other results. Review them before relying on or publishing them, and do not submit confidential or sensitive information unless you are comfortable with that processing.',
  },
  {
    title: 'Acceptable use',
    body: 'Do not use the service to break the law, infringe another person’s rights, distribute malicious code, interfere with service security or availability, or access another person’s account or content without permission. We may restrict access when reasonably needed to protect users, the service, or comply with law.',
  },
  {
    title: 'Availability and changes',
    body: 'The service may change over time and may occasionally be unavailable for maintenance or technical reasons. Keep copies of important work you need to preserve. We do not promise uninterrupted availability or that every generated result will meet your requirements.',
  },
  {
    title: 'Accounts and termination',
    body: 'You may stop using the service and request account assistance through the Help page. We may suspend or close accounts for serious or repeated violations, security risks, or where required by law. Terms that need to continue by their nature, including ownership and liability provisions, remain in effect after account closure.',
  },
  {
    title: 'Liability',
    body: 'To the extent allowed by applicable law, the service is provided without warranties beyond those that cannot legally be excluded. We are not responsible for indirect or consequential losses. Nothing in these terms limits liability that applicable law does not allow us to limit.',
  },
  {
    title: 'Contact and updates',
    body: 'For questions about these terms, use the Help page. We may update these terms as the service changes. The version published here applies from its publication date. If a change materially affects your use, we will provide notice through the service where reasonably practical.',
  },
];

export default function TermsPage() {
  return (
    <main className="mx-auto min-h-screen w-full max-w-3xl px-4 py-12 sm:px-6">
      <Link href="/" className="text-sm text-primary hover:underline">AI Design Studio</Link>
      <article className="mt-8 space-y-8">
        <header className="space-y-3">
          <h1 className="text-3xl font-bold tracking-tight">Terms of Service</h1>
          <p className="text-muted-foreground">These terms explain the basic rules for using AI Design Studio.</p>
        </header>
        <p className="text-sm leading-6">By creating an account or using the service, you agree to these terms. If you do not agree, do not use the service.</p>
        {sections.map(section => (
          <section key={section.title} className="space-y-2">
            <h2 className="text-xl font-semibold">{section.title}</h2>
            <p className="leading-7 text-muted-foreground">{section.body}</p>
          </section>
        ))}
        <p className="border-t pt-5 text-sm text-muted-foreground">Read how account and design data is handled in the <Link href="/privacy" className="text-primary underline">Privacy Policy</Link>.</p>
      </article>
    </main>
  );
}
