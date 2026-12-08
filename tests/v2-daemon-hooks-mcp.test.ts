import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { sendDaemonRequest } from "../src/daemon/client.js"
import { startGauntletDaemon } from "../src/daemon/server.js"
import { IncrementalTsService } from "../src/daemon/ts-service.js"
import { installAgentHooks } from "../src/hooks.js"
import { handleMcpRequest } from "../src/mcp.js"

describe("Gauntlet v2 Daemon, Incremental TS, Hooks & MCP", () => {
  it("runs incremental TypeScript checks on changed files and clears after fix", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-v2-ts-"))
    try {
      mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      const filePath = path.join(tmpDir, "src/math.ts")
      writeFileSync(filePath, `export function add(a: number, b: number): number { return "wrong" }\n`, "utf8")

      const svc = new IncrementalTsService(tmpDir)
      const first = svc.checkFiles(["src/math.ts"])
      expect(first.warm).toBe(false)
      expect(first.diagnostics.length).toBe(1)
      expect(first.diagnostics[0].code).toBe(2322)

      // Fix the file and verify warm incremental re-check clears diagnostics
      writeFileSync(filePath, `export function add(a: number, b: number): number { return a + b }\n`, "utf8")
      const second = svc.checkFiles(["src/math.ts"])
      expect(second.warm).toBe(true)
      expect(second.diagnostics.length).toBe(0)
      svc.dispose()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("starts warm Unix-socket daemon, serves ping/status, and shuts down cleanly", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-v2-daemon-"))
    try {
      const daemon = await startGauntletDaemon(tmpDir, { idleTimeoutMs: 60_000 })
      expect(existsSync(daemon.socketPath)).toBe(true)

      const ping = await sendDaemonRequest(daemon.socketPath, { method: "ping" })
      expect(ping.ok).toBe(true)

      const status = await sendDaemonRequest(daemon.socketPath, { method: "status" })
      expect(status.ok).toBe(true)
      if (status.ok) {
        expect((status.result as { running: boolean }).running).toBe(true)
      }

      await daemon.close()
      expect(existsSync(daemon.socketPath)).toBe(false)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("installs Claude Code Stop hook and .mcp.json idempotently", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-v2-init-"))
    try {
      const first = installAgentHooks(tmpDir, { claude: true, mcp: true })
      expect(first.installed.length).toBe(2)

      const claudeCfg = JSON.parse(readFileSync(path.join(tmpDir, ".claude/settings.json"), "utf8"))
      expect(JSON.stringify(claudeCfg)).toContain("gauntlet verify --zero-config")

      const mcpCfg = JSON.parse(readFileSync(path.join(tmpDir, ".mcp.json"), "utf8"))
      expect(mcpCfg.mcpServers.gauntlet.args).toContain("mcp")

      // Running init a second time skips duplicates
      const second = installAgentHooks(tmpDir, { claude: true, mcp: true })
      expect(second.installed.length).toBe(0)
      expect(second.skipped.length).toBe(2)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("handles MCP JSON-RPC initialize, tools/list, and daemon_status", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-v2-mcp-"))
    try {
      const initRes = await handleMcpRequest(tmpDir, { id: 1, method: "initialize" })
      expect(initRes?.result).toBeDefined()

      const listRes = await handleMcpRequest(tmpDir, { id: 2, method: "tools/list" })
      const tools = (listRes?.result as { tools: Array<{ name: string }> }).tools
      expect(tools.map((t) => t.name)).toContain("verify_diff")
      expect(tools.map((t) => t.name)).toContain("verify_pre_pr")

      const statusRes = await handleMcpRequest(tmpDir, {
        id: 3,
        method: "tools/call",
        params: { name: "daemon_status", arguments: {} },
      })
      expect(statusRes?.error).toBeUndefined()
      const text = (statusRes?.result as { content: Array<{ text: string }> }).content[0].text
      expect(JSON.parse(text).running).toBe(false)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
