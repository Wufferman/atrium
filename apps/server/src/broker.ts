/**
 * The capability broker: systems find providers of a capability and get short-lived tokens to call them.
 * A system never needs another system's URL or credentials, only its own Atrium client secret.
 */
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { SignJWT } from "jose";
import type Provider from "oidc-provider";
import { z } from "zod";
import { registry as capabilityRegistry, VERSIONED_NAME_PATTERN, type Manifest } from "@atrium/contract";
import { audit } from "./audit.js";
import type { Db } from "./db.js";
import { JWKS_PATH, signers } from "./signing.js";
import type { Registry } from "./registry/service.js";
import { canUse, effectiveRoles, rolesOf } from "./users.js";
import { HttpError, secret } from "./util.js";

export const TOKEN_SECONDS = 300;
const TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";
const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

export interface ProviderInfo {
  id: string;
  name: string;
  baseUrl: string;
  href: string;
  scope: string;
}

function providerInfo(m: Manifest, capability: string): ProviderInfo | undefined {
  const p = m.provides?.find((x) => x.capability === capability);
  if (!p) return undefined;
  return {
    id: m.id,
    name: m.name,
    baseUrl: m.baseUrl,
    href: p.href,
    scope: p.scope ?? capabilityRegistry.get(capability)?.scope ?? capability,
  };
}

const tokenBody = z.object({
  grant_type: z.enum(["client_credentials", TOKEN_EXCHANGE]).default("client_credentials"),
  capability: z.string().regex(VERSIONED_NAME_PATTERN, "capability must look like name@1"),
  provider: z.string().optional(),
  subject_token: z.string().optional(),
  subject_token_type: z.string().optional(),
});

