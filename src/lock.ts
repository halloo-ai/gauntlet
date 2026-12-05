import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { computeLineDiff, hashContractSource } from "./hash.js"
import type { LockRecord } from "./types.js"

const LOCKS_DIR = ".gauntlet/locks"

export function contractSlug(contractRelPath: string): string {
  return contractRelPath
    .replace(/\\/g, "/")
    .replace(/^contracts\//, "")
    .replace(/\.contract\.[cm]?[jt]sx?$/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
}

export function lockFilePath(repoRoot: string, contractRelPath: string): string {
  return path.join(repoRoot, LOCKS_DIR, `${contractSlug(contractRelPath)}.lock.json`)
}

export function lockContractFile(
  repoRoot: string,
  contractPath: string,
  lockedFrom = "file"
): { contractRelPath: string; hash: string; lockPath: string } {
  const absContract = path.isAbsolute(contractPath) ? contractPath : path.resolve(repoRoot, contractPath)
  const contractRelPath = path.relative(repoRoot, absContract).split(path.sep).join("/")
  const source = readFileSync(absContract, "utf8")
  const hash = hashContractSource(source)

  const lockPath = lockFilePath(repoRoot, contractRelPath)
  mkdirSync(path.dirname(lockPath), { recursive: true })
  const record: LockRecord = {
    contractPath: contractRelPath,
    hash,
    lockedAt: new Date().toISOString(),
    lockedFrom,
    snapshot: source,
  }
  writeFileSync(lockPath, JSON.stringify(record, null, 2) + "\n", "utf8")
  return { contractRelPath, hash, lockPath }
}

export function extractContractBlockFromIssueBody(body: string): string | null {
  const match = body.match(/```(?:ts|typescript)\s+gauntlet-contract\s*\r?\n([\s\S]*?)```/i)
  if (match?.[1]?.trim()) return match[1].trim() + "\n"

  const headingMatch = body.match(/###\s*Gauntlet Contract[\s\S]*?```(?:ts|typescript)?\s*\r?\n([\s\S]*?)```/i)
  if (headingMatch?.[1]?.trim()) return headingMatch[1].trim() + "\n"

  return null
}

export function lockContractFromIssue(
  repoRoot: string,
  issueNumber: number
): { contractRelPath: string; hash: string; lockPath: string; issueTitle: string } {
  const raw = execFileSync("gh", ["issue", "view", String(issueNumber), "--json", "body,title"], {
    cwd: repoRoot,
    encoding: "utf8",
  })
  const parsed = JSON.parse(raw) as { body?: string; title?: string }
  const code = extractContractBlockFromIssueBody(parsed.body ?? "")
  if (!code) {
    throw new Error(
      `Issue #${issueNumber} does not contain a \`\`\`ts gauntlet-contract block or ### Gauntlet Contract code block.`
    )
  }

  const contractRelPath = `contracts/issue-${issueNumber}.contract.ts`
  const absContract = path.join(repoRoot, contractRelPath)
  mkdirSync(path.dirname(absContract), { recursive: true })
  writeFileSync(absContract, code, "utf8")
  const locked = lockContractFile(repoRoot, absContract, `issue#${issueNumber}`)
  return { ...locked, issueTitle: parsed.title ?? "" }
}

export interface LockCheckResult {
  contractRelPath: string
  locked: boolean
  moved: boolean
  expectedHash: string
  actualHash: string
  diff?: string
}

export function checkContractLock(repoRoot: string, contractPath: string): LockCheckResult {
  const absContract = path.isAbsolute(contractPath) ? contractPath : path.resolve(repoRoot, contractPath)
  const contractRelPath = path.relative(repoRoot, absContract).split(path.sep).join("/")
  const currentSource = readFileSync(absContract, "utf8")
  const actualHash = hashContractSource(currentSource)
  const lockPath = lockFilePath(repoRoot, contractRelPath)

  if (!existsSync(lockPath)) {
    return {
      contractRelPath,
      locked: false,
      moved: false,
      expectedHash: actualHash,
      actualHash,
    }
  }

  const record = JSON.parse(readFileSync(lockPath, "utf8")) as LockRecord
  if (record.hash === actualHash) {
    return {
      contractRelPath,
      locked: true,
      moved: false,
      expectedHash: record.hash,
      actualHash,
    }
  }

  return {
    contractRelPath,
    locked: true,
    moved: true,
    expectedHash: record.hash,
    actualHash,
    diff: computeLineDiff(record.snapshot, currentSource),
  }
}
