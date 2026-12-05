import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { RouteProbeConfig, VerdictFailure } from "./types.js"
import { safeSerialize } from "./verdict.js"

const SECRET_PATTERNS = [/DATABASE_URL/i, /JWT_SECRET/i, /ENCRYPTION_KEY/i, /BEGIN (?:RSA |EC )?PRIVATE KEY/i]

interface RouteProbeCase {
  label: string
  headers: Record<string, string>
  rawBody?: string
  expectNon2xx?: boolean
}

function buildProbeMatrix(config: RouteProbeConfig): RouteProbeCase[] {
  const cases: RouteProbeCase[] = []
  if (config.authRequired !== false) {
    cases.push({
      label: "unauthenticated_request",
      headers: { "content-type": "application/json" },
      rawBody: config.method === "GET" ? undefined : "{}",
      expectNon2xx: true,
    })
  }
  if (config.screenOnly) {
    cases.push({
      label: "api_key_rejected_on_screen_only",
      headers: {
        "content-type": "application/json",
        "x-api-key": "gk_gauntlet_probe_invalid",
        authorization: "Bearer gk_gauntlet_probe_invalid",
      },
      rawBody: config.method === "GET" ? undefined : "{}",
      expectNon2xx: true,
    })
  }
  if (config.method !== "GET") {
    cases.push(
      {
        label: "malformed_json_body",
        headers: { "content-type": "application/json" },
        rawBody: "{broken_json",
      },
      {
        label: "empty_body",
        headers: { "content-type": "application/json" },
        rawBody: "",
      },
      {
        label: "prototype_pollution_payload",
        headers: { "content-type": "application/json" },
        rawBody: '{"__proto__":{"isAdmin":true},"constructor":{"prototype":{"isAdmin":true}}}',
      },
      {
        label: "wrong_content_type",
        headers: { "content-type": "text/plain" },
        rawBody: "plain-text-body",
      }
    )
  }
  return cases
}

async function createNextOrStdRequest(
  repoRoot: string,
  url: string,
  method: string,
  headers: Record<string, string>,
  rawBody?: string
): Promise<Request> {
  const nextServerPath = path.join(repoRoot, "node_modules/next/server.js")
  const init: RequestInit = {
    method,
    headers,
    ...(rawBody !== undefined && method !== "GET" ? { body: rawBody } : {}),
  }
  if (existsSync(nextServerPath)) {
    try {
      const mod = (await import(pathToFileURL(nextServerPath).href)) as {
        NextRequest?: new (input: string, init?: RequestInit) => Request
      }
      if (mod.NextRequest) {
        return new mod.NextRequest(url, init)
      }
    } catch {
      // fall through to standard Request
    }
  }
  return new Request(url, init)
}

/**
 * Directly invokes a Next.js App Router handler in Node with an adversarial request matrix
 * (no dev server required), checking auth boundaries, screen-only guards, 500 crashes, and leaks.
 */
export async function probeNextRouteHandler(
  repoRoot: string,
  routeRelPath: string,
  config: RouteProbeConfig
): Promise<VerdictFailure[]> {
  const absRoute = path.isAbsolute(routeRelPath) ? routeRelPath : path.resolve(repoRoot, routeRelPath)
  if (!existsSync(absRoute)) return []

  const mod = (await import(pathToFileURL(absRoute).href)) as Record<string, unknown>
  const handler = mod[config.method]
  if (typeof handler !== "function") return []

  const failures: VerdictFailure[] = []
  const baseUrl = `http://localhost:3000${config.path.startsWith("/") ? config.path : `/${config.path}`}`
  const matrix = buildProbeMatrix(config)

  for (const probe of matrix) {
    try {
      const req = await createNextOrStdRequest(repoRoot, baseUrl, config.method, probe.headers, probe.rawBody)
      const res = (await (handler as (r: Request, ctx?: unknown) => Promise<Response>)(req, {
        params: Promise.resolve(config.sampleParams ?? { slug: "test", id: "test-id" }),
      })) as Response

      if (res.status >= 500) {
        failures.push({
          rule: `http_probe.${probe.label}`,
          counterexample: { method: config.method, path: config.path, probe: probe.label },
          got: { status: res.status },
          at: `${routeRelPath}:1`,
          verdict: "IMPL_BUG",
          hint: `Route handler returned ${res.status} on adversarial probe "${probe.label}"`,
        })
        continue
      }

      if (probe.expectNon2xx && res.status >= 200 && res.status < 300) {
        failures.push({
          rule: `http_probe.${probe.label}`,
          counterexample: { method: config.method, path: config.path, headers: probe.headers },
          got: { status: res.status },
          at: `${routeRelPath}:1`,
          verdict: "IMPL_BUG",
          hint: `Protected route returned ${res.status} for "${probe.label}"`,
        })
        continue
      }

      const text = await res.clone().text().catch(() => "")
      for (const pat of SECRET_PATTERNS) {
        if (pat.test(text)) {
          failures.push({
            rule: "http_probe.no_secret_leak",
            counterexample: { method: config.method, path: config.path, probe: probe.label },
            got: { leakedPattern: pat.source },
            at: `${routeRelPath}:1`,
            verdict: "IMPL_BUG",
            hint: `Response leaked sensitive pattern ${pat.source}`,
          })
        }
      }
    } catch (err) {
      failures.push({
        rule: `http_probe.${probe.label}`,
        counterexample: { method: config.method, path: config.path, probe: probe.label },
        got: safeSerialize(err),
        at: `${routeRelPath}:1`,
        verdict: "IMPL_BUG",
        hint: `Route handler threw unhandled exception on "${probe.label}": ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  return failures
}
