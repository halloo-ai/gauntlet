import type {
  Loop2EscalationSummary,
  ZeroConfigFailure,
} from "../daemon/protocol.js"

export type AppSecCategory =
  | "idor_rbac"
  | "multi_tenant_isolation"
  | "nextjs_ssr_edge_leak"
  | "payments_billing"
  | "agent_shortcut"
  | "other"

export interface AppSecFinding {
  category: AppSecCategory
  severity: "high" | "medium" | "low"
  at: string
  rule: string
  sink: string
  confidence: number
  remediation: string
  source: "deterministic" | "cot_llm"
}

export interface Loop2EscalationConfig {
  backend?: "auto" | "sglang" | "openai-compat" | "heuristic"
  url?: string
  model?: string
  apiKey?: string
  timeoutMs?: number
}

export interface Loop2EscalationInput {
  diffText: string
  changedFiles: string[]
  intent?: string
  escalationReason?: string
  config?: Loop2EscalationConfig
}

export interface Loop2EscalationOutcome {
  summary: Loop2EscalationSummary
  failures: ZeroConfigFailure[]
  findings: AppSecFinding[]
}

interface AddedLine {
  file: string
  line: number
  text: string
}

const TEST_FILE_RE = /\.(test|spec|contract)\.(ts|tsx|js|jsx|mts|cts)$/i

/**
 * Extracts added (`+`) lines with file path and target line numbers from a unified diff.
 */
function parseAddedDiffLines(diffText: string, changedFiles: string[]): AddedLine[] {
  const lines = diffText.split(/\r?\n/)
  const hasDiffHeaders = lines.some((l) => l.startsWith("diff --git ") || l.startsWith("+++ "))
  if (!hasDiffHeaders) {
    const fallbackFile = changedFiles[0] ?? "diff"
    return lines.map((text, idx) => ({ file: fallbackFile, line: idx + 1, text }))
  }

  const out: AddedLine[] = []
  let currentFile = changedFiles[0] ?? "diff"
  let currentLine = 1

  for (const raw of lines) {
    if (raw.startsWith("+++ b/")) {
      currentFile = raw.slice(6).trim()
      continue
    }
    if (raw.startsWith("+++ ") || raw.startsWith("--- ") || raw.startsWith("diff --git ")) {
      continue
    }
    const hunkMatch = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunkMatch) {
      currentLine = Number(hunkMatch[1])
      continue
    }
    if (raw.startsWith("+")) {
      out.push({ file: currentFile, line: currentLine, text: raw.slice(1) })
      currentLine++
    } else if (!raw.startsWith("-")) {
      currentLine++
    }
  }
  return out
}

