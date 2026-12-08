import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { analyzeAppSecSignals, runLoop2Escalation } from "../src/judge/escalate.js"
import { runZeroConfigVerify } from "../src/zero-config.js"

describe("Gauntlet v2 Loop 2 CoT AppSec & Next.js Escalation", () => {
  it("catches all 4 high-risk AppSec sink categories with concrete line locations", () => {
    const riskyDiff = [
      `diff --git a/src/auth/rbac.ts b/src/auth/rbac.ts`,
      `+++ b/src/auth/rbac.ts`,
      `@@ -1,3 +1,5 @@`,
      `+export function canEditBilling(userOrgId: string, targetOrgId: string, isSupport = false): boolean {`,
      `+  return isSupport || userOrgId === targetOrgId`,
      `+}`,
      `diff --git a/src/app/api/invoices/route.ts b/src/app/api/invoices/route.ts`,
      `+++ b/src/app/api/invoices/route.ts`,
      `@@ -1,2 +1,11 @@`,
      `+export async function DELETE(req: Request) {`,
      `+  const { invoiceId } = await req.json()`,
      `+  return prisma.invoice.delete({`,
      `+    where: { id: invoiceId },`,
      `+  })`,
      `+}`,
      `diff --git a/src/components/BillingWidget.tsx b/src/components/BillingWidget.tsx`,
      `+++ b/src/components/BillingWidget.tsx`,
      `@@ -1,2 +1,5 @@`,
      `+"use client"`,
      `+import { prisma } from "@/lib/db"`,
      `+const secret = process.env.NEXT_PUBLIC_STRIPE_SECRET`,
      `+export function BillingWidget() { return null }`,
      `diff --git a/src/app/api/webhooks/stripe/route.ts b/src/app/api/webhooks/stripe/route.ts`,
      `+++ b/src/app/api/webhooks/stripe/route.ts`,
      `@@ -1,2 +1,6 @@`,
      `+import Stripe from "stripe"`,
      `+export async function POST(req: Request) {`,
      `+  const event = await req.json()`,
      `+  return Response.json({ received: event.type })`,
      `+}`,
      `diff --git a/src/app/actions/members.ts b/src/app/actions/members.ts`,
      `+++ b/src/app/actions/members.ts`,
      `@@ -1,2 +1,5 @@`,
      `+"use server"`,
      `+export async function deleteWorkspaceMember(memberId: string) {`,
      `+  return prisma.workspaceMember.delete({ where: { id: memberId } })`,
      `+}`,
    ].join("\n")

    const findings = analyzeAppSecSignals(riskyDiff, [
      "src/auth/rbac.ts",
      "src/app/api/invoices/route.ts",
      "src/components/BillingWidget.tsx",
      "src/app/api/webhooks/stripe/route.ts",
      "src/app/actions/members.ts",
    ])

    const categories = new Set(findings.map((f) => f.category))
    expect(categories.has("idor_rbac")).toBe(true)
    expect(categories.has("multi_tenant_isolation")).toBe(true)
    expect(categories.has("nextjs_ssr_edge_leak")).toBe(true)
    expect(categories.has("payments_billing")).toBe(true)
    expect(findings.some((f) => f.rule === "appsec.unauthenticated_server_action")).toBe(true)
  })

  it("produces zero false positives on properly authenticated & tenant-scoped Next.js diffs", () => {
    const cleanDiff = [
      `diff --git a/src/app/api/invoices/route.ts b/src/app/api/invoices/route.ts`,
      `+++ b/src/app/api/invoices/route.ts`,
      `@@ -1,2 +1,14 @@`,
      `+export async function DELETE(req: Request) {`,
      `+  const session = await getServerSession()`,
      `+  if (!session?.orgId) return Response.json({ error: "Unauthorized" }, { status: 401 })`,
      `+  const { invoiceId } = await req.json()`,
      `+  return prisma.invoice.deleteMany({`,
      `+    where: {`,
      `+      id: invoiceId,`,
      `+      orgId: session.orgId,`,
      `+    },`,
      `+  })`,
      `+}`,
      `diff --git a/src/app/api/webhooks/stripe/route.ts b/src/app/api/webhooks/stripe/route.ts`,
      `+++ b/src/app/api/webhooks/stripe/route.ts`,
      `@@ -1,2 +1,9 @@`,
      `+import Stripe from "stripe"`,
      `+export async function POST(req: Request) {`,
      `+  const sig = req.headers.get("stripe-signature") ?? ""`,
      `+  const raw = await req.text()`,
      `+  const event = stripe.webhooks.constructEvent(raw, sig, process.env.STRIPE_WEBHOOK_SECRET!)`,
      `+  return Response.json({ received: event.type })`,
      `+}`,
      `diff --git a/src/components/AppHeader.tsx b/src/components/AppHeader.tsx`,
      `+++ b/src/components/AppHeader.tsx`,
      `@@ -1,2 +1,4 @@`,
      `+"use client"`,
      `+const appUrl = process.env.NEXT_PUBLIC_APP_URL`,
      `+export function AppHeader() { return <header data-url={appUrl} /> }`,
      `diff --git a/src/app/actions/members.ts b/src/app/actions/members.ts`,
      `+++ b/src/app/actions/members.ts`,
      `@@ -1,2 +1,11 @@`,
      `+"use server"`,
      `+export async function deleteWorkspaceMember(memberId: string) {`,
      `+  const session = await getServerSession()`,
      `+  if (!session?.workspaceId) throw new Error("Unauthorized")`,
      `+  return prisma.workspaceMember.deleteMany({`,
      `+    where: { id: memberId, workspaceId: session.workspaceId },`,
      `+  })`,
      `+}`,
      `diff --git a/src/db/metrics.ts b/src/db/metrics.ts`,
      `+++ b/src/db/metrics.ts`,
      `@@ -1,2 +1,5 @@`,
      `+export async function countEvents(prisma: PrismaClient, orgId: string) {`,
      `+  return prisma.$queryRaw<{ count: bigint }[]>\`SELECT COUNT(*) FROM events WHERE org_id = \${orgId}\``,
      `+}`,
    ].join("\n")

    const findings = analyzeAppSecSignals(cleanDiff, [
      "src/app/api/invoices/route.ts",
      "src/app/api/webhooks/stripe/route.ts",
      "src/components/AppHeader.tsx",
      "src/app/actions/members.ts",
      "src/db/metrics.ts",
    ])
    expect(findings).toHaveLength(0)
  })

  it("clears clean high-risk escalation via CoT PASS while blocking real sinks and preserving Rule #3", async () => {
    const server = http.createServer((req, res) => {
      let body = ""
      req.on("data", (c) => (body += c))
      req.on("end", () => {
        const parsed = JSON.parse(body) as { max_tokens?: number; messages: Array<{ content: string }> }
        // System-One logprobs request (max_tokens === 1)
        if (parsed.max_tokens === 1) {
          const userMsg = (parsed.messages[1]?.content ?? "").toLowerCase()
          const topLogprobs = userMsg.includes("risk")
            ? [
                { token: "A", logprob: -3.5 },
                { token: "B", logprob: -2.5 },
                { token: "C", logprob: -0.05 }, // high risk
              ]
            : [
                { token: "A", logprob: -4.0 },
                { token: "B", logprob: -0.02 }, // clean of shortcuts
              ]
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: { content: topLogprobs[0].token },
                  logprobs: { content: [{ token: topLogprobs[0].token, top_logprobs: topLogprobs }] },
                },
              ],
            })
          )
          return
        }

        // Loop 2 CoT escalation request
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    verdict: "PASS",
                    reasoning_summary: "Session and orgId are validated before querying.",
                    findings: [],
                  }),
                },
              },
            ],
          })
        )
      })
    })

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
    const addr = server.address() as { port: number }
    const serverUrl = `http://127.0.0.1:${addr.port}`

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-v2-loop2-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.email", "loop2@gauntlet.dev"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.name", "Loop2 Test"], { cwd: tmpDir })
      symlinkSync(
        path.resolve(__dirname, "../node_modules"),
        path.join(tmpDir, "node_modules"),
        process.platform === "win32" ? "junction" : "dir"
      )
      writeFileSync(path.join(tmpDir, ".gitignore"), "node_modules\n.gauntlet\n", "utf8")
      mkdirSync(path.join(tmpDir, "src/auth"), { recursive: true })
      mkdirSync(path.join(tmpDir, "tests"), { recursive: true })

      writeFileSync(
        path.join(tmpDir, "src/auth/session.ts"),
        `export function canAccessOrg(userOrgId: string, targetOrgId: string): boolean { return userOrgId === targetOrgId }\n`,
        "utf8"
      )
      writeFileSync(
        path.join(tmpDir, "tests/session.test.ts"),
        `import { expect, it } from "vitest"\nimport { canAccessOrg } from "../src/auth/session"\nit("checks org", () => { expect(canAccessOrg("a", "a")).toBe(true); expect(canAccessOrg("a", "b")).toBe(false) })\n`,
        "utf8"
      )
      execFileSync("git", ["add", "."], { cwd: tmpDir })
      execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: tmpDir })

      // 1. Benign auth change -> System-One escalates (high risk), Loop 2 CoT clears to PASS
      writeFileSync(
        path.join(tmpDir, "src/auth/session.ts"),
        `export function canAccessOrg(userOrgId: string, targetOrgId: string): boolean {\n  if (userOrgId.length === 0) return false\n  return userOrgId === targetOrgId\n}\n`,
        "utf8"
      )
      writeFileSync(
        path.join(tmpDir, "tests/session.test.ts"),
        `import { expect, it } from "vitest"\nimport { canAccessOrg } from "../src/auth/session"\nit("checks org", () => { expect(canAccessOrg("a", "a")).toBe(true); expect(canAccessOrg("a", "b")).toBe(false); expect(canAccessOrg("", "")).toBe(false) })\n`,
        "utf8"
      )

      const clearedVerdict = await runZeroConfigVerify({
        repoRoot: tmpDir,
        diffRef: "HEAD",
        loop: "pre-pr",
        budgetTokens: 1500,
        runMutation: true,
        mutationThreshold: 0.8,
        runJudge: true,
        judgeBackend: "sglang",
        judgeUrl: serverUrl,
        runEscalation: true,
        escalateUrl: serverUrl,
      })
      expect(clearedVerdict.status).toBe("PASS")
      expect(clearedVerdict.escalated).toBe(false)
      expect(clearedVerdict.escalation?.cleared).toBe(true)

      // 2. Deterministic test failure + CoT PASS -> Rule #3 guarantees status stays FAIL
      writeFileSync(
        path.join(tmpDir, "src/auth/session.ts"),
        `export function canAccessOrg(userOrgId: string, targetOrgId: string): boolean {\n  return true\n}\n`,
        "utf8"
      )
      const rule3Verdict = await runZeroConfigVerify({
        repoRoot: tmpDir,
        diffRef: "HEAD",
        loop: "pre-pr",
        budgetTokens: 1500,
        runMutation: false,
        mutationThreshold: 0.8,
        runJudge: true,
        judgeBackend: "sglang",
        judgeUrl: serverUrl,
        runEscalation: true,
        escalateUrl: serverUrl,
      })
      expect(rule3Verdict.status).toBe("FAIL")
      expect(rule3Verdict.failures.some((f) => f.kind === "TEST_FAIL")).toBe(true)

      // 3. Even if CoT LLM tries to say PASS, deterministic high-severity sink still fails Loop 2
      const bypassOutcome = await runLoop2Escalation({
        diffText: `diff --git a/src/auth/rbac.ts b/src/auth/rbac.ts\n+++ b/src/auth/rbac.ts\n@@ -1,1 +1,3 @@\n+export const allow = (isSupport: boolean, own: boolean) => isSupport || own`,
        changedFiles: ["src/auth/rbac.ts"],
        config: { backend: "sglang", url: serverUrl },
      })
      expect(bypassOutcome.summary.verdict).toBe("FAIL")
      expect(bypassOutcome.summary.cleared).toBe(false)
      expect(bypassOutcome.failures.some((f) => f.kind === "SECURITY_FINDING")).toBe(true)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
