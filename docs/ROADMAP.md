# Roadmap

One milestone per pull request. Each starts with a plan in `docs/plans/Mn.md` and ends with that plan updated to what
was delivered.

| Milestone | Scope                                                                                                                                               | Status |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| M0        | Scaffold: monorepo, tooling, CI, licence, ADRs                                                                                                      | Done   |
| M1        | Contract package, capability registry, `atrium check`, `@atrium/sdk` basics, hello-system                                                           | Done   |
| M2        | Registry: register systems by URL or registration token, admin approval of what a manifest asks for, hourly re-read; admin UI; demo on GitHub Pages | Done   |
| M3        | Identity (OpenID Connect provider, local accounts with TOTP, per-system roles) and the shell with framed pages                                      | Done   |
| M4        | Capability broker: provider lookup and short-lived scoped tokens; token verification in the SDK                                                     | Done   |
| M5        | Event hub: signed CloudEvents, outbox, retries, dead letters                                                                                        | Done   |
| M6        | Shared services: notify, search, audit timeline, status page                                                                                        | Done   |
| M6a       | System logos from each system's icon or favicon; a clearer way to give people roles when there are many systems                                     | Done   |
| M6b       | White label: an organisation's own name, logo, colours and favicon                                                                                  | Done   |
| M7        | MCP gateway: one MCP server for every system's tools                                                                                                | Done   |
| M7a       | Automations: flows from events and schedules to notifications, capabilities and MCP tools; a visual editor and code steps                           | Done   |
| M8        | Docker image, compose with PostgreSQL, demo profile, deployment docs                                                                                | Done   |
| M9        | Integrate Fathom and archlens by following INTEGRATING.md only                                                                                      | Done   |
| M10       | Sign-in through an upstream identity provider (Entra ID, Google, Keycloak), moved from M3; OAuth sign-in for MCP clients (ChatGPT, web connectors)  | Done   |
| M11       | UI analysis and optimization, in regards to speed and usability; a collapsible sidebar that shrinks to icons                                        | Done   |
| M12       | External systems (such as Gitea and Grafana) that cannot change: admin-written manifests, sign-in through Atrium, bridges; see plans/M12.md         | Done   |
| M13       | One secret, createAtrium in the SDK, checks and address tests from Atrium, installable packages; quantum safety                                     | Done   |

If a milestone needs Atrium to know about a specific system, the contract is wrong: change the contract instead.
