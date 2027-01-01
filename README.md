# Atrium

Atrium is the parent application for a family of systems (Fathom, archlens and whatever comes next). It gives them one
sign-in, one navigation shell, one notification centre, one search and one MCP server for AI clients, without
the systems knowing about each other and without Atrium knowing about any of them in advance.

**How:** every system describes itself in a manifest at `/.well-known/atrium.json`: its pages, roles, the
capabilities it provides and uses, its events and its MCP server. Atrium reads the manifest; an admin approves what
it asks for. Adding a system never changes Atrium. See [ADR-002](docs/adr/002-self-describing-systems.md).

> **Status:** M0 to M13 are done: the contract and SDK, the registry with admin approval and connect tokens, sign-in
> and roles, the framed shell, events, notifications and search, white labelling, the MCP gateway, automations, the
> Docker image, Fathom and archlens, upstream sign-in, external products, and a simpler integration path. See the
> [roadmap](docs/ROADMAP.md).

**Quantum safe:** traffic uses the hybrid post-quantum key exchange X25519MLKEM768, and tokens and event signatures
to systems use ML-DSA-65 (FIPS 204) for every system that asks for it. The one exception today is OpenID Connect
sign-in to other products (RS256). See [QUANTUM-SAFETY.md](docs/QUANTUM-SAFETY.md).

**Try it:** the [demo](https://wufferman.github.io/atrium/) runs the admin UI in your browser with sample systems.
It is published from `main` by `.github/workflows/pages.yml` once Pages is set to "GitHub Actions" in the repository
settings.

## Running it

```bash
cd deploy && cp .env.example .env && docker compose up -d
```

Atrium with PostgreSQL on http://atrium.localhost:4000. See [docs/DEPLOYING.md](docs/DEPLOYING.md) for production,
settings and the demo profile with an example system.
Products that cannot connect themselves, such as Gitea or Grafana, can still join: see
[docs/EXTERNAL-SYSTEMS.md](docs/EXTERNAL-SYSTEMS.md).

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
| `packages/sdk`          | `@atrium/sdk`: `createAtrium` and helpers for systems on Node                                              |
| `packages/cli`          | `@atrium/cli`: `atrium check`                                                                              |
| `sdks/dotnet`           | `Atrium.AspNetCore`: the same for ASP.NET Core (.NET 8 and 10)                                             |
| `examples/hello-system` | The smallest complete system                                                                               |
| `examples/hello-aspnet` | The same in ASP.NET Core                                                                                   |
| `apps/server`           | The host: Fastify, Kysely and SQLite                                                                       |
| `apps/web`              | The admin UI (React); `--mode demo` builds the GitHub Pages demo                                           |
| `docs/`                 | Contract, guide, roadmap, ADRs and milestone plans                                                         |

## Development

Node 24 and pnpm 10.

```bash
pnpm install
```

```bash
pnpm test && pnpm typecheck && pnpm lint
```

```bash
pnpm --filter @atrium/web build && ATRIUM_WEB_DIST=apps/web/dist pnpm --filter @atrium/server start
```

Open http://localhost:4000 and create the first administrator. Then run a system next to it:

```bash
pnpm hello
```

```bash
pnpm atrium check http://127.0.0.1:4100
```

After changing a file in `packages/contract/capabilities/` or the manifest schema, run `pnpm gen` and commit the
generated files. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Author

Made by [Jeff B. Stampe](https://jeffstampe.dk).

## Licence

[Apache-2.0](LICENSE).
