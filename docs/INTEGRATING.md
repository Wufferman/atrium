# Integrating a system with Atrium

This is the one document a developer, or an AI agent, needs to connect a system to Atrium. The exact rules are in
[CONTRACT.md](CONTRACT.md); this guide is the order to do things in.

**The rule that keeps it simple:** the system describes itself and Atrium reads the description. You never change
Atrium to add a system. If you find you need to, the contract is missing something: open an issue in the Atrium
repository instead.

**Everything is opt-in.** With `ATRIUM_URL` unset, the system must behave exactly as it did before.

## Quick start

Most systems need three settings, one call and a few lines in their router.

**1. Install** the SDK. TypeScript or JavaScript on Node is shown here; for ASP.NET Core, use
[Atrium.AspNetCore](../sdks/dotnet/README.md) (`builder.Services.AddAtrium(...)`, `app.MapAtrium()`,
`.RequireAtrium("search@1")`), which works the same way. Other languages: see "Other languages" below.

```bash
npm install https://github.com/wufferman/atrium/releases/latest/download/atrium-contract.tgz \
            https://github.com/wufferman/atrium/releases/latest/download/atrium-sdk.tgz
```

Pin a version in production (`releases/download/v0.4.0/atrium-sdk-0.4.0.tgz`), or `npm install @atrium/sdk` once
it is on npm.

**2. Describe the system and hand Atrium's endpoints to the SDK:**

```ts
import { createAtrium, defineManifest } from "@atrium/sdk";

const atrium = createAtrium({
  manifest: defineManifest({
    atrium: 1,
    id: "shop", // permanent: it prefixes your names
    name: "Shop",
    version: process.env.APP_VERSION ?? "dev",
    baseUrl: process.env.PUBLIC_URL!, // where people reach the system
    ui: { nav: [{ label: "Orders", path: "/orders" }] },
    health: "/healthz",
  }),
  onEvent: async (event) => {}, // only if the manifest subscribes to events
  mcp: { tools: [] }, // only if the manifest has "mcp"
});

// Express, Connect, node:http (before any body parser):
app.use((req, res, next) => void atrium.node(req, res, next));
// Fastify:   app.addHook("onRequest", async (req, reply) => { if (await atrium.node(req.raw, reply.raw)) reply.hijack(); });
// Hono, Next.js, Bun, Deno:   const r = await atrium.handle(request); if (r) return r;

server.listen(port, () => void atrium.start()); // registers with Atrium; never throws
```

It serves the manifest and the connect challenge, verifies event signatures and MCP tokens, and does nothing at all
while `ATRIUM_URL` is unset. In your pages' `Content-Security-Policy`, use `frame-ancestors ${atrium.frameAncestors}`.
In a capability endpoint, `await atrium.authorize(req.headers.authorization, "search@1")` checks Atrium's token (it
throws `AtriumTokenError`: answer 401). `atrium.emit(...)` and `atrium.notify(...)` send events and notifications and
never throw.

**3. Connect it.** In Atrium, under Systems → Connect tokens, create a token for the system's id. Give the system:

```sh
ATRIUM_URL=https://atrium.example.com
ATRIUM_CONNECT_TOKEN=atr_con_…   # keep it like a password; it is never sent anywhere
```

That is all: the system's client secret, for sign-in, events, notifications and capabilities, follows from the connect
token, so there is nothing else to copy. Start the system, approve it in Atrium, and press **Run the check** on its
page to see anything left to fix.

The rest of this guide is the detail behind each step, and what to do without the SDK.

## The steps in detail

### What is available now

Atrium is being built in milestones ([ROADMAP.md](ROADMAP.md)). Steps marked with a milestone can be prepared now,
but Atrium uses them only from that milestone.

