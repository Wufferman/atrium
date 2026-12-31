# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub's "Report a vulnerability" (security advisories) on
this repository. Do not open public issues for security problems. We aim to acknowledge reports within 5 working days.

## Supported versions

Only the latest release receives security fixes while the project is pre-1.0.

## Quantum safety

TLS uses the hybrid post-quantum key exchange X25519MLKEM768 (Node 24, Caddy 2.10+, current browsers); tokens and
event signatures to systems use ML-DSA-65 for every system that asks for it; everything else is symmetric or opaque.
The one part that is not quantum safe yet is OpenID Connect sign-in to systems (RS256, for the sign-in libraries in
other products). Details, and what a system and an operator do: [docs/QUANTUM-SAFETY.md](docs/QUANTUM-SAFETY.md).

## Security design (summary of what exists)

- The contract requires https for systems outside localhost, rejects credentials in `baseUrl`, and only accepts a
  manifest that describes the URL it was fetched from.
- `atrium check` does not follow redirects for the manifest, caps response sizes, never calls POST capabilities, and
  sends a token only to the system being checked.
- Systems are expected to allow only the Atrium origin to frame their pages (`frame-ancestors`), to require bearer
  tokens on every capability and MCP endpoint, and to reject unsigned events; `atrium check` verifies each.

- Accounts: argon2id password hashes; sessions are random tokens stored as SHA-256 hashes in httpOnly, SameSite=Lax
  cookies (`__Host-` and `Secure` over https), 12 hours; CSRF token on every state-changing request; sign-in rate
  limited; unknown accounts take as long as wrong passwords. Optional TOTP with replay protection.
- OpenID Connect: authorization code flow (PKCE supported), clients only for approved, active systems, redirect URIs
  only from the approved manifest, sign-in only with a role in the system. Signing keys and client secrets are kept
  in the database: protect it like a credentials store.
- Upstream sign-in (`ATRIUM_SSO_*`): authorization code flow with PKCE, `state` (in an httpOnly cookie) and `nonce`;
  the ID token's signature (the provider's published keys), issuer, audience, expiry and nonce are checked. Accounts
  are linked by verified e-mail address once, then by subject; new accounts only when allowed, never as admins; e-mail
  domains can be restricted; disabled accounts are refused. After sign-in Atrium only returns to its own pages.
- OAuth for MCP clients: anyone may register a client (rate limited, ids `mcp_…`), but a client gets nothing until the
  person allows it on Atrium's consent page, which shows the host it returns to. PKCE is required. Access tokens are
  opaque random references for `<ATRIUM>/mcp` only (scope `mcp`, 10 minutes), looked up on each use, and stop working
  when the person disconnects the app; refresh tokens rotate and last 30 days. These clients cannot sign in to systems or reach the
  broker.
- The shell frames only the origins of active systems (`frame-src`), in a sandboxed iframe; Atrium itself cannot be
  framed (`frame-ancestors 'none'`). The one exception is its OpenID Connect sign-in pages (`/oidc/auth`,
  `/oidc/session/end`, `/oidc-interaction/…`), which active framed systems that sign in through Atrium may frame, so
  sign-in works inside the shell. Those pages never show a password form: without an Atrium session they redirect to
  Atrium's start page, which cannot be framed.

- Capability broker: systems authenticate with their client secret; tokens are JWTs for one caller, one provider and
  one scope, valid 5 minutes, signed with ML-DSA-65 or RS256 as the provider's manifest asks (`tokenSigning`), issued only for what both approved manifests declare. Calls on behalf of a
  person need that person's access token issued to the calling system and their access to the provider.

- Connecting: Atrium registers and uses a system only while it proves, by HMAC challenge and response, that it holds
  the connect token Atrium created for that system. Tokens are stored as SHA-256, never sent after they are set, and
  confirm one system each. Unless an administrator creates a separate client secret, the system's client secret is
  derived from its connect token (HMAC-SHA256 over this Atrium's URL), so a leaked connect token also lets its holder
  act as that one system towards Atrium (not as any other, and not towards another Atrium): revoke it, and create a new
  one. Independently, systems accept sign-ins, tokens and events only from the Atrium in their
  own `ATRIUM_URL`.
- Events: deliveries carry a JWT for one receiver with the SHA-256 of the body, valid 5 minutes, signed with ML-DSA-65
  or RS256 as the receiver's manifest asks; senders may
  send only the event types their approved manifest declares.

The rest of the host's design ( capability broker with short-lived scoped tokens, signed events, sandboxed frames,
audited MCP gateway) is described in the design document and arrives with milestones M2 to M7.

- **Automations:** only administrators may create them. Code steps are isolated in three layers:
  1. The code runs in QuickJS, a separate JavaScript engine compiled to WebAssembly, with no host functions: nothing
     from Node (require, process, files, network, timers) exists there, and data crosses only as JSON strings.
  2. Each run is its own short-lived Node process with no environment variables, Node's permission model on (it may
     read only the QuickJS files; writing files, starting processes, threads and native add-ons are refused) and a
     small heap. None of Atrium's memory, database or keys is in that process.
  3. Atrium kills the process after its time limit (2 s) or when its memory passes 128 MB as the operating system
     counts it (on Linux, as in the Docker image), and refuses output over 1 MB.
     MCP tool steps run as the person who last saved the automation, and every call is audited.

## Dependencies

Every package in the image is code somebody else can change, so there are as few as possible. What Node has built in
(SQLite, Argon2id) or takes little code (cookies, security headers, rate limits, serving files) is not taken from a
package. Kept are the parts where a mistake of our own would be worse than the dependency: signing and OpenID Connect
(`jose`, `oidc-provider`), the sandbox for scripts (QuickJS), the PostgreSQL driver, Fastify and React.

For those that remain:

- `pnpm-lock.yaml` fixes the exact version and hash of every package, in development, CI and the Docker image, and
  `packageManager` in `package.json` the hash of pnpm itself.
- A release is not installed until it is a week old (`minimumReleaseAge`): hijacked ones are mostly found within days.
  For an urgent security fix, list the package under `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`.
- pnpm refuses a release with weaker proof of who published it than earlier ones (`trustPolicy`), dependencies from git
  or a web address (`blockExoticSubdeps`), and install scripts of packages not listed in `onlyBuiltDependencies`.
- GitHub Actions are fixed to a commit and Docker base images to a digest. Dependabot proposes the updates.
