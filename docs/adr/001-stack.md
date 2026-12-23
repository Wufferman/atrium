# ADR-001: Technology stack

Status: accepted (2026-12)

## Context

Atrium hosts systems built by the same team (Fathom, archlens) and later others. Contributors move between these
repositories, so a shared stack lowers the cost of working on all of them. The contract tools must also be usable from
systems written in other languages.

## Decision

- TypeScript (strict), Node 22, pnpm workspaces and Turborepo, ESLint and Prettier, Vitest; the same versions as Fathom
  and archlens.
- Workspace packages export TypeScript source for development. The packages meant for other repositories
  (`@atrium/contract`, `@atrium/sdk`, `@atrium/cli`) are also built with `tsc` to `dist/` and published from there
  (`publishConfig`); `scripts/smoke-packages.sh` installs the packed packages in an empty project and runs them.
- Validation: Zod for the manifest (one source for types, validation and the published JSON Schema), Ajv for JSON
  Schema documents in the capability registry.
- The host (from M2): Fastify, Kysely with SQLite by default and PostgreSQL, React with Vite for the shell, as in the
  sibling repositories.
- Licence: Apache-2.0, as Fathom. archlens is MIT; MIT code can be used in an Apache-2.0 project, and Apache-2.0's
  patent grant suits a project other organisations will integrate with.

## Consequences

Anyone who works on Fathom or archlens can work on Atrium. The contract is published as JSON Schema and JSON files as
well as TypeScript, so a system in another language needs no Atrium code.
