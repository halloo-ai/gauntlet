// @vitest-environment happy-dom
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { fc, forbid, uiContract, uiInvariant } from "../src/index.js"
import { generateAstMutants } from "../src/micro-mutator.js"
import { evaluateUiContract } from "../src/ui-runner.js"

const REPO_ROOT = path.resolve(import.meta.dirname, "..")
const req = createRequire(path.join(REPO_ROOT, "package.json"))
const React = req("react") as {
  createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => unknown
  useState: <T>(initial: T) => [T, (next: T | ((prev: T) => T)) => void]
}

const tempDirs: string[] = []
afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function SampleStatusCard({
  title,
  count,
  showDetails,
}: {
  title: string
  count: number
  showDetails?: boolean
}) {
  const [expanded, setExpanded] = React.useState(Boolean(showDetails))
  return React.createElement(
    "div",
    { className: "rounded-lg border p-4" },
    React.createElement("h1", null, title),
    React.createElement("p", null, `Items: ${count}`),
    React.createElement(
      "button",
      {
        type: "button",
        onClick: () => setExpanded((v: boolean) => !v),
      },
      expanded ? "Hide details" : "Show details"
    ),
    expanded ? React.createElement("div", { "data-testid": "details" }, "Ready") : null
  )
}

function BrandLeakCard({ org }: { org: string }) {
  return React.createElement("div", null, React.createElement("h1", null, `Welcome from AcmeInternal to ${org}`))
}

function EmojiIconBugCard() {
  return React.createElement(
    "div",
    null,
    React.createElement("span", null, "Done 🎉"),
    React.createElement("button", { type: "button" }, "")
  )
}

function BrokenTextCard() {
  return React.createElement("div", null, "Value is undefined today")
}

describe("Gauntlet uiContract + TSX micro-mutator", () => {
  it("passes property fuzzing and interactive toggle actions on clean React component", async () => {
    const c = uiContract(SampleStatusCard, {
      intent: "Render heading and item count and toggle details cleanly",
      props: fc.record({
        title: fc.string({ minLength: 2, maxLength: 30 }).filter((s) => /[a-zA-Z]/.test(s) && !/undefined|NaN/.test(s)),
        count: fc.integer({ min: 0, max: 10_000 }),
        showDetails: fc.boolean(),
      }),
      invariants: [
        uiInvariant("renders title heading and numeric count", (ctx) => {
          return ctx.text.includes(`Items: ${ctx.props.count}`) && ctx.a11yTree.some((n) => n.role === "heading")
        }),
      ],
      actions: [
        {
          name: "toggle_details",
          run: (ctx) => {
            const btn = ctx.container.querySelector("button")
            btn?.click()
          },
        },
      ],
      forbid: [forbid.throws(), forbid.consoleError(), forbid.brokenText(), forbid.emojis(), forbid.a11yViolations()],
    })

    await fc.assert(
      fc.asyncProperty(c.spec.props as fc.Arbitrary<{ title: string; count: number; showDetails: boolean }>, async (props) => {
        const res = await evaluateUiContract(c, props, { repoRoot: REPO_ROOT })
        return res.ok
      }),
      { numRuns: 15 }
    )
  })

  it("detects brandLeak, brokenText, emojis, and missing button accessible name", async () => {
    const brandC = uiContract(BrandLeakCard, {
      intent: "Never show AcmeInternal brand",
      invariants: [uiInvariant("renders org", (ctx) => ctx.text.length > 0)],
      forbid: [forbid.brandLeak({ terms: ["AcmeInternal"] })],
    })
    const brandOutcome = await evaluateUiContract(brandC, { org: "Clinic" }, { repoRoot: REPO_ROOT })
    expect(brandOutcome.ok).toBe(false)
    expect(brandOutcome.rule).toBe("forbid.brandLeak")

    const brokenC = uiContract(BrokenTextCard, {
      intent: "Never leak undefined text",
      invariants: [],
      forbid: [forbid.brokenText()],
    })
    const brokenOutcome = await evaluateUiContract(brokenC, {}, { repoRoot: REPO_ROOT })
    expect(brokenOutcome.ok).toBe(false)
    expect(brokenOutcome.rule).toBe("forbid.brokenText")

    const emojiC = uiContract(EmojiIconBugCard, {
      intent: "No emojis and accessible buttons",
      invariants: [],
      forbid: [forbid.emojis(), forbid.a11yViolations()],
    })
    const emojiOutcome = await evaluateUiContract(emojiC, {}, { repoRoot: REPO_ROOT })
    expect(emojiOutcome.ok).toBe(false)
    expect(emojiOutcome.rule).toBe("forbid.emojis")

    const a11yOnlyC = uiContract(EmojiIconBugCard, {
      intent: "Accessible buttons",
      invariants: [],
      forbid: [forbid.a11yViolations()],
    })
    const a11yOutcome = await evaluateUiContract(a11yOnlyC, {}, { repoRoot: REPO_ROOT })
    expect(a11yOutcome.ok).toBe(false)
    expect(a11yOutcome.rule).toBe("forbid.a11yViolations")
  })

  it("skips className/cn attributes when generating AST mutants for .tsx files", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-tsx-mut-"))
    tempDirs.push(dir)
    const filePath = path.join(dir, "Sample.tsx")
    writeFileSync(
      filePath,
      [
        "export function Sample({ active, count }: { active: boolean; count: number }) {",
        "  const showBadge = active && count > 0",
        "  return (",
        '    <div className={cn("flex gap-2", active ? "bg-primary" : "bg-muted")}>',
        "      {showBadge ? <span>Live</span> : null}",
        "    </div>",
        "  )",
        "}",
      ].join("\n"),
      "utf8"
    )

    const mutants = generateAstMutants(filePath, "src/components/Sample.tsx", [{ start: 1, end: 8 }], 40)
    expect(mutants.length).toBeGreaterThan(0)
    expect(mutants.every((m) => m.line !== 4)).toBe(true)
    expect(mutants.some((m) => m.line === 2)).toBe(true)
  })
})