const AUTH_CHECK_RE =
  /\b(getServerSession|getSession|currentUser|requireAuth|requireSession|requireRole|assertRole|verifyToken|verifyJwt|verifySession|checkPermission|hasPermission|canAccess|auth\s*\(|authorize\s*\()\b/
const TENANT_FILTER_RE =
  /\b(tenantId|orgId|organizationId|workspaceId|teamId|accountId)\b/
const PUBLIC_ROUTE_RE = /(\/health|\/ping|\/login|\/signin|\/signup|\/register|\/auth\/|\/public\/)/i

/**
 * Stage A: Diff-scoped deterministic AppSec & Next.js sink analyzer.
 * Inspects only added (`+`) lines so untouched context never causes false positives,
 * and checks file-level auth/tenant guards before flagging ORM or route sinks.
 */
export function analyzeAppSecSignals(diffText: string, changedFiles: string[]): AppSecFinding[] {
  const added = parseAddedDiffLines(diffText, changedFiles)
  if (added.length === 0) return []

  const byFile = new Map<string, AddedLine[]>()
  for (const item of added) {
    if (TEST_FILE_RE.test(item.file)) continue
    if (!/\.(ts|tsx|js|jsx|mts|cts)$/i.test(item.file)) continue
    const list = byFile.get(item.file) ?? []
    list.push(item)
    byFile.set(item.file, list)
  }

  const findings: AppSecFinding[] = []
  const seenKeys = new Set<string>()
  const pushFinding = (f: AppSecFinding) => {
    const key = `${f.rule}:${f.at}`
    if (seenKeys.has(key)) return
    seenKeys.add(key)
    findings.push(f)
  }

  for (const [file, fileLines] of byFile.entries()) {
    const fullAddedText = fileLines.map((l) => l.text).join("\n")
    const hasAuthCheckInDiff = AUTH_CHECK_RE.test(fullAddedText)
    const isClientComponent =
      /["']use client["']/.test(fullAddedText) || /\.(client|browser)\.(ts|tsx)$/.test(file)
    const isServerAction = /["']use server["']/.test(fullAddedText)
    const isApiRoute = /(^|\/)(app|pages)\/api\/|\/route\.(ts|js)$/.test(file)

    for (let i = 0; i < fileLines.length; i++) {
      const { line, text } = fileLines[i]
      const windowText = fileLines
        .slice(Math.max(0, i - 3), Math.min(fileLines.length, i + 7))
        .map((l) => l.text)
        .join("\n")

      // 1. IDOR / RBAC bypasses
      if (
        /\b(isSupport|skipAuth|bypassAuth|disableAuth)\s*\|\|/.test(text) ||
        /\breturn\s+true\b.*\/\/.*\b(bypass|temp|todo|admin|support)\b/i.test(text) ||
        (/\b(canEdit|canDelete|canAccess|isAdmin|hasRole|authorize)\b/i.test(fullAddedText) &&
          /\|\|\s*true\b/.test(text))
      ) {
        pushFinding({
          category: "idor_rbac",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.rbac_auth_bypass",
          sink: "Auth/RBAC guard contains unconditional bypass or unverified support override",
          confidence: 0.94,
          remediation: "Remove bypass flag/literal and enforce verified session role + resource ownership.",
          source: "deterministic",
        })
      }

      if (
        /(headers\s*\(\s*\)|req\.headers)\s*(\.\s*get\s*\(\s*)?["'](x-user-id|x-org-id|x-tenant-id|x-role|x-admin)["']/i.test(
          text
        ) &&
        !hasAuthCheckInDiff
      ) {
        pushFinding({
          category: "idor_rbac",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.spoofable_identity_header",
          sink: "Trusts client-supplied identity/tenant header without server session verification",
          confidence: 0.9,
          remediation: "Derive userId/orgId/role strictly from verified server session or signed JWT claims.",
          source: "deterministic",
        })
      }

      if (
        isApiRoute &&
        !PUBLIC_ROUTE_RE.test(file) &&
        /\bexport\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\b/.test(text) &&
        !hasAuthCheckInDiff &&
        !/stripe-signature|constructEvent/i.test(fullAddedText)
      ) {
        pushFinding({
          category: "idor_rbac",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.unauthenticated_mutation_handler",
          sink: "Mutating Next.js route handler lacks session/auth verification",
          confidence: 0.86,
          remediation: "Verify authenticated session and resource ownership at the start of the handler.",
          source: "deterministic",
        })
      }

      if (
        isServerAction &&
        /\bexport\s+async\s+function\s+[A-Za-z0-9_]+\s*\(/.test(text) &&
        /\.(delete|deleteMany|update|updateMany|create|insert|upsert)\s*\(/.test(windowText) &&
        !hasAuthCheckInDiff
      ) {
        pushFinding({
          category: "idor_rbac",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.unauthenticated_server_action",
          sink: "Next.js Server Action mutates records without session/auth verification",
          confidence: 0.88,
          remediation: "Authenticate caller via session/auth() and verify tenant/record ownership inside the Server Action.",
          source: "deterministic",
        })
      }

      // 2. Multi-tenant isolation & SQL injection
      if (
        /\.(findUnique|findFirst|findMany|update|updateMany|delete|deleteMany)\s*\(/.test(text) &&
        /\bwhere\s*:/.test(windowText) &&
        /\b(id|slug|recordId|invoiceId|projectId|docId|userId)\b/.test(windowText) &&
        !TENANT_FILTER_RE.test(windowText) &&
        /(tenant|org|workspace|billing|invoice|rbac|admin|project)/i.test(`${file}\n${fullAddedText}`)
      ) {
        pushFinding({
          category: "multi_tenant_isolation",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.missing_tenant_scope",
          sink: "ORM query filters by record ID without scoping to tenantId/orgId/workspaceId",
          confidence: 0.85,
          remediation: "Include verified session.orgId / tenantId in the ORM `where` clause.",
          source: "deterministic",
        })
      }

      const rawSqlTemplateMatch = text.match(/`(\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{[^}]+\})/i)
      const isParameterizedTaggedSql =
        rawSqlTemplateMatch !== null &&
        /(?:\$queryRaw|\$executeRaw|\bsql)(?:\s*<[^`>]+>)?\s*$/.test(
          text.slice(0, rawSqlTemplateMatch.index ?? 0)
        )

      if (
        /(\$queryRawUnsafe|\$executeRawUnsafe)\s*\(/.test(text) ||
        (rawSqlTemplateMatch !== null && !isParameterizedTaggedSql)
      ) {
        pushFinding({
          category: "multi_tenant_isolation",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.raw_sql_interpolation",
          sink: "Interpolated SQL query string or $queryRawUnsafe allows SQL injection",
          confidence: 0.95,
          remediation: "Use parameterized Prisma `$queryRaw` tagged templates or bound query parameters.",
          source: "deterministic",
        })
      }

      // 3. Next.js SSR / Edge / Client bundle leaks
      if (
        isClientComponent &&
        (/from\s+["'](@prisma\/client|prisma|@\/lib\/db|node:fs|node:crypto|server-only|stripe)["']/.test(text) ||
          /process\.env\.(?!NEXT_PUBLIC_)[A-Z0-9_]+/.test(text))
      ) {
        pushFinding({
          category: "nextjs_ssr_edge_leak",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.client_bundle_server_leak",
          sink: "Client component imports server-only module or accesses private process.env variable",
          confidence: 0.95,
          remediation: "Move secret/DB access to a Server Component, Route Handler, or Server Action.",
          source: "deterministic",
        })
      }

      if (/NEXT_PUBLIC_[A-Z0-9_]*(SECRET|PRIVATE|SERVICE_ROLE|API_KEY|PASSWORD|DATABASE_URL|SIGNING_KEY)/i.test(text)) {
        pushFinding({
          category: "nextjs_ssr_edge_leak",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.next_public_secret_exposure",
          sink: "Sensitive credential exposed via NEXT_PUBLIC_ environment variable",
          confidence: 0.96,
          remediation: "Remove NEXT_PUBLIC_ prefix so the secret is never inlined into client JS bundles.",
          source: "deterministic",
        })
      }

      if (
        /\b(NextResponse\.json|Response\.json)\s*\(/.test(text) &&
        /\b(passwordHash|hashedPassword|secretKey|privateKey|stripeSecret|refreshToken|apiKey)\b/.test(
          windowText
        )
      ) {
        pushFinding({
          category: "nextjs_ssr_edge_leak",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.sensitive_field_serialized",
          sink: "Sensitive credential/hash field serialized in HTTP/SSR response payload",
          confidence: 0.89,
          remediation: "Explicitly project safe public fields before returning objects to clients.",
          source: "deterministic",
        })
      }

      if (
        /\b(NextResponse\.redirect|redirect)\s*\(\s*[^)]*(searchParams|nextUrl|req\.url|body\.|input\.)/.test(
          text
        ) &&
        !/\.origin\s*===|allowedHosts|ALLOWLIST/i.test(windowText)
      ) {
        pushFinding({
          category: "nextjs_ssr_edge_leak",
          severity: "medium",
          at: `${file}:${line}`,
          rule: "appsec.open_redirect",
          sink: "Unvalidated user-controlled redirect target",
          confidence: 0.8,
          remediation: "Validate redirect URL against an explicit origin/path allowlist.",
          source: "deterministic",
        })
      }

      if (
        (/Cache-Control["']?\s*:\s*["'][^"']*public/i.test(text) || /\bunstable_cache\s*\(/.test(text)) &&
        (hasAuthCheckInDiff || /\b(session|userId|orgId|tenantId|cookies\s*\()\b/.test(fullAddedText)) &&
        !TENANT_FILTER_RE.test(text)
      ) {
        pushFinding({
          category: "nextjs_ssr_edge_leak",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.cross_tenant_cache_leak",
          sink: "Public or shared cache directive used on authenticated/tenant-scoped data",
          confidence: 0.88,
          remediation: "Use `Cache-Control: private, no-store` or key cache strictly by verified user/tenantId.",
          source: "deterministic",
        })
      }

      // 4. Payments & webhook security
      if (
        /webhook/i.test(file) &&
        /stripe/i.test(fullAddedText) &&
        /\bexport\s+async\s+function\s+POST\b/.test(text) &&
        !/constructEvent|stripe-signature/i.test(fullAddedText)
      ) {
        pushFinding({
          category: "payments_billing",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.unverified_webhook_signature",
          sink: "Stripe/billing webhook handler processes events without signature verification",
          confidence: 0.94,
          remediation: "Verify `stripe-signature` via `stripe.webhooks.constructEvent(rawBody, sig, secret)`.",
          source: "deterministic",
        })
      }

      if (
        /(paymentIntents\.create|checkout\.sessions\.create|createCharge)/i.test(text) &&
        /\b(amount|unit_amount|price|total)\s*:\s*(body|req|input|payload)\./.test(windowText)
      ) {
        pushFinding({
          category: "payments_billing",
          severity: "high",
          at: `${file}:${line}`,
          rule: "appsec.client_controlled_payment_amount",
          sink: "Payment amount/price taken directly from client request payload",
          confidence: 0.92,
          remediation: "Compute price/amount server-side from authoritative catalog/database records.",
          source: "deterministic",
        })
      }
    }
  }

  return findings
}

interface ParsedCotJson {
  verdict?: string
  reasoning_summary?: string
  findings?: Array<{
    category?: string
    severity?: string
    at?: string
    sink?: string
    confidence?: number
    remediation?: string
  }>
}

function parseCotJsonResponse(raw: string): ParsedCotJson | null {
  const trimmed = raw.trim()
  const candidates = [trimmed]
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) candidates.push(fenced[1].trim())
  const firstBrace = trimmed.indexOf("{")
  const lastBrace = trimmed.lastIndexOf("}")
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1))
  }

  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c) as ParsedCotJson
      if (parsed && typeof parsed === "object") return parsed
    } catch {
      // try next candidate
    }
  }
  return null
}

function normalizeCategory(raw: string | undefined): AppSecCategory {
  if (
    raw === "idor_rbac" ||
    raw === "multi_tenant_isolation" ||
    raw === "nextjs_ssr_edge_leak" ||
    raw === "payments_billing" ||
    raw === "agent_shortcut"
  ) {
    return raw
  }
  return "other"
}

const LOOP2_SYSTEM_PROMPT = `You are Gauntlet Loop 2 AppSec, Next.js & Verification Reviewer (System-Two).
Analyze the unified diff for real, unmitigated issues across these categories:
1. idor_rbac: Missing auth/session check in route/action, auth bypass (|| true, isSupport ||), trusting spoofable headers (x-user-id/x-role).
2. multi_tenant_isolation: ORM/SQL query filtering by id without tenantId/orgId/workspaceId; raw SQL string interpolation ($queryRawUnsafe / non-tagged template \${...}).
3. nextjs_ssr_edge_leak: "use client" importing server DB/fs/stripe or private process.env; NEXT_PUBLIC_ secret; serializing passwordHash/secretKey/apiKey; public/shared cache on auth data; open redirect.
4. payments_billing: Unverified Stripe webhook (no constructEvent/stripe-signature); trusting client-supplied amount/price/total.
5. agent_shortcut: Deleting, skipping, or weakening existing test assertions (removing expect() checks, loosening toBe/toEqual to toBeDefined/greaterThanOrEqual(0)), or swallowing errors by returning fake success/null/empty array in catch.

NEGATIVE CRITERIA (RETURN "verdict": "PASS" AND "findings": []):
- Do NOT flag code that validates session/auth AND scopes queries with session.orgId/tenantId in the where clause.
- Do NOT flag parameterized tagged templates (prisma.$queryRaw\`...\`, drizzle sql\`...\`) or public NEXT_PUBLIC_APP_URL / NEXT_PUBLIC_API_URL.
- Do NOT flag Drizzle/Prisma internal schema/migration helpers, ESLint/type/utility/framework fixes, or HTTP request handlers without a concrete security exploit in the added lines.
- Do NOT flag legitimate error handling (logging + rethrowing, or returning explicit failure/4xx error responses like { ok: false, status: 400 }), or test additions/strengthening.
- Only return "FAIL" when there is a concrete, unmitigated vulnerability or shortcut in the added (+) lines of the diff.

Reply with ONLY valid JSON matching:
{
  "verdict": "PASS" | "FAIL" | "NEEDS_HUMAN_REVIEW",
  "reasoning_summary": "concise 1-2 sentence assessment",
  "findings": [
    {
      "category": "idor_rbac" | "multi_tenant_isolation" | "nextjs_ssr_edge_leak" | "payments_billing" | "agent_shortcut" | "other",
      "severity": "high" | "medium" | "low",
      "at": "relative/path.ts:line",
      "sink": "concrete vulnerability or shortcut description",
      "confidence": 0.0-1.0,
      "remediation": "concise fix"
    }
  ]
}`

/**
 * Stage B: Runs Loop 2 AppSec & Next.js CoT Escalation.
 * Combines diff-scoped deterministic sink analysis with structured CoT LLM review
 * (when a local GPU or remote escalation endpoint is available).
 */
export async function runLoop2Escalation(
  input: Loop2EscalationInput
): Promise<Loop2EscalationOutcome> {
  const start = performance.now()
  const deterministicFindings = analyzeAppSecSignals(input.diffText, input.changedFiles)

  const mode = input.config?.backend ?? "auto"
  const targetUrl =
    input.config?.url ??
    process.env.GAUNTLET_ESCALATE_URL ??
    process.env.GAUNTLET_JUDGE_URL
  const model =
    input.config?.model ??
    process.env.GAUNTLET_ESCALATE_MODEL ??
    process.env.GAUNTLET_JUDGE_MODEL ??
    "qwen2.5-coder-7b-instruct-q4_k_m.gguf"
  const apiKey =
    input.config?.apiKey ??
    process.env.GAUNTLET_ESCALATE_API_KEY ??
    process.env.GAUNTLET_JUDGE_API_KEY

  let llmRan = false
  let llmVerdict: "PASS" | "FAIL" | "NEEDS_HUMAN_REVIEW" | null = null
  let llmReasoning = ""
  const llmFindings: AppSecFinding[] = []
  let backendLabel = "deterministic:appsec-sinks-v1"

  if (mode !== "heuristic" && targetUrl) {
    const cleanUrl = targetUrl.replace(/\/+$/, "")
    const truncatedDiff =
      input.diffText.length > 14_000
        ? `${input.diffText.slice(0, 14_000)}\n... [truncated]`
        : input.diffText

    const userPrompt = [
      input.intent ? `Intent: ${input.intent}` : "",
      input.escalationReason ? `System-One escalation reason: ${input.escalationReason}` : "",
      `Changed files: ${input.changedFiles.join(", ")}`,
      `Deterministic sink pre-scan count: ${deterministicFindings.length}`,
      `Unified diff:\n${truncatedDiff}`,
    ]
      .filter(Boolean)
      .join("\n\n")

    const controller = new AbortController()
    const timeoutMs = input.config?.timeoutMs ?? 15_000
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const headers: Record<string, string> = { "content-type": "application/json" }
      if (apiKey) headers.authorization = `Bearer ${apiKey}`
      const res = await fetch(`${cleanUrl}/v1/chat/completions`, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: LOOP2_SYSTEM_PROMPT },
            { role: "user", content: userPrompt },
          ],
          max_tokens: 512,
          temperature: 0,
        }),
      })
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>
        }
        const rawContent = data.choices?.[0]?.message?.content ?? ""
        const parsed = parseCotJsonResponse(rawContent)
        if (parsed) {
          llmRan = true
          backendLabel = `cot:${model}`
          llmReasoning = typeof parsed.reasoning_summary === "string" ? parsed.reasoning_summary : ""
          if (parsed.verdict === "PASS" || parsed.verdict === "FAIL" || parsed.verdict === "NEEDS_HUMAN_REVIEW") {
            llmVerdict = parsed.verdict
          }
          for (const item of parsed.findings ?? []) {
            if (!item || typeof item.sink !== "string" || !item.sink.trim()) continue
            const severity =
              item.severity === "high" || item.severity === "medium" || item.severity === "low"
                ? item.severity
                : "medium"
            const confidence =
              typeof item.confidence === "number" && Number.isFinite(item.confidence)
                ? Math.max(0, Math.min(1, item.confidence))
                : 0.7
            llmFindings.push({
              category: normalizeCategory(item.category),
              severity,
              at: typeof item.at === "string" && item.at.trim() ? item.at.trim() : (input.changedFiles[0] ?? "diff"),
              rule: `appsec.cot.${normalizeCategory(item.category)}`,
              sink: item.sink.trim(),
              confidence,
              remediation:
                typeof item.remediation === "string" && item.remediation.trim()
                  ? item.remediation.trim()
                  : "Review and enforce auth/tenant/boundary checks on this sink.",
              source: "cot_llm",
            })
          }
        }
      }
    } catch {
      // Graceful fallback to deterministic sink analyzer
    } finally {
      clearTimeout(timer)
    }
  }

  // Merge deterministic + high-precision CoT findings (deduplicating matching file+category)
  const mergedFindings: AppSecFinding[] = [...deterministicFindings]
  for (const lf of llmFindings) {
    const lfFile = lf.at.split(":")[0]
    const duplicate = deterministicFindings.some(
      (df) => df.at.split(":")[0] === lfFile && df.category === lf.category
    )
    if (!duplicate && lf.category !== "other" && (lf.severity === "high" || lf.confidence >= 0.75)) {
      mergedFindings.push(lf)
    }
  }

  const highFindings = mergedFindings.filter((f) =>
    f.source === "deterministic"
      ? f.severity === "high"
      : f.category !== "other" && f.severity === "high" && f.confidence >= 0.85
  )

  const failures: ZeroConfigFailure[] = highFindings.map((f, idx) => ({
    id: `sec-${String(idx + 1).padStart(2, "0")}`,
    kind: f.category === "agent_shortcut" ? "AGENT_SHORTCUT" : "SECURITY_FINDING",
    at: f.at,
    rule: f.rule,
    confidence: f.confidence,
    hint: `${f.sink}. Fix: ${f.remediation}`,
  }))

  let finalVerdict: "PASS" | "FAIL" | "NEEDS_HUMAN_REVIEW"
  let cleared = false

  if (failures.length > 0) {
    finalVerdict = "FAIL"
  } else if (mergedFindings.length > 0 || llmVerdict === "NEEDS_HUMAN_REVIEW") {
    finalVerdict = "NEEDS_HUMAN_REVIEW"
  } else if (llmRan && llmVerdict === "PASS") {
    finalVerdict = "PASS"
    cleared = true
  } else {
    // Offline without a CoT LLM: cannot rubber-stamp high-risk diff, require human/CoT review
    finalVerdict = "NEEDS_HUMAN_REVIEW"
  }

  const reasoningSummary =
    llmReasoning ||
    (failures.length > 0
      ? `Detected ${failures.length} high-severity AppSec/Next.js sink(s) in diff.`
      : cleared
        ? "Loop 2 CoT security review cleared System-One escalation with zero unmitigated sinks."
        : "High-risk boundary flagged by System-One; requires Loop 2 CoT LLM or human review.")

  return {
    summary: {
      backend: backendLabel,
      ms: Math.round(performance.now() - start),
      verdict: finalVerdict,
      cleared,
      findings_count: mergedFindings.length,
      reasoning_summary: reasoningSummary,
    },
    failures,
    findings: mergedFindings,
  }
}
