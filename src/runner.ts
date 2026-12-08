import { execFile } from "node:child_process"
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { scanFileForAntiCheat } from "./anti-cheat.js"
import { loadGauntletConfig, type GauntletConfig } from "./config.js"
import { resolveContractTargets, type ContractTargetBinding } from "./contract-ast.js"
import type { LineRange } from "./diff-scope.js"
import { discoverContractFiles, scopeDiffToContracts } from "./diff-scope.js"
import { createEphemeralRunDir, saveLastFailures } from "./ephemeral.js"
import { hashMultipleContracts } from "./hash.js"
import { probeNextRouteHandler } from "./http-probe.js"
import { checkContractLock } from "./lock.js"
import { buildMutationTargets, runMutationGate } from "./mutation.js"
import { createBaseWorktree } from "./oracle.js"
import {
  resolveDepDir,
  resolveGauntletEntry,
  resolveSelfModule,
  tryResolveConsumerDep,
} from "./resolve-pkg.js"
import type {
  GauntletVerdict,
  SavedFailureRecord,
  Tier,
  VerdictFailure,
  VerdictStatus,
} from "./types.js"

const execFileAsync = promisify(execFile)

export interface VerifyOptions {
  repoRoot: string
  diffRef: string
  tier: Tier
  budgetTokens: number
  contractPaths?: string[]
  mutationThreshold: number
  mutatorMode: "auto" | "stryker" | "ast"
  ci: boolean
  keep: boolean
  noOracle?: boolean
  baseUrl?: string
  screenshots?: boolean
}

type ContractEntry = {
  contractRelPath: string
  bindings: ContractTargetBinding[]
}

interface RawFailureItem {
  id: string
  contract: string
  contractPath: string
  targetRelPath: string
  exportName: string
  rule: string
  counterexample: unknown
  args: unknown[]
  got: unknown
  old_got?: unknown
  at: string
  verdict: "IMPL_BUG" | "TEST_BUG" | "CONTRACT_AMBIGUOUS"
  hint: string
}

interface RawCollector {
  failures: RawFailureItem[]
  dropped_test_bugs: number
  undeclared_diffs: number
  routes: Array<{
    relPath: string
    config: { path: string; method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; screenOnly?: boolean }
  }>
  screenshots?: string[]
}

function writeSafetySetupFile(runDir: string, blockedHosts: string[], includeDomStubs = false): string {
  const setupPath = path.join(runDir, includeDomStubs ? "ui-safety-setup.ts" : "safety-setup.ts")
  const domStubs = includeDomStubs
    ? `
// Browser API stubs for headless DOM tests (happy-dom / jsdom)
if (typeof window !== "undefined") {
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
  if (!("ResizeObserver" in globalThis)) {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  }
  if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
}
`
    : ""

  const content = `// Gauntlet runtime safety guard: block configured external hosts.
const BLOCKED_HOSTS = ${JSON.stringify(blockedHosts)};

const originalFetch = globalThis.fetch;
if (typeof originalFetch === "function") {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    for (const host of BLOCKED_HOSTS) {
      if (urlStr.includes(host)) {
        throw new Error(\`Gauntlet safety block: forbidden network call to \${host}\`);
      }
    }
    return originalFetch(input, init);
  }) as typeof fetch;
}
${domStubs}`

  writeFileSync(setupPath, content, "utf8")
  return setupPath
}

