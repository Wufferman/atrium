# Atrium

Atrium is the parent application for a family of systems (Fathom, archlens and whatever comes next). It gives them one
sign-in, one navigation shell, one notification centre, one search and one MCP server for AI clients, without
the systems knowing about each other and without Atrium knowing about any of them in advance.

**How:** every system describes itself in a manifest at `/.well-known/atrium.json`: its pages, roles, the
capabilities it provides and uses, its events and its MCP server. Atrium reads the manifest; an admin approves what
it asks for. Adding a system never changes Atrium. See [ADR-002](docs/adr/002-self-describing-systems.md).

> **Status:** early. The contract, the capability registry, the `atrium check` conformance tool and the SDK basics
> exist (milestones M0 and M1). The host application starts in M2. See the [roadmap](docs/ROADMAP.md).

## For system developers

- [Integrating a system](docs/INTEGRATING.md): the guide, a prompt for an AI agent, and a snippet for the system's
  AGENTS.md.
- [The contract](docs/CONTRACT.md): the reference.
- [`examples/hello-system`](examples/hello-system): a complete example system to copy.

Check a running system:

```bash
npx @atrium/cli check https://your-system.example.com --atrium-origin https://atrium.example.com
```

## Repository layout

| Path                    | What                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `packages/contract`     | `@atrium/contract`: the manifest schema, the validator and the capability registry (`capabilities/*.json`) |
| `packages/sdk`          | `@atrium/sdk`: helpers for systems (`defineManifest`, `atriumSettings`, `frameAncestors`, ...)             |
| `packages/cli`          | `@atrium/cli`: `atrium check`                                                                              |
| `examples/hello-system` | The smallest complete system                                                                               |
| `apps/`                 | The host (from M2)                                                                                         |
| `docs/`                 | Contract, guide, roadmap, ADRs and milestone plans                                                         |

## Development

Node 22 and pnpm 10.

```bash
pnpm install
```

```bash
pnpm test && pnpm typecheck && pnpm lint
```

```bash
pnpm hello
```

```bash
pnpm atrium check http://127.0.0.1:4100
```

After changing a file in `packages/contract/capabilities/` or the manifest schema, run `pnpm gen` and commit the
generated files. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[Apache-2.0](LICENSE).
