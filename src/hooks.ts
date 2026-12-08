import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

export interface InitHooksResult {
  installed: string[]
  skipped: string[]
}

function readJsonOrEmpty(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {}
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>
  } catch {
    return {}
  }
}

/**
 * Installs zero-config agent verification hooks and MCP registration:
 *   - Claude Code `Stop` hook (`.claude/settings.json`)
 *   - Project MCP config (`.mcp.json`)
 *   - Optional Git pre-commit hook (`.git/hooks/pre-commit`)
 */
export function installAgentHooks(
  repoRoot: string,
  opts: { claude?: boolean; mcp?: boolean; gitHook?: boolean } = {}
): InitHooksResult {
  const absRoot = path.resolve(repoRoot)
  const installClaude = opts.claude !== false
  const installMcp = opts.mcp !== false
  const installGit = Boolean(opts.gitHook)

  const installed: string[] = []
  const skipped: string[] = []

  const hookCmd = "npx --no-install gauntlet verify --zero-config --diff HEAD --budget 1200tok"

  if (installClaude) {
    const claudeDir = path.join(absRoot, ".claude")
    const settingsPath = path.join(claudeDir, "settings.json")
    mkdirSync(claudeDir, { recursive: true })
    const current = readJsonOrEmpty(settingsPath)
    const hooks = (current.hooks as Record<string, unknown> | undefined) ?? {}
    const stopHooks = Array.isArray(hooks.Stop) ? (hooks.Stop as Array<Record<string, unknown>>) : []

    const alreadyPresent = stopHooks.some((entry) => JSON.stringify(entry).includes("gauntlet verify"))
    if (!alreadyPresent) {
      stopHooks.push({
        matcher: "",
        hooks: [{ type: "command", command: hookCmd }],
      })
      hooks.Stop = stopHooks
      current.hooks = hooks
      writeFileSync(settingsPath, `${JSON.stringify(current, null, 2)}\n`, "utf8")
      installed.push(".claude/settings.json (Claude Code Stop hook)")
    } else {
      skipped.push(".claude/settings.json (already configured)")
    }
  }

  if (installMcp) {
    const mcpPath = path.join(absRoot, ".mcp.json")
    const current = readJsonOrEmpty(mcpPath)
    const servers = (current.mcpServers as Record<string, unknown> | undefined) ?? {}
    if (!servers.gauntlet) {
      servers.gauntlet = {
        command: "npx",
        args: ["--no-install", "gauntlet", "mcp"],
      }
      current.mcpServers = servers
      writeFileSync(mcpPath, `${JSON.stringify(current, null, 2)}\n`, "utf8")
      installed.push(".mcp.json (Gauntlet MCP server)")
    } else {
      skipped.push(".mcp.json (already configured)")
    }
  }

  if (installGit) {
    const gitHooksDir = path.join(absRoot, ".git", "hooks")
    if (existsSync(gitHooksDir)) {
      const preCommitPath = path.join(gitHooksDir, "pre-commit")
      const existing = existsSync(preCommitPath) ? readFileSync(preCommitPath, "utf8") : "#!/bin/sh\n"
      if (!existing.includes("gauntlet verify")) {
        const updated = `${existing.trimEnd()}\n${hookCmd}\n`
        writeFileSync(preCommitPath, updated, "utf8")
        chmodSync(preCommitPath, 0o755)
        installed.push(".git/hooks/pre-commit")
      } else {
        skipped.push(".git/hooks/pre-commit (already configured)")
      }
    } else {
      skipped.push(".git/hooks/pre-commit (.git/hooks not found)")
    }
  }

  return { installed, skipped }
}
