# ADR-003: Versioning of the contract, capabilities and events

Status: accepted (2026-12)

## Context

Systems are released independently of Atrium and of each other. A change in one must not break the others.

## Decision

- The manifest carries the contract version in `atrium` (now `1`). A new contract version is published only for
  breaking changes; Atrium accepts each published version for at least 12 months after the next one appears.
- Capabilities and events carry a major version in their name (`search@1`). Adding optional fields is compatible.
  Removing or renaming a field, changing a meaning or making a parameter required is a new major version. Providers
  serve both versions during a migration.
- Unknown top-level manifest fields are errors, except `x-` extensions, so typos are caught and experiments have a
  place.
- Generated artefacts (the JSON Schemas and the registry module) are committed, and CI fails when they are stale.

## Consequences

Consumers can rely on a name meaning one thing forever. Providers carry two versions for a while when they break
something, which is the intended cost of breaking.
