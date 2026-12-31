/**
 * Atrium as an OpenID Connect provider for its systems.
 *
 * - Every active system whose approved manifest has `auth.oidc` is a confidential client: client id = system id,
 *   redirect URIs from the approved manifest, secret created by an administrator.
 * - Signing in reuses the Atrium session; there is no consent screen, because an administrator approved the system.
 * - A person can sign in to a system only if they may use it (see canUse). The system's role claim carries their roles.
 * - MCP clients (M10) register themselves (RFC 7591, client ids "mcp_…") and get access tokens for Atrium's own /mcp
 *   (RFC 8707 resource indicator, JWT, scope "mcp") after the person consents on Atrium's consent page.
 */
import type { FastifyInstance } from "fastify";
import { exportJWK, generateKeyPair } from "jose";
import Provider, {
  errors,
  type Adapter,
  type AdapterPayload,
  type ClientMetadata,
  type Configuration,
} from "oidc-provider";
import { effective, resolveUrl, SYSTEM_ID_PATTERN, type Manifest } from "@atrium/contract";
import { z } from "zod";
import { audit } from "./audit.js";
import { requireAdmin, requireUser } from "./auth.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { Registry } from "./registry/service.js";
import { canUse, effectiveRoles, rolesOf } from "./users.js";
import { HttpError, now, secret } from "./util.js";

export const OIDC_PATH = "/oidc";
const INTERACTION_PATH = "/oidc-interaction";
/** Client ids of self-registered MCP clients. "_" is not allowed in system ids, so the two never meet. */
export const MCP_CLIENT_PREFIX = "mcp_";
const isMcpClient = (id: unknown) => typeof id === "string" && id.startsWith(MCP_CLIENT_PREFIX);
const MCP_REFRESH_DAYS = 30;

export function issuerOf(config: Config): string {
  return new URL(OIDC_PATH, config.publicUrl).href;
}

/** A named random secret kept in the database, created on first use. */
export async function serverSecret(db: Db, name: string, make = () => secret(32)): Promise<string> {
  const row = await db
    .selectFrom("server_secrets")
    .select("value")
    .where("name", "=", name)
    .executeTakeFirst();
  if (row) return row.value;
  const value = make();
  await db
    .insertInto("server_secrets")
    .values({ name, value, created_at: now() })
    .onConflict((c) => c.doNothing())
    .execute();
  return (
    await db.selectFrom("server_secrets").select("value").where("name", "=", name).executeTakeFirstOrThrow()
  ).value;
}

/** The private signing keys (JWK). Created at first start; M4 uses the same keys for capability tokens. */
export async function signingKeys(db: Db) {
  let rows = await db.selectFrom("signing_keys").selectAll().orderBy("created_at", "desc").execute();
  if (!rows.length) {
    const { privateKey } = await generateKeyPair("RS256", { extractable: true, modulusLength: 2048 });
    const jwk = { ...(await exportJWK(privateKey)), alg: "RS256", use: "sig", kid: `rs-${secret(6)}` };
    await db
      .insertInto("signing_keys")
      .values({ kid: jwk.kid, private_jwk: JSON.stringify(jwk), created_at: now() })
      .execute();
    rows = await db.selectFrom("signing_keys").selectAll().execute();
  }
  return rows.map((r) => JSON.parse(r.private_jwk) as Record<string, string>);
}

function clientFor(m: Manifest, clientSecret: string): ClientMetadata | undefined {
  const oidc = m.auth?.oidc;
  if (!oidc) return undefined;
  return {
    client_id: m.id,
    client_secret: clientSecret,
    client_name: m.name,
    redirect_uris: oidc.redirectUris.map((u) => resolveUrl(m.baseUrl, u).href),
    post_logout_redirect_uris: (oidc.postLogoutRedirectUris ?? []).map((u) => resolveUrl(m.baseUrl, u).href),
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "client_secret_basic",
  };
}