export function registerBroker(
  app: FastifyInstance,
  db: Db,
  registry: Registry,
  issuer: string,
  oidcProvider: () => Promise<Provider>,
) {
  // Each system's tokens are signed as its manifest asks: ML-DSA-65 (quantum safe) or RS256 (signing.ts).
  const keys = signers(db);
  const signingKey = (m: Pick<Manifest, "id" | "tokenSigning"> | null | undefined) => keys.for(m);
  app.get(JWKS_PATH, async (_req, reply) => {
    reply.header("cache-control", "public, max-age=300");
    return keys.jwks();
  });

  /**
   * A capability token: for one caller (a system, or "atrium" itself), one provider and the capability's scope,
   * optionally on behalf of a person. What `verifyAtriumToken` in the SDK checks.
   */
  async function sign(t: {
    caller: string;
    provider: { id: string; scope: string };
    capability: string;
    person?: { id: string; roles: string[]; email: string };
  }): Promise<string> {
    const { key, kid, alg } = await signingKey(await registry.activeManifest(t.provider.id));
    return new SignJWT({
      scope: t.provider.scope,
      cap: t.capability,
      client_id: t.caller,
      ...(t.person ? { act: { sub: t.caller }, roles: t.person.roles, email: t.person.email } : {}),
    })
      .setProtectedHeader({ alg, kid, typ: "at+jwt" })
      .setIssuer(issuer)
      .setAudience(t.provider.id)
      .setSubject(t.person?.id ?? t.caller)
      .setJti(secret(16))
      .setIssuedAt()
      .setExpirationTime(`${TOKEN_SECONDS}s`)
      .sign(key);
  }

  /** The calling system, from HTTP Basic auth with its Atrium client secret. */
  async function caller(req: FastifyRequest): Promise<Manifest> {
    const header = req.headers.authorization ?? "";
    const fail = () => {
      throw new HttpError(401, "Authenticate with the system id and its Atrium client secret (HTTP Basic).");
    };
    if (!header.startsWith("Basic ")) fail();
    const decoded = Buffer.from(header.slice(6), "base64").toString();
    const i = decoded.indexOf(":");
    const [id, given] = [decodeURIComponent(decoded.slice(0, i)), decodeURIComponent(decoded.slice(i + 1))];
    const secrets = i > 0 ? await registry.clientSecrets(id) : [];
    const ok = secrets.some(
      (secret) => secret.length === given.length && timingSafeEqual(Buffer.from(secret), Buffer.from(given)),
    );
    if (!ok) fail();
    const m = await registry.activeManifest(id);
    if (!m) throw new HttpError(403, `"${id}" is not an active system in Atrium.`);
    return m;
  }

  function requireDeclared(m: Manifest, capability: string) {
    if (!m.requires?.some((r) => r.capability === capability)) {
      throw new HttpError(
        403,
        `"${m.id}" does not list ${capability} under "requires" in its approved manifest. Add it, and have an administrator approve the change.`,
      );
    }
  }

  async function providersOf(capability: string, except: string): Promise<ProviderInfo[]> {
    return (await registry.activeManifests())
      .filter((m) => m.id !== except)
      .map((m) => providerInfo(m, capability))
      .filter((p): p is ProviderInfo => !!p);
  }

  app.get("/api/broker/providers", async (req) => {
    const m = await caller(req);
    const { capability } = z
      .object({ capability: z.string().regex(VERSIONED_NAME_PATTERN) })
      .parse(req.query);
    requireDeclared(m, capability);
    return { capability, providers: await providersOf(capability, m.id) };
  });

  app.post("/api/broker/token", async (req, reply) => {
    const m = await caller(req);
    const body = tokenBody.parse(req.body);
    requireDeclared(m, body.capability);
    const all = await providersOf(body.capability, m.id);
    const chosen = body.provider
      ? all.find((p) => p.id === body.provider)
      : all.length === 1
        ? all[0]
        : undefined;
    if (!chosen) {
      throw new HttpError(
        all.length ? 409 : 404,
        all.length
          ? body.provider
            ? `"${body.provider}" does not provide ${body.capability}. Providers: ${all.map((p) => p.id).join(", ")}.`
            : `Several systems provide ${body.capability} (${all.map((p) => p.id).join(", ")}). Name one in "provider".`
          : `No active system provides ${body.capability}.`,
        { providers: all.map((p) => p.id) },
      );
    }

    // On behalf of a person: their Atrium access token, issued to this same system when they signed in to it.
    let subject: { sub: string; roles: string[]; email: string } | undefined;
    if (body.grant_type === TOKEN_EXCHANGE) {
      if (!body.subject_token || (body.subject_token_type && body.subject_token_type !== ACCESS_TOKEN_TYPE)) {
        throw new HttpError(
          400,
          `Token exchange needs subject_token, an Atrium access token (${ACCESS_TOKEN_TYPE}).`,
        );
      }
      const p = await oidcProvider();
      const at = await p.AccessToken.find(body.subject_token);
      if (!at || at.clientId !== m.id || at.isExpired) {
        throw new HttpError(
          401,
          "The subject token is not a valid Atrium access token issued to this system.",
        );
      }
      const user = await db
        .selectFrom("users")
        .select(["id", "email", "disabled_at"])
        .where("id", "=", at.accountId)
        .executeTakeFirst();
      if (!user || user.disabled_at)
        throw new HttpError(401, "The person behind the subject token no longer has access.");
      const target = (await registry.activeManifest(chosen.id))!;
      const assigned = (await rolesOf(db, user.id))[target.id];
      if (!canUse(target, assigned)) {
        await audit(db, {
          actor: user.email,
          action: "broker.token",
          target: chosen.id,
          outcome: "failure",
          details: { via: m.id, capability: body.capability, reason: "no access" },
        });
        throw new HttpError(403, `${user.email} has no access to ${target.name}.`);
      }
      subject = { sub: user.id, roles: effectiveRoles(target, assigned), email: user.email };
    }

    const accessToken = await sign({
      caller: m.id,
      provider: chosen,
      capability: body.capability,
      person: subject ? { id: subject.sub, roles: subject.roles, email: subject.email } : undefined,
    });
    await audit(db, {
      actor: subject ? subject.email : `system:${m.id}`,
      action: "broker.token",
      target: chosen.id,
      details: { capability: body.capability, via: m.id },
    });
    reply.header("cache-control", "no-store");
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: TOKEN_SECONDS,
      scope: chosen.scope,
      ...(subject ? { issued_token_type: ACCESS_TOKEN_TYPE } : {}),
      provider: chosen,
    };
  });

  /** For administrators: who provides what each system uses. */
  return {
    caller,
    signingKey,
    /** The algorithms this Atrium can sign with (ML-DSA-65 needs Node 24.7+). */
    signingAlgorithms: () => keys.algorithms(),
    sign,
    /** Active providers of a capability, as the broker sees them. */
    providersOf: (capability: string) => providersOf(capability, ""),
    async resolution(m: Manifest) {
      return Promise.all(
        (m.requires ?? []).map(async (r) => ({
          capability: r.capability,
          providers: (await providersOf(r.capability, m.id)).map((p) => p.id),
        })),
      );
    },
  };
}
