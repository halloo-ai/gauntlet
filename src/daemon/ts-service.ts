import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import ts from "typescript"

export interface TypeDiagnosticItem {
  relPath: string
  line: number
  column: number
  code: number
  message: string
}

interface CachedFileEntry {
  version: number
  mtimeMs: number
  content: string
}

/**
 * Persistent incremental TypeScript Language Service kept warm inside the Gauntlet daemon.
 * Re-reads only modified files on each turn and typechecks strictly the changed files.
 */
export class IncrementalTsService {
  private readonly repoRoot: string
  private readonly compilerOptions: ts.CompilerOptions
  private readonly fileCache = new Map<string, CachedFileEntry>()
  private readonly rootFiles = new Set<string>()
  private readonly service: ts.LanguageService
  private calls = 0

  constructor(repoRoot: string) {
    this.repoRoot = path.resolve(repoRoot)
    const { options, fileNames } = this.loadTsConfig()
    this.compilerOptions = {
      ...options,
      noEmit: true,
      skipLibCheck: true,
    }
    for (const f of fileNames) {
      this.rootFiles.add(path.resolve(f))
    }

    const host: ts.LanguageServiceHost = {
      getScriptFileNames: () => Array.from(this.rootFiles),
      getScriptVersion: (fileName) => {
        const entry = this.getOrLoadFile(fileName)
        return entry ? String(entry.version) : "0"
      },
      getScriptSnapshot: (fileName) => {
        const entry = this.getOrLoadFile(fileName)
        return entry ? ts.ScriptSnapshot.fromString(entry.content) : undefined
      },
      getCurrentDirectory: () => this.repoRoot,
      getCompilationSettings: () => this.compilerOptions,
      getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
      readDirectory: ts.sys.readDirectory,
      directoryExists: ts.sys.directoryExists,
      getDirectories: ts.sys.getDirectories,
    }

    this.service = ts.createLanguageService(host, ts.createDocumentRegistry())
  }

  private loadTsConfig(): { options: ts.CompilerOptions; fileNames: string[] } {
    const configPath = ts.findConfigFile(this.repoRoot, ts.sys.fileExists, "tsconfig.json")
    if (!configPath) {
      return {
        options: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.NodeNext,
          moduleResolution: ts.ModuleResolutionKind.NodeNext,
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
          noEmit: true,
        },
        fileNames: [],
      }
    }
    const readRes = ts.readConfigFile(configPath, ts.sys.readFile)
    if (readRes.error) {
      return { options: { noEmit: true, skipLibCheck: true }, fileNames: [] }
    }
    const parsed = ts.parseJsonConfigFileContent(readRes.config, ts.sys, path.dirname(configPath))
    return { options: parsed.options, fileNames: parsed.fileNames }
  }

  private getOrLoadFile(fileName: string): CachedFileEntry | undefined {
    const abs = path.resolve(fileName)
    if (!existsSync(abs)) {
      this.fileCache.delete(abs)
      return undefined
    }
    let mtimeMs = 0
    try {
      mtimeMs = statSync(abs).mtimeMs
    } catch {
      return undefined
    }
    const existing = this.fileCache.get(abs)
    if (existing && existing.mtimeMs === mtimeMs) {
      return existing
    }
    const content = readFileSync(abs, "utf8")
    const entry: CachedFileEntry = {
      version: existing ? existing.version + 1 : 1,
      mtimeMs,
      content,
    }
    this.fileCache.set(abs, entry)
    return entry
  }

  /**
   * Synchronizes modified files and returns syntactic + semantic diagnostics strictly for `relPaths`.
   */
  checkFiles(relPaths: string[]): { diagnostics: TypeDiagnosticItem[]; ms: number; warm: boolean } {
    const start = performance.now()
    const warm = this.calls > 0
    this.calls++

    const targets: string[] = []
    for (const rel of relPaths) {
      if (!/\.(ts|tsx|mts|cts)$/i.test(rel)) continue
      const abs = path.resolve(this.repoRoot, rel)
      if (!existsSync(abs)) {
        this.rootFiles.delete(abs)
        this.fileCache.delete(abs)
        continue
      }
      this.rootFiles.add(abs)
      this.getOrLoadFile(abs)
      targets.push(abs)
    }

    const diagnostics: TypeDiagnosticItem[] = []
    for (const abs of targets) {
      const raw = [
        ...this.service.getSyntacticDiagnostics(abs),
        ...this.service.getSemanticDiagnostics(abs),
      ]
      for (const d of raw) {
        if (d.category !== ts.DiagnosticCategory.Error) continue
        const sf = d.file
        let line = 1
        let column = 1
        if (sf && d.start !== undefined) {
          const pos = sf.getLineAndCharacterOfPosition(d.start)
          line = pos.line + 1
          column = pos.character + 1
        }
        diagnostics.push({
          relPath: path.relative(this.repoRoot, abs).split(path.sep).join("/"),
          line,
          column,
          code: d.code,
          message: ts.flattenDiagnosticMessageText(d.messageText, " "),
        })
      }
    }

    return {
      diagnostics,
      ms: Math.round(performance.now() - start),
      warm,
    }
  }

  dispose(): void {
    this.service.dispose()
    this.fileCache.clear()
  }
}
