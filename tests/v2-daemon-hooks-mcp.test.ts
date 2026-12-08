import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import type { DaemonRequest } from "../src/daemon/protocol.js"
import { getDaemonStatus, sendDaemonRequest } from "../src/daemon/client.js"
import { isNamedPipeEndpoint, startGauntletDaemon } from "../src/daemon/server.js"
import { IncrementalTsService } from "../src/daemon/ts-service.js"
import { installAgentHooks } from "../src/hooks.js"
import { handleMcpRequest } from "../src/mcp.js"
import { runZeroConfigVerify } from "../src/zero-config.js"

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

  it("starts warm daemon (Unix socket or Windows named pipe), serves ping/status/verify, and shuts down cleanly", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gauntlet-v2-daemon-"))
    try {
      const daemon = await startGauntletDaemon(tmpDir, { idleTimeoutMs: 60_000 })
      if (process.platform === "win32") {
        expect(isNamedPipeEndpoint(daemon.socketPath)).toBe(true)
      } else {
        expect(existsSync(daemon.socketPath)).toBe(true)
      }

      const ping = await sendDaemonRequest(daemon.socketPath, { method: "ping" })
      expect(ping.ok).toBe(true)

      const status = await sendDaemonRequest(daemon.socketPath, { method: "status" })
      expect(status.ok).toBe(true)
      if (status.ok) {
        expect((status.result as { running: boolean }).running).toBe(true)
      }

      // Verify warm state persists across two RPC verify turns
      execFileSync("git", ["init", "-q"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.email", "daemon@gauntlet.dev"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.name", "Gauntlet Daemon Test"], { cwd: tmpDir })
      symlinkSync(
        path.resolve(__dirname, "../node_modules"),
        path.join(tmpDir, "node_modules"),
        process.platform === "win32" ? "junction" : "dir"
      )
      writeFileSync(path.join(tmpDir, ".gitignore"), "node_modules\n.gauntlet\n", "utf8")
      mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      mkdirSync(path.join(tmpDir, "tests"), { recursive: true })
      writeFileSync(path.join(tmpDir, "src/add.ts"), "export const add = (a: number, b: number) => a + b\n", "utf8")
      writeFileSync(
        path.join(tmpDir, "tests/add.test.ts"),
        `import { expect, it } from "vitest"\nimport { add } from "../src/add"\nit("adds", () => { expect(add(1, 2)).toBe(3) })\n`,
        "utf8"
      )
      execFileSync("git", ["add", "."], { cwd: tmpDir })
      execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: tmpDir })
      writeFileSync(path.join(tmpDir, "src/add.ts"), "export const add = (a: number, b: number) => a + b + 0\n", "utf8")

      const verifyParams = {
        repoRoot: tmpDir,
        diffRef: "HEAD",
        loop: "inner" as const,
        budgetTokens: 1200,
        runMutation: false,
        mutationThreshold: 0.8,
        runJudge: false,
      }
      const coldRes = await sendDaemonRequest(
        daemon.socketPath,
        { method: "verify", params: verifyParams } as Omit<DaemonRequest, "id">
      )
      expect(coldRes.ok).toBe(true)
      if (coldRes.ok) {
        expect((coldRes.result as { warm: boolean; status: string }).status).toBe("PASS")
      }

      const warmRes = await sendDaemonRequest(
        daemon.socketPath,
        { method: "verify", params: verifyParams } as Omit<DaemonRequest, "id">
      )
      expect(warmRes.ok).toBe(true)
      if (warmRes.ok) {
        expect((warmRes.result as { warm: boolean; status: string }).warm).toBe(true)
      }

      // Server-side production files reading process.env.*_API_KEY must NOT trigger test anti-cheat
      writeFileSync(
        path.join(tmpDir, "src/add.ts"),
        `export const apiKey = process.env.STRIPE_API_KEY ?? ""\nexport const add = (a: number, b: number) => a + b\n`,
        "utf8"
      )
      const serverEnvVerdict = await runZeroConfigVerify({
        repoRoot: tmpDir,
        diffRef: "HEAD",
        loop: "inner",
        budgetTokens: 1200,
        runMutation: false,
        mutationThreshold: 0.8,
        runJudge: false,
      })
      expect(serverEnvVerdict.failures.some((f) => f.kind === "ANTI_CHEAT")).toBe(false)

      await daemon.close()
      if (!isNamedPipeEndpoint(daemon.socketPath)) {
        expect(existsSync(daemon.socketPath)).toBe(false)
      }
      await expect(sendDaemonRequest(daemon.socketPath, { method: "ping" }, 500)).rejects.toThrow()
      const afterStatus = await getDaemonStatus(tmpDir)
      expect(afterStatus.running).toBe(false)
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
