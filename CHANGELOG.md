# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the packages follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `@atrium/contract` 0.1.0: manifest contract version 1 (Zod schema, published JSON Schema, `validateManifest`), and
  the capability registry with `inventory.sbom@1`, `search@1`, `audit@1`, `notify@1` and `health@1`.
- `@atrium/sdk` 0.1.0: `defineManifest`, `manifestResponse`, `atriumSettings`, `frameAncestors`.
- `@atrium/cli` 0.1.0: `atrium check`, the conformance check for a running system.
- `examples/hello-system`.
- Docs: contract reference, integration guide, roadmap, ADR-001 to ADR-003.
