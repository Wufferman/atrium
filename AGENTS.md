# Instructions for AI agents working on Atrium

Atrium is the parent application for independent systems. Read `docs/adr/002-self-describing-systems.md` first.

## Rules

- **Never add code for a specific system** (no `if (system.id === "fathom")`, no adapters, no per-system config in
  Atrium). If a system needs something Atrium lacks, extend the contract generically.
- The contract is public API. Nobody uses Atrium or its systems yet, so for now a change may break existing
  manifests when that makes the contract simpler: no fallbacks for older versions. Once there are users, a change must
  keep existing valid manifests valid, unless it is a new contract version (ADR-003). Update `docs/CONTRACT.md` and
  run `pnpm gen` in the same change.
- Every validation rule lives in `validateManifest` (or the Zod schema), so the SDK, the CLI and the host agree.
  `atrium check` adds only checks that need a running system.
- Work milestone by milestone (`docs/ROADMAP.md`). Start with `docs/plans/Mn.md`, end by updating it with what was
  delivered and any deviations.
- Error messages name the field or URL and say how to fix it.
- Use the stack in ADR-001; do not add dependencies a few lines of code can replace.

## Commands

- `pnpm install`, `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm format`
- `pnpm gen` after changing capabilities or the manifest schema; `pnpm gen:check` verifies generated files.
- `pnpm hello` runs the example system; `pnpm atrium check <url>` checks one.
- `./scripts/smoke-packages.sh` installs the packed packages in an empty project and runs them.
- `dotnet test sdks/dotnet` tests the ASP.NET Core SDK; keep it in step with `@atrium/sdk` (same protocol, same
  defaults). The server's `test/aspnet.test.ts` runs `examples/hello-aspnet` against a real Atrium when .NET is installed.

## Integrating another system

That work happens in the other system's repository, following `docs/INTEGRATING.md`, not here.

## User interface

The same rules hold in Atrium, Fathom, archlens and Watchkeeper:

- One main button per page. Rarer actions go in a "⋯" menu, choices that belong together (exports, views) in one menu.
- A menu shows areas, and pages that belong together are tabs of each other.
- Mark the exception, not the rule: nothing that would repeat on nearly every row, no empty fields, no "all is well"
  more than once.
- Say it in words ("56 minutes over the allowed downtime"). Ids, codes and exact names go under a details fold.
- A status has one word and one colour everywhere: up is green, degraded amber, down red, paused or unknown grey.