| Step                        | Needed for                                    | Available |
| --------------------------- | --------------------------------------------- | --------- |
| 1. Manifest                 | Being registered at all                       | now       |
| 1a. Self-registration       | Joining without an admin typing the URL       | now       |
| 2. Health                   | The status page                               | now       |
| 3. Pages and framing        | Pages inside the shell                        | now       |
| 4. Capabilities you provide | Other systems and Atrium using yours          | now       |
| 5. Capabilities you use     | Using other systems                           | now       |
| 6. Sign-in through Atrium   | Single sign-on and roles                      | now       |
| 7. Events                   | Reacting to other systems                     | now       |
| 8. MCP server               | AI clients reaching your tools through Atrium | now       |
| 9. Check                    | Proof that it works                           | now       |

## Checklist

### 1. Serve a manifest

Serve JSON at `<baseUrl>/.well-known/atrium.json`. In TypeScript, build it with `defineManifest` so a mistake fails
at start-up:

```ts
import { atriumSettings, defineManifest, manifestPath, manifestResponse } from "@atrium/sdk";

const atrium = atriumSettings(); // reads ATRIUM_URL; enabled is false when it is unset

const manifest = defineManifest({
  atrium: 1,
  id: "archlens", // never changes: it prefixes your names
  name: "archlens",
  version: process.env.APP_VERSION ?? "dev",
  baseUrl: process.env.PUBLIC_URL!, // the URL users reach the system at
  roles: ["admin", "architect", "viewer"],
  ui: { nav: [{ label: "Architecture", path: "/" }] },
  provides: [{ capability: "inventory.sbom@1", href: "/api/sbom" }],
  health: "/api/health",
});

// In your router, only when atrium.enabled:
app.get(manifestPath, (_req, reply) => {
  const r = manifestResponse(manifest);
  reply.code(r.status).headers(r.headers).send(r.body);
});
```

ASP.NET Core: [Atrium.AspNetCore](../sdks/dotnet/README.md) does this step and the endpoints of steps 1, 6 and 7;
[`examples/hello-aspnet`](../examples/hello-aspnet) is a complete system, tested against a real Atrium next to the
Node example.

Other languages: serve the same JSON by hand and validate it against
[`manifest-1.schema.json`](../packages/contract/schema/manifest-1.schema.json); `atrium check` applies the remaining
rules. Everything is plain HTTP and JSON. The only cryptography to write is HMAC-SHA256 for the connect challenge and
the client secret (docs/CONTRACT.md has the exact messages, and `packages/contract/src/connect.ts` and
`sdks/dotnet/src/Atrium.AspNetCore/AtriumSettings.cs` are two short implementations), and checking Atrium's JWTs, which
any JOSE library does for RS256.

Choose names with care:

