import * as fc from "fast-check"

export interface HostileOptions {
  includeHostile?: boolean
}

const HOSTILE_NUMBERS: number[] = [
  0,
  -0,
  NaN,
  Infinity,
  -Infinity,
  -1,
  1,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
  Number.EPSILON,
  1e-12,
]

const SAFE_EDGE_NUMBERS: number[] = [
  0,
  -0,
  -1,
  1,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
  0.5,
  -0.5,
]

const HOSTILE_STRINGS: string[] = [
  "",
  " ",
  "\t\n\r",
  "\0",
  "a".repeat(2500),
  "مرحبا\u202eاختبار",
  "👩‍⚕️🩺💊",
  "e\u0301",
  "__proto__",
  "constructor",
  "prototype",
  "{{ 1 + 1 }}",
  "'; DROP TABLE users; --",
  "<script>alert(1)</script>",
  "null",
  "undefined",
]

export const VALID_TIMEZONES = [
  "Asia/Kolkata",
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Pacific/Auckland",
] as const

export const VALID_HHMM = [
  "00:00",
  "00:01",
  "08:00",
  "09:30",
  "10:00",
  "12:00",
  "18:59",
  "19:00",
  "21:00",
  "23:59",
] as const

export const HOSTILE_HHMM = ["24:00", "25:99", "9:00", "-01:00", "abc", "", "12:60"] as const