/** Stores the provider's sessions, codes and tokens in SQLite. Clients come from the registry instead. */
function adapterFactory(db: Db, registry: Registry) {
  return class DbAdapter implements Adapter {
    constructor(private kind: string) {}

    async upsert(id: string, payload: AdapterPayload, expiresIn: number) {
      const row = {
        payload: JSON.stringify(payload),
        expires_at: expiresIn ? Date.now() + expiresIn * 1000 : null,
        uid: payload.uid ?? null,
        grant_id: payload.grantId ?? null,
        user_code: payload.userCode ?? null,
      };
      await db
        .insertInto("oidc_store")
        .values({ id, kind: this.kind, ...row })
        .onConflict((c) => c.columns(["kind", "id"]).doUpdateSet(row))
        .execute();
    }

    async find(id: string): Promise<AdapterPayload | undefined> {
      if (this.kind === "Client" && !isMcpClient(id)) {
        const [m, secrets] = await Promise.all([registry.activeManifest(id), registry.clientSecrets(id)]);
        return m && secrets[0] ? clientFor(m, secrets[0]) : undefined;
      }
      return this.read(
        db
          .selectFrom("oidc_store")
          .select(["payload", "expires_at"])
          .where("kind", "=", this.kind)
          .where("id", "=", id),
      );
    }

    async findByUid(uid: string) {
      return this.read(
        db
          .selectFrom("oidc_store")
          .select(["payload", "expires_at"])
          .where("kind", "=", this.kind)
          .where("uid", "=", uid),
      );
    }

    async findByUserCode(code: string) {
      return this.read(
        db
          .selectFrom("oidc_store")
          .select(["payload", "expires_at"])
          .where("kind", "=", this.kind)
          .where("user_code", "=", code),
      );
    }

    async consume(id: string) {
      const found = await this.find(id);
      if (!found) return;
      await this.upsert(id, { ...found, consumed: Math.floor(Date.now() / 1000) }, 0);
    }

    async destroy(id: string) {
      await db.deleteFrom("oidc_store").where("kind", "=", this.kind).where("id", "=", id).execute();
    }

    async revokeByGrantId(grantId: string) {
      await db.deleteFrom("oidc_store").where("grant_id", "=", grantId).execute();
    }

    private async read(q: {
      executeTakeFirst(): Promise<{ payload: string; expires_at: number | null } | undefined>;
    }) {
      const row = await q.executeTakeFirst();
      if (!row || (row.expires_at && row.expires_at < Date.now())) return undefined;
      return JSON.parse(row.payload) as AdapterPayload;
    }
  };
}

