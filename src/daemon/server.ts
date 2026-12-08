import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs"
import net from "node:net"
import path from "node:path"
import { runZeroConfigVerify } from "../zero-config.js"
import type { DaemonRequest, DaemonResponse } from "./protocol.js"
import { IncrementalTsService } from "./ts-service.js"
import { WarmVitestPool } from "./vitest-pool.js"

export function getDaemonSocketPath(repoRoot: string): string {
  return path.join(path.resolve(repoRoot), ".gauntlet", "daemon.sock")
}

export function getDaemonPidPath(repoRoot: string): string {
  return path.join(path.resolve(repoRoot), ".gauntlet", "daemon.pid")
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
  const idleTimeoutMs = opts.idleTimeoutMs ?? 15 * 60 * 1000

  mkdirSync(path.dirname(socketPath), { recursive: true })
  if (existsSync(socketPath)) {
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
  let idleTimer: NodeJS.Timeout | null = null

  function getServices() {
    if (!tsService) tsService = new IncrementalTsService(absRoot)
    if (!vitestPool) vitestPool = new WarmVitestPool(absRoot)
    return { tsService, vitestPool }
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
    for (const p of [socketPath, pidPath]) {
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
  resetIdleTimer()

  return {
    socketPath,
    close: shutdown,
  }
}
