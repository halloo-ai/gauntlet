import { Star } from "lucide-react"
import { GauntletLogo } from "./GauntletLogo"

interface NavbarProps {
  repoUrl: string
  stars: number | null
}

const navLinks = [
  { href: "#why", label: "Why" },
  { href: "#walkthrough", label: "Walkthrough" },
  { href: "#principles", label: "Principles" },
  { href: "#tiers", label: "Tiers" },
  { href: "#integrate", label: "Harness & Deploy" },
  { href: "#cli", label: "Reference" },
]

export function Navbar({ repoUrl, stars }: NavbarProps) {
  return (
    <header className="sticky top-0 z-50 border-b border-[#e4e2da] bg-[#faf9f6]/92 backdrop-blur-sm">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <a href="#" className="flex items-center gap-2.5 text-[#111113]">
          <GauntletLogo className="h-7 w-7" />
          <span className="font-mono text-sm font-semibold tracking-tight">gauntlet</span>
        </a>

        <nav aria-label="Primary" className="hidden items-center gap-7 md:flex">
          {navLinks.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="text-[13px] font-medium text-[#55555c] transition-colors hover:text-[#111113]"
            >
              {link.label}
            </a>
          ))}
        </nav>

        <a
          href={repoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 rounded-md border border-[#d6d3c8] bg-white px-3 py-1.5 text-xs font-medium text-[#111113] shadow-[0_1px_0_rgba(17,17,19,0.04)] transition-colors hover:border-[#111113]"
        >
          <Star className="h-3.5 w-3.5 text-[#d9381e]" aria-hidden="true" />
          <span>Star on GitHub</span>
          {stars !== null && (
            <span className="border-l border-[#e4e2da] pl-2 font-mono text-[11px] text-[#55555c]">
              {stars.toLocaleString()}
            </span>
          )}
        </a>
      </div>
    </header>
  )
}
