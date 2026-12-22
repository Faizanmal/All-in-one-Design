"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Cpu,
  Download,
  Layers,
  LayoutGrid,
  MousePointer2,
  Palette,
  PenTool,
  ShieldCheck,
  Sparkles,
  Square,
  Type,
  Users,
  Wand2,
} from "lucide-react";
import { getAccessToken } from "@/lib/auth-token";

const CAPABILITIES = [
  {
    icon: Layers,
    title: "Structured Fabric.js Canvas",
    description:
      "Drag-and-drop artboards with precision snapping, layer hierarchy, alignment guides, vector primitives, and full undo/redo.",
    tag: "Core Editor",
  },
  {
    icon: Wand2,
    title: "Text-to-Layout & AI UI/UX",
    description:
      "Generate editable layouts, cards, and UI mockups from plain English prompts — every element lands on the canvas ready to tweak.",
    tag: "Editable Output",
  },
  {
    icon: PenTool,
    title: "AI Logo Designer",
    description:
      "Create balanced square logo compositions with centered geometry, curated font pairings, and instant palette variations.",
    tag: "Brand Identity",
  },
  {
    icon: Palette,
    title: "Brand Kits & Design Systems",
    description:
      "Store reusable color palettes, typography scales, design tokens, and component variants so every project stays consistent.",
    tag: "Consistency",
  },
  {
    icon: Users,
    title: "Projects & Real-Time Sync",
    description:
      "Save projects to PostgreSQL, reopen them anytime, start from templates, and collaborate over live WebSocket channels.",
    tag: "Workspace",
  },
  {
    icon: Download,
    title: "Production-Ready Exports",
    description:
      "Export crisp vector SVG, high-resolution PNG, or print-ready PDF straight from your canvas without losing fidelity.",
    tag: "SVG · PNG · PDF",
  },
];

const WORKFLOW_STEPS = [
  {
    step: "01",
    title: "Start from a prompt or template",
    description:
      "Describe a hero section, logo, or social graphic — or open a blank artboard or template to build from scratch.",
  },
  {
    step: "02",
    title: "Refine every layer on the canvas",
    description:
      "Adjust typography, colors, spacing, and vector paths directly on the structured Fabric.js canvas with real-time inspection.",
  },
  {
    step: "03",
    title: "Save, collaborate, and export",
    description:
      "Keep projects synced in your workspace and export clean SVG, PNG, or PDF assets whenever you are ready to ship.",
  },
];

const AI_PROVIDERS = [
  "Groq",
  "Nvidia",
  "Gemini",
  "Nebius",
  "OpenAI",
  "Anthropic",
];

const LAYERS_PREVIEW = [
  { name: "Hero Artboard", type: "Frame", active: false },
  { name: "Headline / Inter 48", type: "Text", active: false },
  { name: "Primary CTA Card", type: "Group", active: true },
  { name: "Vector Emblem", type: "Path", active: false },
  { name: "Grid Overlay", type: "Guide", active: false },
];

