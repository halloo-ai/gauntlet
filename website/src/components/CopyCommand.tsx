"use client"

import { useState } from "react"
import { Check, Copy } from "lucide-react"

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
      // Clipboard unavailable
    }
  }

  return (
    <div
      className={`flex items-center justify-between gap-3 rounded-md border border-[#d6d3c8] bg-white font-mono text-[#111113] shadow-[0_1px_0_rgba(17,17,19,0.04)] ${
        compact ? "px-3 py-2 text-xs" : "px-3.5 py-2.5 text-[13px]"
      } ${className}`}
    >
      <div className="flex min-w-0 items-center gap-2.5 overflow-x-auto">
        <span className="select-none text-[#d9381e]" aria-hidden="true">
          $
        </span>
        <code className="whitespace-nowrap">{command}</code>
      </div>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={copied ? "Copied command" : `Copy command: ${command}`}
        className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded border border-[#e4e2da] bg-[#faf9f6] px-2 py-1 text-[11px] font-medium text-[#55555c] transition-colors hover:border-[#111113] hover:text-[#111113]"
      >
        {copied ? (
          <>
            <Check className="h-3 w-3 text-emerald-700" aria-hidden="true" />
            <span className="text-emerald-700">Copied</span>
          </>
        ) : (
          <>
            <Copy className="h-3 w-3" aria-hidden="true" />
            <span>Copy</span>
          </>
        )}
      </button>
    </div>
  )
}
