# Contributing to Gauntlet

Gauntlet is focused strictly on **TypeScript + Vitest verification for AI coding agents**.

## Local Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Scope Boundaries

To keep Gauntlet fast, reliable, and easy to embed in TypeScript repositories, please keep changes aligned with:
- TypeScript + Vitest + `fast-check` + TypeScript Compiler API + Stryker / AST micro-mutation.
- Out of scope: non-TypeScript language runners, hosted dashboards, or IDE-specific plugins.