function subscribeAuth(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function getAuthSnapshot() {
  return Boolean(getAccessToken());
}

function getServerAuthSnapshot() {
  return false;
}

export default function Home() {
  const isSignedIn = useSyncExternalStore(
    subscribeAuth,
    getAuthSnapshot,
    getServerAuthSnapshot
  );

  return (
    <div className="min-h-screen bg-background text-foreground selection:bg-primary/20">
      {/* Top Navigation */}
      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link
            href="/"
            className="flex items-center gap-2.5 font-semibold tracking-tight text-foreground"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm">
              <Sparkles className="h-4 w-4" />
            </span>
            <span className="text-base font-semibold">AI Design Studio</span>
          </Link>

          <nav
            aria-label="Primary"
            className="hidden items-center gap-7 text-sm text-muted-foreground md:flex"
          >
            <a
              href="#capabilities"
              className="transition-colors hover:text-foreground"
            >
              Capabilities
            </a>
            <a
              href="#workflow"
              className="transition-colors hover:text-foreground"
            >
              Workflow
            </a>
            <a
              href="#architecture"
              className="transition-colors hover:text-foreground"
            >
              AI Failover
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            {isSignedIn ? (
              <>
                <Link
                  href="/editor"
                  className="hidden rounded-lg border border-border px-3.5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted sm:inline-flex"
                >
                  New Canvas
                </Link>
                <Link
                  href="/dashboard"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
                >
                  Open Dashboard
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </>
            ) : (
              <>
                <Link
                  href="/login"
                  className="rounded-lg px-3.5 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  Sign In
                </Link>
                <Link
                  href="/signup"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
                >
                  Start Designing
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        {/* Hero Section */}
        <section className="relative overflow-hidden border-b border-border/60">
          {/* Subtle architectural canvas dot grid */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-40 dark:opacity-25"
            style={{
              backgroundImage:
                "radial-gradient(circle at 1px 1px, var(--ds-border) 1px, transparent 0)",
              backgroundSize: "24px 24px",
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-primary/8 via-transparent to-transparent"
          />

          <div className="relative mx-auto max-w-6xl px-4 pb-16 pt-14 sm:px-6 sm:pb-24 sm:pt-20">
            <div className="mx-auto max-w-3xl text-center">
              <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-border bg-card/90 px-3.5 py-1.5 text-xs font-medium text-muted-foreground shadow-xs">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                Fabric.js Canvas · Multi-LLM Failover · SVG / PNG / PDF Export
              </div>

              <h1 className="text-balance text-4xl font-bold tracking-tight text-foreground sm:text-5xl lg:text-6xl">
                Design layouts, logos, and UI systems on one{" "}
                <span className="text-primary">structured canvas</span>.
              </h1>

              <p className="mx-auto mt-5 max-w-2xl text-pretty text-base leading-relaxed text-muted-foreground sm:text-lg">
                Generate editable layouts from natural-language prompts, refine
                every vector and text layer directly in the browser, organize
                brand kits, and export production-ready SVG, PNG, or PDF.
              </p>

              <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                <Link
                  href={isSignedIn ? "/dashboard" : "/signup"}
                  className="inline-flex items-center gap-2 rounded-lg bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
                >
                  {isSignedIn ? "Open Your Workspace" : "Start Designing Free"}
                  <ArrowRight className="h-4 w-4" />
                </Link>
                <Link
                  href={isSignedIn ? "/editor" : "/login"}
                  className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-6 py-3 text-sm font-semibold text-foreground transition-colors hover:bg-muted"
                >
                  {isSignedIn ? "Launch Canvas Editor" : "Sign In"}
                </Link>
              </div>
            </div>

            {/* Product-Authentic Studio Canvas Preview */}
            <div className="mt-14 overflow-hidden rounded-2xl border border-slate-800 bg-[#101622] text-slate-100 shadow-2xl">
              {/* Studio Top Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#111722] px-4 py-2.5 text-xs">
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-700" />
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-700" />
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-700" />
                  </div>
                  <span className="font-mono text-slate-400">
                    saas-hero-v2.canvas
                  </span>
                </div>

                <div className="hidden items-center gap-1 rounded-lg border border-slate-800 bg-[#192233] p-1 sm:flex">
                  <span className="inline-flex items-center gap-1 rounded bg-[#2b6cee] px-2 py-1 font-medium text-white">
                    <MousePointer2 className="h-3.5 w-3.5" />
                    Select
                  </span>
                  <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-400">
                    <Square className="h-3.5 w-3.5" />
                    Frame
                  </span>
                  <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-400">
                    <Type className="h-3.5 w-3.5" />
                    Text
                  </span>
                  <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-400">
                    <Sparkles className="h-3.5 w-3.5" />
                    AI Layout
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-1 font-mono text-[11px] text-slate-300">
                    100%
                  </span>
                  <span className="rounded bg-emerald-500/15 px-2.5 py-1 font-medium text-emerald-300">
                    Export SVG / PNG / PDF
                  </span>
                </div>
              </div>

              {/* Studio 3-Pane Body */}
              <div className="grid grid-cols-1 lg:grid-cols-12">
                {/* Left Layers Panel */}
                <div className="hidden border-r border-slate-800 bg-[#111722] p-4 lg:col-span-3 lg:block">
                  <div className="mb-3 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <span>Layers</span>
                    <LayoutGrid className="h-3.5 w-3.5" />
                  </div>
                  <ul className="space-y-1.5 text-xs">
                    {LAYERS_PREVIEW.map((layer) => (
                      <li
                        key={layer.name}
                        className={`flex items-center justify-between rounded-md px-2.5 py-2 ${
                          layer.active
                            ? "border border-[#2b6cee]/50 bg-[#2b6cee]/15 text-blue-200"
                            : "text-slate-400"
                        }`}
                      >
                        <span className="truncate font-medium">
                          {layer.name}
                        </span>
                        <span className="font-mono text-[10px] opacity-75">
                          {layer.type}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Center Interactive Artboard Preview */}
                <div
                  className="relative flex min-h-[290px] items-center justify-center p-6 sm:p-10 lg:col-span-6"
                  style={{
                    backgroundImage:
                      "radial-gradient(circle at 1px 1px, rgba(148,163,184,0.16) 1px, transparent 0)",
                    backgroundSize: "18px 18px",
                  }}
                >
                  <div className="w-full max-w-md rounded-xl border border-slate-700/80 bg-[#1a2332] p-5 shadow-xl">
                    <div className="mb-3 flex items-center justify-between text-[11px] font-mono text-slate-400">
                      <span>Artboard · 1440 × 900</span>
                      <span className="text-blue-400">Auto-Layout</span>
                    </div>

                    {/* Selected Object with Canvas Handles */}
                    <div className="relative rounded-lg border-2 border-[#2b6cee] bg-[#111722] p-4">
                      {/* Corner resize handles */}
                      <span className="absolute -left-1.5 -top-1.5 h-2.5 w-2.5 rounded-xs border border-[#2b6cee] bg-white" />
                      <span className="absolute -right-1.5 -top-1.5 h-2.5 w-2.5 rounded-xs border border-[#2b6cee] bg-white" />
                      <span className="absolute -bottom-1.5 -left-1.5 h-2.5 w-2.5 rounded-xs border border-[#2b6cee] bg-white" />
                      <span className="absolute -bottom-1.5 -right-1.5 h-2.5 w-2.5 rounded-xs border border-[#2b6cee] bg-white" />

                      <div className="flex items-center justify-between">
                        <span className="rounded bg-blue-500/20 px-2 py-0.5 text-[11px] font-medium text-blue-300">
                          AI Generated Layout
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          392 × 148
                        </span>
                      </div>
                      <p className="mt-3 text-base font-semibold text-white">
                        Launch your next brand in minutes
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-slate-400">
                        Every heading, shape, and button is a live Fabric.js
                        object you can drag, style, or export.
                      </p>
                      <div className="mt-4 flex items-center gap-2">
                        <span className="rounded-md bg-[#2b6cee] px-3 py-1.5 text-[11px] font-semibold text-white">
                          Get Started
                        </span>
                        <span className="rounded-md border border-slate-700 px-3 py-1.5 text-[11px] text-slate-300">
                          View System
                        </span>
                      </div>
                    </div>

                    {/* Prompt Bar */}
                    <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-slate-700/80 bg-[#101622] px-3 py-2 text-xs">
                      <span className="truncate text-slate-300">
                        “Create a dark fintech hero card with cobalt accent”
                      </span>
                      <span className="shrink-0 rounded bg-[#2b6cee]/20 px-2 py-0.5 font-mono text-[10px] text-blue-300">
                        Groq Ready
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right Inspector Panel */}
                <div className="hidden border-l border-slate-800 bg-[#111722] p-4 lg:col-span-3 lg:block">
                  <div className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Inspector
                  </div>
                  <div className="space-y-4 text-xs">
                    <div className="grid grid-cols-2 gap-2 font-mono">
                      <div className="rounded border border-slate-800 bg-[#192233] px-2.5 py-1.5">
                        <span className="text-slate-500">X</span>{" "}
                        <span className="text-slate-200">120</span>
                      </div>
                      <div className="rounded border border-slate-800 bg-[#192233] px-2.5 py-1.5">
                        <span className="text-slate-500">Y</span>{" "}
                        <span className="text-slate-200">84</span>
                      </div>
                      <div className="rounded border border-slate-800 bg-[#192233] px-2.5 py-1.5">
                        <span className="text-slate-500">W</span>{" "}
                        <span className="text-slate-200">392</span>
                      </div>
                      <div className="rounded border border-slate-800 bg-[#192233] px-2.5 py-1.5">
                        <span className="text-slate-500">H</span>{" "}
                        <span className="text-slate-200">148</span>
                      </div>
                    </div>

                    <div>
                      <div className="mb-1.5 text-[11px] text-slate-400">
                        Fill & Accent
                      </div>
                      <div className="flex items-center gap-2 rounded border border-slate-800 bg-[#192233] px-2.5 py-1.5 font-mono">
                        <span className="h-3.5 w-3.5 rounded-sm bg-[#2b6cee]" />
                        <span>#2B6CEE</span>
                        <span className="ml-auto text-slate-500">100%</span>
                      </div>
                    </div>

                    <div>
                      <div className="mb-1.5 text-[11px] text-slate-400">
                        Typography
                      </div>
                      <div className="rounded border border-slate-800 bg-[#192233] px-2.5 py-2 text-slate-300">
                        <div>Inter · SemiBold</div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                          16px / 24px · -0.01em
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Core Capabilities */}
        <section id="capabilities" className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-widest text-primary">
              Built for real design workflows
            </p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
              Everything you need from first prompt to final export
            </h2>
            <p className="mt-3 text-base text-muted-foreground">
              Instead of flattening AI output into static images, AI Design
              Studio turns prompts into structured objects you control.
            </p>
          </div>

          <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {CAPABILITIES.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="group rounded-xl border border-border bg-card p-6 transition-colors hover:border-primary/50"
                >
                  <div className="flex items-center justify-between">
                    <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {item.tag}
                    </span>
                  </div>
                  <h3 className="mt-5 text-base font-semibold text-foreground">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                    {item.description}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        {/* 3-Step Workflow */}
        <section
          id="workflow"
          className="border-y border-border/70 bg-muted/40 py-20"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-widest text-primary">
                Workflow
              </p>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                Idea to editable asset in three steps
              </h2>
            </div>

            <div className="mt-12 grid gap-6 md:grid-cols-3">
              {WORKFLOW_STEPS.map((item) => (
                <div
                  key={item.step}
                  className="rounded-xl border border-border bg-card p-6"
                >
                  <span className="font-mono text-sm font-semibold text-primary">
                    {item.step}
                  </span>
                  <h3 className="mt-3 text-lg font-semibold text-foreground">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                    {item.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Resilient Multi-Provider AI Architecture */}
        <section id="architecture" className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <div className="rounded-2xl border border-border bg-card p-8 sm:p-10">
            <div className="grid gap-8 lg:grid-cols-12 lg:items-center">
              <div className="lg:col-span-7">
                <div className="inline-flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1 text-xs font-medium text-muted-foreground">
                  <Cpu className="h-3.5 w-3.5 text-primary" />
                  Resilient AI Gateway
                </div>
                <h2 className="mt-4 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                  Automatic multi-provider LLM failover built in
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
                  Layout generation, typography pairings, and design critiques
                  automatically fall back across configured providers so a
                  single rate limit never stalls your canvas session. And if you
                  prefer manual design, the full canvas editor works without any
                  AI calls at all.
                </p>
                <div className="mt-5 flex items-center gap-2 text-xs text-muted-foreground">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    JWT authentication · PostgreSQL persistence · Async Celery
                    workers
                  </span>
                </div>
              </div>

              <div className="lg:col-span-5">
                <div className="rounded-xl border border-border bg-muted/50 p-5">
                  <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Failover Chain
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {AI_PROVIDERS.map((provider, idx) => (
                      <div key={provider} className="flex items-center gap-2">
                        <span className="rounded-md border border-border bg-card px-3 py-1.5 font-mono text-xs font-medium text-foreground">
                          {provider}
                        </span>
                        {idx < AI_PROVIDERS.length - 1 && (
                          <span className="text-xs text-muted-foreground">
                            →
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
          <div className="rounded-2xl border border-primary/25 bg-primary/5 px-6 py-12 text-center sm:px-12">
            <h2 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
              Ready to open the canvas?
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-sm text-muted-foreground sm:text-base">
              Create an account to save projects, generate AI layouts and logos,
              and export SVG, PNG, or PDF.
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <Link
                href={isSignedIn ? "/dashboard" : "/signup"}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
              >
                {isSignedIn ? "Go to Dashboard" : "Create Free Account"}
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="/login"
                className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-6 py-3 text-sm font-semibold text-foreground transition-colors hover:bg-muted"
              >
                Sign In
              </Link>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-border/70 py-8">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-xs text-muted-foreground sm:flex-row sm:px-6">
          <div className="flex items-center gap-2 font-medium text-foreground">
            <Sparkles className="h-3.5 w-3.5 text-primary" />
            <span>AI Design Studio</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <Link href="/login" className="hover:text-foreground">
              Sign In
            </Link>
            <Link href="/signup" className="hover:text-foreground">
              Create Account
            </Link>
            <Link href="/dashboard" className="hover:text-foreground">
              Dashboard
            </Link>
            <Link href="/templates" className="hover:text-foreground">
              Templates
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
