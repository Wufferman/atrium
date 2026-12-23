# External systems: products that cannot connect themselves

Products such as Gitea or Grafana cannot serve `/.well-known/atrium.json` or prove they hold a connect token. An
administrator can still bring them into Atrium: **Administration → Systems → "Add a product that cannot connect
itself"**. The administrator writes the product's manifest there (name, address, pages, health, sign-in, roles), and
the same `validateManifest` rules apply as to any system.

## What an external system gets

| Part of Atrium            | External system                                                              |
| ------------------------- | ---------------------------------------------------------------------------- |
| Sidebar, home, tabs       | Yes. Pages open inside Atrium, or in a new tab if the product forbids frames |
| Status page               | Yes, from its health path (any 2xx counts as up)                             |
| Sign-in through Atrium    | Yes, with OpenID Connect, if you give its callback path                      |
| Roles and People page     | Yes: the roles you list are assigned like any system's, sent in `roles`      |
| Capabilities, events, MCP | No: the product cannot prove which Atrium it trusts                          |

Writing the manifest is the administrator's approval, so the system is active at once. Atrium never fetches a manifest
for it; edit it on its page instead. An external system cannot replace a connected one with the same id.

For search, events or MCP tools, write a **bridge**: a small separate service built with `@atrium/sdk` that connects to
Atrium like any system and translates the product's API and webhooks. Atrium itself stays free of product-specific
code (ADR-002).

For Gitea there is one: `atrium-bridge-gitea` (search, push, issue, pull request and release events, and MCP
tools, each acting as the person who asked). Run it beside Gitea's external system, under another id.

## Signing in through Atrium

1. Add the system with its callback path (below), then on its page under **Credentials** create the client secret.
2. Configure the product with the issuer `https://<atrium>/oidc`, the client id (the system's id), the secret and the
   scopes `openid email profile roles`. Atrium authenticates clients with HTTP Basic.
3. Assign roles on the People page. A system with roles is open only to people who have one of them.

### Grafana

Callback path: `/login/generic_oauth`. In `grafana.ini`:

```ini
[auth.generic_oauth]
enabled = true
name = Atrium
client_id = grafana
client_secret = <the secret from Atrium>
scopes = openid email profile roles
auth_url = https://<atrium>/oidc/auth
token_url = https://<atrium>/oidc/token
api_url = https://<atrium>/oidc/me
auth_style = InHeader
use_pkce = true
role_attribute_path = contains(roles[*], 'admin') && 'Admin' || contains(roles[*], 'editor') && 'Editor' || 'Viewer'
```

with the roles `viewer, editor, admin` in Atrium. Health path: `/api/health`.

### Gitea

Callback path: `/user/oauth2/atrium/callback` (the last-but-one part is the name of the authentication source). In
**Site administration → Authentication sources**, add an OAuth2 source named `atrium`, provider **OpenID Connect**,
with the client id and secret and the discovery URL `https://<atrium>/oidc/.well-known/openid-configuration`. Health
path: `/api/healthz`.

## Showing pages inside Atrium

A framed product must allow Atrium to frame it, and its own session cookie must work in a frame:

- Grafana: `[security] allow_embedding = true` and `cookie_samesite = none` (served over https).
- Gitea: allow framing through its `[cors] X_FRAME_OPTIONS` setting and `[session] SAME_SITE = none` (https).

Or untick **Show inside Atrium**: pages then open in a new tab, which needs no product settings.