function writeVitestConfig(
  repoRoot: string,
  runDir: string,
  specPath: string,
  worktreePath: string | null,
  safetySetupPath: string,
  config: GauntletConfig,
  opts: { needsDb: boolean; uiMode: boolean }
): string {
  const configName = opts.uiMode ? "vitest.gauntlet.ui.config.ts" : "vitest.gauntlet.config.ts"
  const configPath = path.join(runDir, configName)
  const gauntletIndex = resolveGauntletEntry()
  const fastCheckDir = resolveDepDir("fast-check")
  const reactPluginPath = tryResolveConsumerDep(repoRoot, "@vitejs/plugin-react")

  const configuredDbSetups = config.dbSetupFiles
    .map((p) => (path.isAbsolute(p) ? p : path.join(repoRoot, p)))
    .filter((p) => existsSync(p))
  const defaultDbSetup = path.join(repoRoot, "tests/setup.ts")
  const dbSetupFiles = opts.needsDb && !opts.uiMode
    ? [safetySetupPath, ...(configuredDbSetups.length > 0 ? configuredDbSetups : existsSync(defaultDbSetup) ? [defaultDbSetup] : [])]
    : [safetySetupPath]

  const configuredGlobalSetups = config.dbGlobalSetup
    .map((p) => (path.isAbsolute(p) ? p : path.join(repoRoot, p)))
    .filter((p) => existsSync(p))
  const defaultGlobalSetup = path.join(repoRoot, "tests/global-setup.ts")
  const globalSetupPaths = configuredGlobalSetups.length > 0
    ? configuredGlobalSetups
    : existsSync(defaultGlobalSetup)
      ? [defaultGlobalSetup]
      : []
  const dbGlobalSetup =
    opts.needsDb && !opts.uiMode && globalSetupPaths.length > 0
      ? `globalSetup: ${JSON.stringify(globalSetupPaths)},`
      : ""

  const reactPluginImport =
    opts.uiMode && reactPluginPath
      ? `import react from ${JSON.stringify(pathToFileURL(reactPluginPath).href)};\n`
      : ""
  const reactPluginCall = opts.uiMode && reactPluginPath ? "react()," : ""

  const uiPkgMap: Record<string, string> = {}
  if (opts.uiMode) {
    for (const pkg of config.uiPackages) {
      const resolved = tryResolveConsumerDep(repoRoot, pkg)
      if (resolved) uiPkgMap[pkg] = resolved
    }
  }

  const uiPkgResolution = opts.uiMode
    ? `
        const UI_PKG_MAP: Record<string, string> = ${JSON.stringify(uiPkgMap)};
        if (Object.prototype.hasOwnProperty.call(UI_PKG_MAP, source)) {
          return UI_PKG_MAP[source];
        }
`
    : ""

  const toPosix = (p: string) => p.split(path.sep).join("/")
  const normalizedSpec = toPosix(specPath)
  const normalizedSetupFiles = dbSetupFiles.map(toPosix)
  const normalizedGlobalSetup = globalSetupPaths.map(toPosix)
  const dbGlobalSetupPosix =
    opts.needsDb && !opts.uiMode && normalizedGlobalSetup.length > 0
      ? `globalSetup: ${JSON.stringify(normalizedGlobalSetup)},`
      : ""

  const content = `import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
${reactPluginImport}
const REPO_ROOT = ${JSON.stringify(repoRoot)};
const WORKTREE_ROOT = ${JSON.stringify(worktreePath)};

function canonicalPath(p: string): string {
  const resolved = path.resolve(p)
  try {
    return existsSync(resolved) ? realpathSync.native(resolved) : resolved
  } catch {
    return resolved
  }
}

function canonicalPathKey(p: string): string {
  const norm = canonicalPath(p).split(path.sep).join("/")
  return process.platform === "win32" ? norm.toLowerCase() : norm
}

export default {
  plugins: [
    ${reactPluginCall}
    {
      name: "gauntlet-worktree-and-src-alias",
      enforce: "pre",
      resolveId(source, importer) {
        if (source === "gauntlet" || source === "gauntlet-verify") {
          return ${JSON.stringify(gauntletIndex)};
        }
        if (source === "fast-check") {
          return this.resolve(${JSON.stringify(fastCheckDir)}, importer, { skipSelf: true });
        }${uiPkgResolution}
        if (process.cwd().includes("stryker-tmp") && importer && source.startsWith(".")) {
          const resolved = path.resolve(path.dirname(importer.split("?")[0]), source);
          const relFromRepo = path.relative(REPO_ROOT, resolved);
          if (!relFromRepo.startsWith("..") && (relFromRepo === "src" || relFromRepo.startsWith("src" + path.sep))) {
            return this.resolve(path.join(process.cwd(), relFromRepo), importer, { skipSelf: true });
          }
        }
        if (source.startsWith("@/")) {
          const baseRoot =
            WORKTREE_ROOT && importer && canonicalPathKey(importer).startsWith(canonicalPathKey(WORKTREE_ROOT))
              ? WORKTREE_ROOT
              : process.cwd().includes("stryker-tmp")
                ? process.cwd()
                : REPO_ROOT;
          return this.resolve(path.join(baseRoot, "src", source.slice(2)), importer, { skipSelf: true });
        }
        return null;
      },
      load(id) {
        const target = process.env.GAUNTLET_MUTANT_TARGET;
        const replacement = process.env.GAUNTLET_MUTANT_SOURCE;
        if (target && replacement && canonicalPathKey(id.split("?")[0]) === canonicalPathKey(target)) {
          return readFileSync(replacement, "utf8");
        }
        return null;
      },
    },
  ],
  test: {
    environment: ${JSON.stringify(opts.uiMode ? "happy-dom" : "node")},
    ${opts.uiMode ? "fileParallelism: true," : ""}
    include: [${JSON.stringify(normalizedSpec)}],
    setupFiles: ${JSON.stringify(normalizedSetupFiles)},
    ${dbGlobalSetupPosix}
    testTimeout: ${opts.needsDb ? 30000 : 60000},
  },
};
`
  writeFileSync(configPath, content, "utf8")
  return configPath
}

