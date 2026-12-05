import { existsSync, mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { discoverChromiumExecutable, runBrowserContract } from "../src/browser-probe.js"
import { browserContract, forbid } from "../src/index.js"

const REPO_ROOT = path.resolve(import.meta.dirname, "..")
const CHROME_PATH = discoverChromiumExecutable()

let server: http.Server
let baseUrl = ""
const tempDirs: string[] = []

beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    if (req.url === "/clean") {
      res.end(`<!doctype html>
<html>
  <head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
  <body style="margin:0;padding:16px;font-family:sans-serif">
    <main>
      <h1>Clinic Care Hub</h1>
      <p>Scheduled updates for members.</p>
      <button type="button" style="padding:8px 14px">Confirm</button>
    </main>
  </body>
</html>`)
      return
    }
    if (req.url === "/overflow") {
      res.end(`<!doctype html>
<html>
  <body style="margin:0">
    <div style="width:2400px;height:40px;background:#ccc">Too wide</div>
  </body>
</html>`)
      return
    }
    if (req.url === "/overlap") {
      res.end(`<!doctype html>
<html>
  <body style="margin:0">
    <button id="send" type="button" style="position:absolute;right:20px;bottom:20px;width:90px;height:44px">Send</button>
    <button id="fab" type="button" aria-label="Assistant" style="position:fixed;right:20px;bottom:20px;width:48px;height:48px;z-index:50">AI</button>
  </body>
</html>`)
      return
    }
    if (req.url === "/console-error") {
      res.end(`<!doctype html>
<html>
  <body>
    <script>console.error("BOOM_BROWSER_CONSOLE")</script>
    <p>Error page</p>
  </body>
</html>`)
      return
    }
    res.statusCode = 404
    res.end("Not found")
  })

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const addr = server.address() as { port: number }
  baseUrl = `http://127.0.0.1:${addr.port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe.skipIf(!CHROME_PATH)("Gauntlet browserContract (real Chromium)", () => {
  it("passes clean responsive page and captures screenshots", async () => {
    const shotsDir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-shots-"))
    tempDirs.push(shotsDir)

    const c = browserContract({
      name: "clean-page",
      intent: "Clean page renders without overflow, overlaps, or console errors",
      path: "/clean",
      viewports: [
        { name: "desktop", width: 1280, height: 800 },
        { name: "mobile", width: 390, height: 844 },
      ],
      colorSchemes: ["light", "dark"],
      forbid: [
        forbid.consoleError(),
        forbid.pageError(),
        forbid.horizontalOverflow(),
        forbid.overlappingInteractive(),
        forbid.brokenImages(),
        forbid.brandLeak({ terms: ["AcmeInternal"] }),
      ],
    })

    const res = await runBrowserContract(REPO_ROOT, c, {
      baseUrl,
      captureScreenshots: true,
      screenshotsDir: shotsDir,
    })

    expect(res.failures).toEqual([])
    expect(res.screenshots).toHaveLength(4)
    for (const relShot of res.screenshots) {
      expect(existsSync(path.resolve(REPO_ROOT, relShot))).toBe(true)
    }
  })

  it("catches horizontal overflow, fixed FAB overlapping button, and console errors", async () => {
    const overflowC = browserContract({
      name: "overflow-page",
      intent: "No horizontal overflow",
      path: "/overflow",
      viewports: [{ name: "mobile", width: 390, height: 844 }],
      forbid: [forbid.horizontalOverflow()],
    })
    const overflowRes = await runBrowserContract(REPO_ROOT, overflowC, { baseUrl })
    expect(overflowRes.failures.some((f) => f.rule === "forbid.horizontalOverflow")).toBe(true)

    const overlapC = browserContract({
      name: "overlap-page",
      intent: "Floating fixed button must not cover interactive controls",
      path: "/overlap",
      viewports: [{ name: "desktop", width: 1280, height: 800 }],
      forbid: [forbid.overlappingInteractive()],
    })
    const overlapRes = await runBrowserContract(REPO_ROOT, overlapC, { baseUrl })
    expect(overlapRes.failures.some((f) => f.rule === "forbid.overlappingInteractive")).toBe(true)

    const consoleC = browserContract({
      name: "console-page",
      intent: "Zero console errors",
      path: "/console-error",
      viewports: [{ name: "desktop", width: 1280, height: 800 }],
      forbid: [forbid.consoleError()],
    })
    const consoleRes = await runBrowserContract(REPO_ROOT, consoleC, { baseUrl })
    expect(consoleRes.failures.some((f) => f.rule === "forbid.consoleError")).toBe(true)
  })
})
