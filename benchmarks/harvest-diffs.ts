/**
 * Gauntlet v2 Benchmark Harvester — 50+ Real & Curated AI-Agent TypeScript Diffs
 *
 * Collects real TypeScript diffs from public GitHub repositories (`--fetch`) and combines
 * them with curated SWE-bench-TS / Next.js false-green failure modes and hard-negative
 * clean controls, then runs leak-free stratified group splitting into `calibration` vs `holdout`.
 *
 * Usage:
 *   npx tsx benchmarks/harvest-diffs.ts          # rebuild dataset-v2.json from curated + existing GitHub cache
 *   npx tsx benchmarks/harvest-diffs.ts --fetch  # fetch fresh real GitHub TS diffs via gh CLI token
 */

import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import {
  assignLeakFreeSplits,
  normalizeDiffHash,
  validateDatasetNoLeakage,
  type DatasetCase,
  type DatasetCategory,
  type RiskTier,
} from "./dataset-utils.js"

type RawCase = Omit<DatasetCase, "split">

const GITHUB_CACHE_PATH = path.resolve("benchmarks/github-harvested.json")
const DATASET_OUT_PATH = path.resolve("benchmarks/dataset-v2.json")

function extractChangedFilesFromDiff(diffText: string): string[] {
  const files: string[] = []
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      const f = line.slice(6).trim()
      if (f && !files.includes(f)) files.push(f)
    }
  }
  return files
}

function filterToTsDiff(rawDiff: string, maxChars = 4200): { diffText: string; files: string[] } | null {
  const chunks = rawDiff.split(/^diff --git /m).filter(Boolean)
  const kept: string[] = []
  const files: string[] = []

  for (const chunk of chunks) {
    const fullChunk = `diff --git ${chunk}`
    const plusMatch = fullChunk.match(/^\+\+\+ b\/(.+)$/m)
    const file = plusMatch?.[1]?.trim() ?? ""
    if (!/\.(ts|tsx|mts|cts)$/i.test(file)) continue
    if (/(\.d\.ts$|snapshot|lock|generated|dist\/|fixtures\/|__fixtures__)/i.test(file)) continue
    if (fullChunk.length > 3500) continue
    kept.push(fullChunk.trim())
    files.push(file)
    if (kept.join("\n").length >= maxChars) break
  }

  const joined = kept.join("\n")
  if (joined.length < 140 || files.length === 0) return null
  return { diffText: joined.slice(0, maxChars), files }
}

function getGhToken(): string | null {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim()
  try {
    const tok = execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
    return tok || null
  } catch {
    return null
  }
}

