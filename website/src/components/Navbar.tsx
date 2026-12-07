import { ShieldAlert, Star } from "lucide-react"

interface NavbarProps {
  repoUrl: string
  stars: number | null
}

const navLinks = [
  { href: "#why", label: "Why" },
  { href: "#walkthrough", label: "Walkthrough" },
  { href: "#principles", label: "Principles" },
  { href: "#tiers", label: "Tiers" },
  { href: "#cli", label: "CLI & CI" },
]

export function Navbar({ repoUrl, stars }: NavbarProps) {
  return (
    <header className="sticky top-0 z-50 border-b border-zinc-800/80 bg-[#09090b]/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <a href="#" className="flex items-center gap-2.5 text-zinc-100 hover:text-white">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-400/15 ring-1 ring-amber-400/40">
            <ShieldAlert className="h-4 w-4 text-amber-400" aria-hidden="true" />
          </span>
          <span className="font-mono text-sm font-semibold tracking-tight">gauntlet</span>
        </a>

        <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
          {navLinks.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="text-sm text-zinc-400 transition-colors hover:text-zinc-100"
            >
              {link.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-2.5">
          <a
            href={repoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-1.5 text-xs font-medium text-amber-200 transition-colors hover:border-amber-400/60 hover:bg-amber-400/15"
          >
            <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
            <span>Star on GitHub</span>
            {stars !== null && (
              <span className="rounded bg-zinc-900/90 px-1.5 py-0.5 font-mono text-[11px] text-zinc-200">
                {stars.toLocaleString()}
              </span>
            )}
          </a>
        </div>
      </div>
    </header>
  )
}
