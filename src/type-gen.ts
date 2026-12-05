import { existsSync } from "node:fs"
import path from "node:path"
import * as fc from "fast-check"
import ts from "typescript"
import { adversarial } from "./adversarial.js"
import { resolveContractTargets } from "./contract-ast.js"

export type TypeDescriptor =
  | { kind: "string" }
  | { kind: "number" }
  | { kind: "boolean" }
  | { kind: "null" }
  | { kind: "undefined" }
  | { kind: "date" }
  | { kind: "unknown" }
  | { kind: "literal"; value: string | number | boolean }
  | { kind: "array"; element: TypeDescriptor }
  | { kind: "tuple"; elements: TypeDescriptor[] }
  | { kind: "record"; key: TypeDescriptor; value: TypeDescriptor }
  | { kind: "object"; props: Array<{ name: string; optional: boolean; type: TypeDescriptor }> }
  | { kind: "union"; options: TypeDescriptor[] }
  | { kind: "unsupported"; name: string }

export interface ExtractedFunctionSignature {
  targetFile: string
  exportName: string
  params: Array<{ name: string; optional: boolean; type: TypeDescriptor }>
}

function getTargetExportFromContractSource(
  repoRoot: string,
  contractPath: string,
  exportNameHint?: string
): { targetAbsPath: string; exportName: string } | null {
  const bindings = resolveContractTargets(repoRoot, contractPath)
  const match = exportNameHint
    ? bindings.find((b) => b.exportName === exportNameHint) ?? bindings[0]
    : bindings[0]
  return match ? { targetAbsPath: match.targetAbsPath, exportName: match.exportName } : null
}