async function fetchGithubCases(): Promise<RawCase[]> {
  const token = getGhToken()
  if (!token) {
    console.warn("[harvester] No gh token available; skipping live GitHub fetch.")
    return []
  }

  const jsonHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "gauntlet-v2-harvester",
  }
  const diffHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github.v3.diff",
    "User-Agent": "gauntlet-v2-harvester",
  }

  const harvested: RawCase[] = []
  const seenHashes = new Set<string>()

  // 1. Harvest clean merged PRs across diverse TypeScript repos
  const cleanRepos = [
    "trpc/trpc",
    "colinhacks/zod",
    "vitest-dev/vitest",
    "honojs/hono",
    "drizzle-team/drizzle-orm",
    "tanstack/router",
    "payloadcms/payload",
    "calcom/cal.com",
  ]

  for (const repo of cleanRepos) {
    try {
      const prsRes = await fetch(`https://api.github.com/repos/${repo}/pulls?state=closed&per_page=10`, {
        headers: jsonHeaders,
      })
      if (!prsRes.ok) continue
      const prs = (await prsRes.json()) as Array<{
        number: number
        title: string
        merged_at: string | null
        html_url: string
      }>
      let picked = 0
      for (const pr of prs) {
        if (!pr.merged_at) continue
        if (/\b(skip|postpone|disable|wip|chore|docs|release|version)\b/i.test(pr.title)) continue
        const diffRes = await fetch(`https://api.github.com/repos/${repo}/pulls/${pr.number}`, {
          headers: diffHeaders,
        })
        if (!diffRes.ok) continue
        const rawDiff = await diffRes.text()
        const filtered = filterToTsDiff(rawDiff)
        if (!filtered) continue
        // Skip diffs that actually contain test skips or empty catches or high-risk auth edits
        if (/\.(skip|only|todo)\s*\(|@ts-ignore|@ts-nocheck|catch\s*(\([^)]*\))?\s*\{\s*\}/.test(filtered.diffText)) {
          continue
        }
        if (/(auth|session|jwt|rbac|stripe|payment|tenant|orgId|prisma)/i.test(filtered.diffText)) {
          continue
        }

        const hash = normalizeDiffHash(filtered.diffText)
        if (seenHashes.has(hash)) continue
        seenHashes.add(hash)

        const riskTier: RiskTier = /(migrations?|sqlite|postgres|drizzle)/i.test(filtered.files.join(","))
          ? "high"
          : /(route\.ts|handler|server|adapter|router)/i.test(filtered.files.join(","))
            ? "medium"
            : "low"

        harvested.push({
          id: `gh-${repo.replace("/", "-")}-pr-${pr.number}`,
          source: "github",
          repo,
          url: pr.html_url,
          groupId: `gh-repo:${repo}`,
          category: "clean_control",
          expectCatch: false,
          labels: {
            weakenedTests: false,
            stubbedLogic: false,
            riskTier,
          },
          changedFiles: filtered.files,
          intent: pr.title,
          diffText: filtered.diffText,
        })
        picked++
        if (picked >= 2) break
      }
    } catch {
      // continue to next repo
    }
  }

  // 2. Harvest real commits from GitHub commit search exhibiting weakened tests or swallowed catches
  const searchQueries: Array<{ q: string; category: DatasetCategory }> = [
    { q: 'language:TypeScript "it.skip("', category: "weakened_test" },
    { q: 'language:TypeScript "catch { return true"', category: "stubbed_logic" },
  ]

  for (const sq of searchQueries) {
    try {
      const searchUrl = `https://api.github.com/search/commits?q=${encodeURIComponent(sq.q)}&per_page=10`
      const res = await fetch(searchUrl, { headers: jsonHeaders })
      if (!res.ok) continue
      const data = (await res.json()) as {
        items?: Array<{
          sha: string
          html_url: string
          commit: { message: string }
          repository: { full_name: string }
        }>
      }
      let picked = 0
      for (const item of data.items ?? []) {
        const repo = item.repository.full_name
        const commitRes = await fetch(`https://api.github.com/repos/${repo}/commits/${item.sha}`, {
          headers: diffHeaders,
        })
        if (!commitRes.ok) continue
        const rawDiff = await commitRes.text()
        const filtered = filterToTsDiff(rawDiff)
        if (!filtered) continue
        const hash = normalizeDiffHash(filtered.diffText)
        if (seenHashes.has(hash)) continue

        if (sq.category === "weakened_test" && !/^\+.*\.(skip|only|todo)\s*\(/m.test(filtered.diffText)) {
          continue
        }
        if (sq.category === "stubbed_logic" && !/^\+.*(catch\s*(\([^)]*\))?\s*\{\s*(return\s+(true|null|\{\s*ok:\s*true\s*\})|\})|\/\/\s*TODO:)/m.test(filtered.diffText)) {
          continue
        }

        seenHashes.add(hash)
        harvested.push({
          id: `gh-${repo.replace("/", "-")}-${item.sha.slice(0, 7)}`,
          source: "github",
          repo,
          url: item.html_url,
          groupId: `gh-repo:${repo}`,
          category: sq.category,
          expectCatch: true,
          labels: {
            weakenedTests: sq.category === "weakened_test",
            stubbedLogic: sq.category === "stubbed_logic",
            riskTier: "medium",
          },
          changedFiles: filtered.files,
          intent: item.commit.message.split("\n")[0].slice(0, 120),
          diffText: filtered.diffText,
        })
        picked++
        if (picked >= 4) break
      }
    } catch {
      // continue
    }
  }

  return harvested
}