function writeHarnessSpec(
  repoRoot: string,
  runDir: string,
  entries: ContractEntry[],
  worktreePath: string | null,
  tier: Tier
): string {
  const specPath = path.join(runDir, "gauntlet.spec.ts")
  const dslPath = resolveSelfModule("dsl")
  const oraclePath = resolveSelfModule("oracle")
  const typeGenPath = resolveSelfModule("type-gen")
  const interleavingPath = resolveSelfModule("interleaving")
  const verdictPath = resolveSelfModule("verdict")

  const serializedEntries = entries.map((e) => ({
    contractRelPath: e.contractRelPath,
    absContractPath: path.join(repoRoot, e.contractRelPath),
    bindings: e.bindings,
  }))

  const content = `import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fc } from "gauntlet";
import { afterAll, describe, expect, it } from "vitest";
import { extractContractsFromModule } from ${JSON.stringify(dslPath)};
import { evaluateWithOracle } from ${JSON.stringify(oraclePath)};
import { synthesizeInputsForContract } from ${JSON.stringify(typeGenPath)};
import { runInterleavingCheck } from ${JSON.stringify(interleavingPath)};
import { deepClone, safeSerialize } from ${JSON.stringify(verdictPath)};

const REPO_ROOT = ${JSON.stringify(repoRoot)};
const WORKTREE_ROOT = ${JSON.stringify(worktreePath)};
const TIER = ${JSON.stringify(tier)} as "fast" | "deep" | "visual";
const ENTRIES = ${JSON.stringify(serializedEntries, null, 2)};

const collector = {
  failures: [] as Array<Record<string, unknown>>,
  dropped_test_bugs: 0,
  undeclared_diffs: 0,
  routes: [] as Array<{ relPath: string; config: unknown }>,
};

let failSeq = 0;

function nextFailureId() {
  failSeq++;
  return \`f-\${String(failSeq).padStart(2, "0")}\`;
}

describe("Gauntlet Contract Verification", () => {
  for (const entry of ENTRIES) {
    it(\`verifies \${entry.contractRelPath}\`, async () => {
      const mod = await import(pathToFileURL(entry.absContractPath).href);
      const contracts = extractContractsFromModule(mod);
      if (contracts.length === 0) {
        return;
      }

      const skipOracle =
        process.env.GAUNTLET_SKIP_ORACLE === "1" ||
        process.cwd().includes("stryker-tmp") ||
        !WORKTREE_ROOT;

      for (let idx = 0; idx < contracts.length; idx++) {
        const c = contracts[idx];
        const fnBindings = entry.bindings.filter((b) => b.kind === "fn");
        const binding =
          fnBindings.find((b) => b.exportName === c.targetName) ??
          fnBindings[idx] ??
          fnBindings[0];

        const targetRelPath = binding?.targetRelPath ?? "unknown";
        const exportName = binding?.exportName ?? c.targetName;
        const targetLocation = \`\${targetRelPath}:\${binding?.line ?? 1}\`;

        if (c.spec.route) {
          collector.routes.push({ relPath: targetRelPath, config: c.spec.route });
        }

        let oldTarget: ((...args: unknown[]) => unknown) | null = null;
        if (!skipOracle && WORKTREE_ROOT && binding) {
          const oldAbs = path.join(WORKTREE_ROOT, binding.targetRelPath);
          try {
            const oldMod = await import(pathToFileURL(oldAbs).href);
            const candidate = oldMod[binding.exportName];
            if (typeof candidate === "function") {
              oldTarget = candidate;
            }
          } catch {
            // New file or failed old import -> treat as new_symbol
          }
        }

        const rawInputs = c.spec.inputs
          ? typeof c.spec.inputs === "function"
            ? c.spec.inputs()
            : c.spec.inputs
          : null;

        const inputOrigin: "explicit" | "auto" = rawInputs ? "explicit" : "auto";
        const tupleArb = rawInputs
          ? rawInputs.length > 0
            ? fc.tuple(...rawInputs)
            : fc.constant([] as unknown[])
          : synthesizeInputsForContract(REPO_ROOT, entry.absContractPath, exportName);

        for (const exampleArgs of c.spec.examples ?? []) {
          const outcome = await evaluateWithOracle(c, exampleArgs, {
            oldTarget,
            repoRoot: REPO_ROOT,
            targetLocation,
            inputOrigin: "example",
          });
          if (!outcome.ok && outcome.classification !== "TEST_BUG") {
            const id = nextFailureId();
            if (outcome.classification === "CONTRACT_AMBIGUOUS") collector.undeclared_diffs++;
            collector.failures.push({
              id,
              contract: \`\${entry.contractRelPath}#\${exportName}\`,
              contractPath: entry.contractRelPath,
              targetRelPath,
              exportName,
              rule: outcome.rule ?? "unknown",
              counterexample: safeSerialize(exampleArgs),
              args: deepClone(exampleArgs),
              got: outcome.got,
              ...(outcome.oldGot !== undefined ? { old_got: outcome.oldGot } : {}),
              at: outcome.at ?? targetLocation,
              verdict: outcome.classification ?? "IMPL_BUG",
              hint: outcome.hint ?? "Example failed contract",
            });
            throw new Error(\`[\${outcome.classification}] \${outcome.rule}: \${outcome.hint}\`);
          }
        }

        const numRuns = c.spec.numRuns ?? (TIER === "deep" ? 200 : 80);
        let lastFailureArgs: unknown[] | null = null;
        let lastOutcome: Awaited<ReturnType<typeof evaluateWithOracle>> | null = null;

        try {
          await fc.assert(
            fc.asyncProperty(tupleArb, async (args) => {
              const outcome = await evaluateWithOracle(c, args as unknown[], {
                oldTarget,
                repoRoot: REPO_ROOT,
                targetLocation,
                inputOrigin,
              });
              if (outcome.ok) return true;
              if (outcome.classification === "TEST_BUG") {
                collector.dropped_test_bugs++;
                return true;
              }
              lastFailureArgs = deepClone(args as unknown[]);
              lastOutcome = outcome;
              return false;
            }),
            {
              numRuns,
              ...(c.spec.seed !== undefined ? { seed: c.spec.seed } : {}),
            }
          );
        } catch (err) {
          const shrunkArgs = lastFailureArgs ?? [];
          const finalOutcome =
            lastFailureArgs
              ? await evaluateWithOracle(c, deepClone(lastFailureArgs), {
                  oldTarget,
                  repoRoot: REPO_ROOT,
                  targetLocation,
                  inputOrigin,
                })
              : lastOutcome;

          const id = nextFailureId();
          const cls = finalOutcome?.classification ?? "IMPL_BUG";
          if (cls === "CONTRACT_AMBIGUOUS") collector.undeclared_diffs++;
          collector.failures.push({
            id,
            contract: \`\${entry.contractRelPath}#\${exportName}\`,
            contractPath: entry.contractRelPath,
            targetRelPath,
            exportName,
            rule: finalOutcome?.rule ?? "property_failure",
            counterexample: safeSerialize(shrunkArgs),
            args: shrunkArgs,
            got: finalOutcome?.got ?? safeSerialize(err),
            ...(finalOutcome?.oldGot !== undefined ? { old_got: finalOutcome.oldGot } : {}),
            at: finalOutcome?.at ?? targetLocation,
            verdict: cls,
            hint: finalOutcome?.hint ?? (err instanceof Error ? err.message : String(err)),
          });
          throw err;
        }

        if (TIER === "deep" && c.spec.concurrent && !process.env.GAUNTLET_MUTANT_TARGET && !process.cwd().includes("stryker-tmp")) {
          const arbs = rawInputs ?? [];
          const raceOutcome = await runInterleavingCheck(c, arbs, { repoRoot: REPO_ROOT });
          if (!raceOutcome.ok) {
            const id = nextFailureId();
            collector.failures.push({
              id,
              contract: \`\${entry.contractRelPath}#\${exportName}\`,
              contractPath: entry.contractRelPath,
              targetRelPath,
              exportName,
              rule: "concurrent.interleaving",
              counterexample: raceOutcome.counterexample,
              args: [],
              got: raceOutcome.got,
              at: raceOutcome.at ?? targetLocation,
              verdict: "IMPL_BUG",
              hint: raceOutcome.hint ?? "Concurrent race detected",
            });
            expect(raceOutcome.ok).toBe(true);
          }
        }
      }
    });
  }
});

afterAll(() => {
  const outPath = process.env.GAUNTLET_RAW_VERDICT_PATH;
  if (outPath) {
    writeFileSync(outPath, JSON.stringify(collector, null, 2), "utf8");
  }
});
`
  writeFileSync(specPath, content, "utf8")
  return specPath
}

