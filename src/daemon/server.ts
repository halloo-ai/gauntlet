import { createHash } from "node:crypto"
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs"
import net from "node:net"
import path from "node:path"
import { runZeroConfigVerify } from "../zero-config.js"
import { WarmMutatorPool } from "../mutator/runner.js"
import type { DaemonRequest, DaemonResponse } from "./protocol.js"
import { IncrementalTsService } from "./ts-service.js"
import { WarmVitestPool } from "./vitest-pool.js"

export function isNamedPipeEndpoint(endpoint: string): boolean {
  return endpoint.startsWith("\\\\.\\pipe\\")
}

export function getDaemonSocketPath(repoRoot: string): string {
  const absRoot = path.resolve(repoRoot)
  if (process.platform === "win32") {
    const hash = createHash("sha256").update(absRoot.toLowerCase()).digest("hex").slice(0, 16)
    return `\\\\.\\pipe\\gauntlet-${hash}`
  }
  return path.join(absRoot, ".gauntlet", "daemon.sock")
}

export function getDaemonPidPath(repoRoot: string): string {
  return path.join(path.resolve(repoRoot), ".gauntlet", "daemon.pid")
}

export function getDaemonMetaPath(repoRoot: string): string {
  return path.join(path.resolve(repoRoot), ".gauntlet", "daemon.json")
}

export interface DaemonHandle {
  socketPath: string
  close: () => Promise<void>
}

/**
 * Starts the persistent Gauntlet Warm Verification Daemon on a local Unix socket.
 * Keeps `IncrementalTsService` and `WarmVitestPool` warm in memory across agent turns.
 */
export async function startGauntletDaemon(
  repoRoot: string,
  opts: { idleTimeoutMs?: number } = {}
): Promise<DaemonHandle> {
  const absRoot = path.resolve(repoRoot)
  const socketPath = getDaemonSocketPath(absRoot)
  const pidPath = getDaemonPidPath(absRoot)
  const metaPath = getDaemonMetaPath(absRoot)
  const idleTimeoutMs = opts.idleTimeoutMs ?? 15 * 60 * 1000

  mkdirSync(path.join(absRoot, ".gauntlet"), { recursive: true })
  if (!isNamedPipeEndpoint(socketPath) && existsSync(socketPath)) {
    try {
      unlinkSync(socketPath)
    } catch {
      // ignore stale socket removal error
    }
  }

  const startedAt = Date.now()
  let requestCount = 0
  let tsService: IncrementalTsService | null = null
  let vitestPool: WarmVitestPool | null = null
  let mutatorPool: WarmMutatorPool | null = null
  let idleTimer: NodeJS.Timeout | null = null

  function getServices() {
    if (!tsService) tsService = new IncrementalTsService(absRoot)
    if (!vitestPool) vitestPool = new WarmVitestPool(absRoot)
    if (!mutatorPool) mutatorPool = new WarmMutatorPool(absRoot)
    return { tsService, vitestPool, mutatorPool }
  }

  const server = net.createServer((socket) => {
    let buffer = ""
    socket.setEncoding("utf8")
    socket.on("data", (chunk: string) => {
      buffer += chunk
      let nl = buffer.indexOf("\n")
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (line) {
          void handleLine(socket, line)
        }
        nl = buffer.indexOf("\n")
      }
    })
  })

  async function shutdown() {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
    tsService?.dispose()
    tsService = null
    if (vitestPool) {
      await vitestPool.close()
      vitestPool = null
    }
    if (mutatorPool) {
      await mutatorPool.close()
      mutatorPool = null
    }
    const filesToRemove = [pidPath, metaPath]
    if (!isNamedPipeEndpoint(socketPath)) {
      filesToRemove.push(socketPath)
    }
    for (const p of filesToRemove) {
      if (existsSync(p)) {
        try {
          unlinkSync(p)
        } catch {
          // ignore
        }
      }
    }
  }

  function resetIdleTimer() {
    if (idleTimer) clearTimeout(idleTimer)
    if (idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        void shutdown()
      }, idleTimeoutMs)
      idleTimer.unref()
    }
  }

  async function handleLine(socket: net.Socket, line: string) {
    resetIdleTimer()
    let req: DaemonRequest
    try {
      req = JSON.parse(line) as DaemonRequest
    } catch {
      const errResp: DaemonResponse = { id: "unknown", ok: false, error: "Invalid JSON request" }
      socket.write(`${JSON.stringify(errResp)}\n`)
      return
    }

    try {
      requestCount++
      if (req.method === "ping") {
        const resp: DaemonResponse = { id: req.id, ok: true, result: { pong: true, pid: process.pid } }
        socket.write(`${JSON.stringify(resp)}\n`)
        return
      }
      if (req.method === "status") {
        const resp: DaemonResponse = {
          id: req.id,
          ok: true,
          result: {
            running: true,
            pid: process.pid,
            repoRoot: absRoot,
            uptimeMs: Date.now() - startedAt,
            requests: requestCount,
            tsWarm: tsService !== null,
            vitestWarm: vitestPool !== null,
            mutatorWarm: mutatorPool !== null,
          },
        }
        socket.write(`${JSON.stringify(resp)}\n`)
        return
      }
      if (req.method === "shutdown") {
        const resp: DaemonResponse = { id: req.id, ok: true, result: { shuttingDown: true } }
        socket.write(`${JSON.stringify(resp)}\n`)
        setTimeout(() => {
          void shutdown()
        }, 25)
        return
      }
      if (req.method === "verify") {
        const verdict = await runZeroConfigVerify(req.params, getServices())
        const resp: DaemonResponse = { id: req.id, ok: true, result: verdict }
        socket.write(`${JSON.stringify(resp)}\n`)
        return
      }
      const resp: DaemonResponse = { id: (req as { id: string }).id, ok: false, error: "Unknown method" }
      socket.write(`${JSON.stringify(resp)}\n`)
    } catch (err) {
      const resp: DaemonResponse = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
      socket.write(`${JSON.stringify(resp)}\n`)
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(socketPath, () => {
      server.off("error", reject)
      resolve()
    })
  })

  writeFileSync(pidPath, String(process.pid), "utf8")
  writeFileSync(
    metaPath,
    JSON.stringify(
      {
        pid: process.pid,
        socketPath,
        startedAt,
        platform: process.platform,
      },
      null,
      2
    ) + "\n",
    "utf8"
  )
  resetIdleTimer()

  return {
    socketPath,
    close: shutdown,
  }
}
