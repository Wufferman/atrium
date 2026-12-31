# Deploying Atrium

Atrium is one container. It keeps its data either in SQLite (a file in `/data`) or in PostgreSQL.

## Quick start with Docker Compose (Atrium + PostgreSQL)

```bash
cd deploy
cp .env.example .env      # then set ATRIUM_PUBLIC_URL and POSTGRES_PASSWORD
docker compose up -d
```

Open `ATRIUM_PUBLIC_URL`. The first visit asks you to create the first administrator.

## Atrium with Fathom and archlens

[`deploy/stack`](../deploy/stack/README.md) runs Atrium, Fathom and archlens behind one reverse proxy: `./setup.sh`,
then `docker compose up -d`. The systems join by themselves; you approve them. It also shows sign-in through your own
identity provider (with a local Dex to try it) and real domains with HTTPS.

The images are published to the GitHub Container Registry on every push to `main`
(`ghcr.io/wufferman/atrium`, `ghcr.io/wufferman/atrium-hello`; `:latest`, `:main`, `:sha-…`, and versions for `v*`
tags).

## Try it with an example system (demo profile)

The `.env.example` defaults use `http://atrium.localhost:4000`. Browsers send `*.localhost` to your own machine, and
the compose network gives the containers the same names. So one address works for you and for the systems.

1. `docker compose up -d`, open http://atrium.localhost:4000 and create the administrator.
2. Under **Systems → Connect tokens**, create one for the system id `hello` and put it in `.env` as `HELLO_CONNECT_TOKEN`.
3. `docker compose --profile demo up -d`. The example registers itself and shows up under **Systems** as pending.
4. Approve it, then give yourself its _Viewer_ role under **People**. It now appears in the sidebar.

## Settings

