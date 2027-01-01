# The Atrium contract, version 1

This is the reference for what a system publishes so Atrium can host it. The guide to doing it is
[INTEGRATING.md](INTEGRATING.md). The machine-readable versions are:

- [`manifest-1.schema.json`](../packages/contract/schema/manifest-1.schema.json): JSON Schema 2020-12 for the manifest.
- [`capabilities/`](../packages/contract/capabilities): one JSON file per capability in the registry.
- `@atrium/contract` (npm): the same schema as Zod, `validateManifest()` with every rule below, and the registry.

The words "must", "should" and "may" are used as in RFC 2119.

## The manifest

A system serves its manifest as JSON at `<baseUrl>/.well-known/atrium.json`:

- without authentication, with status 200 and `content-type: application/json`;
- without redirects (Atrium does not follow them);
- at most 256 KiB;
- from the same origin and path as `baseUrl` (a manifest cannot speak for another URL).

If `baseUrl` has a path (`https://tools.example.com/archlens`), the manifest is at
`https://tools.example.com/archlens/.well-known/atrium.json`, and every path in the manifest is under that base path.

### Fields

Only `atrium`, `id`, `name`, `version` and `baseUrl` are required. A system can start with those and add the rest
when it is ready.

| Field               | Type               | Meaning                                                                                                                                                                                                                                                                                                                                                           |
| ------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `atrium`            | `1`                | The contract version the manifest follows.                                                                                                                                                                                                                                                                                                                        |
| `id`                | string             | The system's id: 2 to 32 lower case letters, digits or `-`, starting with a letter. It prefixes the system's own capabilities, events and MCP tools, so it must not change. Reserved: `atrium`, `admin`, `api`, `mcp`, `system`, `www`.                                                                                                                           |
| `name`              | string             | Display name, up to 64 characters.                                                                                                                                                                                                                                                                                                                                |
| `version`           | string             | The system's version, shown on Atrium's status page.                                                                                                                                                                                                                                                                                                              |
| `description`       | string             | One or two sentences, up to 500 characters.                                                                                                                                                                                                                                                                                                                       |
| `baseUrl`           | URL                | Where the system is served. https, except `localhost` during development. No query, fragment or credentials.                                                                                                                                                                                                                                                      |
| `icon`              | string             | A path, an https URL, an icon name or a [Material Design Icon](https://pictogrammers.com/library/mdi/) as `mdi:<name>`. Atrium shows a path or a URL on the system's own origin as its logo, and an `mdi:` icon on a coloured tile; without either it uses the icon the start page links to, then `favicon.ico`. An administrator can set another icon in Atrium. |
| `docs`              | URL                | The system's documentation.                                                                                                                                                                                                                                                                                                                                       |
| `auth.oidc`         | object             | Sign-in through Atrium (from milestone M3): `redirectUris` (paths), optional `postLogoutRedirectUris` and `roleClaim` (default `roles`).                                                                                                                                                                                                                          |
| `roles`             | array              | The roles the system understands: an id (lower case letters, digits, `-` or `_`), or `{ id, label, description }`. Atrium assigns them to users and sends them in `roleClaim`.                                                                                                                                                                                    |
| `ui.embed`          | `iframe` or `link` | `iframe` (default): pages show inside the Atrium shell. `link`: they open in a new tab.                                                                                                                                                                                                                                                                           |
| `ui.nav`            | array              | Up to 20 navigation items: `{ label, path, icon?, roles? }`. Without any, the system has no pages and is not in the sidebar (a bridge, for example). `roles` limits who sees the item; each must be declared in `roles`.                                                                                                                                          |
| `ui.settingsPath`   | path               | A page for the system's own settings.                                                                                                                                                                                                                                                                                                                             |
| `provides`          | array              | Capabilities the system serves: `{ capability, href, scope?, description? }`.                                                                                                                                                                                                                                                                                     |
| `requires`          | array              | Capabilities the system uses: `{ capability, optional?, description? }`. `optional` defaults to true.                                                                                                                                                                                                                                                             |
| `events.emits`      | array              | Event types the system sends to Atrium.                                                                                                                                                                                                                                                                                                                           |
| `events.subscribes` | array              | Event types the system wants delivered.                                                                                                                                                                                                                                                                                                                           |
| `events.endpoint`   | path               | Where Atrium delivers events. Default `/api/atrium/events`.                                                                                                                                                                                                                                                                                                       |
| `mcp.url`           | path               | The system's MCP server (Streamable HTTP), if it has one.                                                                                                                                                                                                                                                                                                         |
| `health`            | path               | A GET endpoint that answers 2xx while the system is up, without a token.                                                                                                                                                                                                                                                                                          |
| `settings`          | path               | A GET endpoint returning a JSON Schema for settings Atrium manages for the system (later milestone).                                                                                                                                                                                                                                                              |
| `tokenSigning`      | array              | The JWS algorithms the system verifies Atrium's tokens and event signatures with, preferred first: `ML-DSA-65` (quantum safe) and `RS256`. Default `["ML-DSA-65"]`. Add `RS256` only where the system's runtime cannot verify ML-DSA-65. Applies without approval. See [QUANTUM-SAFETY.md](QUANTUM-SAFETY.md).                                                    |
| `x-...`             | any                | Extensions. Any other unknown field is an error.                                                                                                                                                                                                                                                                                                                  |

Labels (`ui.nav[].label`, role labels) are a string, or an object of language tags with an `en` entry:
`{ "en": "Risks", "da": "Risici" }`.

### Rules beyond the schema

`validateManifest()` and `atrium check` also enforce:

1. A provided capability is either in the registry, or starts with the system's id (`fathom.risk.summary@1`).
2. The same capability is not provided twice, and the same name is not listed twice anywhere.
3. A system emits only its own events: each entry of `events.emits` starts with `<id>.`.
4. `{placeholders}` in a registry capability's `href` are parameters of that capability.
5. Roles used in `ui.nav[].roles` are declared in `roles`.
6. Two navigation items do not share a path.

Warnings (allowed, but reported): plain http outside localhost, no `health`, a capability marked `optional: false`,
providing a capability Atrium normally provides, providing a deprecated capability.

## Connecting: the system proves its consent

A manifest is public and an Atrium's own URL is just a setting, so neither proves anything. An Atrium registers and
keeps using a system only while the system proves it holds a **connect token** that this Atrium issued for it:

1. An Atrium administrator creates a token for one system id (`atr_con_…`, shown once, stored as its SHA-256). The
   system's operator sets it as `ATRIUM_CONNECT_TOKEN`, next to `ATRIUM_URL`.
2. Whenever Atrium adds, approves, enables or re-reads the system, it POSTs a challenge to
   `<baseUrl>/.well-known/atrium-confirm`: `{ "atrium": "<ATRIUM_URL>", "system": "<id>", "nonce": "<random>" }`.
3. The system answers `200 { "proof": "<base64url HMAC-SHA256>" }`, keyed with the SHA-256 (hex) of its token, over
   `atrium-confirm/1`, the Atrium URL (origin and path, lower case, no trailing `/`), the system id and the nonce, one
   per line. It answers only the Atrium in its own `ATRIUM_URL` and only for its own id; 404 without a token.
   `confirmResponse` in `@atrium/sdk` does all of this; `confirmProof` in `@atrium/contract` is the reference.

The token never travels after the operator copies it, and an answer is useless for any other challenge. A token
confirms only the system it was created for, so a leaked token exposes that one system's connection and nothing else;
it is also where the system's client secret comes from (below), unless an administrator creates a separate one. When the proof fails
(the operator removed or changed the token, or an administrator revoked it), Atrium disables the system at once and
cannot enable it until the proof succeeds again. When the system cannot be reached, nothing changes.

**One secret.** The system's client secret, for sign-in, events, notifications and capabilities, follows from the
connect token: `atr_cs_` + base64url HMAC-SHA256, keyed with the token's SHA-256 (hex), over `atrium-client-secret/1`
and the normalized Atrium URL, one per line (`clientSecretFromConnectToken` in `@atrium/contract`). Atrium computes it
from the hash it stores and never sends it; `atriumSettings()` in the SDK computes it from `ATRIUM_CONNECT_TOKEN`. So a
system needs `ATRIUM_URL` and `ATRIUM_CONNECT_TOKEN`, nothing more. An administrator can still create a separate
client secret on the system's page (the system then sets it as `ATRIUM_CLIENT_SECRET`), and go back.

This is the first of two locks. The second is that a system trusts only the Atrium in its own `ATRIUM_URL`: it lets only
that origin frame its pages, and accepts sign-ins, capability tokens and events only when signed by that Atrium's
keys.

## Approval

Atrium uses only what an administrator approved. These parts of a manifest need approval: pages and how they are shown,
roles, capabilities provided and required, events emitted and received and their endpoint, the MCP server and sign-in
redirect URIs. When a re-read asks for more (anything added or changed in those parts), Atrium keeps using the
approved manifest until an administrator approves the change. Removals, and changes to `name`, `version`,
`description`, `icon`, `docs`, `health` and `tokenSigning`, apply at once. Atrium re-reads every manifest hourly and when an
administrator asks.

## Names and versions

Capabilities and events share one name format: dot-separated lower case segments and a major version,
`<segments>@<major>`. Examples: `search@1`, `inventory.sbom@1`, `archlens.landscape.changed@1`.

- Names with one segment (`search@1`) and the other names in the registry belong to the registry.
- A system's own names start with its id: `hello.greeting@1`.
- A change that can break a consumer (a field removed or renamed, a meaning changed, a parameter becoming required)
  gets a new major version. Adding optional fields is not breaking. During a migration a system provides both
  versions; consumers move, then the old one is dropped.
- The manifest itself is versioned by `atrium`. Atrium will accept every contract version it has published for at
  least 12 months after the next one appears.

## Capabilities

A capability is an HTTP endpoint with a registered meaning. The registry entry defines:

| Field        | Meaning                                                                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`     | `GET` (called by `atrium check` to verify the response) or `POST`.                                                                                               |
| `scope`      | The OAuth scope a caller's token carries for it, unless the provider's manifest names another.                                                                   |
| `params`     | A JSON Schema for parameters. A parameter named in the provider's `href` as `{name}` fills that placeholder; every other parameter is sent as a query parameter. |
| `body`       | A JSON Schema for the request body of a POST capability.                                                                                                         |
| `response`   | The content type and a JSON Schema for the response.                                                                                                             |
| `providedBy` | `systems`, `atrium` or `both`.                                                                                                                                   |
| `status`     | `draft`, `stable` or `deprecated`.                                                                                                                               |

The registry:

| Capability                                                                            | Method | Usually provided by | What it is                                                                  |
| ------------------------------------------------------------------------------------- | ------ | ------------------- | --------------------------------------------------------------------------- |
| [`inventory.sbom@1`](../packages/contract/capabilities/inventory.sbom@1.json)         | GET    | systems             | The software in use, as CycloneDX 1.4 or later.                             |
| [`search@1`](../packages/contract/capabilities/search@1.json)                         | GET    | systems             | Search results for `q`, merged into Atrium's global search.                 |
| [`attention@1`](../packages/contract/capabilities/attention@1.json)                   | GET    | systems             | What the person should look at now, for Atrium's home page.                 |
| [`audit@1`](../packages/contract/capabilities/audit@1.json)                           | GET    | systems             | Audit events after a cursor, for Atrium's shared timeline.                  |
| [`notify@1`](../packages/contract/capabilities/notify@1.json)                         | POST   | Atrium              | Notify people through Atrium's channels.                                    |
| [`inventory.services@1`](../packages/contract/capabilities/inventory.services@1.json) | GET    | systems             | Running services, where they answer and what they depend on.                |
| [`uptime.status@1`](../packages/contract/capabilities/uptime.status@1.json)           | GET    | systems             | Which watched services are up, and the open incidents.                      |
| [`incident.create@1`](../packages/contract/capabilities/incident.create@1.json)       | POST   | systems             | Record an incident (again with the same source: update it).                 |
| [`health@1`](../packages/contract/capabilities/health@1.json)                         | GET    | systems             | The body of the manifest's `health` endpoint (not listed under `provides`). |

To add a capability to the registry, open a pull request with a new file in `packages/contract/capabilities/` and run
`pnpm gen`. A system that needs a capability nobody else provides names it with its own id instead; that needs no
change to Atrium.

### Calling a capability

Every capability call carries `Authorization: Bearer <token>`, where the token is a short-lived JWT issued by
Atrium's broker for one caller, one provider and the capability's scope. A provider must:

- answer 401 without a valid token (only `health` and the manifest are public);
- check the token's signature, issuer, audience (its own id), expiry and scope (`verifyAtriumToken` in
  `@atrium/sdk`);
- answer with the registry's content type and a body that follows the response schema.

The token, signed with the first algorithm of the provider's `tokenSigning` (ML-DSA-65 or RS256) with a key from
`<ATRIUM_URL>/.well-known/atrium-jwks.json`, header `typ: at+jwt`:

| Claim       | Value                                                                  |
| ----------- | ---------------------------------------------------------------------- |
| `iss`       | `<ATRIUM_URL>/oidc`                                                    |
| `aud`       | the provider's id                                                      |
| `sub`       | the calling system's id, or the person's id for a call on their behalf |
| `client_id` | the calling system's id                                                |
| `scope`     | the capability's scope                                                 |
| `cap`       | the capability, such as `search@1`                                     |
| `act`       | on behalf of a person only: `{ "sub": "<calling system>" }` (RFC 8693) |
| `roles`     | on behalf of a person only: their roles in the provider                |
| `email`     | on behalf of a person only                                             |
| `exp`       | 5 minutes after issue                                                  |

The broker (`POST <ATRIUM_URL>/api/broker/token`, HTTP Basic with the system id and client secret) issues a token only
when the caller's approved manifest `requires` the capability, the provider's approved manifest `provides` it, and both
are active. With `grant_type` `urn:ietf:params:oauth:grant-type:token-exchange` and a person's Atrium access token
as `subject_token`, the call is on their behalf and needs them to have access to the provider.
`GET <ATRIUM_URL>/api/broker/providers?capability=<name>` lists the providers. A system may also accept its own tokens
from callers outside Atrium; `atrium check --token` uses one.

### What Atrium does with the shared capabilities

- **`search@1`**: Atrium's search box asks every system the person may use that provides it, in parallel, with a token
  on the person's behalf (`client_id` `atrium`, `roles` their roles there), and shows each system's results under its
  name. A system answers only what that person may see. Result URLs must be http(s); a path or a URL under the system's
  base URL opens inside Atrium.
- **`attention@1`**: Atrium's home page asks every system the person may use that provides it, the same way, and lists
  the answers under "Needs your attention", the most serious first. Answer only what this person may see and can do
  something about, one item per group of alike things, and an empty list when all is well.
- **`audit@1`**: Atrium reads each provider every 5 minutes with a token for `client_id` `atrium` (no person),
  following `next` until it is absent, and keeps the last `next` to ask from next time. Event ids must be unique within
  the system. Administrators see them in one timeline with Atrium's own audit log.
- **`notify@1`**: a system POSTs to `<ATRIUM_URL>/api/capabilities/notify` with HTTP Basic (its id and client secret),
  and must list `notify@1` under `requires`. Without `audience`, Atrium's administrators are notified; `roles` are the
  system's own roles; `users` are Atrium user ids or e-mail addresses. `link` must be a path or a URL under the
  system's base URL. The answer is `202 {"accepted": true, "id": …}`.
- **`health`**: Atrium polls every system's health endpoint each minute (5 second timeout) and keeps 7 days for the
  status page. A non-2xx answer or no answer counts as down; a body with `status` `degraded` and `checks` adds detail.

## Pages in the shell

With `ui.embed: "iframe"` Atrium shows a system's pages in a sandboxed iframe. The system must then allow exactly the
Atrium origin to frame them:

```
Content-Security-Policy: frame-ancestors 'self' https://atrium.example.com
```

`frameAncestors(atriumSettings())` from `@atrium/sdk` returns this value, and `'self'` when Atrium is not configured.
A page that sets `frame-ancestors 'none'` or `X-Frame-Options: DENY` cannot be shown; use `ui.embed: "link"` for such
pages. Allowing every site (`*`, or no policy at all) is reported as a warning because it allows clickjacking.

**Navigation inside the frame (optional, `atrium-nav/1`).** A system can let Atrium move it between pages without
reloading the frame. All messages are `{ protocol: "atrium-nav/1", type, path? }` sent with `postMessage`; `path` is
a pathname + search + hash on the system's own origin.

| Direction       | `type`     | When                                                                                     |
| --------------- | ---------- | ---------------------------------------------------------------------------------------- |
| Atrium → system | `hello`    | After every load of the frame, to the frame's origin.                                    |
| system → Atrium | `ready`    | Answer to `hello`, to the origin that sent it, with the current `path`.                  |
| Atrium → system | `navigate` | A page was picked in Atrium: show `path` without reloading, replacing the history entry. |
| system → Atrium | `location` | The system moved by itself (its own link, form, back/forward), with the new `path`.      |

The system only accepts messages whose `source` is `window.parent`, only `navigate` from the origin that said `hello`,
and only paths that start with one `/`. Atrium only accepts messages from the frame's window and origin. A system that
never answers `ready` is moved by setting the frame's address, as before. `connectAtriumFrame()` in
`@atrium/sdk/frame` implements the system's side.

## Events

**Sending.** `POST <ATRIUM_URL>/api/events` with HTTP Basic auth (system id and client secret) and
`{ "type": "<id>.<what>@1", "subject": "…", "data": { … }, "id": "…" }`. The type must be in the approved
`events.emits`. `id` is optional and makes a retried send safe: Atrium keeps one event per sender and id. `data` is at
most 64 KiB. Atrium answers 202 with the event id and the systems it will deliver to.

**Receiving.** Atrium POSTs each event to every active system whose approved `events.subscribes` lists the type, at
`events.endpoint`, as a [CloudEvents 1.0](https://cloudevents.io) structured JSON body
(`content-type: application/cloudevents+json`): `specversion`, `id`, `source` (`<ATRIUM_URL>/systems/<sender id>`),
`type`, `subject`, `time`, `datacontenttype` and `data`.

The request carries `Authorization: Bearer <JWT>`, signed as the receiver's `tokenSigning` asks with a key from
`<ATRIUM_URL>/.well-known/atrium-jwks.json`, header
`typ: atrium-event+jwt`, with `iss` `<ATRIUM_URL>/oidc`, `aud` the receiver's id, `sub` the sender's id, `event_id`,
`event_type`, `body_sha256` (base64url SHA-256 of the exact body) and `exp` 5 minutes after signing. The receiver
must check all of them before acting (`verifyAtriumEvent` in `@atrium/sdk`), answer 401 otherwise, and answer 2xx once
the event is handled. Anything else is retried after 1, 5, 30, 120 and 720 minutes, then marked failed; an
administrator can retry from the Events page. Deliveries may repeat: use the event `id` to handle each once.

The signature is a JWT rather than a shared HMAC secret so that systems keep no extra secret: they verify events with
the same public keys as capability tokens. `atrium check` sends an unsigned event and expects 400, 401 or 403.

## MCP

A system with an MCP server (Streamable HTTP) declares it in `mcp.url`. Atrium's gateway at `<ATRIUM_URL>/mcp` is one
MCP server for AI clients with the tools of every active system the person may use, named `<id>__<tool>`. Descriptions
are passed on as the system wrote them, and its MCP `instructions` (up to 1,000 characters) once, when a client connects.

- AI clients authenticate to the gateway with a personal MCP token (`atr_mcp_…`), which each person creates and
  revokes on their account page. The gateway acts as that person.
- Atrium calls a system's MCP server with `Authorization: Bearer <token>`: the broker's token with `client_id`
  `atrium`, `aud` the system, `scope` `mcp`, `cap` `mcp`, and the person's `sub`, `email` and `roles` in the system.
  The system must check it (`verifyAtriumToken(…, { scope: "mcp" })`) and offer and run tools only as that person may.
- Each person may make 600 requests a minute. Atrium's calls for everyone come from one address, so a system should
  not limit `/mcp` per address as tightly as it would for browsers.
- Atrium initializes a session per system and person, sends `Mcp-Session-Id` when the system gives one, and accepts
  JSON or event-stream answers. Each `tools/call` is in Atrium's audit log (`mcp.call`).
- The server must require a bearer token; `atrium check` expects 401 to an unauthenticated `initialize`.

## Branding a system may follow

`GET <ATRIUM_URL>/api/branding` (no token) answers `{ name, accent, sidebar, loginMessage, logo }`: the name,
colours (`#rrggbb`) and logo path an administrator set for this Atrium. A framed system may use them to match the
shell; nothing requires it.

## Settings a system reads

| Variable               | Meaning                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ATRIUM_URL`           | Atrium's URL. Unset: everything Atrium-related is off and the system behaves as if Atrium did not exist.                                                                                                                                                                                                          |
| `ATRIUM_CLIENT_SECRET` | Optional. A client secret an administrator created on the system's page. Without it, the SDK derives the secret from `ATRIUM_CONNECT_TOKEN`.                                                                                                                                                                      |
| `ATRIUM_CONNECT_TOKEN` | The connect token an administrator created for this system. The system proves it holds it (`confirmResponse`) and may register itself with it (`registerWithAtrium`, or `POST <ATRIUM_URL>/api/register` with `{ "url": "<baseUrl>" }` and the token as a bearer token). Never sent in the clear after it is set. |

`atriumSettings()` in `@atrium/sdk` reads them and rejects a malformed or non-https URL at start-up.
