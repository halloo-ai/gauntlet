import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

export interface GauntletConfig {
  contractsDir: string
  locksDir: string
  blockedHosts: string[]
  secretEnvKeys: string[]
  dbSetupFiles: string[]
  dbGlobalSetup: string[]
  defaultJargonTerms: string[]
  defaultBrandTerms: string[]
  uiPackages: string[]
}

const DEFAULT_SECRET_ENV_KEYS = [
  "DATABASE_URL",
  "JWT_SECRET",
  "ENCRYPTION_KEY",
  "PRIVATE_KEY",
]

const DEFAULT_UI_PACKAGES = [
  "react",
  "react-dom",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "@testing-library/react",
  "@testing-library/dom",
  "lucide-react",
]

export function loadGauntletConfig(repoRoot: string): GauntletConfig {
  const configPath = path.join(repoRoot, "gauntlet.config.json")
  let user: Partial<GauntletConfig> = {}
  if (existsSync(configPath)) {
    try {
      user = JSON.parse(readFileSync(configPath, "utf8")) as Partial<GauntletConfig>
    } catch {
      user = {}
    }
  }

  return {
    contractsDir: user.contractsDir ?? "contracts",
    locksDir: user.locksDir ?? ".gauntlet/locks",
    blockedHosts: user.blockedHosts ?? [],
    secretEnvKeys: user.secretEnvKeys ?? DEFAULT_SECRET_ENV_KEYS,
    dbSetupFiles: user.dbSetupFiles ?? [],
    dbGlobalSetup: user.dbGlobalSetup ?? [],
    defaultJargonTerms: user.defaultJargonTerms ?? ["Run #", "InternalError"],
    defaultBrandTerms: user.defaultBrandTerms ?? [],
    uiPackages: [...new Set([...DEFAULT_UI_PACKAGES, ...(user.uiPackages ?? [])])],
  }
}
