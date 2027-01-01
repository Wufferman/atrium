# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the packages follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Needs your attention** on the home page: what is down, overdue or out of date in every system, through the new
  capability `attention@1`. Packages 0.4.0.
- A backup of the SQLite database every night (`ATRIUM_BACKUP_HOUR`, `ATRIUM_BACKUP_KEEP`, `ATRIUM_BACKUP_DIR`),
  storing only what changed.
- Capabilities `inventory.services@1` (running services, where they answer and what they depend on), `uptime.status@1`
  (which watched services are up) and `incident.create@1` (record an incident), for Watchkeeper, archlens and Fathom.
- Watchkeeper in the demo, framed from its own GitHub Pages demo.

### Changed

- **MCP costs AI clients fewer tokens.** Descriptions no longer repeat the system's name, each system's own instructions
  reach the client once, and the limit is 600 requests a minute per person instead of 120 per network address, which
  people in one office shared.
- **A calmer interface.** Administration has four places instead of seven: Systems (with connect tokens), People,
  Automations (with events) and Settings (branding and the audit timeline). A system's page says in words what it may
  do, with the exact names under Technical details, and automations read as sentences whose fields open when edited.
- **Fewer dependencies.** 110 packages in the image instead of 179: SQLite and Argon2id come from Node, and cookies,
  security headers, rate limits and serving files are our own code. Existing databases and passwords keep working.
  Packages are installed only when a week old, and actions and base images are fixed to exact versions (SECURITY.md).
- A one-time password from an administrator only lets the person choose their own: until then the API and single sign-on
  are closed to them, and the sign-on they started continues afterwards. Resetting a password also ends the person's
  single sign-on.
- The caller's address, used for rate limits, can no longer be forged through a proxy that appends to
  `X-Forwarded-For`: proxies on private networks are believed, and `TRUST_PROXY` names others.
- **Quantum safe by default.** `tokenSigning` defaults to `["ML-DSA-65"]`, and Atrium needs Node 24.7 or later. The
  SDKs no longer fall back to `/oidc/jwks`; the compose stack no longer pre-shares client secrets.

### Added

- **Integrating made simple (M13).** A system needs two settings, `ATRIUM_URL` and `ATRIUM_CONNECT_TOKEN`: its
  client secret now follows from the connect token (a separate one can still be created). `createAtrium` in the SDK
  serves the manifest, connect challenge, events and MCP in a few lines for any framework. Role ids may contain `_`.
  A system's page runs the conformance check with what to fix; adding an external product tests its address and
  fills in name, icon and whether it can be shown inside Atrium. Packages 0.2.0 are released as installable files
  (and to npm when configured); the image carries the `atrium` CLI. The guide starts with a quick start.
- **ASP.NET Core systems.** `Atrium.AspNetCore` (sdks/dotnet, .NET 8 and 10) does for ASP.NET what `createAtrium`
  does for Node: `AddAtrium`, `MapAtrium`, `RequireAtrium`, an `Atrium` authentication scheme, capability calls,
  events and notifications, with quantum-safe tokens on .NET 10. `examples/hello-aspnet` is tested against a real
  Atrium next to the Node example. Releases attach the NuGet package.
- **Quantum safety.** Tokens and event signatures to systems are signed with ML-DSA-65 (FIPS 204) for every system
  that lists it in `tokenSigning`; Atrium publishes its keys at `/.well-known/atrium-jwks.json`. MCP clients get
  opaque tokens. Node 24 throughout, which negotiates the hybrid X25519MLKEM768 key exchange. OpenID Connect sign-in
  to other products stays RS256 for now. See docs/QUANTUM-SAFETY.md.
- Fixes from going through every click: a folder holding the open system can be closed again (it was held open);
  clicking a folder in the collapsed sidebar shows its systems (the click closed what hovering opened); external
  systems in the demo open at their real address (they showed "Unknown sample system"), and their frame says
  once what to do if the product refuses to be framed; the shell marks such systems `external`; the phone top
  bar's search and notifications links have labels (`Link` dropped `aria-label`); Copy buttons for MCP and connect
  settings confirm and fall back when the clipboard is unavailable; a read notification without a link is no
  longer a button; the branding preview's sample button is inert and "Back to Atrium's own" is off when nothing
  would change; "Refresh list" confirms; the demo backend returns copies, so an automation's switch no longer
  told the opposite of what it did and its Undo works.
- Phones and tablets. On phones the sidebar is a drawer, opened from a new top bar (menu, name, search,
  notifications); it closes on a page, a tap beside it or Escape. Pages no longer grow wider than the screen
  (the main column could stretch to its widest table, so on a phone Status was 930px wide): tables scroll inside
  their panel with a shadow at the edge, page actions wrap under the title, Status keeps the columns that fit,
  and "side by side" is not offered where two systems cannot fit. Touch screens: a long press opens the same
  menus as a right-click (iPhones and iPads send none themselves), a tap opens a collapsed folder, each row in
  Arrange has a handle with Move up / down / into / out of, controls that hovering would show are shown, inputs
  use 16px text so iPhones do not zoom in, and hints speak of taps rather than keys. On tablets, picking a
  person scrolls to their details, and the system page's columns stack below 900px.