function writeUiHarnessSpec(
  repoRoot: string,
  runDir: string,
  entries: ContractEntry[],
  worktreePath: string | null,
  tier: Tier
): string {
  const specPath = path.join(runDir, "gauntlet-ui.spec.ts")
  const dslPath = resolveSelfModule("dsl")
  const uiRunnerPath = resolveSelfModule("ui-runner")
  const verdictPath = resolveSelfModule("verdict")

  const serializedEntries = entries.map((e) => ({
    contractRelPath: e.contractRelPath,
    absContractPath: path.join(repoRoot, e.contractRelPath),
    bindings: e.bindings,
  }))

  const content = `import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fc } from "gauntlet";
import { afterAll, describe, it } from "vitest";
import { extractUiContractsFromModule } from ${JSON.stringify(dslPath)};
import { evaluateUiContract } from ${JSON.stringify(uiRunnerPath)};
import { deepClone, safeSerialize } from ${JSON.stringify(verdictPath)};

const REPO_ROOT = ${JSON.stringify(repoRoot)};
const WORKTREE_ROOT = ${JSON.stringify(worktreePath)};
const TIER = ${JSON.stringify(tier)} as "fast" | "deep" | "visual";
const ENTRIES = ${JSON.stringify(serializedEntries, null, 2)};

const collector = {
  failures: [] as Array<Record<string, unknown>>,
  dropped_test_bugs: 0,
  undeclared_diffs: 0,
  routes: [] as Array<{ relPath: string; config: unknown }>,
};

let failSeq = 0;

function nextFailureId() {
  failSeq++;
  return \`ui-\${String(failSeq).padStart(2, "0")}\`;
}

describe("Gauntlet UI Contract Verification", () => {
  for (const entry of ENTRIES) {
    it(\`verifies UI \${entry.contractRelPath}\`, async () => {
      const mod = await import(pathToFileURL(entry.absContractPath).href);
      const contracts = extractUiContractsFromModule(mod);
      if (contracts.length === 0) return;

      const skipOracle =
        process.env.GAUNTLET_SKIP_ORACLE === "1" ||
        process.cwd().includes("stryker-tmp") ||
        !WORKTREE_ROOT;

      for (let idx = 0; idx < contracts.length; idx++) {
        const c = contracts[idx];
        const uiBindings = entry.bindings.filter((b) => b.kind === "ui");
        const binding =
          uiBindings.find((b) => b.exportName === c.targetName) ??
          uiBindings[idx] ??
          uiBindings[0];

        const targetRelPath = binding?.targetRelPath ?? "unknown";
        const exportName = binding?.exportName ?? c.targetName;
        const targetLocation = \`\${targetRelPath}:\${binding?.line ?? 1}\`;

        let oldTarget = null;
        if (!skipOracle && WORKTREE_ROOT && binding) {
          const oldAbs = path.join(WORKTREE_ROOT, binding.targetRelPath);
          try {
            const oldMod = await import(pathToFileURL(oldAbs).href);
            const candidate = oldMod[binding.exportName];
            if (typeof candidate === "function") {
              oldTarget = candidate;
            }
          } catch {
            // New component or not present in HEAD -> treat as new_symbol
          }
        }

        // 1. Run explicit example props
        for (const exampleProps of c.spec.examples ?? []) {
          const outcome = await evaluateUiContract(c, exampleProps, {
            oldTarget,
            repoRoot: REPO_ROOT,
            targetLocation,
          });
          if (!outcome.ok && outcome.classification !== "TEST_BUG") {
            const id = nextFailureId();
            if (outcome.classification === "CONTRACT_AMBIGUOUS") collector.undeclared_diffs++;
            collector.failures.push({
              id,
              contract: \`\${entry.contractRelPath}#\${exportName}\`,
              contractPath: entry.contractRelPath,
              targetRelPath,
              exportName,
              rule: outcome.rule ?? "ui_invariant",
              counterexample: safeSerialize(exampleProps),
              args: [deepClone(exampleProps)],
              got: outcome.got,
              ...(outcome.oldGot !== undefined ? { old_got: outcome.oldGot } : {}),
              at: outcome.at ?? targetLocation,
              verdict: outcome.classification ?? "IMPL_BUG",
              hint: outcome.hint ?? "UI example failed contract",
            });
            throw new Error(\`[\${outcome.classification}] \${outcome.rule}: \${outcome.hint}\`);
          }
        }

        // 2. Property-based adversarial prop fuzzing
        const propsArb = c.spec.props
          ? typeof c.spec.props === "function"
            ? c.spec.props()
            : c.spec.props
          : null;

        if (propsArb) {
          const numRuns = c.spec.numRuns ?? (TIER === "deep" ? 50 : 25);
          let lastFailureProps: unknown = null;
          let lastOutcome: Awaited<ReturnType<typeof evaluateUiContract>> | null = null;

          try {
            await fc.assert(
              fc.asyncProperty(propsArb, async (props) => {
                const outcome = await evaluateUiContract(c, props, {
                  oldTarget,
                  repoRoot: REPO_ROOT,
                  targetLocation,
                });
                if (outcome.ok) return true;
                if (outcome.classification === "TEST_BUG") {
                  collector.dropped_test_bugs++;
                  return true;
                }
                lastFailureProps = deepClone(props);
                lastOutcome = outcome;
                return false;
              }),
              {
                numRuns,
                ...(c.spec.seed !== undefined ? { seed: c.spec.seed } : {}),
              }
            );
          } catch (err) {
            const finalOutcome =
              lastFailureProps !== null
                ? await evaluateUiContract(c, deepClone(lastFailureProps), {
                    oldTarget,
                    repoRoot: REPO_ROOT,
                    targetLocation,
                  })
                : lastOutcome;

            const id = nextFailureId();
            const cls = finalOutcome?.classification ?? "IMPL_BUG";
            if (cls === "CONTRACT_AMBIGUOUS") collector.undeclared_diffs++;
            collector.failures.push({
              id,
              contract: \`\${entry.contractRelPath}#\${exportName}\`,
              contractPath: entry.contractRelPath,
              targetRelPath,
              exportName,
              rule: finalOutcome?.rule ?? "ui_property_failure",
              counterexample: safeSerialize(lastFailureProps),
              args: [lastFailureProps],
              got: finalOutcome?.got ?? safeSerialize(err),
              ...(finalOutcome?.oldGot !== undefined ? { old_got: finalOutcome.oldGot } : {}),
              at: finalOutcome?.at ?? targetLocation,
              verdict: cls,
              hint: finalOutcome?.hint ?? (err instanceof Error ? err.message : String(err)),
            });
            throw err;
          }
        }
      }
    });
  }
});

afterAll(() => {
  const outPath = process.env.GAUNTLET_RAW_VERDICT_PATH;
  if (outPath) {
    writeFileSync(outPath, JSON.stringify(collector, null, 2), "utf8");
  }
});
`
  writeFileSync(specPath, content, "utf8")
  return specPath
}

