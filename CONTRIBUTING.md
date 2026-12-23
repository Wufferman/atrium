# Contributing

## The one rule

Atrium must never need code for a specific system. If a change only makes sense for one system, the contract is
missing something: change the contract (and its docs, schema and `atrium check`) so any system can use it.

## Workflow

- One milestone or one focused change per pull request. A milestone starts with `docs/plans/Mn.md` and ends with it
  updated to what was delivered.
- Decisions that are hard to reverse get an ADR in `docs/adr/`.
- Before pushing: `pnpm lint && pnpm typecheck && pnpm test && pnpm gen:check`. CI also installs the packed packages
  in an empty project (`scripts/smoke-packages.sh`).

## Changing the contract

- **Adding a capability:** add `packages/contract/capabilities/<name>.json` (the file name is the capability name),
  run `pnpm gen`, document it in `docs/CONTRACT.md`. Start with `"status": "draft"`.
- **Changing a capability:** compatible changes (new optional fields) keep the name. Anything else is a new major
  version in a new file; mark the old one `deprecated` (see [ADR-003](docs/adr/003-versioning.md)).
- **Changing the manifest:** edit `packages/contract/src/manifest.ts` and, for rules a schema cannot express,
  `validate.ts`; then `pnpm gen`, tests, `docs/CONTRACT.md`, and `atrium check` if it should check the new field
  against a running system.

## Style

Strict TypeScript, Prettier (`pnpm format`), no default exports in packages, `.js` extensions in relative imports.
Error messages say what is wrong and what to do about it.
