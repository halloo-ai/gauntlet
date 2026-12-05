import type { GauntletVerdict } from "./types.js"

const ANSI_REGEX = /\u001b\[[0-9;]*m/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "")
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/**
 * Safe JSON-compatible serializer that preserves edge values (-0, NaN, Infinity,
 * undefined, BigInt, Date, Error, and circular references) without throwing.
 */
export function safeSerialize(value: unknown, maxDepth = 6, maxStringLen = 240): unknown {
  const seen = new WeakSet<object>()

  function walk(val: unknown, depth: number): unknown {
    if (val === undefined) return "[undefined]"
    if (val === null) return null
    if (typeof val === "number") {
      if (Object.is(val, -0)) return "-0"
      if (Number.isNaN(val)) return "NaN"
      if (val === Infinity) return "Infinity"
      if (val === -Infinity) return "-Infinity"
      return val
    }
    if (typeof val === "bigint") return `${val.toString()}n`
    if (typeof val === "string") {
      return val.length > maxStringLen ? `${val.slice(0, maxStringLen)}…(+${val.length - maxStringLen} chars)` : val
    }
    if (typeof val === "boolean") return val
    if (typeof val === "function") return `[Function ${val.name || "anonymous"}]`
    if (typeof val === "symbol") return val.toString()

    if (val instanceof Date) {
      return Number.isNaN(val.getTime()) ? "Invalid Date" : val.toISOString()
    }
    if (val instanceof Error) {
      return { name: val.name, message: stripAnsi(val.message).slice(0, maxStringLen) }
    }
    if (val instanceof RegExp) {
      return val.toString()
    }

    if (typeof val === "object") {
      if (seen.has(val)) return "[Circular]"
      if (depth >= maxDepth) return Array.isArray(val) ? `[Array(${val.length})]` : "[Object]"
      seen.add(val)

      try {
        if (val instanceof Map) {
          const entries: Record<string, unknown> = {}
          let i = 0
          for (const [k, v] of val.entries()) {
            if (i++ >= 20) {
              entries["..."] = `(+${val.size - 20} entries)`
              break
            }
            entries[String(k)] = walk(v, depth + 1)
          }
          return { __map__: entries }
        }
        if (val instanceof Set) {
          const arr: unknown[] = []
          let i = 0
          for (const item of val.values()) {
            if (i++ >= 20) {
              arr.push(`(+${val.size - 20} items)`)
              break
            }
            arr.push(walk(item, depth + 1))
          }
          return { __set__: arr }
        }
        if (Array.isArray(val)) {
          const out: unknown[] = []
          const limit = Math.min(val.length, 25)
          for (let i = 0; i < limit; i++) {
            out.push(walk(val[i], depth + 1))
          }
          if (val.length > limit) out.push(`(+${val.length - limit} items)`)
          return out
        }

        const out: Record<string, unknown> = {}
        const keys = Object.keys(val as Record<string, unknown>)
        const limit = Math.min(keys.length, 30)
        for (let i = 0; i < limit; i++) {
          const key = keys[i]
          // Guard __proto__ property assignment on JSON-ready object
          Object.defineProperty(out, key, {
            value: walk((val as Record<string, unknown>)[key], depth + 1),
            enumerable: true,
            configurable: true,
            writable: true,
          })
        }
        if (keys.length > limit) {
          out["..."] = `(+${keys.length - limit} keys)`
        }
        return out
      } finally {
        seen.delete(val)
      }
    }

    return String(val)
  }

  return walk(value, 0)
}