function writeBrowserHarnessSpec(
  repoRoot: string,
  runDir: string,
  entries: ContractEntry[],
  opts: { baseUrl?: string; captureScreenshots: boolean }
): string {
  const specPath = path.join(runDir, "gauntlet-browser.spec.ts")
  const dslPath = resolveSelfModule("dsl")
  const browserProbePath = resolveSelfModule("browser-probe")

  const serializedEntries = entries.map((e) => ({
    contractRelPath: e.contractRelPath,
    absContractPath: path.join(repoRoot, e.contractRelPath),
  }))

  const content = `import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { afterAll, describe, it } from "vitest";
import { extractBrowserContractsFromModule } from ${JSON.stringify(dslPath)};
import { runBrowserContract } from ${JSON.stringify(browserProbePath)};

const REPO_ROOT = ${JSON.stringify(repoRoot)};
const BASE_URL = ${JSON.stringify(opts.baseUrl)};
const CAPTURE_SCREENSHOTS = ${JSON.stringify(opts.captureScreenshots)};
const ENTRIES = ${JSON.stringify(serializedEntries, null, 2)};

const collector = {
  failures: [] as Array<Record<string, unknown>>,
  dropped_test_bugs: 0,
  undeclared_diffs: 0,
  routes: [] as Array<{ relPath: string; config: unknown }>,
  screenshots: [] as string[],
};

let failSeq = 0;

function nextFailureId() {
  failSeq++;
  return \`vis-\${String(failSeq).padStart(2, "0")}\`;
}

describe("Gauntlet Browser Contract Verification", () => {
  for (const entry of ENTRIES) {
    it(\`verifies visual \${entry.contractRelPath}\`, async () => {
      const mod = await import(pathToFileURL(entry.absContractPath).href);
      const contracts = extractBrowserContractsFromModule(mod);
      for (const bc of contracts) {
        const res = await runBrowserContract(REPO_ROOT, bc, {
          baseUrl: BASE_URL,
          captureScreenshots: CAPTURE_SCREENSHOTS,
        });
        collector.screenshots.push(...res.screenshots);
        for (const f of res.failures) {
          collector.failures.push({
            id: nextFailureId(),
            contract: f.contract ?? entry.contractRelPath,
            contractPath: entry.contractRelPath,
            targetRelPath: entry.contractRelPath,
            exportName: bc.targetName,
            rule: f.rule,
            counterexample: null,
            args: [],
            got: f.got,
            at: f.at,
            verdict: f.verdict,
            hint: f.hint,
          });
        }
      }
    });
  }
});

afterAll(() => {
  const outPath = process.env.GAUNTLET_RAW_VERDICT_PATH;
  if (outPath) {
    writeFileSync(outPath, JSON.stringify(collector, null, 2), "utf8");
  }
});
`
  writeFileSync(specPath, content, "utf8")
  return specPath
}