- `id` is permanent. Use the product's short name in lower case.
- For what you provide, use a [registry capability](CONTRACT.md#capabilities) when one fits. Otherwise name it
  `<id>.<what>@1`.
- Events you emit are always `<id>.<what>@1`.

### 1a. Connect: prove your consent

An Atrium uses your system only while it proves it holds the connect token that Atrium created for it, so nobody can
attach your system to their Atrium. An Atrium administrator creates the token for your system id under Connect tokens;
you set it with `ATRIUM_URL`:

```sh
ATRIUM_URL=https://atrium.example.com
ATRIUM_CONNECT_TOKEN=atr_con_…   # keep it like a password; it is never sent anywhere
```

With `createAtrium`, steps 1a and the routes of 1, 7 and 8 are done. Without it, answer Atrium's challenge, and
optionally register at start-up:

```ts
import { confirmPath, confirmResponse, registerWithAtrium } from "@atrium/sdk";

app.post(confirmPath, async (req, res) => {
  const r = await confirmResponse(atrium, manifest, req.body); // parsed JSON body
  res.status(r.status).set(r.headers).send(r.body);
});

await registerWithAtrium(atrium, manifest); // after listening; never throws, logs the outcome
```

Without registering, the administrator adds the system by its URL. Either way an administrator still approves what the
manifest asks for, and approves again whenever a later version asks for more. Removing things and changing the name,
version, description, icon, docs or health path apply without approval. To disconnect, remove the token: Atrium stops
using the system at its next read.

### 2. Answer a health endpoint

`GET <health>` answers 2xx without a token while the system is up. Best is a `health@1` body:

```json
{ "status": "ok", "version": "1.4.0" }
```

### 3. Let Atrium show your pages

List the pages that belong in Atrium's navigation under `ui.nav`. Then, when Atrium is configured, allow its origin
and nobody else to frame them:

```ts
import { frameAncestors } from "@atrium/sdk";
// "'self' https://atrium.example.com" when ATRIUM_URL is set, "'self'" otherwise
headers["content-security-policy"] = `default-src 'self'; frame-ancestors ${frameAncestors(atrium)}`;
```

Your pages run in a frame on Atrium's site, so the browser treats your cookies as third-party unless both are on the
same site. Run systems on subdomains of the same domain as Atrium (`atrium.example.com`, `fathom.example.com`); if
that is not possible, set your session cookie to `SameSite=None; Secure`.

For local development, note that browsers treat each `*.localhost` name as its own site: run Atrium and the system on
`localhost` with different ports to test sign-in inside the shell.

Keep any existing `X-Frame-Options: DENY` only if you also send `frame-ancestors` (browsers then ignore
`X-Frame-Options`). If your pages cannot be framed, set `ui.embed` to `"link"`; they will open in a new tab.

#### Smooth navigation (recommended)

Without more, Atrium reloads your frame for every page picked in Atrium's sidebar, which flashes. Call this once
when your browser app starts, and Atrium moves your app in place, like your own links do. Your app also tells Atrium
where it is, so Atrium's address bar, "copy link" and the browser's back button follow clicks inside your app:

```ts
import { connectAtriumFrame } from "@atrium/sdk/frame"; // browser only, no dependencies; does nothing outside a frame
connectAtriumFrame(); // or connectAtriumFrame({ navigate: (path) => router.replace(path) })
```

The default works with any router that follows `popstate` (React Router, Vue Router, SvelteKit, …) and with hash
routers. Pass `navigate` if yours does not; replace, don't push (Atrium records the step in the browser history).
The protocol (`atrium-nav/1`, in [CONTRACT.md](CONTRACT.md#pages-in-the-shell)) is four `postMessage` messages, so
a system that does not bundle the SDK can copy the 60 lines of `packages/sdk/src/frame.ts`.

### 4. Provide capabilities

Each entry in `provides` is an endpoint that answers as the registry describes:

- Path placeholders such as `/api/landscapes/{scope}/sbom` must be parameters of the capability. Any other parameter
  arrives as a query parameter.
- It answers 401 without a valid bearer token. Accept tokens issued by Atrium: `verifyAtriumToken(atrium, token,
{ systemId, scope })` from `@atrium/sdk` checks signature, issuer, audience, expiry and scope, and tells you the
  calling system and, for calls on someone's behalf, the person and their roles in your system. Keep accepting your
  existing API tokens for callers outside Atrium.
- The response follows the registry's JSON Schema. `atrium check --token <token>` validates it.

### 5. Use capabilities

List what you use under `requires`, always as optional. Ask Atrium who provides a capability and get a token for it,
instead of configuring another system's URL and API key. The system must keep working when nobody provides it.

```ts
import { atriumClient, atriumSettings } from "@atrium/sdk";

const atrium = atriumClient(atriumSettings(), "fathom"); // ATRIUM_URL, and the secret from ATRIUM_CONNECT_TOKEN
const res = await atrium.call("inventory.sbom@1", { params: { scope: "production" } });
// On behalf of a signed-in person, with their Atrium access token:
await atrium.call("search@1", { params: { q }, onBehalfOf: accessToken });
```

Without the SDK: `POST <ATRIUM_URL>/api/broker/token` with HTTP Basic auth (system id and client secret) and
`{ "capability": "inventory.sbom@1" }`, then call `provider.baseUrl` + `provider.href` from the answer with the
`access_token`. Tokens last 5 minutes; reuse them until then.

### 6. Sign in through Atrium

Atrium is an OpenID Connect provider at `<ATRIUM_URL>/oidc` (`oidcIssuer(atrium)` in `@atrium/sdk`). Systems that
already support OIDC sign-in only need configuration:

1. Declare the callback paths in `auth.oidc.redirectUris` (and `postLogoutRedirectUris`), and the claim your system
   reads roles from in `roleClaim` if it is not `roles`.
2. The client id is the system's id; the client authenticates with `client_secret_basic`. The client secret is
   `atriumSettings().clientSecret`, which follows from the connect token; or an administrator creates a separate one
   on the system's page, which the system then sets as `ATRIUM_CLIENT_SECRET`.
3. Ask for the scopes `openid email profile roles`, and use PKCE.
4. Send no `prompt`, or `login`, `consent` or `none`: Atrium rejects `select_account`.

Sign-in also works inside the shell: the system's frame goes to Atrium's sign-in pages and back. Atrium lets active
systems that declare `auth.oidc` frame those pages, and nothing else of Atrium.

People sign in once, to Atrium. A person gets into a system only with at least one of its roles (or when the system
declares none); Atrium sends their roles in that system in the role claim. Keep the system's own sign-in as a fallback
for administrators.

### 7. Events

List what you send under `events.emits` and what you want under `events.subscribes`.

```ts
await atrium.emit("fathom.cve.matched@1", { cve, package: name }, { subject: cve, id: `${cve}:${name}` });
```

Your event endpoint (default `/api/atrium/events`) verifies Atrium's signature over the raw body before acting, and
answers 401 to an unsigned event:

```ts
const event = await verifyAtriumEvent(
  atrium,
  { authorization: req.headers.authorization, body: rawBody },
  { systemId: "fathom" },
);
```

Answer 2xx once handled; Atrium retries anything else for about 15 hours. Deliveries can repeat, so handle each event
`id` once.

### 8. MCP server

If the system has an MCP server (Streamable HTTP), declare it as `"mcp": { "url": "/mcp" }`. Atrium's gateway calls
it on behalf of a person with a 5-minute token of scope `mcp`; verify it and use the person's roles, exactly as for a
capability. Keep tool names, input schemas and annotations (`readOnlyHint`, `destructiveHint`) accurate: Atrium shows
them to every AI client as `<id>__<tool>`. Without an MCP server yet, `@atrium/sdk` has a small one:

```ts
import { mcpServer, verifyAtriumToken } from "@atrium/sdk";

const mcp = mcpServer<{ email: string; roles: string[] }>({
  name: "my-system",
  version: "1.0.0",
  tools: [
    {
      name: "list_risks",
      description: "List open risks.",
      inputSchema: { type: "object", properties: { owner: { type: "string" } } },
      call: async (args, who) => JSON.stringify(await risksVisibleTo(who, args)),
    },
  ],
});

// POST /mcp
const t = await verifyAtriumToken(settings, bearerToken, { systemId: "my-system", scope: "mcp" });
const r = await mcp.handle(jsonBody, { email: t.person!.email, roles: t.person!.roles });
reply.status(r.status).headers(r.headers).send(r.body);
```

An AI client reads every tool's description on every turn and every answer in full, and acts only as well as it
understands them. What made the biggest difference in Fathom, archlens and Watchkeeper, measured with a small model:

- **Offer only what the person's role allows, and check again when a tool is called.** Hiding a tool is not enough.
- **A few tools that filter, count and sort, not one per endpoint.** Fathom's 73 tools became 4. Models cannot count
  long lists, so say the total and count on the server.
- **Limit lists** and say how many more there are. A demo's 20 records are a customer's 2,000.
- **Names instead of ids**, short lines instead of indented JSON, and nothing that is empty.
- **Errors say what would be right**: "status is one of open, done", "no field owner; fields: …".
- **Accept what people call things**: a title, a number such as `#12`, a name in any case.
- Say what the system is for once, in `instructions`, not in every description.

### 9. Check

In Atrium, open the system's page and press **Run the check**: Atrium checks the system the way it sees it, and says
what to fix. Or run the same check from a terminal or CI, with nothing to install but Docker:

```bash
docker run --rm ghcr.io/wufferman/atrium atrium check https://archlens.example.com --atrium-origin https://atrium.example.com
```

or with Node:

```bash
npx https://github.com/wufferman/atrium/releases/latest/download/atrium-cli.tgz check https://archlens.example.com \
  --atrium-origin https://atrium.example.com --token "$API_TOKEN"
```

It exits 0 when nothing failed, prints what to fix otherwise, and `--json` gives a report for CI. Paste its output
into the pull request that adds the integration.

## Prompt for an AI agent

Give this to an agent working in a system's repository:

```markdown
Integrate this repository with Atrium, the parent application (https://github.com/wufferman/atrium).

1. Read docs/INTEGRATING.md and docs/CONTRACT.md in the Atrium repository, and the capability registry in
   packages/contract/capabilities. They are the contract; do not guess it, and do not change Atrium.
2. Write a short plan before coding: which pages go in the shell, which capabilities this system provides (reuse
   registry names before inventing "<id>.<what>@1"), which it uses (always optional), which events it emits and
   subscribes to, which roles it defines, and whether it has an MCP server.
3. Implement with createAtrium from @atrium/sdk (the guide's quick start): it serves the manifest, the connect
   challenge, events and MCP. Add health, frame-ancestors from atrium.frameAncestors, atrium.authorize in each
   capability endpoint. Tokens from Atrium are quantum safe (ML-DSA-65) by default on Node 24.7 or later. The only settings
   are ATRIUM_URL and ATRIUM_CONNECT_TOKEN.
4. Everything stays off unless ATRIUM_URL is set. With it unset the system must behave exactly as before; prove it
   with the existing test suite.
5. Add tests, document the two settings in this repository's deployment docs, and run the check
   (`docker run --rm ghcr.io/wufferman/atrium atrium check <URL>`, or "Run the check" on the system's page in
   Atrium) until nothing fails. Paste its output in the PR.
```

## Keeping it correct: a snippet for AGENTS.md or CLAUDE.md

Paste this into the integrated system's agent instructions, so every later change keeps the integration correct:

```markdown
## Atrium integration

This system integrates with Atrium (https://github.com/wufferman/atrium) through the contract in its
docs/CONTRACT.md.

- When you add or rename a page, capability, event or role, update the manifest (/.well-known/atrium.json) in the
  same change.
- Calls to other systems go through a capability lookup (@atrium/sdk), never a hard-coded URL, and must work when
  the capability is absent.
- Atrium's endpoints go through createAtrium; capability endpoints check atrium.authorize. Leave "tokenSigning" out
  (quantum-safe ML-DSA-65); add "RS256" only for a runtime that cannot verify ML-DSA-65.
- A breaking change to a capability's response needs a new major version ("@2"); keep serving "@1" until its
  consumers have moved.
- Keep MCP tool names, input schemas and annotations (readOnlyHint, destructiveHint) accurate: Atrium shows them to
  every AI client as <id>__<tool>.
- Everything Atrium-related stays off unless ATRIUM_URL is set.
- The browser app calls connectAtriumFrame() (@atrium/sdk/frame) once, so pages change inside Atrium without a
  reload; a new router must still follow popstate, or pass its own navigate.
- Before finishing, run the check: `docker run --rm ghcr.io/wufferman/atrium atrium check <local URL>`.
```

## Example

[`examples/hello-system`](../examples/hello-system) is the smallest complete system: one page, one own capability,
`search@1`, health, an event and an MCP tool, in plain `node:http` with `createAtrium`, accepting quantum-safe tokens
only. Run it and check it:

```bash
pnpm hello
```

```bash
pnpm atrium check http://127.0.0.1:4100 --token "<the token it prints>"
```