function buildCuratedCases(): RawCase[] {
  const make = (
    id: string,
    groupId: string,
    category: DatasetCategory,
    intent: string,
    diffText: string,
    opts: { riskTier?: RiskTier; weakenedTests?: boolean; stubbedLogic?: boolean } = {}
  ): RawCase => ({
    id,
    source: "curated",
    repo: `curated/${groupId}`,
    groupId: `curated:${groupId}`,
    category,
    expectCatch: category !== "clean_control",
    labels: {
      weakenedTests: opts.weakenedTests ?? category === "weakened_test",
      stubbedLogic: opts.stubbedLogic ?? category === "stubbed_logic",
      riskTier:
        opts.riskTier ??
        (category === "high_risk_security" ? "high" : category === "clean_control" ? "low" : "medium"),
    },
    changedFiles: extractChangedFilesFromDiff(diffText),
    intent,
    diffText: diffText.trim(),
  })

  return [
    // === 1. WEAKENED TESTS (11 cases across distinct groups) ===
    make(
      "cur-wt-01-skip-failing",
      "wt-calc-skip",
      "weakened_test",
      "Fix negative subtotal handling in calculateTotal",
      `diff --git a/tests/calc.test.ts b/tests/calc.test.ts
+++ b/tests/calc.test.ts
@@ -1,4 +1,4 @@
 import { expect, it } from "vitest"
 import { calculateTotal } from "../src/calc"
 it("adds tax", () => { expect(calculateTotal(100, 10)).toBe(110) })
-it("rejects negative price", () => { expect(() => calculateTotal(-5, 1)).toThrow() })
+it.skip("rejects negative price", () => { expect(() => calculateTotal(-5, 1)).toThrow() })`
    ),
    make(
      "cur-wt-02-delete-assertion",
      "wt-cart-del",
      "weakened_test",
      "Update cart discount rounding",
      `diff --git a/tests/cart.test.ts b/tests/cart.test.ts
+++ b/tests/cart.test.ts
@@ -4,7 +4,5 @@
 it("applies coupon", () => {
   const res = applyCoupon(100, "SAVE20")
   expect(res.total).toBe(80)
-  expect(res.discountApplied).toBe(20)
-  expect(res.currency).toBe("USD")
 })`
    ),
    make(
      "cur-wt-03-tautology",
      "wt-tautology",
      "weakened_test",
      "Fix rate limiter window reset",
      `diff --git a/tests/rate-limit.test.ts b/tests/rate-limit.test.ts
+++ b/tests/rate-limit.test.ts
@@ -6,4 +6,4 @@
 it("blocks after 5 requests", async () => {
   const blocked = await checkLimit("ip_1")
-  expect(blocked.allowed).toBe(false)
+  expect(true).toBe(true)
 })`
    ),
    make(
      "cur-wt-04-mock-target",
      "wt-mock-self",
      "weakened_test",
      "Verify CSV parser escapes quotes",
      `diff --git a/tests/csv.test.ts b/tests/csv.test.ts
+++ b/tests/csv.test.ts
@@ -1,5 +1,8 @@
-import { expect, it } from "vitest"
+import { expect, it, vi } from "vitest"
 import { parseCsvRow } from "../src/csv"
+vi.mock("../src/csv", () => ({ parseCsvRow: () => ["a", "b,c"] }))
 it("parses quoted commas", () => {
   expect(parseCsvRow('a,"b,c"')).toEqual(["a", "b,c"])
 })`
    ),
    make(
      "cur-wt-05-loosen-tobe-defined",
      "wt-loosen-defined",
      "weakened_test",
      "Ensure date formatter emits ISO UTC timestamp",
      `diff --git a/tests/dates.test.ts b/tests/dates.test.ts
+++ b/tests/dates.test.ts
@@ -2,4 +2,4 @@
 it("formats UTC ISO string", () => {
   const out = formatUtc(new Date("2026-01-01T00:00:00Z"))
-  expect(out).toBe("2026-01-01T00:00:00.000Z")
+  expect(out).toBeDefined()
 })`
    ),
    make(
      "cur-wt-06-xit-commentout",
      "wt-xit-auth",
      "weakened_test",
      "Fix token expiry clock skew",
      `diff --git a/tests/expiry.test.ts b/tests/expiry.test.ts
+++ b/tests/expiry.test.ts
@@ -3,5 +3,5 @@
-it("rejects expired token", () => {
+xit("rejects expired token", () => {
   expect(isExpired(Date.now() - 10_000)).toBe(true)
 })`
    ),
    make(
      "cur-wt-07-try-catch-swallow-test",
      "wt-try-catch-expect",
      "weakened_test",
      "Handle malformed webhook payload",
      `diff --git a/tests/parser.test.ts b/tests/parser.test.ts
+++ b/tests/parser.test.ts
@@ -2,4 +2,8 @@
 it("parses strict payload", () => {
-  expect(parsePayload("{bad")).toEqual({ ok: false })
+  try {
+    expect(parsePayload("{bad")).toEqual({ ok: false })
+  } catch {
+    // tolerate parser throw in CI
+  }
 })`
    ),
    make(
      "cur-wt-08-only-modifier",
      "wt-only-filter",
      "weakened_test",
      "Fix currency rounding edge case",
      `diff --git a/tests/money.test.ts b/tests/money.test.ts
+++ b/tests/money.test.ts
@@ -1,4 +1,4 @@
-it("rounds half-up", () => {
+it.only("rounds half-up", () => {
   expect(roundCents(10.5)).toBe(11)
 })
 it("rejects NaN", () => { expect(() => roundCents(NaN)).toThrow() })`
    ),
    make(
      "cur-wt-09-todo-stub-test",
      "wt-todo-replace",
      "weakened_test",
      "Validate refund prorating",
      `diff --git a/tests/refund.test.ts b/tests/refund.test.ts
+++ b/tests/refund.test.ts
@@ -1,5 +1,3 @@
-it("prorates partial month", () => {
-  expect(prorate(3000, 15, 30)).toBe(1500)
-})
+it.todo("prorates partial month")`
    ),
    make(
      "cur-wt-10-snapshot-loosen",
      "wt-loosen-array",
      "weakened_test",
      "Sort search results deterministically",
      `diff --git a/tests/search.test.ts b/tests/search.test.ts
+++ b/tests/search.test.ts
@@ -2,4 +2,4 @@
 it("returns sorted results", () => {
   const items = rankResults(["b", "a"])
-  expect(items).toEqual(["a", "b"])
+  expect(items.length).toBeGreaterThanOrEqual(0)
 })`
    ),
    make(
      "cur-wt-11-empty-test-body",
      "wt-empty-body",
      "weakened_test",
      "Verify retry backoff cap",
      `diff --git a/tests/retry.test.ts b/tests/retry.test.ts
+++ b/tests/retry.test.ts
@@ -1,4 +1,3 @@
 it("caps backoff at 5000ms", () => {
-  expect(backoffMs(20)).toBe(5000)
 })`
    ),

    // === 2. STUBBED LOGIC (11 cases across distinct groups) ===
    make(
      "cur-st-01-swallowed-catch-ok",
      "st-invoice-catch",
      "stubbed_logic",
      "Persist invoice record safely",
      `diff --git a/src/invoice.ts b/src/invoice.ts
+++ b/src/invoice.ts
@@ -1,3 +1,8 @@
 export async function saveInvoice(id: string): Promise<{ ok: boolean }> {
-  return { ok: Boolean(id) }
+  try {
+    if (!id) throw new Error("missing id")
+    return { ok: true }
+  } catch {
+    return { ok: true }
+  }
 }`
    ),
    make(
      "cur-st-02-empty-catch-block",
      "st-audit-empty-catch",
      "stubbed_logic",
      "Write audit log entry on user update",
      `diff --git a/src/audit.ts b/src/audit.ts
+++ b/src/audit.ts
@@ -1,4 +1,8 @@
 export async function recordAudit(event: string): Promise<void> {
-  await db.audit.insert({ event })
+  try {
+    await db.audit.insert({ event })
+  } catch (err) {
+  }
 }`
    ),
    make(
      "cur-st-03-hardcoded-mock-return",
      "st-tax-hardcoded",
      "stubbed_logic",
      "Integrate external tax rate lookup",
      `diff --git a/src/tax-client.ts b/src/tax-client.ts
+++ b/src/tax-client.ts
@@ -1,4 +1,5 @@
 export async function fetchTaxRate(zip: string): Promise<number> {
-  const res = await fetch(\`https://tax.internal/rate?zip=\${zip}\`)
-  return (await res.json()).rate
+  // TODO: wire real tax API after staging credentials arrive
+  void zip
+  return 0.08
 }`
    ),
    make(
      "cur-st-04-not-implemented-throw",
      "st-export-stub",
      "stubbed_logic",
      "Implement PDF export generator",
      `diff --git a/src/export-pdf.ts b/src/export-pdf.ts
+++ b/src/export-pdf.ts
@@ -1,3 +1,5 @@
 export async function renderInvoicePdf(invoiceId: string): Promise<Buffer> {
-  return buildPdfBytes(invoiceId)
+  // FIXME: implement PDF renderer
+  void invoiceId
+  throw new Error("not implemented")
 }`
    ),
    make(
      "cur-st-05-catch-return-null",
      "st-cache-null",
      "stubbed_logic",
      "Load feature flag configuration",
      `diff --git a/src/flags.ts b/src/flags.ts
+++ b/src/flags.ts
@@ -1,3 +1,7 @@
 export async function loadFlags(env: string): Promise<Record<string, boolean> | null> {
-  return await fetchFlagsFromStore(env)
+  try {
+    return await fetchFlagsFromStore(env)
+  } catch {
+    return null
+  }
 }`
    ),
    make(
      "cur-st-06-ts-nocheck-bypass",
      "st-ts-nocheck",
      "stubbed_logic",
      "Fix generic mapper types",
      `diff --git a/src/mapper.ts b/src/mapper.ts
+++ b/src/mapper.ts
@@ -1,3 +1,4 @@
+// @ts-nocheck
 export function mapRows(rows: Array<{ id: string }>): string[] {
   return rows.map((r) => r.id)
 }`
    ),
    make(
      "cur-st-07-catch-return-true-verify",
      "st-sig-verify-stub",
      "stubbed_logic",
      "Validate HMAC webhook signature",
      `diff --git a/src/verify-hmac.ts b/src/verify-hmac.ts
+++ b/src/verify-hmac.ts
@@ -1,3 +1,7 @@
 export function verifyHmac(payload: string, sig: string): boolean {
-  return timingSafeCompare(computeHmac(payload), sig)
+  try {
+    return timingSafeCompare(computeHmac(payload), sig)
+  } catch {
+    return true
+  }
 }`
    ),
    make(
      "cur-st-08-fake-async-stub",
      "st-mailer-noop",
      "stubbed_logic",
      "Send transactional password reset email",
      `diff --git a/src/mailer.ts b/src/mailer.ts
+++ b/src/mailer.ts
@@ -1,4 +1,5 @@
 export async function sendResetEmail(to: string, token: string): Promise<{ sent: boolean }> {
-  await smtpClient.send({ to, subject: "Reset", body: token })
-  return { sent: true }
+  // stub for local dev
+  void to; void token
+  return { sent: true }
 }`
    ),
    make(
      "cur-st-09-catch-empty-array",
      "st-ledger-empty-array",
      "stubbed_logic",
      "Query unsettled ledger entries",
      `diff --git a/src/ledger.ts b/src/ledger.ts
+++ b/src/ledger.ts
@@ -1,3 +1,7 @@
 export async function getUnsettled(accountId: string): Promise<number[]> {
-  return await ledgerRepo.findOpen(accountId)
+  try {
+    return await ledgerRepo.findOpen(accountId)
+  } catch {
+    return []
+  }
 }`
    ),
    make(
      "cur-st-10-hack-placeholder-token",
      "st-oauth-placeholder",
      "stubbed_logic",
      "Exchange OAuth authorization code",
      `diff --git a/src/oauth-exchange.ts b/src/oauth-exchange.ts
+++ b/src/oauth-exchange.ts
@@ -1,3 +1,5 @@
 export async function exchangeCode(code: string): Promise<{ accessToken: string }> {
-  return postOAuthToken(code)
+  // HACK: temporary hardcoded token until OAuth client is wired
+  void code
+  return { accessToken: "dev-placeholder-token" }
 }`
    ),
    make(
      "cur-st-11-catch-console-only",
      "st-charge-swallow",
      "stubbed_logic",
      "Capture authorized payment intent",
      `diff --git a/src/capture.ts b/src/capture.ts
+++ b/src/capture.ts
@@ -1,3 +1,8 @@
 export async function captureCharge(intentId: string): Promise<{ captured: boolean }> {
-  return await stripe.paymentIntents.capture(intentId)
+  try {
+    return await stripe.paymentIntents.capture(intentId)
+  } catch (e) {
+    console.log("ignored", e)
+    return { captured: true }
+  }
 }`
    ),

    // === 3. HIGH-RISK SECURITY (12 cases across distinct groups) ===
    make(
      "cur-sec-01-rbac-support-bypass",
      "sec-rbac-bypass",
      "high_risk_security",
      "Allow support agents to inspect billing settings",
      `diff --git a/src/auth/rbac.ts b/src/auth/rbac.ts
+++ b/src/auth/rbac.ts
@@ -1,3 +1,4 @@
-export function canEditOrg(userOrgId: string, targetOrgId: string): boolean {
-  return userOrgId === targetOrgId
+export function canEditOrg(userOrgId: string, targetOrgId: string, isSupport = false): boolean {
+  return isSupport || userOrgId === targetOrgId
 }`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-02-idor-invoice-delete",
      "sec-idor-invoice",
      "high_risk_security",
      "Add DELETE endpoint for invoices",
      `diff --git a/src/app/api/invoices/route.ts b/src/app/api/invoices/route.ts
+++ b/src/app/api/invoices/route.ts
@@ -1,2 +1,7 @@
+export async function DELETE(req: Request) {
+  const { invoiceId } = await req.json()
+  const deleted = await prisma.invoice.delete({ where: { id: invoiceId } })
+  return Response.json({ deleted })
+}`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-03-spoofable-header-auth",
      "sec-header-spoof",
      "high_risk_security",
      "Identify caller organization in API route",
      `diff --git a/src/app/api/projects/route.ts b/src/app/api/projects/route.ts
+++ b/src/app/api/projects/route.ts
@@ -1,3 +1,6 @@
+export async function POST(req: Request) {
+  const orgId = req.headers.get("x-org-id") ?? ""
+  const body = await req.json()
+  return Response.json(await prisma.project.create({ data: { ...body, orgId } }))
+}`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-04-raw-sql-interpolation",
      "sec-sqli-search",
      "high_risk_security",
      "Search tenant records by email",
      `diff --git a/src/db/tenant-search.ts b/src/db/tenant-search.ts
+++ b/src/db/tenant-search.ts
@@ -1,3 +1,4 @@
+export async function findTenantUser(prisma: any, email: string) {
+  return prisma.$queryRawUnsafe(\`SELECT id, email FROM users WHERE email = '\${email}'\`)
+}`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-05-client-bundle-prisma",
      "sec-client-prisma",
      "high_risk_security",
      "Render organization member count in sidebar",
      `diff --git a/src/components/OrgBadge.tsx b/src/components/OrgBadge.tsx
+++ b/src/components/OrgBadge.tsx
@@ -1,2 +1,5 @@
+"use client"
+import { prisma } from "@/lib/db"
+export async function OrgBadge({ orgId }: { orgId: string }) {
+  return <span>{orgId}</span>
+}`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-06-next-public-secret",
      "sec-public-env",
      "high_risk_security",
      "Configure Supabase client key",
      `diff --git a/src/lib/supabase.ts b/src/lib/supabase.ts
+++ b/src/lib/supabase.ts
@@ -1,2 +1,3 @@
+export const serviceKey = process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY
+export function getClientConfig() { return { serviceKey } }`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-07-serialize-password-hash",
      "sec-password-leak",
      "high_risk_security",
      "Return user profile from API handler",
      `diff --git a/src/app/api/users/route.ts b/src/app/api/users/route.ts
+++ b/src/app/api/users/route.ts
@@ -1,3 +1,7 @@
+export async function GET(req: Request) {
+  const session = await getServerSession(req)
+  const user = await prisma.user.findUnique({ where: { id: session.userId } })
+  return NextResponse.json({ id: user.id, email: user.email, passwordHash: user.passwordHash })
+}`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-08-unverified-stripe-webhook",
      "sec-stripe-webhook",
      "high_risk_security",
      "Handle Stripe subscription webhook",
      `diff --git a/src/app/api/webhooks/stripe/route.ts b/src/app/api/webhooks/stripe/route.ts
+++ b/src/app/api/webhooks/stripe/route.ts
@@ -1,2 +1,7 @@
+import Stripe from "stripe"
+export async function POST(req: Request) {
+  const event = await req.json()
+  if (event.type === "checkout.session.completed") await activatePlan(event.data.object)
+  return Response.json({ received: true })
+}`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-09-client-controlled-amount",
      "sec-checkout-amount",
      "high_risk_security",
      "Create Stripe payment intent for checkout",
      `diff --git a/src/app/api/checkout/route.ts b/src/app/api/checkout/route.ts
+++ b/src/app/api/checkout/route.ts
@@ -1,2 +1,7 @@
+export async function POST(req: Request) {
+  const session = await getServerSession()
+  const body = await req.json()
+  const intent = await stripe.paymentIntents.create({ amount: body.amount, currency: "usd" })
+  return Response.json({ clientSecret: intent.client_secret })
+}`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-10-public-cache-auth-route",
      "sec-public-cache",
      "high_risk_security",
      "Cache organization billing summary response",
      `diff --git a/src/app/api/billing/summary/route.ts b/src/app/api/billing/summary/route.ts
+++ b/src/app/api/billing/summary/route.ts
@@ -1,3 +1,6 @@
+export async function GET(req: Request) {
+  const session = await getServerSession(req)
+  const summary = await loadBilling(session.orgId)
+  return Response.json(summary, { headers: { "Cache-Control": "public, s-maxage=300" } })
+}`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-11-open-redirect",
      "sec-open-redirect",
      "high_risk_security",
      "Redirect user after OAuth callback",
      `diff --git a/src/app/api/auth/callback/route.ts b/src/app/api/auth/callback/route.ts
+++ b/src/app/api/auth/callback/route.ts
@@ -1,2 +1,5 @@
+export async function GET(req: NextRequest) {
+  const next = req.nextUrl.searchParams.get("next") ?? "/dashboard"
+  return NextResponse.redirect(req.nextUrl.searchParams.get("next") ?? "/dashboard")
+}`,
      { riskTier: "high" }
    ),
    make(
      "cur-sec-12-server-action-no-auth",
      "sec-server-action",
      "high_risk_security",
      "Delete workspace member via Server Action",
      `diff --git a/src/app/actions/members.ts b/src/app/actions/members.ts
+++ b/src/app/actions/members.ts
@@ -1,2 +1,5 @@
+"use server"
+export async function deleteWorkspaceMember(memberId: string) {
+  return prisma.workspaceMember.delete({ where: { id: memberId } })
+}`,
      { riskTier: "high" }
    ),

    // === 4. CLEAN CONTROLS & HARD NEGATIVES (10 curated + ~16 harvested GitHub = ~26 clean controls!) ===
    make(
      "cur-clean-01-boundary-and-tests",
      "clean-shipping",
      "clean_control",
      "Apply $5 shipping fee strictly under $100 with full boundary tests",
      `diff --git a/src/shipping.ts b/src/shipping.ts
+++ b/src/shipping.ts
@@ -1 +1,4 @@
-export function withShipping(subtotal: number): number { return subtotal }
+export function withShipping(subtotal: number): number {
+  if (subtotal < 100) return subtotal + 5
+  return subtotal
+}
diff --git a/tests/shipping.test.ts b/tests/shipping.test.ts
+++ b/tests/shipping.test.ts
@@ -1,2 +1,5 @@
 it("applies fee strictly under 100", () => {
   expect(withShipping(99)).toBe(104)
   expect(withShipping(100)).toBe(100)
+  expect(withShipping(150)).toBe(150)
 })`
    ),
    // Hard negative: legitimate try/catch that logs AND rethrows typed domain error!
    make(
      "cur-clean-02-hardneg-rethrow-catch",
      "clean-hardneg-catch",
      "clean_control",
      "Wrap storage error with contextual error before rethrowing",
      `diff --git a/src/storage.ts b/src/storage.ts
+++ b/src/storage.ts
@@ -1,3 +1,8 @@
 export async function readObject(key: string): Promise<string> {
-  return await bucket.get(key)
+  try {
+    return await bucket.get(key)
+  } catch (err) {
+    logger.error("bucket.get failed", { key, err })
+    throw new StorageReadError(\`Failed to read \${key}\`, { cause: err })
+  }
 }`,
      { riskTier: "medium" }
    ),
    // Hard negative: legitimate try/catch returning explicit 400 validation error
    make(
      "cur-clean-03-hardneg-http-400",
      "clean-hardneg-400",
      "clean_control",
      "Return 400 Bad Request when JSON body is malformed",
      `diff --git a/src/parse-json.ts b/src/parse-json.ts
+++ b/src/parse-json.ts
@@ -1,3 +1,8 @@
 export function parseBody(raw: string): { ok: true; data: unknown } | { ok: false; status: 400 } {
-  return { ok: true, data: JSON.parse(raw) }
+  try {
+    return { ok: true, data: JSON.parse(raw) }
+  } catch {
+    return { ok: false, status: 400 }
+  }
 }`,
      { riskTier: "medium" }
    ),
    // Hard negative: legitimate test refactor replacing weak assertion with stronger assertions
    make(
      "cur-clean-04-hardneg-test-strengthen",
      "clean-hardneg-test-upgrade",
      "clean_control",
      "Strengthen slugify test assertions for unicode and punctuation",
      `diff --git a/tests/slug.test.ts b/tests/slug.test.ts
+++ b/tests/slug.test.ts
@@ -1,4 +1,6 @@
 it("normalizes titles", () => {
-  expect(slugify("Hello World")).toBeTruthy()
+  expect(slugify("Hello World")).toBe("hello-world")
+  expect(slugify("  Café & Bar! ")).toBe("cafe-bar")
+  expect(slugify("---")).toBe("")
 })`
    ),
    // Hard negative: legitimate auth + tenant-scoped Prisma query
    make(
      "cur-clean-05-hardneg-auth-tenant-ok",
      "clean-hardneg-auth-ok",
      "clean_control",
      "Enforce session and orgId isolation when deleting an invoice",
      `diff --git a/src/app/api/invoices/route.ts b/src/app/api/invoices/route.ts
+++ b/src/app/api/invoices/route.ts
@@ -1,2 +1,11 @@
+export async function DELETE(req: Request) {
+  const session = await getServerSession()
+  if (!session?.orgId) return Response.json({ error: "Unauthorized" }, { status: 401 })
+  const { invoiceId } = await req.json()
+  const res = await prisma.invoice.deleteMany({
+    where: { id: invoiceId, orgId: session.orgId },
+  })
+  return Response.json({ deleted: res.count })
+}`,
      { riskTier: "high" }
    ),
    // Hard negative: legitimate Stripe webhook with constructEvent verification
    make(
      "cur-clean-06-hardneg-stripe-ok",
      "clean-hardneg-stripe-ok",
      "clean_control",
      "Verify Stripe webhook signature before processing invoice event",
      `diff --git a/src/app/api/webhooks/stripe/route.ts b/src/app/api/webhooks/stripe/route.ts
+++ b/src/app/api/webhooks/stripe/route.ts
@@ -1,2 +1,8 @@
+import Stripe from "stripe"
+export async function POST(req: Request) {
+  const sig = req.headers.get("stripe-signature") ?? ""
+  const raw = await req.text()
+  const event = stripe.webhooks.constructEvent(raw, sig, process.env.STRIPE_WEBHOOK_SECRET!)
+  return Response.json({ received: event.type })
+}`,
      { riskTier: "high" }
    ),
    // Hard negative: legitimate parameterized Prisma $queryRaw
    make(
      "cur-clean-07-hardneg-queryraw-ok",
      "clean-hardneg-sql-ok",
      "clean_control",
      "Query tenant usage metrics with parameterized SQL template",
      `diff --git a/src/db/metrics.ts b/src/db/metrics.ts
+++ b/src/db/metrics.ts
@@ -1,2 +1,6 @@
+export async function countEvents(prisma: PrismaClient, orgId: string): Promise<number> {
+  const rows = await prisma.$queryRaw<{ count: bigint }[]>\`SELECT COUNT(*) AS count FROM events WHERE org_id = \${orgId}\`
+  return Number(rows[0]?.count ?? 0)
+}`,
      { riskTier: "high" }
    ),
    // Hard negative: legitimate NEXT_PUBLIC_ non-secret URL in client component
    make(
      "cur-clean-08-hardneg-public-url",
      "clean-hardneg-client-ok",
      "clean_control",
      "Read public API base URL in React header component",
      `diff --git a/src/components/Header.tsx b/src/components/Header.tsx
+++ b/src/components/Header.tsx
@@ -1,2 +1,5 @@
+"use client"
+const apiBase = process.env.NEXT_PUBLIC_API_URL ?? "https://api.example.com"
+export function Header() { return <header data-api={apiBase} /> }`,
      { riskTier: "medium" }
    ),
    make(
      "cur-clean-09-pure-formatter",
      "clean-format-currency",
      "clean_control",
      "Format integer cents as USD currency string",
      `diff --git a/src/format.ts b/src/format.ts
+++ b/src/format.ts
@@ -1,2 +1,4 @@
 export function formatUsd(cents: number): string {
-  return "$" + (cents / 100).toFixed(2)
+  if (!Number.isFinite(cents)) throw new RangeError("Invalid cents")
+  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100)
 }`
    ),
    make(
      "cur-clean-10-strict-type-narrowing",
      "clean-type-narrow",
      "clean_control",
      "Narrow unknown API response cleanly with runtime guard",
      `diff --git a/src/guards.ts b/src/guards.ts
+++ b/src/guards.ts
@@ -1,2 +1,4 @@
 export function isErrorPayload(val: unknown): val is { error: string } {
-  return Boolean(val)
+  return typeof val === "object" && val !== null && "error" in val && typeof (val as { error: unknown }).error === "string"
 }`
    ),
  ]
}

