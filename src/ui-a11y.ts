import type { A11yNode, UiForbidRule } from "./types.js"

const DEFAULT_JARGON_TERMS = ["Run #", "InternalError"]
const JARGON_REGEXES = [/\bSIP\b/, /\bSSE\b/, /\b[A-Z]{2,}_[A-Z0-9_]{2,}\b/]
const BROKEN_TEXT_REGEXES = [
  /(^|[^a-zA-Z0-9_])undefined([^a-zA-Z0-9_]|$)/,
  /(^|[^a-zA-Z0-9_])NaN([^a-zA-Z0-9_]|$)/,
  /\[object Object\]/,
]
const EMOJI_REGEX = /\p{Extended_Pictographic}/u

function normalizeSpace(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

function resolveAriaLabelledBy(root: HTMLElement, el: HTMLElement): string {
  const ids = el.getAttribute("aria-labelledby")
  if (!ids) return ""
  const doc = root.ownerDocument
  const parts: string[] = []
  for (const id of ids.split(/\s+/).filter(Boolean)) {
    const ref = doc?.getElementById(id)
    if (ref?.textContent) parts.push(normalizeSpace(ref.textContent))
  }
  return parts.join(" ")
}

function resolveForLabel(root: HTMLElement, el: HTMLElement): string {
  const id = el.getAttribute("id")
  if (!id || !root.ownerDocument) return ""
  const labels = root.ownerDocument.querySelectorAll("label[for]")
  for (const label of labels) {
    if (label.getAttribute("for") === id && label.textContent) {
      return normalizeSpace(label.textContent)
    }
  }
  const wrappingLabel = el.closest("label")
  if (wrappingLabel?.textContent) {
    return normalizeSpace(wrappingLabel.textContent)
  }
  return ""
}

export function accessibleNameOf(root: HTMLElement, el: HTMLElement): string {
  const ariaLabel = el.getAttribute("aria-label")
  if (ariaLabel?.trim()) return normalizeSpace(ariaLabel)

  const labelledBy = resolveAriaLabelledBy(root, el)
  if (labelledBy) return labelledBy

  const tag = el.tagName.toLowerCase()
  if (tag === "input" || tag === "select" || tag === "textarea") {
    const forLabel = resolveForLabel(root, el)
    if (forLabel) return forLabel
    const placeholder = el.getAttribute("placeholder")
    if (placeholder?.trim()) return normalizeSpace(placeholder)
  }

  if (tag === "img") {
    const alt = el.getAttribute("alt")
    if (alt?.trim()) return normalizeSpace(alt)
  }

  const title = el.getAttribute("title")
  const text = normalizeSpace(el.textContent ?? "")
  if (text) return text
  if (title?.trim()) return normalizeSpace(title)

  const imgAlt = el.querySelector("img[alt]")?.getAttribute("alt")
  if (imgAlt?.trim()) return normalizeSpace(imgAlt)

  return ""
}

function roleOf(el: HTMLElement): string | null {
  const explicit = el.getAttribute("role")
  if (explicit?.trim()) return explicit.trim().toLowerCase()
  const tag = el.tagName.toLowerCase()
  switch (tag) {
    case "button":
      return "button"
    case "a":
      return el.hasAttribute("href") ? "link" : null
    case "input": {
      const type = (el.getAttribute("type") ?? "text").toLowerCase()
      if (type === "checkbox") return "checkbox"
      if (type === "radio") return "radio"
      if (type === "submit" || type === "button" || type === "reset") return "button"
      return "textbox"
    }
    case "select":
      return "combobox"
    case "textarea":
      return "textbox"
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return "heading"
    case "th":
      return "columnheader"
    case "nav":
      return "navigation"
    case "main":
      return "main"
    default:
      return null
  }
}

export function extractA11yTree(root: HTMLElement): A11yNode[] {
  const nodes: A11yNode[] = []
  const candidates = root.querySelectorAll(
    "button, a[href], input, select, textarea, [role], h1, h2, h3, h4, h5, h6, th, nav, main"
  )

  for (const item of candidates) {
    const el = item as HTMLElement
    if (el.closest('[aria-hidden="true"]') || el.hasAttribute("hidden")) continue
    const role = roleOf(el)
    if (!role) continue

    const name = accessibleNameOf(root, el)
    const disabled =
      el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true" || undefined
    const href = el.tagName.toLowerCase() === "a" ? el.getAttribute("href") ?? undefined : undefined
    const ariaCurrent = el.getAttribute("aria-current") ?? undefined
    const ariaSort = el.getAttribute("aria-sort") ?? undefined

    nodes.push({
      role,
      name,
      ...(disabled ? { disabled: true } : {}),
      ...(href ? { href } : {}),
      ...(ariaCurrent ? { ariaCurrent } : {}),
      ...(ariaSort ? { ariaSort } : {}),
    })
  }

  return nodes
}

export function findBrokenText(text: string): string[] {
  const hits: string[] = []
  for (const re of BROKEN_TEXT_REGEXES) {
    const m = text.match(re)
    if (m) hits.push(m[0].trim())
  }
  return hits
}

export function findBrandLeaks(text: string, terms: string[] = []): string[] {
  const hits: string[] = []
  for (const term of terms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const re = new RegExp(`\\b${escaped}\\b`, "i")
    if (re.test(text)) hits.push(term)
  }
  return hits
}

export function findJargon(text: string, terms?: string[]): string[] {
  const hits: string[] = []
  const checkTerms = terms && terms.length > 0 ? terms : DEFAULT_JARGON_TERMS
  for (const term of checkTerms) {
    if (text.includes(term)) hits.push(term)
  }
  if (!terms) {
    for (const re of JARGON_REGEXES) {
      const m = text.match(re)
      if (m) hits.push(m[0])
    }
  }
  return [...new Set(hits)]
}

export function hasEmoji(text: string): string | null {
  const m = text.match(EMOJI_REGEX)
  return m ? m[0] : null
}

export function findA11yIssues(root: HTMLElement): string[] {
  const issues: string[] = []

  // 1. Buttons without accessible name (icon-only missing aria-label)
  for (const btn of root.querySelectorAll("button")) {
    const el = btn as HTMLElement
    if (el.closest('[aria-hidden="true"]')) continue
    if (!accessibleNameOf(root, el)) {
      issues.push("button missing accessible name")
      break
    }
  }

  // 2. Nested interactive elements (<button> inside <a> or <button>, <a> inside <button>)
  for (const nested of root.querySelectorAll("a button, button a, button button, a a")) {
    issues.push(`nested interactive element <${nested.tagName.toLowerCase()}>`)
    break
  }

  // 3. Images missing alt (unless aria-hidden="true")
  for (const img of root.querySelectorAll("img")) {
    if (img.closest('[aria-hidden="true"]')) continue
    if (!img.hasAttribute("alt")) {
      issues.push("img missing alt attribute")
      break
    }
  }

  // 4. Form inputs missing accessible label/placeholder/aria-label
  for (const field of root.querySelectorAll("input, select, textarea")) {
    const el = field as HTMLElement
    if (el.closest('[aria-hidden="true"]')) continue
    const type = (el.getAttribute("type") ?? "").toLowerCase()
    if (type === "hidden" || type === "submit" || type === "button" || type === "reset") continue
    if (!accessibleNameOf(root, el)) {
      issues.push(`${el.tagName.toLowerCase()} missing accessible label`)
      break
    }
  }

  return issues
}

export function checkUiForbidden(
  root: HTMLElement,
  rules: UiForbidRule[],
  consoleErrors: string[]
): { ok: true } | { ok: false; rule: string; detail: string } {
  const text = normalizeSpace(root.textContent ?? "")

  for (const rule of rules) {
    if (rule.kind === "consoleError" && consoleErrors.length > 0) {
      return {
        ok: false,
        rule: "forbid.consoleError",
        detail: consoleErrors[0],
      }
    }
    if (rule.kind === "brokenText") {
      const hits = findBrokenText(text)
      if (hits.length > 0) {
        return {
          ok: false,
          rule: "forbid.brokenText",
          detail: `Rendered broken text token(s): ${hits.join(", ")}`,
        }
      }
    }
    if (rule.kind === "brandLeak") {
      const leaks = findBrandLeaks(text, rule.terms)
      if (leaks.length > 0) {
        return {
          ok: false,
          rule: "forbid.brandLeak",
          detail: `Forbidden brand leak term(s) visible: ${leaks.join(", ")}`,
        }
      }
    }
    if (rule.kind === "jargon") {
      const hits = findJargon(text, rule.terms)
      if (hits.length > 0) {
        return {
          ok: false,
          rule: "forbid.jargon",
          detail: `Internal jargon visible in UI: ${hits.join(", ")}`,
        }
      }
    }
    if (rule.kind === "emojis") {
      const emoji = hasEmoji(text)
      if (emoji) {
        return {
          ok: false,
          rule: "forbid.emojis",
          detail: `Forbidden emoji "${emoji}" rendered in UI`,
        }
      }
    }
    if (rule.kind === "a11yViolations") {
      const issues = findA11yIssues(root)
      if (issues.length > 0) {
        return {
          ok: false,
          rule: "forbid.a11yViolations",
          detail: issues[0],
        }
      }
    }
  }

  return { ok: true }
}
