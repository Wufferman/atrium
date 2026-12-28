/**
 * Sign-in through an upstream OpenID Connect provider (Entra ID, Google, Keycloak, …): Atrium is its client.
 *
 * Authorization code flow with PKCE, state and nonce. The ID token is verified against the provider's keys. A person is
 * found by the provider's subject, else linked once by verified e-mail address to an existing account, else created
 * when ATRIUM_SSO_CREATE_USERS is on. Roles and admin status stay in Atrium.
 */
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload } from "jose";
import { audit } from "./audit.js";
import type { Config, SsoConfig } from "./config.js";
import type { Db } from "./db.js";
import { newId, now } from "./util.js";

const FLOW_MINUTES = 10;
const CACHE_MS = 10 * 60_000;

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
}

/**
 * The person's name from the identity provider's claims: `name`, else given and family name, else a user name
 * (`preferred_username`, `nickname`). Null when it sends none, or only the e-mail address.
 */
export function nameFromClaims(claims: Record<string, unknown>, email: string): string | null {
  const str = (k: string) => (typeof claims[k] === "string" ? (claims[k] as string).trim() : "");
  const full = [str("given_name"), str("family_name")].filter(Boolean).join(" ");
  for (const n of [str("name"), full, str("preferred_username"), str("nickname")])
    if (n && n.toLowerCase() !== email) return n.slice(0, 100);
  return null;
}

const b64 = (b: Buffer) => b.toString("base64url");

/** Where to go after signing in: Atrium's own pages or a sign-in interaction, nothing else. */
export function safeNext(next: unknown): string {
  return typeof next === "string" && /^\/(oidc-interaction\/[\w-]+)?$/.test(next) ? next : "/";
}