- Systems can use Material Design Icons too: a manifest may declare `icon: "mdi:<name>"` (contract change, all
  existing manifests stay valid), and an administrator can pick an icon and tile colour for any system from its
  page (click its icon), shown everywhere for everyone in place of its logo. "Use its own icon" puts it back.
- A folder's icon can also be any [Material Design Icon](https://pictogrammers.com/library/mdi/) by name
  (`rocket-launch`, stored as `mdi:rocket-launch`), with a preview and a check of the name. The icon set
  (`@mdi/js`, Apache-2.0) is loaded only when one is used.
- Folders in the sidebar can have an icon and a colour (Arrange → the folder's icon), shown also when the sidebar
  is collapsed. The collapse button moved to the top, next to the name (it was at the very bottom); `[` still works.
- `deploy/stack`: Atrium, Fathom and archlens with Docker Compose behind Caddy. `./setup.sh` makes the tokens and
  secrets; the systems join by themselves. Optional sign-in through your identity provider (`ATRIUM_SSO_*`, or a
  local Dex to try it) and HTTPS for real domains.
- Docker images are published to `ghcr.io/<owner>/atrium` and `atrium-hello` (amd64 and arm64) on every push to
  `main` and for `v*` tags.
- Arrange your sidebar: folders (inside folders, up to 4 deep) that open and close, drag and drop or Alt + arrow
  keys to move, and systems you hide (right-click → Hide from sidebar, with Undo). Kept per person
  (`GET/PUT /api/me/sidebar`); new systems appear at the end. Collapsed, a folder is one icon listing its systems.
- The Status page is interactive: filter by state, 24 hours or 7 days, sort by column, and open a system's history
  (response time chart, incidents with their duration, recent checks) from its row or one of its bars. Admins can
  check one system. `GET /api/status/:id`, `?range=24h|7d`.
- `ATRIUM_CONNECT_TOKENS` and `ATRIUM_CLIENT_SECRETS` give connect tokens and client secrets in advance, so a
  Compose file can hand the same values to Atrium and each system.
- CI was red since the MCP gateway: the CLI's tests expected the hello example without MCP, and Turborepo's cache hid
  it locally. Tests and typechecks now re-run when a workspace package they use changes.
- When a session ends while Atrium is open (expired, or signed out elsewhere), the page returns to sign-in and says
  why, instead of failing on every action. The server marks that answer (`details.signedOut`).
- A page that fails no longer blanks Atrium: the sidebar stays, and the page offers a reload. A tab from before an
  update, whose page files are gone, is told so.
- Missing files under `/assets/` answer 404 instead of the app's page.
- Background jobs never run twice at once, and an error in one is logged instead of being an unhandled rejection.
- Active manifests are cached for 5 seconds (cleared on every change): they were read and parsed on every page and
  request from a system.
- New indexes: roles by system, notifications by date, OIDC records by expiry.
- Housekeeping: a daily job removes expired OIDC records, and events and notifications older than
  `ATRIUM_RETENTION_DAYS` (90; `0` keeps them; events with a delivery still to try stay). Audit trails are kept.
- Removing a system also removes its client secret, health history and audit cursor, so re-adding the same id does
  not revive the old secret.
- Fixed: logos were sent with `no-store`, so browsers fetched them on every page; they are cached again.
- Fixed: the unread count stopped at 100. Polling now fetches only the newest notifications (`?limit=`), and
  hidden tabs do not poll.
- `/api/health` reports the real version. SQLite uses `synchronous=NORMAL` (safe with WAL) and waits for locks.
- Toasts: every action confirms itself (saved, approved, revoked, copied…); role changes, disabling a person or a
  system, administrator changes and switching an automation offer Undo; a notification that arrives while Atrium is
  open shows with an Open button (looked for every minute and on returning to the tab). Screen readers hear them.
- Motion: a thin progress bar while Atrium waits for the server, a loading bar until a framed system has loaded,
  pages and an open system's sub-pages ease in, changed counts pop, buttons give when pressed, and loading
  skeletons replace "Loading…". All of it is off under the system's reduced-motion setting.
- Right-click menus on Atrium's own things: a system or page (open, open beside the system open now, new Atrium tab,
  copy link, open the system on its own, manage), the bar above a framed system (reload it, copy a link to the view),
  a notification (open, new tab, mark read, copy link) and a row on Systems. Shift + right-click and everywhere else
  keep the browser's menu; the menu key or Shift+F10 opens it from the keyboard.