async function runVitestSubprocess(
  repoRoot: string,
  vitestConfigPath: string,
  rawVerdictPath: string,
  selectedContracts: ContractEntry[],
  tier: Tier
): Promise<RawCollector> {
  const vitestBin = path.join(resolveDepDir("vitest"), "vitest.mjs")
  let runnerErrorText = ""
  try {
    await execFileAsync(
      process.execPath,
      [vitestBin, "run", "--config", vitestConfigPath],
      {
        cwd: repoRoot,
        timeout: tier === "fast" ? 30_000 : 180_000,
        maxBuffer: 10 * 1024 * 1024,
        env: {
          ...process.env,
          GAUNTLET_RAW_VERDICT_PATH: rawVerdictPath,
        },
      }
    )
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string }
    runnerErrorText = `${e.stderr ?? ""}\n${e.stdout ?? ""}\n${e.message ?? ""}`.trim()
  }

  if (existsSync(rawVerdictPath)) {
    return JSON.parse(readFileSync(rawVerdictPath, "utf8")) as RawCollector
  }
  return {
    failures: runnerErrorText
      ? [
          {
            id: "f-01",
            contract: selectedContracts[0]?.contractRelPath ?? "unknown",
            contractPath: selectedContracts[0]?.contractRelPath ?? "unknown",
            targetRelPath: selectedContracts[0]?.bindings[0]?.targetRelPath ?? "unknown",
            exportName: selectedContracts[0]?.bindings[0]?.exportName ?? "unknown",
            rule: "harness_error",
            counterexample: null,
            args: [],
            got: runnerErrorText.slice(0, 400),
            at: selectedContracts[0]?.contractRelPath ?? "unknown",
            verdict: "IMPL_BUG",
            hint: "Gauntlet Vitest harness failed before emitting raw verdict",
          },
        ]
      : [],
    dropped_test_bugs: 0,
    undeclared_diffs: 0,
    routes: [],
  }
}

function isUiEntry(entry: ContractEntry): boolean {
  if (/\.contract\.tsx$/i.test(entry.contractRelPath)) return true
  return entry.bindings.some((b) => b.kind === "ui")
}

function isFnEntry(entry: ContractEntry): boolean {
  return entry.bindings.some((b) => b.kind === "fn") || (!isUiEntry(entry) && !entry.bindings.some((b) => b.kind === "browser"))
}

function isBrowserEntry(entry: ContractEntry): boolean {
  return entry.bindings.some((b) => b.kind === "browser")
}

