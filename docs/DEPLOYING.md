# Deploying Atrium

Atrium is one container. It keeps its data either in SQLite (a file in `/data`) or in PostgreSQL.

## Quick start with Docker Compose (Atrium + PostgreSQL)

```bash
cd deploy
cp .env.example .env      # then set ATRIUM_PUBLIC_URL and POSTGRES_PASSWORD
docker compose up -d
```

Open `ATRIUM_PUBLIC_URL`. The first visit asks you to create the first administrator.

## Try it with an example system (demo profile)

The `.env.example` defaults use `http://atrium.localhost:4000`. Browsers send `*.localhost` to your own machine, and
the compose network gives the containers the same names. So one address works for you and for the systems.

1. `docker compose up -d`, open http://atrium.localhost:4000 and create the administrator.
2. Under **Connect tokens**, create one for the system id `hello` and put it in `.env` as `HELLO_CONNECT_TOKEN`.
3. `docker compose --profile demo up -d`. The example registers itself and shows up under **Systems** as pending.
4. Approve it, then give yourself its _Viewer_ role under **People**. It now appears in the sidebar.

## Settings

| Variable                 | Default            | Meaning                                                                              |
| ------------------------ | ------------------ | ------------------------------------------------------------------------------------ |
| `ATRIUM_PUBLIC_URL`      | (required)         | The address people use, such as `https://atrium.example.com`. Also the token issuer. |
| `ATRIUM_DATABASE`        | `/data/atrium.db`  | A SQLite file, or `postgres://user:password@host:5432/db`.                           |
| `ATRIUM_ALLOW_HTTP`      | `0`                | `1` allows plain http for Atrium and systems. Only for trying it locally.            |
| `ATRIUM_REFRESH_MINUTES` | `60`               | How often systems' manifests are read again (`0`: never).                            |
| `PORT` / `HOST`          | `4000` / `0.0.0.0` | Where the container listens.                                                         |
| `COOKIE_SECURE`          | on for https       | Secure cookies; leave it to follow the public URL.                                   |

## Production checklist

- **TLS:** put Atrium behind a reverse proxy (Caddy, nginx, Traefik, a cloud load balancer) that serves https on
  `ATRIUM_PUBLIC_URL` and forwards to port 4000. Do not set `ATRIUM_ALLOW_HTTP`.
- **One instance:** Atrium keeps background work (health checks, audit pulls, schedules) and MCP sessions in
  process. Run one replica; restart it freely, since state lives in the database.
- **Backups:**
  - With PostgreSQL, back up the database (`pg_dump`).
  - With SQLite, back up the `/data` volume, using `sqlite3 atrium.db ".backup copy.db"` while it runs.
  - Signing keys and OIDC client secrets are in the database, so a backup is everything.
- **Updates:** pull or build the new image and restart. Database migrations run at start-up, inside a transaction.
- **Security:**
  - The image runs as the unprivileged `node` user.
  - Code steps in automations run in their own sandboxed processes inside the container (see SECURITY.md); the
    container's own limits (`--memory`, `--cpus`) bound them all.
- **Health:** `GET /api/health` (also the image's `HEALTHCHECK`).

## Without Docker

Node 22 and pnpm:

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