export const adversarial = {
  number(): fc.Arbitrary<number> {
    return fc.oneof(
      { weight: 5, arbitrary: fc.double() },
      { weight: 5, arbitrary: fc.constantFrom(...HOSTILE_NUMBERS) }
    )
  },

  safeNumber(): fc.Arbitrary<number> {
    return fc.oneof(
      { weight: 6, arbitrary: fc.double({ noNaN: true, noDefaultInfinity: true }) },
      { weight: 4, arbitrary: fc.constantFrom(...SAFE_EDGE_NUMBERS) }
    )
  },

  int(min = -100_000, max = 100_000): fc.Arbitrary<number> {
    return fc.oneof(
      { weight: 7, arbitrary: fc.integer({ min, max }) },
      { weight: 3, arbitrary: fc.constantFrom(min, 0, -1, 1, max) }
    )
  },

  string(): fc.Arbitrary<string> {
    return fc.oneof(
      { weight: 5, arbitrary: fc.string({ maxLength: 64 }) },
      { weight: 5, arbitrary: fc.constantFrom(...HOSTILE_STRINGS) }
    )
  },

  safeString(): fc.Arbitrary<string> {
    return fc.oneof(
      { weight: 7, arbitrary: fc.string({ minLength: 1, maxLength: 32 }) },
      { weight: 3, arbitrary: fc.constantFrom("a", "hello", "test_key", "lead_1", "مرحبا", "👩‍⚕️") }
    )
  },

  date(): fc.Arbitrary<Date> {
    const edgeTimestamps = [
      0,
      Date.UTC(2026, 2, 8, 6, 59, 59), // US DST spring forward
      Date.UTC(2026, 2, 8, 7, 30, 0),
      Date.UTC(2026, 10, 1, 5, 30, 0), // US DST fall back
      Date.UTC(2028, 1, 29, 12, 0, 0), // leap day
      Date.UTC(2026, 0, 1, 0, 0, 0),
      Date.UTC(2026, 11, 31, 23, 59, 59),
    ]
    return fc.oneof(
      {
        weight: 6,
        arbitrary: fc.date({
          min: new Date("2020-01-01T00:00:00.000Z"),
          max: new Date("2035-01-01T00:00:00.000Z"),
          noInvalidDate: true,
        }),
      },
      { weight: 4, arbitrary: fc.constantFrom(...edgeTimestamps).map((ms) => new Date(ms)) }
    )
  },

  hostileDate(): fc.Arbitrary<Date> {
    return fc.oneof(
      { weight: 7, arbitrary: adversarial.date() },
      { weight: 3, arbitrary: fc.constant(new Date(NaN)) }
    )
  },

  unknown(): fc.Arbitrary<unknown> {
    const circular: Record<string, unknown> = { name: "circular" }
    circular.self = circular
    const nullProto = Object.assign(Object.create(null), { key: "null_proto" })
    const protoKeyObj: Record<string, unknown> = {}
    Object.defineProperty(protoKeyObj, "__proto__", {
      value: { isAdmin: true },
      enumerable: true,
      configurable: true,
    })

    return fc.oneof(
      { weight: 3, arbitrary: fc.anything({ maxDepth: 2 }) },
      { weight: 3, arbitrary: fc.constantFrom(null, undefined, {}, [], nullProto, protoKeyObj, circular) },
      { weight: 2, arbitrary: adversarial.number() },
      { weight: 2, arbitrary: adversarial.string() }
    )
  },

  phone(opts?: HostileOptions): fc.Arbitrary<string> {
    const valid = fc.oneof(
      fc.constant("+919876543210"),
      fc.constant("+14155552671"),
      fc.constant("+442079460958"),
      fc.integer({ min: 7000000000, max: 9999999999 }).map((n) => `+91${n}`)
    )
    if (!opts?.includeHostile) return valid
    return fc.oneof(
      { weight: 6, arbitrary: valid },
      { weight: 4, arbitrary: fc.constantFrom("", " ", "+91", "0000000000", "abc", "+91 98765-43210") }
    )
  },

  timeZone(opts?: HostileOptions): fc.Arbitrary<string> {
    const valid = fc.constantFrom(...VALID_TIMEZONES)
    if (!opts?.includeHostile) return valid
    return fc.oneof(
      { weight: 8, arbitrary: valid },
      { weight: 2, arbitrary: fc.constantFrom("Invalid/Zone", "", "IST") }
    )
  },

  hhmm(opts?: HostileOptions): fc.Arbitrary<string> {
    const valid = fc.oneof(
      fc.constantFrom(...VALID_HHMM),
      fc
        .tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }))
        .map(([h, m]) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`)
    )
    if (!opts?.includeHostile) return valid
    return fc.oneof(
      { weight: 7, arbitrary: valid },
      { weight: 3, arbitrary: fc.constantFrom(...HOSTILE_HHMM) }
    )
  },
}

interface Zod4Def {
  type?: string
  checks?: Array<{ _zod?: { def?: { check?: string; minimum?: number; maximum?: number; value?: number } } }>
  shape?: Record<string, unknown>
  element?: unknown
  items?: unknown[]
  keyType?: unknown
  valueType?: unknown
  options?: unknown[]
  entries?: Record<string, unknown>
  values?: unknown[]
  innerType?: unknown
  in?: unknown
}

function getZodDef(schema: unknown): Zod4Def | null {
  if (!schema || typeof schema !== "object") return null
  const s = schema as { _zod?: { def?: Zod4Def } }
  return s._zod?.def ?? null
}

/**
 * Synthesizes a fast-check arbitrary from a Zod 4 schema.
 */
export function fromZod<T = unknown>(
  schema: { safeParse: (val: unknown) => { success: boolean; data?: T } },
  opts: { hostile?: boolean; maxDepth?: number } = {}
): fc.Arbitrary<T> {
  const maxDepth = opts.maxDepth ?? 4

  function build(node: unknown, depth: number): fc.Arbitrary<unknown> {
    if (depth > maxDepth) return fc.constant(undefined)
    const def = getZodDef(node)
    if (!def?.type) return adversarial.unknown()

    switch (def.type) {
      case "string":
        return opts.hostile ? adversarial.string() : adversarial.safeString()
      case "number": {
        let min = -10_000
        let max = 10_000
        let isInt = false
        for (const ch of def.checks ?? []) {
          const c = ch?._zod?.def
          if (!c) continue
          if (c.check === "number_format" || (c as { format?: string }).format === "safeint") isInt = true
          if (typeof c.minimum === "number") min = Math.max(min, c.minimum)
          if (typeof c.maximum === "number") max = Math.min(max, c.maximum)
          if (typeof c.value === "number" && c.check === "greater_than") min = Math.max(min, c.value)
          if (typeof c.value === "number" && c.check === "less_than") max = Math.min(max, c.value)
        }
        if (min > max) [min, max] = [max, min]
        if (opts.hostile) return adversarial.number()
        return isInt ? fc.integer({ min: Math.ceil(min), max: Math.floor(max) }) : fc.double({ min, max, noNaN: true })
      }
      case "boolean":
        return fc.boolean()
      case "date":
        return opts.hostile ? adversarial.hostileDate() : adversarial.date()
      case "literal": {
        const values = def.values ?? []
        return values.length > 0 ? fc.constantFrom(...values) : fc.constant(null)
      }
      case "enum": {
        const vals = def.entries ? Object.values(def.entries) : []
        return vals.length > 0 ? fc.constantFrom(...vals) : fc.string()
      }
      case "array":
        return fc.array(build(def.element, depth + 1), { minLength: 0, maxLength: 6 })
      case "tuple": {
        const items = def.items ?? []
        return items.length > 0 ? fc.tuple(...items.map((item) => build(item, depth + 1))) : fc.constant([])
      }
      case "object": {
        const shape = def.shape ?? {}
        const recordSpec: Record<string, fc.Arbitrary<unknown>> = {}
        for (const [k, v] of Object.entries(shape)) {
          recordSpec[k] = build(v, depth + 1)
        }
        return fc.record(recordSpec)
      }
      case "record":
        return fc.dictionary(
          build(def.keyType, depth + 1).map((k) => String(k)),
          build(def.valueType, depth + 1),
          { minKeys: 0, maxKeys: 5 }
        )
      case "union": {
        const options = def.options ?? []
        return options.length > 0
          ? fc.oneof(...options.map((opt) => build(opt, depth + 1)))
          : adversarial.unknown()
      }
      case "optional":
        return fc.option(build(def.innerType, depth + 1), { nil: undefined })
      case "nullable":
        return fc.option(build(def.innerType, depth + 1), { nil: null })
      case "default":
        return build(def.innerType, depth + 1)
      case "pipe":
        return build(def.in, depth + 1)
      case "unknown":
      case "any":
        return adversarial.unknown()
      default:
        return adversarial.unknown()
    }
  }

  const rawArb = build(schema, 0)
  if (opts.hostile) return rawArb as fc.Arbitrary<T>
  return rawArb.filter((v) => schema.safeParse(v).success) as fc.Arbitrary<T>
}