| Variable                 | Default            | Meaning                                                                                                                                        |
| ------------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `ATRIUM_PUBLIC_URL`      | (required)         | The address people use, such as `https://atrium.example.com`. Also the token issuer.                                                           |
| `ATRIUM_DATABASE`        | `/data/atrium.db`  | A SQLite file, or `postgres://user:password@host:5432/db`.                                                                                     |
| `ATRIUM_ALLOW_HTTP`      | `0`                | `1` allows plain http for Atrium and systems. Only for trying it locally.                                                                      |
| `ATRIUM_REFRESH_MINUTES` | `60`               | How often systems' manifests are read again (`0`: never).                                                                                      |
| `ATRIUM_RETENTION_DAYS`  | `90`               | Days events and notifications are kept (`0`: always). Audit trails are always kept.                                                            |
| `PORT` / `HOST`          | `4000` / `0.0.0.0` | Where the container listens.                                                                                                                   |
| `COOKIE_SECURE`          | on for https       | Secure cookies; leave it to follow the public URL.                                                                                             |
| `TRUST_PROXY`            | private networks   | Proxies believed about a caller's address: their addresses (`203.0.113.0/24`), `false`, or `true` for a proxy that replaces `X-Forwarded-For`. |
| `ATRIUM_MCP_OAUTH`       | `true`             | MCP clients (ChatGPT, Claude's web connectors) may register and sign in with OAuth.                                                            |
| `ATRIUM_SSO_*`           | off                | Sign-in through your identity provider; see below.                                                                                             |

### Connect tokens and client secrets set in advance

A deployment that starts Atrium and its systems together (such as the Compose files in `deploy/`) can give both sides
the same values up front, instead of copying them out of Atrium's UI:

| Variable                | Meaning                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `ATRIUM_CONNECT_TOKENS` | `fathom=atr_con_…,archlens=atr_con_…`: a connect token per system id, added at start.     |
| `ATRIUM_CLIENT_SECRETS` | Optional. A separate client secret per system id; without one, it follows from the token. |

Make each value with `openssl rand -hex 24` after the prefix. A system still asks to join and waits for an
administrator's approval; a token only proves it may ask. A client secret made later in Atrium's UI replaces the one
from the environment, and a revoked connect token stays revoked until its value changes.

### Sign-in through your identity provider

Atrium can let people sign in with Entra ID, Google Workspace, Keycloak or any OpenID Connect provider. Register
Atrium there as a web application with the redirect URI `<ATRIUM_PUBLIC_URL>/api/sso/callback`, then set:

| Variable                     | Meaning                                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `ATRIUM_SSO_ISSUER`          | The issuer URL (Entra ID: `https://login.microsoftonline.com/<tenant>/v2.0`; Google: `https://accounts.google.com`). |
| `ATRIUM_SSO_CLIENT_ID`       | Atrium's client id there.                                                                                            |
| `ATRIUM_SSO_CLIENT_SECRET`   | Its client secret.                                                                                                   |
| `ATRIUM_SSO_NAME`            | The button's label: "Sign in with …".                                                                                |
| `ATRIUM_SSO_ALLOWED_DOMAINS` | Comma-separated e-mail domains allowed in. Set it with Google, which signs in any Google account.                    |
| `ATRIUM_SSO_CREATE_USERS`    | `true` creates an account (no roles, not an admin) at first sign-in. Default: only people who already have one.      |
| `ATRIUM_SSO_EMAIL_CLAIM`     | The claim with the e-mail address (default `email`; Entra ID may need `preferred_username`).                         |
| `ATRIUM_SSO_TRUST_EMAIL`     | `true` if the provider does not send `email_verified` but its addresses are verified (Entra ID).                     |
| `ATRIUM_SSO_TOKEN_AUTH`      | `post` (default) or `basic`: how the client secret is sent.                                                          |

A person is linked to their Atrium account by verified e-mail address the first time, and by the provider's subject
after that. Roles and admin status stay in Atrium; two-step verification is the provider's job. Password sign-in stays
as a fallback ("Sign in with a password instead").

## Production checklist

- **TLS:** put Atrium behind a reverse proxy (Caddy, nginx, Traefik, a cloud load balancer) that serves https on
  `ATRIUM_PUBLIC_URL` and forwards to port 4000. Do not set `ATRIUM_ALLOW_HTTP`. Choose one that negotiates the
  quantum-safe key exchange X25519MLKEM768 (Caddy 2.10+, or OpenSSL 3.5+ / Go 1.24+ builds): see
  [QUANTUM-SAFETY.md](QUANTUM-SAFETY.md).
- **Node 24.7 or later** (the image has it): Atrium then signs tokens and events with ML-DSA-65 for systems that ask.
- **One instance:** Atrium keeps background work (health checks, audit pulls, schedules) and MCP sessions in
  process. Run one replica; restart it freely, since state lives in the database.
- **Backups:**
  - With PostgreSQL, back up the database (`pg_dump`).
  - With SQLite, Atrium backs the database up every night into `/data/backups` and keeps seven nights. Only what
    changed since the earlier backups takes space. Change the hour with `ATRIUM_BACKUP_HOUR` (0-23, server time,
    default 2; `off` to stop), how many with `ATRIUM_BACKUP_KEEP`, and where with `ATRIUM_BACKUP_DIR`: another disk is
    safer. Administrators see it on the home page when one fails. See [Restoring a backup](#restoring-a-backup).
  - Signing keys and OIDC client secrets are in the database, so a backup is everything.
- **Updates:** pull or build the new image and restart. Database migrations run at start-up, inside a transaction.
- **Security:**
  - The image runs as the unprivileged `node` user.
  - Code steps in automations run in their own sandboxed processes inside the container (see SECURITY.md); the
    container's own limits (`--memory`, `--cpus`) bound them all.
- **Health:** `GET /api/health` (also the image's `HEALTHCHECK`).

### Restoring a backup

Each night is a list (`atrium-nightly-2026-12-31.db.list`) of the pieces it consists of, which are in `atrium-pieces`.
Unchanged pieces are shared between the nights, so copy the whole folder when you copy backups elsewhere, and do not
delete pieces by hand. Any night can be restored by itself. Put it together where the backups are:

```bash
xargs cat < atrium-nightly-2026-12-31.db.list | gunzip > restored.db
```

Then stop Atrium, put `restored.db` in place of `atrium.db`, remove `atrium.db-wal` and `atrium.db-shm` if they are
there, make sure the file belongs to the user Atrium runs as, and start it again.

## Without Docker

Node 24 and pnpm:

```bash
pnpm install
pnpm --filter @atrium/web run build
pnpm --filter @atrium/server run build
ATRIUM_PUBLIC_URL=https://atrium.example.com node apps/server/dist/main.js
```

## Building the image

```bash
docker build -t atrium .
docker build --target hello -t atrium-hello .
```
