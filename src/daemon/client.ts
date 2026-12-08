import { spawn } from "node:child_process"
import { existsSync, unlinkSync } from "node:fs"
import net from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { runZeroConfigVerify } from "../zero-config.js"
import type {
  DaemonRequest,
  DaemonResponse,
  ZeroConfigVerdict,
  ZeroConfigVerifyParams,
} from "./protocol.js"
import {
  getDaemonMetaPath,
  getDaemonPidPath,
  getDaemonSocketPath,
  isNamedPipeEndpoint,
} from "./server.js"

let reqSeq = 0

export function sendDaemonRequest(
  socketPath: string,
  req: Omit<DaemonRequest, "id">,
  timeoutMs = 30_000
): Promise<DaemonResponse> {
  const id = `req-${++reqSeq}-${Date.now()}`
  const payload = `${JSON.stringify({ ...req, id })}\n`

  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath)
    let buffer = ""
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(new Error(`Daemon RPC timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    socket.setEncoding("utf8")
    socket.on("connect", () => {
      socket.write(payload)
    })
    socket.on("data", (chunk: string) => {
      buffer += chunk
      const nl = buffer.indexOf("\n")
      if (nl !== -1 && !settled) {
        settled = true
        clearTimeout(timer)
        const line = buffer.slice(0, nl).trim()
        socket.end()
        try {
          resolve(JSON.parse(line) as DaemonResponse)
        } catch (err) {
          reject(err)
        }
      }
    })
    socket.on("error", (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
  })
}

function cleanupStaleMetadata(repoRoot: string): void {
  for (const p of [getDaemonPidPath(repoRoot), getDaemonMetaPath(repoRoot)]) {
    if (existsSync(p)) {
      try {
        unlinkSync(p)
      } catch {
        // ignore
      }
    }
  }
}

async function waitForSocket(socketPath: string, maxWaitMs = 3000): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs
  const namedPipe = isNamedPipeEndpoint(socketPath)
  while (Date.now() < deadline) {
    if (namedPipe || existsSync(socketPath)) {
      try {
        const res = await sendDaemonRequest(socketPath, { method: "ping" }, 500)
        if (res.ok) return true
      } catch {
        // retry until listening
      }
    }
    await new Promise((r) => setTimeout(r, 75))
  }
  return false
}

export async function ensureDaemonRunning(repoRoot: string): Promise<string | null> {
  const socketPath = getDaemonSocketPath(repoRoot)
  const pidPath = getDaemonPidPath(repoRoot)
  const namedPipe = isNamedPipeEndpoint(socketPath)

  if (namedPipe ? existsSync(pidPath) : existsSync(socketPath)) {
    try {
      const ping = await sendDaemonRequest(socketPath, { method: "ping" }, 500)
      if (ping.ok) return socketPath
    } catch {
      // stale socket/pid; spawn fresh daemon
      if (namedPipe) cleanupStaleMetadata(repoRoot)
    }
  }

  // Locate compiled cli.js relative to this module
  const thisDir = path.dirname(fileURLToPath(import.meta.url))
  const cliJs = path.resolve(thisDir, "../cli.js")
  if (!existsSync(cliJs)) return null

  const child = spawn(process.execPath, [cliJs, "daemon", "start", "--foreground"], {
    cwd: repoRoot,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })
  child.unref()

  const ready = await waitForSocket(socketPath, 5000)
  return ready ? socketPath : null
}

export async function getDaemonStatus(repoRoot: string): Promise<Record<string, unknown>> {
  const socketPath = getDaemonSocketPath(repoRoot)
  const pidPath = getDaemonPidPath(repoRoot)
  const namedPipe = isNamedPipeEndpoint(socketPath)
  if (!namedPipe && !existsSync(socketPath)) {
    return { running: false, socketPath }
  }
  if (namedPipe && !existsSync(pidPath)) {
    return { running: false, socketPath }
  }
  try {
    const res = await sendDaemonRequest(socketPath, { method: "status" }, 1000)
    if (res.ok && typeof res.result === "object" && res.result !== null) {
      return { ...(res.result as Record<string, unknown>), socketPath }
    }
    return { running: false, socketPath }
  } catch {
    if (namedPipe) cleanupStaleMetadata(repoRoot)
    return { running: false, socketPath }
  }
}

export async function stopDaemon(repoRoot: string): Promise<boolean> {
  const socketPath = getDaemonSocketPath(repoRoot)
  const pidPath = getDaemonPidPath(repoRoot)
  const namedPipe = isNamedPipeEndpoint(socketPath)
  if (!namedPipe && !existsSync(socketPath)) return false
  if (namedPipe && !existsSync(pidPath)) return false
  try {
    const res = await sendDaemonRequest(socketPath, { method: "shutdown" }, 2000)
    if (res.ok) {
      // Brief wait for Windows named-pipe/file cleanup before returning
      await new Promise((r) => setTimeout(r, 60))
    }
    return res.ok
  } catch {
    if (namedPipe) cleanupStaleMetadata(repoRoot)
    return false
  }
}

/**
 * Runs Zero-Config verification via the Warm Daemon (auto-spawning it if needed),
 * or falls back seamlessly to in-process execution when `useDaemon` is false or unavailable.
 */
export async function runZeroConfigViaDaemon(
  params: ZeroConfigVerifyParams,
  opts: { useDaemon?: boolean } = {}
): Promise<ZeroConfigVerdict> {
  if (opts.useDaemon !== false) {
    const socketPath = await ensureDaemonRunning(params.repoRoot)
    if (socketPath) {
      const res = await sendDaemonRequest(socketPath, { method: "verify", params } as Omit<DaemonRequest, "id">, 60_000)
      if (res.ok) {
        return res.result as ZeroConfigVerdict
      }
      throw new Error(res.error)
    }
  }
  return runZeroConfigVerify(params)
}
