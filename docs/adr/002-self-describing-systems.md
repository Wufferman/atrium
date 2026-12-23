# ADR-002: Systems describe themselves; Atrium never changes per system

Status: accepted (2026-12)

## Context

Atrium must house Fathom, archlens and systems that do not exist yet, and make them work as one product. Two common
designs fail that goal: a host with an adapter per system grows with every system and couples their release cycles,
and a shared database or shared front-end framework forces every system onto one stack.

## Decision

- Each system publishes a manifest at `<baseUrl>/.well-known/atrium.json` describing itself: pages, roles,
  capabilities it provides and uses, events, MCP server, health. Atrium reads it; an admin approves what it asks for.
- Systems use each other through **capabilities** (versioned names with a registered request and response shape),
  never through each other's names. A consumer asks "who provides `inventory.sbom@1`", so replacing a provider does not
  change the consumer.
- The contract is the only coupling. It is published as JSON Schema, a registry of JSON files and an npm package, and
  checked by `atrium check` against a running system.
- Integration is opt-in (`ATRIUM_URL`). Every system keeps working on its own.
- Rules a JSON Schema cannot express (names a system may use, references between fields, where the manifest came from)
  live in one function, `validateManifest`, used by the SDK at start-up, by the CLI and later by the host.

## Consequences

Adding a system is a change in that system only. The cost moves to the contract: it must be designed with care and
versioned. A capability a system needs that nobody else has is named with that system's id and needs no registry
change, so the registry grows only for shared meanings.
