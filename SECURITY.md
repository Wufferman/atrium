# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub's "Report a vulnerability" (security advisories) on
this repository. Do not open public issues for security problems. We aim to acknowledge reports within 5 working days.

## Supported versions

Only the latest release receives security fixes while the project is pre-1.0.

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
- The shell frames only the origins of active systems (`frame-src`), in a sandboxed iframe; Atrium itself cannot be
  framed (`frame-ancestors 'none'`).

- Capability broker: systems authenticate with their client secret; tokens are RS256 JWTs for one caller, one
  provider and one scope, valid 5 minutes, issued only for what both approved manifests declare. Calls on behalf of a
  person need that person's access token issued to the calling system and their access to the provider.

- Connecting: Atrium registers and uses a system only while it proves, by HMAC challenge and response, that it holds
  the connect token Atrium created for that system. Tokens are stored as SHA-256, never sent after they are set, and
  confirm one system each. Independently, systems accept sign-ins, tokens and events only from the Atrium in their
  own `ATRIUM_URL`.
- Events: deliveries carry an RS256 JWT for one receiver with the SHA-256 of the body, valid 5 minutes; senders may
  send only the event types their approved manifest declares.

The rest of the host's design ( capability broker with short-lived scoped tokens, signed events, sandboxed frames,
audited MCP gateway) is described in the design document and arrives with milestones M2 to M7.

- **Automations:** only administrators may create them. Code steps run in a worker thread in an empty V8 context
  (no Node globals, no network, no eval from strings), stopped after 2 seconds or 64 MB; `node:vm` is not a hard
  security boundary, which is why it is limited to administrators. MCP tool steps run as the person who last saved the
  automation, and are audited.
