import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url))
export const GAUNTLET_PKG_ROOT = path.resolve(SELF_DIR, "..")
const pkgRequire = createRequire(import.meta.url)

/**
 * Resolves one of Gauntlet's own modules (`src/<stem>.ts` when running from source,
 * or `dist/<stem>.js` when running from the compiled package).
 */
export function resolveSelfModule(stem: string): string {
  const tsPath = path.join(SELF_DIR, `${stem}.ts`)
  if (existsSync(tsPath)) return tsPath
  const jsPath = path.join(SELF_DIR, `${stem}.js`)
  if (existsSync(jsPath)) return jsPath
  throw new Error(`Could not locate Gauntlet module "${stem}" in ${SELF_DIR}`)
}

export function resolveGauntletEntry(): string {
  return resolveSelfModule("index")
}

export function resolveDepFile(specifier: string): string {
  return pkgRequire.resolve(specifier)
}

export function resolveDepDir(pkgName: string): string {
  return path.dirname(pkgRequire.resolve(`${pkgName}/package.json`))
}

export function tryResolveConsumerDep(repoRoot: string, specifier: string): string | null {
  try {
    const consumerReq = createRequire(path.join(repoRoot, "package.json"))
    return consumerReq.resolve(specifier)
  } catch {
    try {
      return pkgRequire.resolve(specifier)
    } catch {
      return null
    }
  }
}

export function resolveStrykerNodePath(): string {
  const dirs = new Set<string>()
  dirs.add(path.join(GAUNTLET_PKG_ROOT, "node_modules"))
  try {
    const runnerPkg = pkgRequire.resolve("@stryker-mutator/vitest-runner/package.json")
    // Walk up to the enclosing node_modules directory (handles npm hoisting & pnpm)
    dirs.add(path.resolve(path.dirname(runnerPkg), "../.."))
  } catch {
    // ignore
  }
  return Array.from(dirs).filter((d) => existsSync(d)).join(path.delimiter)
}