- Hover cards that save clicks: a system in the sidebar lists its pages (open one, open it beside the system open
  now, or in a new tab); Notifications shows the newest and can mark them read; Status shows every system's state; a
  system waiting for approval shows what it asks for. Keyboard focus opens them too, Escape closes; not on touch.
- Usability pass: clear keyboard focus rings, hover feedback on buttons (red for dangerous ones), rows and cards;
  home cards open their system; table rows reachable by keyboard; browser tabs named after their page; checkboxes
  beside their labels; forms, banner and spacing that fit a phone; link buttons no longer near-invisible on panels.
- A system without `ui.nav` has no pages: it is left out of the sidebar and of `frame-src`.
- M12: external systems: products such as Gitea or Grafana that cannot connect themselves, described by an
  administrator, in the sidebar, status page and sign-in (docs/EXTERNAL-SYSTEMS.md).
- M11: collapsible sidebar with icons (`[`), `/` for search, administration pages loaded on demand, the main
  script down from 400 KB to 262 KB, and precompressed, long-cached static files.
- M10: sign-in through an upstream identity provider (`ATRIUM_SSO_*`); OAuth for MCP clients (dynamic client
  registration, consent page, connected apps with Disconnect), so ChatGPT and web connectors add Atrium by URL.
- M9: Fathom and archlens join Atrium, in their own repositories (docs/plans/M9.md).
- SDK: `atriumClient(...).notify()` for notify@1; `mcpServer` tools take `annotations`.
- Sign-in through Atrium works inside the shell's frame: active systems with `auth.oidc` may frame Atrium's sign-in
  pages (only those).

- Docker image, PostgreSQL support (`ATRIUM_DATABASE=postgres://…`), Docker Compose with a demo profile, and
  docs/DEPLOYING.md (M8).

- Claude Desktop extension (`.mcpb`) for the MCP gateway, and per-client setup on the Account page
  (docs/MCP-CLIENTS.md). Automations' code steps run in QuickJS (WebAssembly) in a locked-down process, and the
  editor lets you drag data from earlier steps into fields, with previews.

- Automations (M7a): when an event happens, on a schedule or by hand, run steps: conditions, notifications,
  capability calls, systems' MCP tools and sandboxed JavaScript, built in a visual flow editor, with a log per run.

- MCP gateway (M7): one MCP server at `/mcp` with every system's tools, acting as the person through a personal
  MCP token. `@atrium/sdk` has `mcpServer` for systems without an MCP server; hello-system offers `greet`.

- Shared services (M6): notifications from systems (`notify@1`), search across every system a person uses
  (`search@1`), one audit timeline (`audit@1`) and a status page from each system's health endpoint.

- Event hub: systems send events (`POST /api/events`), Atrium delivers them as signed CloudEvents to subscribers,
  retries failures, and shows every event and delivery on the new Events page.
- Connecting: an Atrium uses a system only while the system proves it holds the connect token that Atrium created for
  it (challenge and response at `/.well-known/atrium-confirm`; the token is never sent). One token per system;
  revoking it stops the system at once. **Registration tokens are now connect tokens: set `ATRIUM_CONNECT_TOKEN`
  instead of `ATRIUM_REGISTRATION_TOKEN`, and serve `confirmResponse`.**
- `@atrium/sdk`: `emit()` and `verifyAtriumEvent()`.

- Capability broker: systems find providers of the capabilities they require and get 5-minute tokens for them,
  for themselves or on behalf of a signed-in person (token exchange). Every token is audited.
- `@atrium/sdk`: `atriumClient()` for callers, `verifyAtriumToken()` for providers.

- Identity: Atrium is an OpenID Connect provider for its systems (`/oidc`), with people, per-system roles from the
  approved manifests, one-time passwords for new accounts, and optional TOTP two-step verification.
- The shell: home page, sidebar with every system a person may use, system pages framed in Atrium.
- `@atrium/sdk`: `oidcIssuer()`.

- The host (`apps/server`): system registry with admin approval of what each manifest asks for, re-reads with change
  approval, registration tokens, first-run setup, local administrator accounts, audit log.
- The admin UI (`apps/web`) and a static demo of it for GitHub Pages.
- `@atrium/sdk`: `registerWithAtrium()`. `@atrium/contract`: `grantsOf`, `diffGrants`, `needsApproval`.

- `@atrium/contract` 0.1.0: manifest contract version 1 (Zod schema, published JSON Schema, `validateManifest`), and
  the capability registry with `inventory.sbom@1`, `search@1`, `audit@1`, `notify@1` and `health@1`.
- `@atrium/sdk` 0.1.0: `defineManifest`, `manifestResponse`, `atriumSettings`, `frameAncestors`.
- `@atrium/cli` 0.1.0: `atrium check`, the conformance check for a running system.
- `examples/hello-system`.
- Docs: contract reference, integration guide, roadmap, ADR-001 to ADR-003.
