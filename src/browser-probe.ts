import { existsSync, mkdirSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { loadGauntletConfig } from "./config.js"
import type {
  BrowserCheckContext,
  BrowserViewport,
  GauntletBrowserContract,
  VerdictFailure,
} from "./types.js"
import { findBrandLeaks, findBrokenText, findJargon, hasEmoji } from "./ui-a11y.js"

const DEFAULT_VIEWPORTS: BrowserViewport[] = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
]

export function discoverChromiumExecutable(): string | null {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return null
}

function resolveTargetUrl(repoRoot: string, rawPath: string, baseUrl?: string): { url: string } | { error: string } {
  if (/^https?:\/\//i.test(rawPath) || rawPath.startsWith("file://")) {
    return { url: rawPath }
  }
  if (/\.html?$/i.test(rawPath) && !baseUrl) {
    const rel = rawPath.replace(/^\/+/, "")
    const abs = path.resolve(repoRoot, rel)
    if (!existsSync(abs)) {
      return { error: `Static HTML target not found at ${rel}` }
    }
    return { url: pathToFileURL(abs).href }
  }
  if (!baseUrl) {
    return {
      error: `Relative app route "${rawPath}" requires --url <http://localhost:PORT> when running visual browser checks.`,
    }
  }
  const normalizedBase = baseUrl.replace(/\/+$/, "")
  const normalizedPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`
  return { url: `${normalizedBase}${normalizedPath}` }
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "page"
}

export interface BrowserProbeResult {
  failures: VerdictFailure[]
  screenshots: string[]
}

/**
 * Launches real headless Chromium via `playwright-core` (with zero network calls
 * to external providers) and verifies layout geometry, responsive overflow,
 * overlapping fixed overlays, broken images, console/page errors, copy rules,
 * and optional screenshots across viewports and light/dark themes.
 */
export async function runBrowserContract(
  repoRoot: string,
  contract: GauntletBrowserContract,
  opts: {
    baseUrl?: string
    captureScreenshots?: boolean
    screenshotsDir?: string
    executablePath?: string
  } = {}
): Promise<BrowserProbeResult> {
  const failures: VerdictFailure[] = []
  const screenshots: string[] = []

  const resolvedUrl = resolveTargetUrl(repoRoot, contract.spec.path, opts.baseUrl)
  if ("error" in resolvedUrl) {
    failures.push({
      contract: contract.targetName,
      rule: "browser.target_unresolved",
      at: contract.spec.path,
      verdict: "CONTRACT_AMBIGUOUS",
      hint: resolvedUrl.error,
    })
    return { failures, screenshots }
  }

  const execPath = opts.executablePath ?? discoverChromiumExecutable()
  if (!execPath) {
    failures.push({
      contract: contract.targetName,
      rule: "browser.executable_missing",
      at: contract.spec.path,
      verdict: "CONTRACT_AMBIGUOUS",
      hint: "No Chrome/Chromium executable found. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH or CHROME_PATH.",
    })
    return { failures, screenshots }
  }

  const req = createRequire(import.meta.url)
  const { chromium } = req("playwright-core") as typeof import("playwright-core")

  const browser = await chromium.launch({
    executablePath: execPath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  })

  try {
    const viewports = contract.spec.viewports ?? DEFAULT_VIEWPORTS
    const colorSchemes = contract.spec.colorSchemes ?? ["light"]
    const forbidRules = contract.spec.forbid ?? []
    const shouldCapture = Boolean(opts.captureScreenshots || contract.spec.captureScreenshots)
    const shotsDir = opts.screenshotsDir ?? path.join(repoRoot, ".gauntlet/screenshots")
    if (shouldCapture) mkdirSync(shotsDir, { recursive: true })

    for (const viewport of viewports) {
      for (const colorScheme of colorSchemes) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme,
        })
        const page = await context.newPage()

        const consoleErrors: string[] = []
        const pageErrors: string[] = []
        const failedRequests: string[] = []

        page.on("console", (msg) => {
          if (msg.type() === "error") consoleErrors.push(msg.text())
        })
        page.on("pageerror", (err) => {
          pageErrors.push(err instanceof Error ? err.message : String(err))
        })
        page.on("requestfailed", (request) => {
          failedRequests.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText ?? "failed"}`)
        })
        page.on("response", (response) => {
          if (response.status() >= 400) {
            failedRequests.push(`${response.status()} ${response.url()}`)
          }
        })

        // Enforce configured network safety guard: abort requests to blocked hosts.
        const blockedHosts = loadGauntletConfig(repoRoot).blockedHosts
        await page.route("**/*", async (route) => {
          const url = route.request().url()
          for (const host of blockedHosts) {
            if (url.includes(host)) {
              await route.abort("blockedbyclient")
              return
            }
          }
          await route.continue()
        })

        try {
          await page.goto(resolvedUrl.url, {
            waitUntil: contract.spec.waitUntil ?? "load",
            timeout: 20_000,
          })

          // Sync Tailwind `.dark` class on <html> when testing dark colorScheme
          if (colorScheme === "dark") {
            await page.evaluate(() => {
              document.documentElement.classList.add("dark")
            })
          } else {
            await page.evaluate(() => {
              document.documentElement.classList.remove("dark")
            })
          }

          await page.waitForTimeout(100)

          const metrics = await page.evaluate(() => {
            const docEl = document.documentElement
            const overflowPx = Math.max(0, docEl.scrollWidth - window.innerWidth)

            const brokenImgs: string[] = []
            for (const img of Array.from(document.querySelectorAll("img"))) {
              const rect = img.getBoundingClientRect()
              if (rect.width === 0 && rect.height === 0) continue
              if (!img.complete || img.naturalWidth === 0) {
                brokenImgs.push(img.getAttribute("src") || img.alt || "img")
              }
            }

            // Detect fixed overlays (e.g. FABs/banners) overlapping visible interactive controls by >25% area
            const overlaps: string[] = []
            const allEls = Array.from(document.querySelectorAll<HTMLElement>("*"))
            const fixedOverlays = allEls.filter((el) => {
              const st = window.getComputedStyle(el)
              if (st.position !== "fixed" || st.display === "none" || st.visibility === "hidden" || st.opacity === "0") {
                return false
              }
              const r = el.getBoundingClientRect()
              return r.width > 0 && r.height > 0 && r.width < window.innerWidth * 0.9
            })

            const interactives = Array.from(
              document.querySelectorAll<HTMLElement>("button, a[href], input, textarea, select")
            ).filter((el) => {
              const st = window.getComputedStyle(el)
              if (st.display === "none" || st.visibility === "hidden" || st.position === "fixed") return false
              const r = el.getBoundingClientRect()
              return r.width > 0 && r.height > 0
            })

            for (const overlay of fixedOverlays) {
              const or = overlay.getBoundingClientRect()
              for (const ctrl of interactives) {
                if (overlay.contains(ctrl) || ctrl.contains(overlay)) continue
                const cr = ctrl.getBoundingClientRect()
                const ix = Math.max(0, Math.min(or.right, cr.right) - Math.max(or.left, cr.left))
                const iy = Math.max(0, Math.min(or.bottom, cr.bottom) - Math.max(or.top, cr.top))
                const interArea = ix * iy
                const smallerArea = Math.min(or.width * or.height, cr.width * cr.height)
                if (smallerArea > 0 && interArea / smallerArea > 0.25) {
                  const label = (ctrl.innerText || ctrl.getAttribute("aria-label") || ctrl.tagName).trim().slice(0, 40)
                  overlaps.push(`fixed overlay overlaps "${label}"`)
                  break
                }
              }
            }

            return {
              overflowPx,
              brokenImgs,
              overlaps,
              text: document.body?.innerText ?? "",
              html: document.documentElement.outerHTML,
            }
          })

          const loc = `${contract.spec.path} (${viewport.name}, ${colorScheme})`
          let screenshotPath: string | undefined
          if (shouldCapture) {
            const filename = `${slugify(contract.targetName)}-${viewport.name}-${colorScheme}.png`
            const absShot = path.join(shotsDir, filename)
            await page.screenshot({ path: absShot, fullPage: true })
            screenshotPath = path.relative(repoRoot, absShot).split(path.sep).join("/")
            screenshots.push(screenshotPath)
          }

          for (const rule of forbidRules) {
            if (rule.kind === "consoleError" && consoleErrors.length > 0) {
              failures.push({
                contract: contract.targetName,
                rule: "forbid.consoleError",
                at: loc,
                got: consoleErrors[0],
                verdict: "IMPL_BUG",
                hint: `Browser console.error on ${loc}: ${consoleErrors[0]}`,
              })
            } else if (rule.kind === "pageError" && pageErrors.length > 0) {
              failures.push({
                contract: contract.targetName,
                rule: "forbid.pageError",
                at: loc,
                got: pageErrors[0],
                verdict: "IMPL_BUG",
                hint: `Uncaught page error on ${loc}: ${pageErrors[0]}`,
              })
            } else if (rule.kind === "failedRequests" && failedRequests.length > 0) {
              failures.push({
                contract: contract.targetName,
                rule: "forbid.failedRequests",
                at: loc,
                got: failedRequests[0],
                verdict: "IMPL_BUG",
                hint: `Failed network request on ${loc}: ${failedRequests[0]}`,
              })
            } else if (rule.kind === "horizontalOverflow" && metrics.overflowPx > 1) {
              failures.push({
                contract: contract.targetName,
                rule: "forbid.horizontalOverflow",
                at: loc,
                got: { overflowPx: metrics.overflowPx, viewportWidth: viewport.width },
                verdict: "IMPL_BUG",
                hint: `Page overflows horizontally by ${metrics.overflowPx}px at ${viewport.width}px width`,
              })
            } else if (rule.kind === "brokenImages" && metrics.brokenImgs.length > 0) {
              failures.push({
                contract: contract.targetName,
                rule: "forbid.brokenImages",
                at: loc,
                got: metrics.brokenImgs,
                verdict: "IMPL_BUG",
                hint: `Broken image(s) detected: ${metrics.brokenImgs.join(", ")}`,
              })
            } else if (rule.kind === "overlappingInteractive" && metrics.overlaps.length > 0) {
              failures.push({
                contract: contract.targetName,
                rule: "forbid.overlappingInteractive",
                at: loc,
                got: metrics.overlaps,
                verdict: "IMPL_BUG",
                hint: metrics.overlaps[0],
              })
            } else if (rule.kind === "brandLeak") {
              const leaks = findBrandLeaks(metrics.text, rule.terms)
              if (leaks.length > 0) {
                failures.push({
                  contract: contract.targetName,
                  rule: "forbid.brandLeak",
                  at: loc,
                  got: leaks,
                  verdict: "IMPL_BUG",
                  hint: `Forbidden brand leak visible: ${leaks.join(", ")}`,
                })
              }
            } else if (rule.kind === "jargon") {
              const hits = findJargon(metrics.text, rule.terms)
              if (hits.length > 0) {
                failures.push({
                  contract: contract.targetName,
                  rule: "forbid.jargon",
                  at: loc,
                  got: hits,
                  verdict: "IMPL_BUG",
                  hint: `Internal jargon visible: ${hits.join(", ")}`,
                })
              }
            } else if (rule.kind === "emojis") {
              const emoji = hasEmoji(metrics.text)
              if (emoji) {
                failures.push({
                  contract: contract.targetName,
                  rule: "forbid.emojis",
                  at: loc,
                  got: emoji,
                  verdict: "IMPL_BUG",
                  hint: `Forbidden emoji "${emoji}" visible on ${loc}`,
                })
              }
            } else if (rule.kind === "brokenText") {
              const broken = findBrokenText(metrics.text)
              if (broken.length > 0) {
                failures.push({
                  contract: contract.targetName,
                  rule: "forbid.brokenText",
                  at: loc,
                  got: broken,
                  verdict: "IMPL_BUG",
                  hint: `Broken text token visible on ${loc}: ${broken.join(", ")}`,
                })
              }
            }
          }

          const checkCtx: BrowserCheckContext = {
            url: resolvedUrl.url,
            viewport,
            colorScheme,
            text: metrics.text,
            html: metrics.html,
            screenshotPath,
            page,
          }

          for (const inv of contract.spec.invariants ?? []) {
            try {
              const passed = await inv.check(checkCtx)
              if (passed === false) {
                failures.push({
                  contract: contract.targetName,
                  rule: `invariant:${inv.name}`,
                  at: loc,
                  verdict: "IMPL_BUG",
                  hint: `Browser invariant "${inv.name}" returned false on ${loc}`,
                })
              }
            } catch (err) {
              failures.push({
                contract: contract.targetName,
                rule: `invariant:${inv.name}`,
                at: loc,
                got: err instanceof Error ? err.message : String(err),
                verdict: "IMPL_BUG",
                hint: err instanceof Error ? err.message : String(err),
              })
            }
          }
        } finally {
          await context.close()
        }
      }
    }
  } finally {
    await browser.close()
  }

  return { failures, screenshots }
}
