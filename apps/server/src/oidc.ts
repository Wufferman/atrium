/**
 * Atrium as an OpenID Connect provider for its systems.
 *
 * - Every active system whose approved manifest has `auth.oidc` is a confidential client: client id = system id,
 *   redirect URIs from the approved manifest, secret created by an administrator.
 * - Signing in reuses the Atrium session; there is no consent screen, because an administrator approved the system.
 * - A person can sign in to a system only if they may use it (see canUse). The system's role claim carries their roles.
 */
import type { FastifyInstance } from "fastify";
import { exportJWK, generateKeyPair } from "jose";
import Provider, {
  type Adapter,
  type AdapterPayload,
  type ClientMetadata,
  type Configuration,
} from "oidc-provider";
import { effective, resolveUrl, SYSTEM_ID_PATTERN, type Manifest } from "@atrium/contract";
import { z } from "zod";
import { audit } from "./audit.js";
import { requireAdmin } from "./auth.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { Registry } from "./registry/service.js";
import { canUse, effectiveRoles, rolesOf } from "./users.js";
import { HttpError, now, secret } from "./util.js";

export const OIDC_PATH = "/oidc";
const INTERACTION_PATH = "/oidc-interaction";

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
      if (this.kind === "Client") {
        const [m, c] = await Promise.all([
          registry.activeManifest(id),
          db.selectFrom("oidc_clients").select("secret").where("system_id", "=", id).executeTakeFirst(),
        ]);
        return m && c ? clientFor(m, c.secret) : undefined;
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
      scopes: ["openid", "email", "profile", "roles"],
      features: { devInteractions: { enabled: false }, rpInitiatedLogout: { enabled: true } },
      pkce: { required: () => false },
      ttl: {
        AccessToken: 600,
        AuthorizationCode: 60,
        IdToken: 3600,
        Interaction: 600,
        Session: 12 * 3600,
        Grant: 12 * 3600,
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
    if (!req.user) return reply.redirect(`/?next=${encodeURIComponent(req.url)}`, 303);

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
    };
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

  return { issuer, provider: current };
}
