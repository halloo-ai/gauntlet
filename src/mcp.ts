import readline from "node:readline"
import { getDaemonStatus, runZeroConfigViaDaemon } from "./daemon/client.js"
import { lockContractFile } from "./lock.js"
import { formatZeroConfigVerdict } from "./zero-config.js"

interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

interface JsonRpcResponse {
  jsonrpc: "2.0"
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string }
}

const MCP_TOOLS = [
  {
    name: "verify_diff",
    description:
      "Runs Gauntlet's sub-second zero-config inner-loop verification (incremental TS, warm Vitest affected tests, static + System-One anti-cheat, optional ternary mutation) and returns a token-budgeted JSON verdict.",
    inputSchema: {
      type: "object",
      properties: {
        diffRef: { type: "string", description: "Git base ref (default HEAD)" },
        runMutation: { type: "boolean", description: "Run fast ternary mutation gate on changed lines (default true)" },
        runJudge: { type: "boolean", description: "Run System-One anti-cheat & risk router (default true)" },
        runEscalation: { type: "boolean", description: "Run Loop 2 AppSec CoT escalation when System-One escalates (default false for inner loop)" },
        intent: { type: "string", description: "Short description of the intended change" },
        budgetTokens: { type: "number", description: "Max output tokens (default 1200)" },
      },
    },
  },
  {
    name: "verify_pre_pr",
    description:
      "Runs Gauntlet's pre-PR verification loop with stricter mutation threshold and risk escalation checks.",
    inputSchema: {
      type: "object",
      properties: {
        diffRef: { type: "string", description: "Git base ref (default origin/main or HEAD)" },
        intent: { type: "string", description: "Short description of the PR intent" },
        budgetTokens: { type: "number", description: "Max output tokens (default 1800)" },
      },
    },
  },
  {
    name: "lock_contract",
    description: "Computes and locks the SHA-256 hash of a Gauntlet .contract.ts file.",
    inputSchema: {
      type: "object",
      required: ["contractPath"],
      properties: {
        contractPath: { type: "string", description: "Relative path to the .contract.ts file" },
      },
    },
  },
  {
    name: "daemon_status",
    description: "Returns live status of the warm Gauntlet verification daemon.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
]

export async function handleMcpRequest(
  repoRoot: string,
  req: JsonRpcRequest
): Promise<JsonRpcResponse | null> {
  // Notifications have no id and expect no response
  if (req.id === undefined) return null

  const id = req.id
  try {
    if (req.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "gauntlet-verify", version: "0.2.0" },
        },
      }
    }

    if (req.method === "ping") {
      return { jsonrpc: "2.0", id, result: {} }
    }

    if (req.method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } }
    }

    if (req.method === "tools/call") {
      const name = String(req.params?.name ?? "")
      const args = (req.params?.arguments as Record<string, unknown> | undefined) ?? {}

      if (name === "verify_diff" || name === "verify_pre_pr") {
        const isPrePr = name === "verify_pre_pr"
        const budget = typeof args.budgetTokens === "number" ? args.budgetTokens : isPrePr ? 1800 : 1200
        const verdict = await runZeroConfigViaDaemon({
          repoRoot,
          diffRef: typeof args.diffRef === "string" ? args.diffRef : "HEAD",
          loop: isPrePr ? "pre-pr" : "inner",
          budgetTokens: budget,
          runMutation: args.runMutation !== false,
          mutationThreshold: 0.8,
          runJudge: args.runJudge !== false,
          runEscalation: typeof args.runEscalation === "boolean" ? args.runEscalation : isPrePr,
          intent: typeof args.intent === "string" ? args.intent : undefined,
        })
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: formatZeroConfigVerdict(verdict, budget) }],
            isError: verdict.status === "FAIL",
          },
        }
      }

      if (name === "lock_contract") {
        const contractPath = String(args.contractPath ?? "")
        if (!contractPath) throw new Error("contractPath is required")
        const lock = lockContractFile(repoRoot, contractPath)
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(lock, null, 2) }] },
        }
      }

      if (name === "daemon_status") {
        const status = await getDaemonStatus(repoRoot)
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(status, null, 2) }] },
        }
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${name}` },
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unknown method: ${req.method}` },
    }
  } catch (err) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
    }
  }
}

/**
 * Starts the stdio JSON-RPC 2.0 MCP server (`gauntlet mcp`).
 */
export function startMcpStdioServer(repoRoot: string): void {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on("line", (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let req: JsonRpcRequest
    try {
      req = JSON.parse(trimmed) as JsonRpcRequest
    } catch {
      return
    }
    void handleMcpRequest(repoRoot, req).then((resp) => {
      if (resp) {
        process.stdout.write(`${JSON.stringify(resp)}\n`)
      }
    })
  })
}
