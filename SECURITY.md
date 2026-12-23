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

The host's design (OIDC provider, capability broker with short-lived scoped tokens, signed events, sandboxed frames,
audited MCP gateway) is described in the design document and arrives with milestones M2 to M7.