export async function registerOidc(app: FastifyInstance, db: Db, registry: Registry, config: Config) {
  const issuer = issuerOf(config);
  const keys = await signingKeys(db);
  const cookieKey = await serverSecret(db, "oidc-cookie-key");
  const Adapter = adapterFactory(db, registry);
  const mcpResource = new URL("/mcp", config.publicUrl).href;
  // Forms of the resource clients send for /mcp: exactly, with a slash, or Atrium's base URL.
  const mcpResources = new Set([
    mcpResource,
    `${mcpResource}/`,
    config.publicUrl.href,
    config.publicUrl.origin,
  ]);

  // The role claim names in use change with approvals, and the provider's claims are fixed at construction: rebuild it
  // when they change.
  let provider: Provider | undefined;
  let claimNames = "";

  async function current(): Promise<Provider> {
    const names = [...new Set((await registry.activeManifests()).map((m) => effective(m).roleClaim))].sort();
    if (provider && names.join(" ") === claimNames) return provider;
    claimNames = names.join(" ");
    const configuration: Configuration = {
      adapter: Adapter,
      jwks: { keys },
      cookies: {
        keys: [cookieKey],
        long: { signed: true, secure: config.cookieSecure },
        short: { signed: true, secure: config.cookieSecure },
      },
      claims: {
        openid: ["sub"],
        email: ["email", "email_verified"],
        profile: ["name"],
        roles: names.length ? names : ["roles"],
      },
      // "mcp" is the scope of tokens for /mcp; MCP clients name it when they register (it is in /mcp's metadata).
      scopes: ["openid", "email", "profile", "roles", "offline_access", "mcp"],
      features: {
        devInteractions: { enabled: false },
        rpInitiatedLogout: { enabled: true },
        registration: {
          enabled: config.mcpOAuth,
          idFactory: () => `${MCP_CLIENT_PREFIX}${secret(16)}`,
        },
        resourceIndicators: {
          enabled: true,
          defaultResource: (ctx) => (isMcpClient(ctx.oidc.client?.clientId) ? mcpResource : undefined),
          useGrantedResource: () => true,
          getResourceServerInfo(ctx, resource, client) {
            if (!isMcpClient(client.clientId) || !mcpResources.has(resource))
              throw new errors.InvalidTarget(`This server issues tokens for ${mcpResource} only.`);
            return {
              scope: "mcp",
              audience: mcpResource,
              // Opaque: a random reference Atrium looks up, since only Atrium reads these tokens. Nothing to forge,
              // quantum computer or not, and revoking a grant ends its tokens at once.
              accessTokenFormat: "opaque",
            };
          },
        },
      },
      // The grant behind an MCP token, so /mcp can tell when the person disconnected the app.
      extraTokenClaims: (_ctx, token) =>
        isMcpClient(token.clientId) && "grantId" in token ? { grant: token.grantId } : undefined,
      issueRefreshToken: async (_ctx, client) =>
        isMcpClient(client.clientId) && client.grantTypeAllowed("refresh_token"),
      // MCP clients must use PKCE (the MCP authorization spec); systems may.
      pkce: { required: (_ctx, client) => isMcpClient(client.clientId) },
      ttl: {
        AccessToken: 600,
        AuthorizationCode: 60,
        IdToken: 3600,
        Interaction: 600,
        Session: 12 * 3600,
        Grant: (_ctx, grant) => (isMcpClient(grant.clientId) ? MCP_REFRESH_DAYS * 86400 : 12 * 3600),
        RefreshToken: MCP_REFRESH_DAYS * 86400,
      },
      interactions: { url: (_ctx, interaction) => `${INTERACTION_PATH}/${interaction.uid}` },
      async findAccount(ctx, sub) {
        const user = await db.selectFrom("users").selectAll().where("id", "=", sub).executeTakeFirst();
        if (!user || user.disabled_at) return undefined;
        const clientId = ctx.oidc.client?.clientId;
        return {
          accountId: sub,
          async claims() {
            const claims: Record<string, unknown> = {
              sub,
              email: user.email,
              email_verified: true,
              name: user.name,
            };
            const m = clientId ? await registry.activeManifest(clientId) : null;
            if (m) claims[effective(m).roleClaim] = effectiveRoles(m, (await rolesOf(db, sub))[m.id]);
            return claims as { sub: string };
          },
        };
      },
      renderError(ctx, out) {
        ctx.type = "html";
        const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
        ctx.body = `<!doctype html><meta charset="utf-8"><title>Sign-in failed</title><body style="font-family:system-ui;margin:3rem"><h1>Sign-in failed</h1><p>${esc(out.error_description ?? out.error)}</p><p><a href="/">Back to Atrium</a></p>`;
      },
    };
    provider = new Provider(issuer, configuration);
    provider.proxy = true;
    return provider;
  }

  // A system's pages run in a frame inside Atrium's shell, so its "sign in" sends that frame to Atrium's sign-in pages:
  // shell (Atrium) > system > Atrium. frame-ancestors checks every ancestor, so these pages, and only these, may be
  // framed by the active systems that sign in through Atrium. Nothing else of Atrium can be framed.
  let framers = { origins: [] as string[], until: 0 };
  const signInFramers = async () => {
    if (framers.until > Date.now()) return framers.origins;
    const origins = (await registry.activeManifests())
      .filter((m) => m.auth?.oidc && (m.ui?.embed ?? "iframe") === "iframe")
      .map((m) => new URL(m.baseUrl).origin);
    framers = { origins: [...new Set(origins)], until: Date.now() + 30_000 };
    return framers.origins;
  };
  const framedSignIn = /^\/oidc\/(auth|session\/end)(\/|\?|$)|^\/oidc-interaction\//;
  app.addHook("onRequest", async (req, reply) => {
    if (!framedSignIn.test(req.url)) return;
    const origins = await signInFramers();
    const csp = reply.raw.getHeader("content-security-policy");
    if (!origins.length || typeof csp !== "string") return;
    reply.raw.setHeader(
      "content-security-policy",
      csp.replace("frame-ancestors 'none'", `frame-ancestors 'self' ${origins.join(" ")}`),
    );
    reply.raw.removeHeader("x-frame-options");
  });

  // Hand /oidc/* to the provider untouched (it reads its own request bodies).
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_req, _payload, done) => done(null));
    const handler = async (req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => {
      const p = await current();
      reply.hijack();
      // Like Express's mounting: the provider finds its mount path from originalUrl.
      (req.raw as typeof req.raw & { originalUrl?: string }).originalUrl = req.raw.url;
      req.raw.url = req.raw.url!.slice(OIDC_PATH.length) || "/";
      p.callback()(req.raw, reply.raw);
    };
    scope.all(OIDC_PATH, handler);
    // Anyone may register an MCP client: a few per address and hour.
    scope.post(`${OIDC_PATH}/reg`, { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } }, handler);
    scope.all(`${OIDC_PATH}/*`, handler);
  });

  // The provider asks Atrium to sign the person in: reuse the Atrium session, check access, grant without consent.
  app.get(`${INTERACTION_PATH}/:uid`, async (req, reply) => {
    const p = await current();
    const details = await p.interactionDetails(req.raw, reply.raw);
    const clientId = String(details.params.client_id ?? "");
    const finish = async (result: Record<string, unknown>) => {
      const to = await p.interactionResult(req.raw, reply.raw, result, { mergeWithLastSubmission: false });
      return reply.redirect(to, 303);
    };
    // Sign in first, and replace a one-time password: the web app comes back here after either.
    if (!req.user || req.user.mustChangePassword)
      return reply.redirect(`/?next=${encodeURIComponent(req.url)}`, 303);

    if (isMcpClient(clientId)) {
      // Consented before (in this provider session): go on. Otherwise ask the person on the consent page.
      const earlier = details.grantId ? await p.Grant.find(details.grantId) : undefined;
      if (
        earlier?.accountId === req.user.id &&
        earlier.getResourceScopeEncountered(mcpResource).includes("mcp")
      )
        return finish({ login: { accountId: req.user.id }, consent: { grantId: details.grantId } });
      return reply.redirect(`/authorize/${encodeURIComponent((req.params as { uid: string }).uid)}`, 303);
    }

    const m = await registry.activeManifest(clientId);
    if (!m || !canUse(m, (await rolesOf(db, req.user.id))[m.id])) {
      await audit(db, {
        actor: req.user.email,
        action: "oidc.sign-in",
        target: clientId,
        outcome: "failure",
        details: { reason: "no access" },
      });
      return finish({
        error: "access_denied",
        error_description: `You have no access to ${m?.name ?? clientId}. Ask an Atrium administrator for a role in it.`,
      });
    }
    const grant = details.grantId
      ? await p.Grant.find(details.grantId)
      : new p.Grant({ accountId: req.user.id, clientId });
    grant!.addOIDCScope(String(details.params.scope ?? "openid"));
    const grantId = await grant!.save();
    await audit(db, { actor: req.user.email, action: "oidc.sign-in", target: clientId });
    return finish({ login: { accountId: req.user.id }, consent: { grantId } });
  });

  // ---- Consent for MCP clients. The consent page (/authorize/:uid in the web app) reads and answers these; they sit
  // under the interaction's path, where the provider's interaction cookie is sent.
  const uidParam = z.object({ uid: z.string().regex(/^[\w-]{8,64}$/) });
  async function mcpInteraction(
    req: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
  ) {
    await requireUser(req);
    uidParam.parse(req.params);
    const p = await current();
    let details;
    try {
      details = await p.interactionDetails(req.raw, reply.raw);
    } catch {
      throw new HttpError(410, "This request expired. Start connecting again from the app.");
    }
    const clientId = String(details.params.client_id ?? "");
    const client = isMcpClient(clientId) ? await p.Client.find(clientId) : undefined;
    if (!client) throw new HttpError(404, "This is not a request from an MCP client.");
    return { p, details, client };
  }

  app.get(`${INTERACTION_PATH}/:uid/details`, async (req, reply) => {
    const { details, client } = await mcpInteraction(req, reply);
    const redirect = new URL(String(details.params.redirect_uri ?? client.redirectUris?.[0] ?? ""));
    return {
      client: {
        name: client.clientName ?? "An unnamed app",
        uri: typeof client.clientUri === "string" ? client.clientUri : null,
        redirectHost:
          redirect.protocol === "http:" || redirect.protocol === "https:" ? redirect.host : redirect.protocol,
      },
      resource: mcpResource,
    };
  });

  app.post(`${INTERACTION_PATH}/:uid/consent`, async (req, reply) => {
    const { allow } = z.object({ allow: z.boolean() }).parse(req.body);
    const { p, details, client } = await mcpInteraction(req, reply);
    const user = req.user!;
    let result: Record<string, unknown>;
    if (!allow) {
      result = { error: "access_denied", error_description: `${user.email} did not allow the connection.` };
      await audit(db, {
        actor: user.email,
        action: "mcp.oauth-consent",
        target: client.clientId,
        outcome: "failure",
        details: { reason: "denied" },
      });
    } else {
      const grant = new p.Grant({ accountId: user.id, clientId: client.clientId });
      const scope = String(details.params.scope ?? "").split(" ");
      grant.addResourceScope(mcpResource, "mcp");
      // What an MCP client may hold: the token for /mcp, refresh tokens, and the person's id (no profile claims).
      grant.addOIDCScope(["openid", ...scope.filter((x) => x === "offline_access" || x === "mcp")].join(" "));
      result = { login: { accountId: user.id }, consent: { grantId: await grant.save() } };
      await audit(db, {
        actor: user.email,
        action: "mcp.oauth-consent",
        target: client.clientId,
        details: { name: client.clientName ?? null },
      });
    }
    // The provider answers with where the browser goes next; the page follows it.
    const to = await p.interactionResult(req.raw, reply.raw, result, { mergeWithLastSubmission: false });
    return { redirect: to };
  });

  // ---- Administrators: client secrets. A system uses its secret for OIDC sign-in and for the capability broker.
  const idParam = z.object({ id: z.string().regex(SYSTEM_ID_PATTERN) });

  app.get("/api/admin/systems/:id/oidc", { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const row = await db
      .selectFrom("oidc_clients")
      .select(["created_at", "created_by"])
      .where("system_id", "=", id)
      .executeTakeFirst();
    return {
      issuer,
      discovery: `${issuer}/.well-known/openid-configuration`,
      clientId: id,
      secretCreatedAt: row?.created_at ?? null,
      secretCreatedBy: row?.created_by ?? null,
      // Without a created secret, the system's connect token gives it one: nothing to copy.
      secretFromConnectToken: !row && (await registry.clientSecrets(id)).length > 0,
    };
  });

  // Back to the secret that follows from the connect token: the system then needs no ATRIUM_CLIENT_SECRET.
  app.delete("/api/admin/systems/:id/oidc/secret", { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const r = await db.deleteFrom("oidc_clients").where("system_id", "=", id).executeTakeFirst();
    if (!r.numDeletedRows) throw new HttpError(404, `"${id}" has no created client secret.`);
    await audit(db, { actor: req.user!.email, action: "oidc.client-secret-remove", target: id });
    return reply.code(204).send();
  });

  app.post("/api/admin/systems/:id/oidc/secret", { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const system = await registry.detail(id);
    if (!system.approved) throw new HttpError(409, `Approve "${id}" before creating its client secret.`);
    const clientSecret = `atr_cs_${secret(32)}`;
    const values = { secret: clientSecret, created_at: now(), created_by: req.user!.email };
    await db
      .insertInto("oidc_clients")
      .values({ system_id: id, ...values })
      .onConflict((c) => c.column("system_id").doUpdateSet(values))
      .execute();
    await audit(db, { actor: req.user!.email, action: "oidc.client-secret", target: id });
    return { clientId: id, clientSecret, issuer };
  });

  // ---- MCP clients: where they find the authorization server, and the apps a person has connected.
  // MCP clients look for the metadata at several places (RFC 8414 with and without the issuer's path, OIDC discovery).
  if (config.mcpOAuth) {
    const metadata = async (req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => {
      const res = await app.inject({
        method: "GET",
        url: `${OIDC_PATH}/.well-known/openid-configuration`,
        headers: {
          host: req.headers.host ?? config.publicUrl.host,
          "x-forwarded-proto": String(req.headers["x-forwarded-proto"] ?? req.protocol),
        },
      });
      return reply
        .code(res.statusCode)
        .header("content-type", "application/json")
        .header("access-control-allow-origin", "*")
        .header("cache-control", "public, max-age=300")
        .send(res.body);
    };
    app.get("/.well-known/oauth-authorization-server", metadata);
    app.get(`/.well-known/oauth-authorization-server${OIDC_PATH}`, metadata);
    app.get(`/.well-known/openid-configuration${OIDC_PATH}`, metadata);
  }

  const grantOwner = async (grantId: string) => {
    const row = await db
      .selectFrom("oidc_store")
      .select(["payload", "expires_at"])
      .where("kind", "=", "Grant")
      .where("id", "=", grantId)
      .executeTakeFirst();
    if (!row || (row.expires_at && row.expires_at < Date.now())) return undefined;
    return JSON.parse(row.payload) as { accountId: string; clientId: string; iat?: number };
  };

  /** The person and app behind an OAuth access token for /mcp, or null when it is not one (or no longer valid). */
  async function verifyMcpToken(token: string): Promise<{ userId: string; clientId: string } | null> {
    if (!config.mcpOAuth || token.length > 200 || token.includes(".")) return null;
    try {
      const at = await (await current()).AccessToken.find(token);
      if (!at || at.isExpired) return null;
      const audience = (at as unknown as { aud?: string | string[] }).aud;
      const forMcp = Array.isArray(audience) ? audience.includes(mcpResource) : audience === mcpResource;
      const scopes = String(at.scope ?? "").split(" ");
      const clientId = String(at.clientId ?? "");
      if (!forMcp || !scopes.includes("mcp") || !isMcpClient(clientId) || typeof at.accountId !== "string")
        return null;
      // Disconnecting the app removes its grant; its tokens stop working at once.
      const grant = at.grantId ? await grantOwner(at.grantId) : undefined;
      if (!grant || grant.accountId !== at.accountId || grant.clientId !== clientId) return null;
      return { userId: at.accountId, clientId };
    } catch (e) {
      return null;
    }
  }

  app.get("/api/account/apps", { preHandler: requireUser }, async (req) => {
    const rows = await db
      .selectFrom("oidc_store")
      .select(["id", "payload", "expires_at"])
      .where("kind", "=", "Grant")
      .execute();
    const apps = [];
    for (const r of rows) {
      if (r.expires_at && r.expires_at < Date.now()) continue;
      const g = JSON.parse(r.payload) as { accountId: string; clientId: string; iat?: number };
      if (g.accountId !== req.user!.id || !isMcpClient(g.clientId)) continue;
      const c = await new Adapter("Client").find(g.clientId);
      const uri = (c?.redirect_uris as string[] | undefined)?.[0];
      apps.push({
        id: r.id,
        name: (c?.client_name as string | undefined) ?? "An unnamed app",
        host: uri ? new URL(uri).host || new URL(uri).protocol : null,
        connectedAt: g.iat ? new Date(g.iat * 1000).toISOString() : null,
      });
    }
    return { apps, enabled: config.mcpOAuth };
  });

  app.delete("/api/account/apps/:id", { preHandler: requireUser }, async (req) => {
    const { id } = z.object({ id: z.string().min(8).max(128) }).parse(req.params);
    const g = await grantOwner(id);
    if (!g || g.accountId !== req.user!.id) throw new HttpError(404, "No such connected app.");
    await new Adapter("Grant").revokeByGrantId(id);
    await new Adapter("Grant").destroy(id);
    await audit(db, { actor: req.user!.email, action: "mcp.oauth-disconnect", target: g.clientId });
    return { ok: true };
  });

  /**
   * Ends a person's single sign-on sessions and grants to every system. Dropping their provider Session forces a fresh
   * sign-in interaction on the next /oidc/auth (which our interaction handler answers with Atrium's sign-in when they
   * are signed out); dropping their grants and the tokens under them stops any refresh token issued to an MCP client.
   * Reads the stored payloads in JavaScript so it works the same on SQLite and PostgreSQL.
   */
  async function endSso(userId: string) {
    const rows = await db
      .selectFrom("oidc_store")
      .select(["id", "kind"])
      .select((eb) => eb.ref("payload").as("payload"))
      .where("kind", "in", ["Session", "Grant"])
      .execute();
    const mine = rows.filter((r) => {
      try {
        return (JSON.parse(String(r.payload)) as { accountId?: string }).accountId === userId;
      } catch {
        return false;
      }
    });
    const grantIds = mine.filter((r) => r.kind === "Grant").map((r) => r.id);
    for (const r of mine)
      await db.deleteFrom("oidc_store").where("kind", "=", r.kind).where("id", "=", r.id).execute();
    if (grantIds.length) await db.deleteFrom("oidc_store").where("grant_id", "in", grantIds).execute();
  }

  return { issuer, provider: current, verifyMcpToken, mcpResource, endSso };
}