export function deepClone<T>(value: T): T {
  const seen = new WeakMap<object, unknown>()

  function clone(val: unknown): unknown {
    if (val === null || typeof val !== "object") return val
    if (seen.has(val)) return seen.get(val)
    if (val instanceof Date) return new Date(val.getTime())
    if (val instanceof RegExp) return new RegExp(val.source, val.flags)
    if (val instanceof Map) {
      const m = new Map()
      seen.set(val, m)
      for (const [k, v] of val.entries()) m.set(clone(k), clone(v))
      return m
    }
    if (val instanceof Set) {
      const s = new Set()
      seen.set(val, s)
      for (const v of val.values()) s.add(clone(v))
      return s
    }
    if (Array.isArray(val)) {
      const arr: unknown[] = []
      seen.set(val, arr)
      for (let i = 0; i < val.length; i++) arr[i] = clone(val[i])
      return arr
    }

    const proto = Object.getPrototypeOf(val)
    const obj = proto === null ? Object.create(null) : {}
    seen.set(val, obj)
    for (const key of Reflect.ownKeys(val)) {
      if (typeof key === "symbol") continue
      const desc = Object.getOwnPropertyDescriptor(val, key)
      if (!desc || !desc.enumerable) continue
      Object.defineProperty(obj, key, {
        value: clone((val as Record<string, unknown>)[key]),
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
    return obj
  }

  return clone(value) as T
}

export function deepEqual(a: unknown, b: unknown): boolean {
  const pairs = new WeakMap<object, WeakSet<object>>()

  function eq(x: unknown, y: unknown): boolean {
    if (Object.is(x, y)) return true
    if (typeof x === "number" && typeof y === "number") {
      if (Number.isNaN(x) && Number.isNaN(y)) return true
      return false
    }
    if (x === null || y === null || typeof x !== "object" || typeof y !== "object") {
      return false
    }

    let seenY = pairs.get(x)
    if (seenY?.has(y)) return true
    if (!seenY) {
      seenY = new WeakSet()
      pairs.set(x, seenY)
    }
    seenY.add(y)

    if (x instanceof Date || y instanceof Date) {
      if (!(x instanceof Date && y instanceof Date)) return false
      const tx = x.getTime()
      const ty = y.getTime()
      return Number.isNaN(tx) && Number.isNaN(ty) ? true : tx === ty
    }
    if (x instanceof RegExp || y instanceof RegExp) {
      return x instanceof RegExp && y instanceof RegExp && x.source === y.source && x.flags === y.flags
    }
    if (x instanceof Map || y instanceof Map) {
      if (!(x instanceof Map && y instanceof Map) || x.size !== y.size) return false
      for (const [k, v] of x.entries()) {
        if (!y.has(k) || !eq(v, y.get(k))) return false
      }
      return true
    }
    if (x instanceof Set || y instanceof Set) {
      if (!(x instanceof Set && y instanceof Set) || x.size !== y.size) return false
      for (const v of x.values()) {
        if (!y.has(v)) return false
      }
      return true
    }
    if (Array.isArray(x) || Array.isArray(y)) {
      if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false
      for (let i = 0; i < x.length; i++) {
        if (!eq(x[i], y[i])) return false
      }
      return true
    }

    const keysX = Object.keys(x as Record<string, unknown>)
    const keysY = Object.keys(y as Record<string, unknown>)
    if (keysX.length !== keysY.length) return false
    for (const key of keysX) {
      if (!Object.prototype.hasOwnProperty.call(y, key)) return false
      if (!eq((x as Record<string, unknown>)[key], (y as Record<string, unknown>)[key])) return false
    }
    return true
  }

  return eq(a, b)
}

export function extractLocation(error: unknown, repoRoot: string, fallback = "unknown:0"): string {
  if (!(error instanceof Error) || !error.stack) return fallback
  const normalizedRoot = repoRoot.replace(/\\/g, "/")
  const lines = stripAnsi(error.stack).split("\n")
  for (const raw of lines) {
    const line = raw.trim()
    if (!line.startsWith("at ")) continue
    if (line.includes("node_modules") || line.includes("gauntlet/src") || line.includes("gauntlet/dist")) continue
    const match = line.match(/\(?((?:file:\/\/)?[^():\s]+\.[cm]?[jt]sx?):(\d+)(?::\d+)?\)?/)
    if (!match) continue
    let file = match[1].replace(/^file:\/\//, "").replace(/\\/g, "/")
    const lineNo = match[2]
    if (file.startsWith(normalizedRoot)) {
      file = file.slice(normalizedRoot.length).replace(/^\/+/, "")
    }
    return `${file}:${lineNo}`
  }
  return fallback
}

function truncateString(s: string, maxLen: number): string {
  return s.length <= maxLen ? s : `${s.slice(0, maxLen)}…`
}

/**
 * Formats a GauntletVerdict as compact JSON strictly within the requested token budget.
 */
export function formatVerdictWithinBudget(verdict: GauntletVerdict, budgetTokens = 2000): string {
  const maxChars = Math.max(256, budgetTokens * 4)
  const copy: GauntletVerdict = JSON.parse(JSON.stringify(verdict))

  let json = JSON.stringify(copy, null, 2)
  if (json.length <= maxChars) return json

  // Step 1: Switch to compact JSON without indentation
  json = JSON.stringify(copy)
  if (json.length <= maxChars) return json

  // Step 2: Trim surviving mutants
  if (copy.surviving_mutants && copy.surviving_mutants.length > 3) {
    copy.surviving_mutants = copy.surviving_mutants.slice(0, 3).map((m) => ({
      ...m,
      diff: truncateString(m.diff, 80),
    }))
    json = JSON.stringify(copy)
    if (json.length <= maxChars) return json
  }

  // Step 3: Truncate verbose fields inside failures & contract_diff
  if (copy.contract_diff && copy.contract_diff.length > 300) {
    copy.contract_diff = truncateString(copy.contract_diff, 300)
  }
  if (copy.uncovered_exports && copy.uncovered_exports.length > 5) {
    const extra = copy.uncovered_exports.length - 5
    copy.uncovered_exports = [...copy.uncovered_exports.slice(0, 5), `+${extra} more`]
  }
  copy.failures = copy.failures.map((f) => ({
    ...f,
    hint: truncateString(f.hint, 100),
    counterexample: safeSerialize(f.counterexample, 2, 60),
    got: safeSerialize(f.got, 2, 60),
    ...(f.old_got !== undefined ? { old_got: safeSerialize(f.old_got, 2, 60) } : {}),
  }))
  json = JSON.stringify(copy)
  if (json.length <= maxChars) return json

  // Step 4: Drop surviving_mutants & uncovered_exports details, keep counts/top failures
  delete copy.surviving_mutants
  delete copy.uncovered_exports
  const totalFailures = copy.failures.length
  while (copy.failures.length > 1 && JSON.stringify(copy).length > maxChars) {
    copy.failures.pop()
    copy.truncated_failures = totalFailures - copy.failures.length
  }

  json = JSON.stringify(copy)
  if (json.length <= maxChars) return json

  // Step 5: Extreme budget fallback for single oversized failure
  if (copy.failures.length === 1) {
    copy.failures[0] = {
      rule: truncateString(copy.failures[0].rule, 60),
      at: copy.failures[0].at,
      verdict: copy.failures[0].verdict,
      hint: truncateString(copy.failures[0].hint, 60),
      counterexample: truncateString(JSON.stringify(copy.failures[0].counterexample ?? null), 80),
    }
  }
  delete copy.contract_diff
  json = JSON.stringify(copy)
  return json.length <= maxChars ? json : json.slice(0, maxChars)
}