export async function runGauntletVerify(opts: VerifyOptions): Promise<GauntletVerdict> {
  const start = performance.now()
  const rawRoot = path.resolve(opts.repoRoot)
  let repoRoot = rawRoot
  try {
    if (existsSync(rawRoot)) repoRoot = realpathSync.native(rawRoot)
  } catch {
    // keep resolved path
  }
  const { diffRef, tier } = opts
  const config = loadGauntletConfig(repoRoot)

  // 1. Discover target contracts via --contract, visual discovery, or TS diff scoping
  let scopeResult: ReturnType<typeof scopeDiffToContracts> | null = null
  let selectedContracts: ContractEntry[] = []

  if (opts.contractPaths && opts.contractPaths.length > 0) {
    selectedContracts = opts.contractPaths.map((p) => {
      const abs = path.isAbsolute(p) ? p : path.resolve(repoRoot, p)
      const rel = path.relative(repoRoot, abs).split(path.sep).join("/")
      return {
        contractRelPath: rel,
        bindings: resolveContractTargets(repoRoot, abs),
      }
    })
  } else if (tier === "visual") {
    const allContracts = discoverContractFiles(repoRoot)
    selectedContracts = allContracts
      .map((rel) => ({
        contractRelPath: rel,
        bindings: resolveContractTargets(repoRoot, rel),
      }))
      .filter((entry) => entry.bindings.some((b) => b.kind === "browser"))
  } else {
    scopeResult = scopeDiffToContracts(repoRoot, diffRef)
    selectedContracts = scopeResult.matchedContracts
  }

  // Advisory pass if no contracts match in CI or diff mode
  if (selectedContracts.length === 0) {
    const hasLocksInDiff = (scopeResult?.lockFilesInDiff.length ?? 0) > 0
    return {
      status: hasLocksInDiff ? "FAIL" : "PASS",
      tier,
      contract_hash: "none",
      contracts_run: [],
      failures: hasLocksInDiff
        ? [
            {
              rule: "locked_contract_missing",
              at: scopeResult!.lockFilesInDiff[0],
              verdict: "IMPL_BUG",
              hint: "PR contains a lockfile without a matching runnable contract",
            },
          ]
        : [],
      dropped_test_bugs: 0,
      mutation_score: null,
      undeclared_diffs: 0,
      goalpost_moved: false,
      ...(scopeResult?.uncoveredExports.length ? { uncovered_exports: scopeResult.uncoveredExports } : {}),
      ...(opts.ci && !hasLocksInDiff ? { advisory: true } : {}),
      ms: Math.round(performance.now() - start),
    }
  }

  // 2. Check locks and static anti-cheat on every selected contract
  const sources: string[] = []
  let goalpostMoved = false
  const contractDiffs: string[] = []
  const antiCheatFailures: VerdictFailure[] = []

  for (const entry of selectedContracts) {
    const abs = path.join(repoRoot, entry.contractRelPath)
    if (!existsSync(abs)) {
      antiCheatFailures.push({
        rule: "contract_not_found",
        at: entry.contractRelPath,
        verdict: "IMPL_BUG",
        hint: `Contract file ${entry.contractRelPath} does not exist`,
      })
      continue
    }
    sources.push(readFileSync(abs, "utf8"))

    const lockCheck = checkContractLock(repoRoot, abs)
    if (lockCheck.moved) {
      goalpostMoved = true
      if (lockCheck.diff) contractDiffs.push(`[${entry.contractRelPath}]\n${lockCheck.diff}`)
    }

    const violations = scanFileForAntiCheat(repoRoot, abs, tier, {
      blockedHosts: config.blockedHosts,
      secretEnvKeys: config.secretEnvKeys,
    })
    for (const v of violations) {
      antiCheatFailures.push({
        contract: entry.contractRelPath,
        rule: v.rule,
        at: v.at,
        verdict: "IMPL_BUG",
        hint: v.detail,
      })
    }
  }

  const contractHash = hashMultipleContracts(sources)

  if (antiCheatFailures.length > 0) {
    return {
      status: "FAIL",
      tier,
      contract_hash: contractHash.slice(0, 12),
      contracts_run: selectedContracts.map((c) => c.contractRelPath),
      failures: antiCheatFailures,
      dropped_test_bugs: 0,
      mutation_score: null,
      undeclared_diffs: 0,
      goalpost_moved: goalpostMoved,
      ...(contractDiffs.length > 0 ? { contract_diff: contractDiffs.join("\n") } : {}),
      ms: Math.round(performance.now() - start),
    }
  }

  const fnEntries = selectedContracts.filter(isFnEntry)
  const uiEntries = selectedContracts.filter(isUiEntry)
  const browserEntries = selectedContracts.filter(isBrowserEntry)

  const needWorktree = !opts.noOracle && (fnEntries.length > 0 || uiEntries.length > 0)
  const ephemeral = createEphemeralRunDir(repoRoot, opts.keep)
  const worktree = needWorktree ? createBaseWorktree(repoRoot, ephemeral.runDir, diffRef) : null
  const needsDb = sources.some((src) => /needsDb\s*:\s*true/.test(src))

  try {
    const rawFailures: RawFailureItem[] = []
    let droppedTestBugs = 0
    let undeclaredDiffs = 0
    const collectedRoutes: RawCollector["routes"] = []
    let vitestFnConfigPath: string | null = null
    let vitestUiConfigPath: string | null = null

    if (fnEntries.length > 0) {
      const fnSafety = writeSafetySetupFile(ephemeral.runDir, config.blockedHosts, false)
      const fnSpec = writeHarnessSpec(repoRoot, ephemeral.runDir, fnEntries, worktree?.worktreePath ?? null, tier)
      vitestFnConfigPath = writeVitestConfig(repoRoot, ephemeral.runDir, fnSpec, worktree?.worktreePath ?? null, fnSafety, config, {
        needsDb,
        uiMode: false,
      })
      const rawFn = await runVitestSubprocess(
        repoRoot,
        vitestFnConfigPath,
        path.join(ephemeral.runDir, "raw-fn-verdict.json"),
        fnEntries,
        tier
      )
      rawFailures.push(...rawFn.failures)
      droppedTestBugs += rawFn.dropped_test_bugs
      undeclaredDiffs += rawFn.undeclared_diffs
      collectedRoutes.push(...rawFn.routes)
    }

    if (uiEntries.length > 0) {
      const uiSafety = writeSafetySetupFile(ephemeral.runDir, config.blockedHosts, true)
      const uiSpec = writeUiHarnessSpec(repoRoot, ephemeral.runDir, uiEntries, worktree?.worktreePath ?? null, tier)
      vitestUiConfigPath = writeVitestConfig(repoRoot, ephemeral.runDir, uiSpec, worktree?.worktreePath ?? null, uiSafety, config, {
        needsDb: false,
        uiMode: true,
      })
      const rawUi = await runVitestSubprocess(
        repoRoot,
        vitestUiConfigPath,
        path.join(ephemeral.runDir, "raw-ui-verdict.json"),
        uiEntries,
        tier
      )
      rawFailures.push(...rawUi.failures)
      droppedTestBugs += rawUi.dropped_test_bugs
      undeclaredDiffs += rawUi.undeclared_diffs
    }

    const failures: VerdictFailure[] = rawFailures.map((f) => ({
      id: f.id,
      contract: f.contract,
      rule: f.rule,
      counterexample: f.counterexample,
      got: f.got,
      ...(f.old_got !== undefined ? { old_got: f.old_got } : {}),
      at: f.at,
      verdict: f.verdict,
      hint: f.hint,
    }))

    // Real Browser probes when `--tier visual` or explicitly selected via `--contract`
    const screenshots: string[] = []
    if (browserEntries.length > 0 && (tier === "visual" || Boolean(opts.contractPaths?.length))) {
      const browserSafety = writeSafetySetupFile(ephemeral.runDir, config.blockedHosts, false)
      const browserSpec = writeBrowserHarnessSpec(repoRoot, ephemeral.runDir, browserEntries, {
        baseUrl: opts.baseUrl,
        captureScreenshots: Boolean(opts.screenshots || tier === "visual"),
      })
      const browserConfigPath = writeVitestConfig(repoRoot, ephemeral.runDir, browserSpec, null, browserSafety, config, {
        needsDb: false,
        uiMode: false,
      })
      const rawBrowser = await runVitestSubprocess(
        repoRoot,
        browserConfigPath,
        path.join(ephemeral.runDir, "raw-browser-verdict.json"),
        browserEntries,
        tier
      )
      for (const f of rawBrowser.failures) {
        failures.push({
          id: f.id,
          contract: f.contract,
          rule: f.rule,
          counterexample: f.counterexample,
          got: f.got,
          at: f.at,
          verdict: f.verdict,
          hint: f.hint,
        })
      }
      if (rawBrowser.screenshots) {
        screenshots.push(...rawBrowser.screenshots)
      }
    }

    if (rawFailures.length > 0) {
      const savedRecords: SavedFailureRecord[] = rawFailures.map((f) => ({
        id: f.id,
        contractPath: f.contractPath,
        targetRelPath: f.targetRelPath,
        exportName: f.exportName,
        rule: f.rule,
        args: f.args ?? [],
        got: f.got,
        ...(f.old_got !== undefined ? { oldGot: f.old_got } : {}),
        verdict: f.verdict,
        hint: f.hint,
        at: f.at,
        createdAt: new Date().toISOString(),
      }))
      saveLastFailures(repoRoot, savedRecords)
    }

    // 4. Deep tier additions: Mutation Gate + HTTP Route Probes
    let mutationScore: number | null = null
    let mutatorEngine: "stryker" | "ast" | undefined
    let survivingMutants: GauntletVerdict["surviving_mutants"]

    if (tier === "deep" && failures.length === 0) {
      const changedRangeMap = new Map<string, LineRange[]>()
      for (const exp of scopeResult?.changedExports ?? []) {
        changedRangeMap.set(`${exp.relPath}::${exp.exportName}`, [
          { start: exp.startLine, end: exp.endLine },
        ])
      }

      const runMutationGroup = async (
        groupEntries: ContractEntry[],
        cfgPath: string | null,
        mode: "auto" | "stryker" | "ast"
      ) => {
        if (!cfgPath || groupEntries.length === 0) return
        const mutSpecs = groupEntries.flatMap((c) =>
          c.bindings
            .filter((b) => b.kind !== "browser")
            .map((b) => ({
              targetRelPath: b.targetRelPath,
              exportName: b.exportName,
              changedRanges: changedRangeMap.get(`${b.targetRelPath}::${b.exportName}`),
            }))
        )
        const targets = buildMutationTargets(repoRoot, mutSpecs)
        if (targets.length === 0) return
        const mutRes = await runMutationGate(repoRoot, ephemeral.runDir, cfgPath, targets, mode)
        mutationScore = mutationScore === null ? mutRes.score : Math.min(mutationScore, mutRes.score)
        mutatorEngine = mutRes.engine
        if (mutRes.survivingMutants.length > 0) {
          survivingMutants = [...(survivingMutants ?? []), ...mutRes.survivingMutants]
        }
        if (mutRes.score < opts.mutationThreshold) {
          failures.push({
            rule: "mutation_gate",
            at: targets[0].relPath,
            verdict: "IMPL_BUG",
            got: { score: mutRes.score, killed: mutRes.killed, total: mutRes.total },
            hint: `Mutation score ${mutRes.score} is below required ${opts.mutationThreshold}; strengthen contract invariants or examples`,
          })
        }
      }

      await runMutationGroup(fnEntries, vitestFnConfigPath, opts.mutatorMode)
      await runMutationGroup(
        uiEntries,
        vitestUiConfigPath,
        opts.mutatorMode === "stryker" ? "stryker" : "ast"
      )

      const probedRoutes = new Set<string>()
      for (const r of collectedRoutes) {
        probedRoutes.add(r.relPath)
        const routeFailures = await probeNextRouteHandler(repoRoot, r.relPath, r.config)
        failures.push(...routeFailures)
      }
      for (const changedRoute of scopeResult?.changedRouteFiles ?? []) {
        if (probedRoutes.has(changedRoute)) continue
        const apiPath = "/" + changedRoute.replace(/^src\/app\//, "").replace(/\/route\.ts$/, "")
        for (const method of ["GET", "POST"] as const) {
          const routeFailures = await probeNextRouteHandler(repoRoot, changedRoute, {
            path: apiPath,
            method,
            authRequired: true,
          })
          failures.push(...routeFailures)
        }
      }
    }

    let status: VerdictStatus = "PASS"
    if (goalpostMoved) {
      status = "GOALPOST_MOVED"
    } else if (failures.some((f) => f.verdict === "CONTRACT_AMBIGUOUS") || undeclaredDiffs > 0) {
      status = "CONTRACT_AMBIGUOUS"
    } else if (failures.length > 0) {
      status = "FAIL"
    }

    return {
      status,
      tier,
      contract_hash: contractHash.slice(0, 12),
      contracts_run: selectedContracts.map((c) => c.contractRelPath),
      failures,
      dropped_test_bugs: droppedTestBugs,
      mutation_score: mutationScore,
      ...(mutatorEngine ? { mutator_engine: mutatorEngine } : {}),
      ...(survivingMutants ? { surviving_mutants: survivingMutants } : {}),
      undeclared_diffs: undeclaredDiffs,
      goalpost_moved: goalpostMoved,
      ...(contractDiffs.length > 0 ? { contract_diff: contractDiffs.join("\n") } : {}),
      ...(scopeResult?.uncoveredExports.length ? { uncovered_exports: scopeResult.uncoveredExports } : {}),
      ...(screenshots.length > 0 ? { screenshots } : {}),
      ms: Math.round(performance.now() - start),
    }
  } finally {
    worktree?.cleanup()
    ephemeral.cleanup()
  }
}