function describeTsType(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth = 0,
  visited = new Set<ts.Type>()
): TypeDescriptor {
  if (depth > 5 || visited.has(type)) return { kind: "unknown" }

  const flags = type.getFlags()
  if (flags & ts.TypeFlags.String) return { kind: "string" }
  if (flags & ts.TypeFlags.Number) return { kind: "number" }
  if (flags & ts.TypeFlags.Boolean) return { kind: "boolean" }
  if (flags & ts.TypeFlags.Null) return { kind: "null" }
  if (flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return { kind: "undefined" }
  if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return { kind: "unknown" }
  if (type.isStringLiteral()) return { kind: "literal", value: type.value }
  if (type.isNumberLiteral()) return { kind: "literal", value: type.value }
  if (flags & ts.TypeFlags.BooleanLiteral) {
    const txt = checker.typeToString(type)
    return { kind: "literal", value: txt === "true" }
  }

  if (type.isUnion()) {
    return {
      kind: "union",
      options: type.types.slice(0, 12).map((t) => describeTsType(checker, t, depth + 1, visited)),
    }
  }

  const symbol = type.getSymbol() ?? type.aliasSymbol
  const symName = symbol?.getName()
  if (symName === "Date") return { kind: "date" }
  if (symName === "PrismaClient" || symName === "TransactionClient") {
    return { kind: "unsupported", name: symName }
  }

  if (checker.isArrayType(type)) {
    const typeArgs = checker.getTypeArguments(type as ts.TypeReference)
    const elem = typeArgs[0] ? describeTsType(checker, typeArgs[0], depth + 1, visited) : ({ kind: "unknown" } as const)
    return { kind: "array", element: elem }
  }

  if (checker.isTupleType(type)) {
    const typeArgs = checker.getTypeArguments(type as ts.TypeReference)
    return {
      kind: "tuple",
      elements: typeArgs.map((t) => describeTsType(checker, t, depth + 1, visited)),
    }
  }

  if (type.getCallSignatures().length > 0 && type.getProperties().length === 0) {
    return { kind: "unsupported", name: symName || "Function" }
  }

  const nextVisited = new Set(visited)
  nextVisited.add(type)

  const props = type.getProperties()
  const stringIndex = type.getStringIndexType()
  if (stringIndex && props.length === 0) {
    return {
      kind: "record",
      key: { kind: "string" },
      value: describeTsType(checker, stringIndex, depth + 1, nextVisited),
    }
  }

  if (props.length > 0) {
    const outProps: Array<{ name: string; optional: boolean; type: TypeDescriptor }> = []
    for (const prop of props.slice(0, 20)) {
      const propType = checker.getTypeOfSymbol(prop)
      const optional = Boolean(prop.flags & ts.SymbolFlags.Optional)
      outProps.push({
        name: prop.getName(),
        optional,
        type: describeTsType(checker, propType, depth + 1, nextVisited),
      })
    }
    return { kind: "object", props: outProps }
  }

  if (symName && (type.flags & ts.TypeFlags.TypeParameter)) {
    return { kind: "unsupported", name: `Generic<${symName}>` }
  }

  return { kind: "unknown" }
}

export function extractFunctionSignature(
  repoRoot: string,
  targetAbsPath: string,
  exportName: string
): ExtractedFunctionSignature | null {
  const tsconfigPath = path.join(repoRoot, "tsconfig.json")
  const configFile = existsSync(tsconfigPath)
    ? ts.readConfigFile(tsconfigPath, ts.sys.readFile)
    : { config: {} }
  const parsed = ts.parseJsonConfigFileContent(
    configFile.config ?? {},
    ts.sys,
    repoRoot
  )

  const program = ts.createProgram([targetAbsPath], {
    ...parsed.options,
    noEmit: true,
    skipLibCheck: true,
  })
  const checker = program.getTypeChecker()
  const sf = program.getSourceFile(targetAbsPath)
  if (!sf) return null

  const moduleSymbol = checker.getSymbolAtLocation(sf)
  if (!moduleSymbol) return null
  const exports = checker.getExportsOfModule(moduleSymbol)
  const targetSym = exports.find((e) => e.getName() === exportName)
  if (!targetSym) return null

  const fnType = checker.getTypeOfSymbolAtLocation(targetSym, sf)
  const sig = fnType.getCallSignatures()[0]
  if (!sig) return null

  const params = sig.getParameters().map((paramSym) => {
    const decl = paramSym.valueDeclaration as ts.ParameterDeclaration | undefined
    const optional = Boolean(decl?.questionToken || decl?.initializer || (paramSym.flags & ts.SymbolFlags.Optional))
    const pType = checker.getTypeOfSymbolAtLocation(paramSym, decl ?? sf)
    return {
      name: paramSym.getName(),
      optional,
      type: describeTsType(checker, pType),
    }
  })

  return { targetFile: targetAbsPath, exportName, params }
}

export function descriptorToArbitrary(desc: TypeDescriptor, propName?: string): fc.Arbitrary<unknown> {
  // Heuristic domain matching on parameter/field names
  const lowerName = propName?.toLowerCase() ?? ""
  if (desc.kind === "string") {
    if (lowerName.includes("timezone") || lowerName === "tz") return adversarial.timeZone()
    if (lowerName === "start" || lowerName === "end") return adversarial.hhmm()
    if (lowerName === "phone") return adversarial.phone({ includeHostile: true })
    return fc.oneof({ weight: 7, arbitrary: adversarial.safeString() }, { weight: 3, arbitrary: adversarial.string() })
  }
  if (desc.kind === "number") {
    return fc.oneof({ weight: 7, arbitrary: adversarial.safeNumber() }, { weight: 3, arbitrary: adversarial.number() })
  }
  if (desc.kind === "boolean") return fc.boolean()
  if (desc.kind === "null") return fc.constant(null)
  if (desc.kind === "undefined") return fc.constant(undefined)
  if (desc.kind === "date") return adversarial.date()
  if (desc.kind === "literal") return fc.constant(desc.value)
  if (desc.kind === "unknown") return adversarial.unknown()
  if (desc.kind === "unsupported") {
    throw new Error(
      `Type "${desc.name}" requires explicit contract inputs: add \`inputs: [...]\` or \`fromZod(...)\` to the contract.`
    )
  }
  if (desc.kind === "array") {
    if (lowerName === "days") {
      return fc.uniqueArray(fc.integer({ min: 1, max: 7 }), { minLength: 1, maxLength: 7 })
    }
    return fc.array(descriptorToArbitrary(desc.element), { minLength: 0, maxLength: 6 })
  }
  if (desc.kind === "tuple") {
    return desc.elements.length > 0
      ? fc.tuple(...desc.elements.map((el) => descriptorToArbitrary(el)))
      : fc.constant([])
  }
  if (desc.kind === "record") {
    return fc.dictionary(adversarial.safeString(), descriptorToArbitrary(desc.value), { minKeys: 0, maxKeys: 5 })
  }
  if (desc.kind === "union") {
    const arbs = desc.options
      .filter((o) => o.kind !== "unsupported")
      .map((o) => descriptorToArbitrary(o, propName))
    return arbs.length > 0 ? fc.oneof(...arbs) : adversarial.unknown()
  }
  if (desc.kind === "object") {
    const spec: Record<string, fc.Arbitrary<unknown>> = {}
    for (const prop of desc.props) {
      const inner = descriptorToArbitrary(prop.type, prop.name)
      spec[prop.name] = prop.optional ? fc.option(inner, { nil: undefined }) : inner
    }
    return fc.record(spec)
  }

  return adversarial.unknown()
}

export function synthesizeInputsForContract(
  repoRoot: string,
  contractPath: string,
  exportNameHint?: string
): fc.Arbitrary<unknown[]> {
  const resolved = getTargetExportFromContractSource(repoRoot, contractPath, exportNameHint)
  if (!resolved) {
    throw new Error(
      `Could not resolve target import from ${contractPath}; supply explicit \`inputs: [...]\` in the contract.`
    )
  }
  const sig = extractFunctionSignature(repoRoot, resolved.targetAbsPath, resolved.exportName)
  if (!sig) {
    throw new Error(
      `Could not extract TypeScript signature for ${resolved.exportName}; supply explicit \`inputs: [...]\`.`
    )
  }
  if (sig.params.length === 0) return fc.constant([])

  const paramArbs = sig.params.map((p) => {
    const arb = descriptorToArbitrary(p.type, p.name)
    return p.optional ? fc.option(arb, { nil: undefined }) : arb
  })
  return fc.tuple(...paramArbs)
}