export function registerSso(
  app: FastifyInstance,
  db: Db,
  config: Config,
  opts: { startSession: (reply: FastifyReply, userId: string) => Promise<void>; fetch?: typeof fetch },
) {
  const sso = config.sso;
  app.get("/api/sso", async () => (sso ? { name: sso.name, start: "/api/sso/start" } : { name: null }));
  if (!sso) return;

  const f = opts.fetch ?? fetch;
  const redirectUri = new URL("/api/sso/callback", config.publicUrl).href;
  const cookie = config.cookieSecure ? "__Host-atrium_sso" : "atrium_sso";
  let discovery: { doc: Discovery; until: number } | undefined;
  let keys: { set: ReturnType<typeof createLocalJWKSet>; until: number } | undefined;

  async function getJson<T>(url: string, what: string): Promise<T> {
    const res = await f(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${what} (${url}) answered ${res.status}`);
    return (await res.json()) as T;
  }

  async function provider(): Promise<Discovery> {
    if (discovery && discovery.until > Date.now()) return discovery.doc;
    const doc = await getJson<Discovery>(
      `${sso!.issuer}/.well-known/openid-configuration`,
      "The identity provider's discovery document",
    );
    for (const k of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const)
      if (typeof doc[k] !== "string")
        throw new Error(`The identity provider's discovery document has no ${k}`);
    discovery = { doc, until: Date.now() + CACHE_MS };
    return doc;
  }

  async function verify(idToken: string, nonce: string): Promise<JWTPayload> {
    const doc = await provider();
    const options = { issuer: doc.issuer ?? sso!.issuer, audience: sso!.clientId, clockTolerance: 60 };
    for (const fresh of [false, true]) {
      if (fresh || !keys || keys.until < Date.now())
        keys = {
          set: createLocalJWKSet(await getJson<JSONWebKeySet>(doc.jwks_uri, "The identity provider's keys")),
          until: Date.now() + CACHE_MS,
        };
      try {
        const { payload } = await jwtVerify(idToken, keys.set, options);
        if (payload.nonce !== nonce) throw new Error("The ID token's nonce does not match this sign-in.");
        return payload;
      } catch (e) {
        // A key the provider rotated in since we read its keys: read them once more.
        if (!fresh && (e as { code?: string }).code === "ERR_JWKS_NO_MATCHING_KEY") continue;
        throw e;
      }
    }
    throw new Error("unreachable");
  }

  const fail = async (
    reply: FastifyReply,
    message: string,
    details?: Record<string, unknown>,
    actor = "unknown",
  ) => {
    await audit(db, {
      actor,
      action: "login.sso",
      outcome: "failure",
      details: { reason: message, ...details },
    });
    reply.clearCookie(cookie, { path: "/" });
    return reply.redirect(`/?sso_error=${encodeURIComponent(message)}`, 303);
  };

  app.get(
    "/api/sso/start",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const doc = await provider();
      const flow = {
        state: b64(randomBytes(24)),
        nonce: b64(randomBytes(24)),
        verifier: b64(randomBytes(32)),
      };
      const next = safeNext((req.query as { next?: unknown }).next);
      reply.setCookie(cookie, b64(Buffer.from(JSON.stringify({ ...flow, next }))), {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: config.cookieSecure,
        maxAge: FLOW_MINUTES * 60,
      });
      const to = new URL(doc.authorization_endpoint);
      to.searchParams.set("response_type", "code");
      to.searchParams.set("client_id", sso.clientId);
      to.searchParams.set("redirect_uri", redirectUri);
      to.searchParams.set("scope", "openid email profile");
      to.searchParams.set("state", flow.state);
      to.searchParams.set("nonce", flow.nonce);
      to.searchParams.set("code_challenge", b64(createHash("sha256").update(flow.verifier).digest()));
      to.searchParams.set("code_challenge_method", "S256");
      return reply.redirect(to.href, 303);
    },
  );

  app.get(
    "/api/sso/callback",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      let flow: { state: string; nonce: string; verifier: string; next: string };
      try {
        flow = JSON.parse(Buffer.from(req.cookies[cookie] ?? "", "base64url").toString("utf8"));
      } catch {
        return fail(reply, "This sign-in expired or was started in another browser. Try again.");
      }
      if (!flow?.state || q.state !== flow.state)
        return fail(reply, "This sign-in expired or was started in another browser. Try again.");
      if (q.error)
        return fail(reply, `${sso.name} refused the sign-in: ${q.error_description ?? q.error}`, {
          error: q.error,
        });
      if (!q.code) return fail(reply, `${sso.name} sent no authorization code.`);

      let claims: JWTPayload;
      try {
        const doc = await provider();
        const form = new URLSearchParams({
          grant_type: "authorization_code",
          code: q.code,
          redirect_uri: redirectUri,
          code_verifier: flow.verifier,
          client_id: sso.clientId,
        });
        const headers: Record<string, string> = {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        };
        if (sso.tokenAuth === "basic")
          headers.authorization = `Basic ${Buffer.from(
            `${encodeURIComponent(sso.clientId)}:${encodeURIComponent(sso.clientSecret)}`,
          ).toString("base64")}`;
        else form.set("client_secret", sso.clientSecret);
        const res = await f(doc.token_endpoint, {
          method: "POST",
          headers,
          body: form,
          signal: AbortSignal.timeout(10_000),
        });
        const body = (await res.json().catch(() => ({}))) as {
          id_token?: string;
          access_token?: string;
          error?: string;
          error_description?: string;
        };
        if (!res.ok || !body.id_token)
          throw new Error(
            `the token endpoint answered ${res.status}${body.error ? ` (${body.error_description ?? body.error})` : ""}`,
          );
        claims = await verify(body.id_token, flow.nonce);
        // Some providers (Synology among them) put the name only in userinfo: ask there when the token has none.
        if (!nameFromClaims(claims, "") && doc.userinfo_endpoint && body.access_token) {
          try {
            const info = await f(doc.userinfo_endpoint, {
              headers: { authorization: `Bearer ${body.access_token}`, accept: "application/json" },
              signal: AbortSignal.timeout(10_000),
            });
            const extra = info.ok ? ((await info.json()) as Record<string, unknown>) : null;
            // Only for the same person (OpenID Connect Core 5.3.2); the ID token's own claims win.
            if (extra && extra.sub === claims.sub)
              for (const k of ["name", "given_name", "family_name", "preferred_username", "nickname"])
                if (claims[k] === undefined && typeof extra[k] === "string") claims[k] = extra[k];
          } catch (e) {
            req.log.warn({ err: e }, "userinfo for the name failed; signing in without it");
          }
        }
      } catch (e) {
        req.log.warn({ err: e }, "upstream sign-in failed");
        return fail(reply, `Signing in with ${sso.name} failed: ${(e as Error).message}`);
      }
      return signIn(reply, claims, flow.next);
    },
  );

  async function signIn(reply: FastifyReply, claims: JWTPayload, next: string) {
    const s: SsoConfig = sso!;
    const subject = String(claims.sub ?? "");
    const rawEmail = claims[s.emailClaim];
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
    if (!subject || !/^[^@\s]+@[^@\s]+$/.test(email))
      return fail(
        reply,
        `${s.name} sent no e-mail address (claim "${s.emailClaim}"). Set ATRIUM_SSO_EMAIL_CLAIM.`,
      );
    const domain = email.split("@")[1]!;
    if (s.allowedDomains.length && !s.allowedDomains.includes(domain))
      return fail(reply, `Accounts of ${domain} cannot sign in to Atrium.`, { email }, email);

    const linked = await db
      .selectFrom("user_identities")
      .select("user_id")
      .where("issuer", "=", s.issuer)
      .where("subject", "=", subject)
      .executeTakeFirst();
    let userId = linked?.user_id;
    if (!userId) {
      // Link by e-mail address only when the provider vouches for it.
      if (claims.email_verified !== true && !s.trustEmail)
        return fail(
          reply,
          `${s.name} did not confirm this e-mail address is verified. An administrator can set ATRIUM_SSO_TRUST_EMAIL=true if it always is.`,
          { email },
          email,
        );
      const existing = await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", email)
        .executeTakeFirst();
      userId = existing?.id;
      if (!userId) {
        if (!s.createUsers)
          return fail(
            reply,
            `There is no Atrium account for ${email}. Ask an administrator to add you.`,
            { email },
            email,
          );
        userId = newId();
        const name = nameFromClaims(claims, email) ?? email;
        await db
          .insertInto("users")
          .values({
            id: userId,
            email,
            name,
            password_hash: null,
            is_admin: 0,
            created_at: now(),
            disabled_at: null,
            totp_secret: null,
            totp_last_step: null,
            must_change_password: 0,
          })
          .execute();
        await audit(db, { actor: email, action: "user.create.sso", target: userId });
      }
      await db
        .insertInto("user_identities")
        .values({ issuer: s.issuer, subject, user_id: userId, email, created_at: now(), last_used_at: null })
        .execute();
      await audit(db, {
        actor: email,
        action: "user.link-identity",
        target: userId,
        details: { issuer: s.issuer },
      });
    }
    const user = await db
      .selectFrom("users")
      .select(["email", "name", "disabled_at"])
      .where("id", "=", userId)
      .executeTakeFirstOrThrow();
    if (user.disabled_at)
      return fail(reply, "This Atrium account is disabled.", { email: user.email }, user.email);
    // An account still named by its e-mail address (made before the provider sent a name, or by an administrator
    // who typed only the address) takes the provider's name; a name someone chose is kept.
    const named = nameFromClaims(claims, email);
    if (named && (!user.name.trim() || user.name.trim().toLowerCase() === user.email.toLowerCase()))
      await db.updateTable("users").set({ name: named }).where("id", "=", userId).execute();
    await db
      .updateTable("user_identities")
      .set({ last_used_at: now(), email })
      .where("issuer", "=", s.issuer)
      .where("subject", "=", subject)
      .execute();
    await opts.startSession(reply, userId);
    reply.clearCookie(cookie, { path: "/" });
    await audit(db, { actor: user.email, action: "login.sso", target: userId });
    return reply.redirect(next, 303);
  }
}
