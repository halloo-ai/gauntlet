"use client"

import { useState } from "react"
import { Check, Copy, Terminal } from "lucide-react"

interface CopyCommandProps {
  command: string
  className?: string
  compact?: boolean
}

export function CopyCommand({ command, className = "", compact = false }: CopyCommandProps) {
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // Fallback if clipboard API is unavailable
    }
  }

  return (
    <div
      className={`group flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950/90 font-mono text-zinc-200 transition-colors hover:border-zinc-700 ${
        compact ? "px-3 py-2 text-xs" : "px-4 py-3 text-sm"
      } ${className}`}
    >
      <div className="flex min-w-0 items-center gap-2.5 overflow-x-auto">
        <Terminal className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
        <code className="whitespace-nowrap text-zinc-100">{command}</code>
      </div>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={copied ? "Copied command" : `Copy command: ${command}`}
        className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-white"
      >
        {copied ? (
          <>
            <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span className="text-emerald-300">Copied</span>
          </>
        ) : (
          <>
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Copy</span>
          </>
        )}
      </button>
    </div>
  )
}