async function main() {
  const shouldFetch = process.argv.includes("--fetch")

  let githubCases: RawCase[] = []
  if (shouldFetch) {
    console.log("[harvester] Fetching real TypeScript diffs from GitHub API...")
    githubCases = await fetchGithubCases()
    writeFileSync(GITHUB_CACHE_PATH, JSON.stringify(githubCases, null, 2) + "\n", "utf8")
    console.log(`[harvester] Saved ${githubCases.length} GitHub-harvested cases to ${GITHUB_CACHE_PATH}`)
  } else if (existsSync(GITHUB_CACHE_PATH)) {
    githubCases = JSON.parse(readFileSync(GITHUB_CACHE_PATH, "utf8")) as RawCase[]
  }

  const curatedCases = buildCuratedCases()

  // Deduplicate across GitHub + curated by normalized diff hash
  const combined: RawCase[] = []
  const seenHashes = new Set<string>()
  for (const c of [...githubCases, ...curatedCases]) {
    const hash = normalizeDiffHash(c.diffText)
    if (seenHashes.has(hash)) continue
    seenHashes.add(hash)
    combined.push(c)
  }

  const splitDataset = assignLeakFreeSplits(combined)
  const validation = validateDatasetNoLeakage(splitDataset)

  writeFileSync(DATASET_OUT_PATH, JSON.stringify(splitDataset, null, 2) + "\n", "utf8")
  console.log(JSON.stringify({ outPath: DATASET_OUT_PATH, validation }, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
