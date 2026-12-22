import type { Metadata } from "next";
import "./globals.css";
import { Providers } from "@/components/providers";
import { ThemeScript } from "@/components/theme-provider";

export const metadata: Metadata = {
  title: {
    default: "Design Editor — Create, Edit, Export",
    template: "%s | Design Editor",
  },
  description: "Create and edit graphics and UI mockups on a structured canvas. Save projects, reopen them for editing, and export SVG, PNG, or PDF. AI generation is optional and depends on provider availability.",
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://aidesign.faizanmalik.me"),
  keywords: ["design editor", "graphic design", "UI mockup", "editable canvas", "SVG export"],
  authors: [{ name: "AI Design Studio" }],
  creator: "AI Design Studio",
  openGraph: {
    type: "website",
    locale: "en_US",
    url: process.env.NEXT_PUBLIC_SITE_URL || "https://aidesign.faizanmalik.me",
    siteName: "AI Design Studio",
    title: "Design Editor — Create, Edit, Export",
    description: "Edit graphics and UI mockups on a structured canvas. Save and reopen projects, then export SVG, PNG, or PDF. AI generation is optional.",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "AI Design Tool",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Design Editor — Create, Edit, Export",
    description: "Edit graphics and UI mockups on a structured canvas. Save and reopen projects, then export SVG, PNG, or PDF. AI generation is optional.",
    images: ["/og-image.png"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <ThemeScript />
      </head>
      <body className="antialiased">
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}
