# Atrium with Fathom, archlens and Watchkeeper (Docker Compose)

Atrium, [Fathom](https://github.com/wufferman/fathom), [archlens](https://github.com/wufferman/archlens) and
[Watchkeeper](https://github.com/wufferman/watchkeeper) behind one
reverse proxy ([Caddy](https://caddyserver.com)). The systems join Atrium by themselves; you approve them once.

```bash
./setup.sh             # writes .env with fresh connect tokens and client secrets
docker compose up -d
```

1. Open http://atrium.localhost:8080 and create the administrator.
2. **Systems**: Fathom, archlens and Watchkeeper are waiting. Open each, check what it asks for, and **Approve**.
3. **People**: give yourself (and others) a role in each. They now appear in the sidebar.
4. Open any of them and choose **Sign in with Atrium**: one sign-in, every system.

Fathom's CVE watch reads archlens's software inventory through Atrium, and both send their notifications and events
to Atrium. In Watchkeeper, **Settings → Discovery** proposes monitors for archlens's services, with their
dependencies; an incident's **Record** button logs it in Fathom's incident log. Sample data is on (`SEED_DEMO=true` in `.env`).

## How it fits together

| Address (from `.env`)                                      | Container     | What                             |
| ---------------------------------------------------------- | ------------- | -------------------------------- |
| `ATRIUM_URL` http://atrium.localhost:8080                  | `atrium`      | Atrium                           |
| `FATHOM_URL` http://fathom.atrium.localhost:8080           | `fathom`      | Fathom (SQLite in a volume)      |
| `ARCHLENS_URL` http://archlens.atrium.localhost:8080       | `archlens`    | archlens (SQLite in a volume)    |
| `WATCHKEEPER_URL` http://watchkeeper.atrium.localhost:8080 | `watchkeeper` | Watchkeeper (SQLite in a volume) |

- `*.localhost` reaches your own machine without DNS. Inside the Compose network the proxy answers to the same names,
  so every container uses the addresses people use.
- The systems are subdomains of Atrium's address on purpose: the browser then treats them as one site and sends their
  sign-in cookies inside Atrium's frame. Keep that with real domains too (`atrium.example.com`,
  `fathom.example.com`, …).
- `setup.sh` makes one connect token per system. Atrium gets them through `ATRIUM_CONNECT_TOKENS`, each system its
  own; each system's client secret follows from its token, so there is nothing else to share. A token only lets a system _ask_ to join;
  an administrator still approves it.

## Sign in with your identity provider (optional)

Atrium can sign people in through Entra ID, Google Workspace, Keycloak, Authentik, Okta or any OpenID Connect
provider; Fathom and archlens then sign in through Atrium as before. Register Atrium at the provider as a web
application with the redirect URI `<ATRIUM_URL>/api/sso/callback`, then fill in `ATRIUM_SSO_*` in `.env`:

```ini
ATRIUM_SSO_ISSUER=https://login.microsoftonline.com/<tenant id>/v2.0
ATRIUM_SSO_CLIENT_ID=…
ATRIUM_SSO_CLIENT_SECRET=…
ATRIUM_SSO_NAME=Contoso
ATRIUM_SSO_CREATE_USERS=true        # an account (no roles) at first sign-in; otherwise only existing people
ATRIUM_SSO_TRUST_EMAIL=true         # Entra ID does not send email_verified
```

and `docker compose up -d` again. People are matched to their Atrium account by e-mail address; roles stay in Atrium.
See Atrium's [docs/DEPLOYING.md](../../docs/DEPLOYING.md#sign-in-through-your-identity-provider) for every setting.

**To try it first** with a local provider ([Dex](https://dexidp.io), users `admin@example.com` and
`anna@example.com`, password `password`):

```bash
docker compose -f compose.yaml -f compose.dex.yaml up -d
```

Create the Atrium administrator as `admin@example.com`, sign out, and choose **Sign in with Dex**.

## Real domains with HTTPS

Point DNS for the three names at the server, then in `.env`:

```ini
ATRIUM_URL=https://atrium.example.com
FATHOM_URL=https://fathom.atrium.example.com     # or fathom.example.com: one parent domain is enough
ARCHLENS_URL=https://archlens.atrium.example.com
ATRIUM_HOST=atrium.example.com
FATHOM_HOST=fathom.atrium.example.com
ARCHLENS_HOST=archlens.atrium.example.com
ALLOW_HTTP=0
SEED_DEMO=false
```

```bash
docker compose -f compose.yaml -f compose.https.yaml up -d
```

Caddy gets certificates from Let's Encrypt (ports 80 and 443 must be reachable). Pin image versions in `.env` for
production, and back up the volumes (`atrium-data`, `fathom-data`, `archlens-data`).

## Good to know

- The images are on the GitHub Container Registry. If a pull is refused, the package is private: make it public on
  GitHub (the package's settings), or `docker login ghcr.io` with a token that can read packages.
- A system asks to join when it starts. If Atrium was not up yet, restart the system: `docker compose restart fathom`.
- Logs: `docker compose logs -f atrium fathom archlens`. Fresh start, deleting all data: `docker compose down -v`.
