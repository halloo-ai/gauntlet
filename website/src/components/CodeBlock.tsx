import type { ReactNode } from "react"

type Lang = "ts" | "bash" | "json" | "yaml" | "md"

interface CodeBlockProps {
  code: string
  lang: Lang
}

function tokenizeLine(line: string, lang: Lang): ReactNode[] {
  if (lang === "md") {
    const trimmed = line.trimStart()
    if (trimmed.startsWith("#")) {
      return [
        <span key="h" className="font-semibold text-[#ff8a65]">
          {line}
        </span>,
      ]
    }
    const parts = line.split(/(`[^`]+`|\b(?:IMPL_BUG|TEST_BUG|CONTRACT_AMBIGUOUS|GOALPOST_MOVED)\b)/g)
    return parts.map((part, i) => {
      if (part.startsWith("`") && part.endsWith("`")) {
        return (
          <span key={i} className="text-[#a7f3d0]">
            {part}
          </span>
        )
      }
      if (part === "IMPL_BUG" || part === "GOALPOST_MOVED") {
        return (
          <span key={i} className="font-semibold text-[#fb7185]">
            {part}
          </span>
        )
      }
      if (part === "CONTRACT_AMBIGUOUS" || part === "TEST_BUG") {
        return (
          <span key={i} className="font-semibold text-[#fcd34d]">
            {part}
          </span>
        )
      }
      return <span key={i}>{part}</span>
    })
  }

  if (lang === "bash") {
    const trimmed = line.trimStart()
    if (trimmed.startsWith("#")) {
      return [
        <span key="c" className="text-[#787a82]">
          {line}
        </span>,
      ]
    }
    const parts = line.split(/(--[a-z-]+|\b(?:npx|gauntlet|verify|lock|promote|scope)\b)/g)
    return parts.map((part, i) => {
      if (part === "npx" || part === "gauntlet") {
        return (
          <span key={i} className="text-[#f3f4f6] font-medium">
            {part}
          </span>
        )
      }
      if (["verify", "lock", "promote", "scope"].includes(part)) {
        return (
          <span key={i} className="text-[#ff8a65]">
            {part}
          </span>
        )
      }
      if (part.startsWith("--")) {
        return (
          <span key={i} className="text-[#93c5fd]">
            {part}
          </span>
        )
      }
      return <span key={i}>{part}</span>
    })
  }

  if (lang === "json") {
    const parts = line.split(/("(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b)/g)
    return parts.map((part, i) => {
      if (/^".*"\s*:$/.test(part)) {
        return (
          <span key={i} className="text-[#93c5fd]">
            {part}
          </span>
        )
      }
      if (part === '"FAIL"' || part === '"IMPL_BUG"') {
        return (
          <span key={i} className="font-semibold text-[#fb7185]">
            {part}
          </span>
        )
      }
      if (/^".*"$/.test(part)) {
        return (
          <span key={i} className="text-[#a7f3d0]">
            {part}
          </span>
        )
      }
      if (/^(?:true|false|null)$/.test(part)) {
        return (
          <span key={i} className="text-[#c4b5fd]">
            {part}
          </span>
        )
      }
      if (/^-?\d+(?:\.\d+)?$/.test(part)) {
        return (
          <span key={i} className="text-[#fcd34d]">
            {part}
          </span>
        )
      }
      return <span key={i}>{part}</span>
    })
  }

  if (lang === "yaml") {
    const commentIdx = line.indexOf("#")
    const main = commentIdx >= 0 ? line.slice(0, commentIdx) : line
    const comment = commentIdx >= 0 ? line.slice(commentIdx) : ""
    const keyMatch = main.match(/^(\s*-?\s*)([a-zA-Z0-9_-]+:)(.*)$/)
    if (keyMatch) {
      return [
        <span key="indent">{keyMatch[1]}</span>,
        <span key="key" className="text-[#93c5fd]">
          {keyMatch[2]}
        </span>,
        <span key="val" className="text-[#e4e4e7]">
          {keyMatch[3]}
        </span>,
        comment ? (
          <span key="cmt" className="text-[#787a82]">
            {comment}
          </span>
        ) : null,
      ]
    }
    return [
      <span key="main">{main}</span>,
      comment ? (
        <span key="cmt" className="text-[#787a82]">
          {comment}
        </span>
      ) : null,
    ]
  }

  // TypeScript
  const parts = line.split(
    /(\/\/.*$|"(?:\\.|[^"\\])*"|\b(?:import|from|export|default|const|return)\b|\b(?:contract|uiContract|invariant|uiInvariant|forbid|changes|fc)\b|\b\d+(?:_\d+)*(?:\.\d+)?\b)/g,
  )
  return parts.map((part, i) => {
    if (part.startsWith("//")) {
      return (
        <span key={i} className="text-[#787a82]">
          {part}
        </span>
      )
    }
    if (/^".*"$/.test(part)) {
      return (
        <span key={i} className="text-[#a7f3d0]">
          {part}
        </span>
      )
    }
    if (["import", "from", "export", "default", "const", "return"].includes(part)) {
      return (
        <span key={i} className="text-[#ff8a65]">
          {part}
        </span>
      )
    }
    if (
      ["contract", "uiContract", "invariant", "uiInvariant", "forbid", "changes", "fc"].includes(
        part,
      )
    ) {
      return (
        <span key={i} className="text-[#93c5fd]">
          {part}
        </span>
      )
    }
    if (/^\d+(?:_\d+)*(?:\.\d+)?$/.test(part)) {
      return (
        <span key={i} className="text-[#fcd34d]">
          {part}
        </span>
      )
    }
    return <span key={i}>{part}</span>
  })
}

export function CodeBlock({ code, lang }: CodeBlockProps) {
  const lines = code.split("\n")
  return (
    <pre className="overflow-x-auto font-mono text-[12.5px] leading-[1.65] text-[#e4e4e7]">
      <code>
        {lines.map((line, idx) => (
          <div key={idx} className="table-row">
            <span
              aria-hidden="true"
              className="table-cell select-none pr-5 text-right text-[11px] text-[#52545c]"
            >
              {idx + 1}
            </span>
            <span className="table-cell whitespace-pre">{tokenizeLine(line, lang)}</span>
          </div>
        ))}
      </code>
    </pre>
  )
}
