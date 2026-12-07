import type { Metadata } from "next"
import { Inter, JetBrains_Mono } from "next/font/google"
import "./globals.css"

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
})

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
})

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "https://gauntlet-verify.vercel.app")

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Gauntlet — Adversarial Verification for AI Coding Agents",
    template: "%s | Gauntlet",
  },
  description:
    "An open-source adversarial verification framework built for AI coding agents. Locked contracts, diff-scoped old-vs-new worktree oracle, mutation gate, UI & visual probes, and token-budgeted JSON verdicts.",
  keywords: [
    "gauntlet",
    "gauntlet-verify",
    "AI coding agent verification",
    "adversarial testing",
    "mutation testing",
    "contract testing",
    "LLM coding agents",
    "Vitest",
    "TypeScript",
    "property-based testing",
    "fast-check",
    "Stryker",
  ],
  authors: [{ name: "Gauntlet Contributors", url: "https://github.com/halloo-ai/gauntlet" }],
  creator: "halloo-ai",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: "Gauntlet",
    title: "Gauntlet — Adversarial Verification for AI Coding Agents",
    description:
      "An agent states what a change must do in a locked contract. Gauntlet attacks the diff and returns a compact, machine-readable JSON verdict it cannot game.",
  },
  twitter: {
    card: "summary_large_image",
    title: "Gauntlet — Adversarial Verification for AI Coding Agents",
    description:
      "Locked contracts, old-vs-new worktree oracle, mutation gate, and token-budgeted JSON verdicts for AI coding agents.",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
    },
  },
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareSourceCode",
    name: "Gauntlet",
    alternateName: "gauntlet-verify",
    description:
      "An open-source adversarial verification framework built for AI coding agents — locked contracts, diff-scoped old-vs-new git worktree oracle, line-scoped mutation gate, UI & visual probes, and token-budgeted JSON verdicts.",
    url: SITE_URL,
    codeRepository: "https://github.com/halloo-ai/gauntlet",
    programmingLanguage: ["TypeScript", "JavaScript"],
    runtimePlatform: "Node.js",
    license: "https://opensource.org/licenses/MIT",
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Cross-platform",
    keywords:
      "AI coding agent verification, adversarial testing, mutation testing, contract testing, property-based testing, Vitest, TypeScript, LLM coding agents",
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  }

  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable} dark`}>
      <head>
        <link
          rel="alternate"
          type="text/markdown"
          href="/llms.txt"
          title="Gauntlet LLM-friendly summary"
        />
        <link
          rel="alternate"
          type="text/markdown"
          href="/llms-full.txt"
          title="Gauntlet complete documentation for AI agents"
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body className="min-h-screen bg-[#0b0c0e] text-[#f3f4f6] antialiased selection:bg-[#e5482e]/25 selection:text-white">
        {children}
      </body>
    </html>
  )
}
