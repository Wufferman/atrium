import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { audit } from "./audit.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { hashPassword, verifyPassword } from "./password.js";
import { HttpError, newId, now, secret, sha256 } from "./util.js";
import { newTotpSecret, otpauthUri, verifyTotp } from "./totp.js";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  csrf: string;
  mustChangePassword: boolean;
  totpEnabled: boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    user?: SessionUser;
  }
}

const SESSION_HOURS = 12;
// Verifying against this keeps unknown accounts as slow as wrong passwords.
const DUMMY_HASH = await hashPassword("atrium-dummy-password");

const credentials = z.object({
  code: z.string().trim().optional(),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(1024),
});
const setupBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(12, "The password must be at least 12 characters.").max(1024),
});

export function cookieName(config: Config) {
  return config.cookieSecure ? "__Host-atrium_session" : "atrium_session";
}

export async function userCount(db: Db) {
  const r = await db
    .selectFrom("users")
    .select((eb) => eb.fn.countAll<number>().as("n"))
    .executeTakeFirstOrThrow();
  return Number(r.n);
}

export interface AuthHooks {
  /** Ends the person's single sign-on sessions to the systems (set once the OIDC provider is built). */
  endSso: (userId: string) => Promise<void>;
}

export function registerAuth(app: FastifyInstance, db: Db, config: Config, hooks: AuthHooks) {
  const cookie = cookieName(config);
  // Per-account sign-in throttle. The per-address rate limit keys on req.ip, which behind a trusted proxy is the
  // caller's X-Forwarded-For and so can be rotated; this caps failed guesses against one account regardless of that.
  const loginFails = new Map<string, { n: number; until: number }>();
  const key = (email: string) => email.toLowerCase();
  const loginBlocked = (email: string) => {
    const e = loginFails.get(key(email));
    return !!e && e.until > Date.now() && e.n >= 10;
  };
  const recordLoginFailure = (email: string) => {
    const now = Date.now();
    const e = loginFails.get(key(email));
    if (!e || e.until < now) {
      if (loginFails.size > 10_000) for (const [k, v] of loginFails) if (v.until < now) loginFails.delete(k);
      loginFails.set(key(email), { n: 1, until: now + 900_000 });
    } else e.n++;
  };
  const clearLoginFailures = (email: string) => loginFails.delete(key(email));

  app.addHook("onRequest", async (req) => {
    const token = req.cookies[cookie];
    if (!token) return;
    const row = await db
      .selectFrom("sessions")
      .innerJoin("users", "users.id", "sessions.user_id")
      .select([
        "users.id",
        "users.email",
        "users.name",
        "users.is_admin",
        "users.disabled_at",
        "users.must_change_password",
        "users.totp_secret",
        "sessions.csrf",
        "sessions.expires_at",
      ])
      .where("sessions.id_hash", "=", sha256(token))
      .executeTakeFirst();
    if (!row || row.disabled_at || row.expires_at < now()) return;
    req.user = {
      id: row.id,
      email: row.email,
      name: row.name,
      isAdmin: row.is_admin === 1,
      csrf: row.csrf,
      mustChangePassword: row.must_change_password === 1,
      totpEnabled: !!row.totp_secret,
    };
  });

  // CSRF: every state-changing request from a browser session carries the session's token.
  app.addHook("preHandler", async (req) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" || !req.user) return;
    if (req.url.startsWith("/oidc/")) return; // the OIDC provider protects its own endpoints
    if (req.headers["x-csrf-token"] !== req.user.csrf)
      throw new HttpError(403, "Missing or wrong CSRF token. Reload the page.");
  });

  async function startSession(reply: FastifyReply, userId: string) {
    const token = secret();
    const csrf = secret(24);
    const expires = new Date(Date.now() + SESSION_HOURS * 3600_000);
    await db
      .insertInto("sessions")
      .values({
        id_hash: sha256(token),
        user_id: userId,
        csrf,
        created_at: now(),
        expires_at: expires.toISOString(),
      })
      .execute();
    await db.deleteFrom("sessions").where("expires_at", "<", now()).execute();
    reply.setCookie(cookie, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: config.cookieSecure,
      maxAge: SESSION_HOURS * 3600,
    });
  }

  app.get("/api/session", async (req) => {
    if (!req.user) return { user: null, setupRequired: (await userCount(db)) === 0 };
    const { csrf, ...user } = req.user;
    return { user, csrf, setupRequired: false };
  });

  app.post(
    "/api/setup",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const body = setupBody.parse(req.body);
      if ((await userCount(db)) > 0) throw new HttpError(409, "Atrium is already set up. Sign in instead.");
      const id = newId();
      await db
        .insertInto("users")
        .values({
          id,
          email: body.email,
          name: body.name,
          password_hash: await hashPassword(body.password),
          is_admin: 1,
          created_at: now(),
          disabled_at: null,
          totp_secret: null,
          totp_last_step: null,
          must_change_password: 0,
        })
        .execute();
      await audit(db, { actor: body.email, action: "setup.first-admin", target: id });
      await startSession(reply, id);
      return { ok: true };
    },
  );

  app.post(
    "/api/login",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const body = credentials.parse(req.body);
      if (loginBlocked(body.email))
        throw new HttpError(429, "Too many sign-in attempts for this account. Try again in 15 minutes.");
      const user = await db
        .selectFrom("users")
        .selectAll()
        .where("email", "=", body.email)
        .executeTakeFirst();
      const ok = await verifyPassword(user?.password_hash ?? DUMMY_HASH, body.password);
      if (!user || !ok || user.disabled_at || !user.password_hash) {
        await audit(db, {
          actor: body.email,
          action: "login",
          outcome: "failure",
          details: { reason: !user ? "unknown" : !ok ? "password" : "disabled" },
        });
        recordLoginFailure(body.email);
        throw new HttpError(401, "Wrong e-mail or password.");
      }
      if (user.totp_secret) {
        if (!body.code)
          return reply
            .code(401)
            .send({ error: "Enter the code from your authenticator app.", totpRequired: true });
        const step = verifyTotp(user.totp_secret, body.code, user.totp_last_step);
        if (step === null) {
          await audit(db, {
            actor: user.email,
            action: "login",
            outcome: "failure",
            details: { reason: "totp" },
          });
          recordLoginFailure(user.email);
          return reply
            .code(401)
            .send({ error: "That code is wrong or already used. Try the next one.", totpRequired: true });
        }
        await db.updateTable("users").set({ totp_last_step: step }).where("id", "=", user.id).execute();
      }
      clearLoginFailures(user.email);
      await startSession(reply, user.id);
      await audit(db, { actor: user.email, action: "login", target: user.id });
      return { ok: true };
    },
  );

  app.post("/api/logout", async (req, reply) => {
    const token = req.cookies[cookie];
    if (token) await db.deleteFrom("sessions").where("id_hash", "=", sha256(token)).execute();
    reply.clearCookie(cookie, { path: "/" });
    // Signing out of Atrium signs the person out of the systems too: end their single sign-on sessions, so the
    // next person on a shared browser cannot be let into a system as them. Their Atrium session is already gone.
    if (req.user) {
      await hooks.endSso(req.user.id);
      // The provider's own session cookies now point at nothing; clear them so the browser forgets them.
      for (const name of ["_session", "_session.legacy"]) reply.clearCookie(name, { path: "/" });
    }
    return { ok: true };
  });

  // ---- The signed-in person's own account
  const passwordBody = z.object({
    current: z.string().min(1).max(1024),
    password: z.string().min(12, "The new password must be at least 12 characters.").max(1024),
  });
  app.post("/api/account/password", { preHandler: requireSignedIn }, async (req) => {
    const body = passwordBody.parse(req.body);
    const user = await db
      .selectFrom("users")
      .selectAll()
      .where("id", "=", req.user!.id)
      .executeTakeFirstOrThrow();
    if (!user.password_hash || !(await verifyPassword(user.password_hash, body.current))) {
      throw new HttpError(400, "The current password is wrong.");
    }
    if (body.password === body.current)
      throw new HttpError(400, "Choose a password that differs from the current one.");
    await db
      .updateTable("users")
      .set({ password_hash: await hashPassword(body.password), must_change_password: 0 })
      .where("id", "=", user.id)
      .execute();
    // Other sessions of this person end; this one stays.
    const token = req.cookies[cookie]!;
    await db
      .deleteFrom("sessions")
      .where("user_id", "=", user.id)
      .where("id_hash", "!=", sha256(token))
      .execute();
    await audit(db, { actor: user.email, action: "account.password-change", target: user.id });
    return { ok: true };
  });

  app.post("/api/account/totp/start", { preHandler: requireUser }, async (req) => {
    if (req.user!.totpEnabled) throw new HttpError(409, "Two-step verification is already on.");
    const totpSecret = newTotpSecret();
    return { secret: totpSecret, uri: otpauthUri(totpSecret, req.user!.email) };
  });

  app.post("/api/account/totp/enable", { preHandler: requireUser }, async (req) => {
    const body = z
      .object({ secret: z.string().regex(/^[A-Z2-7]{32}$/), code: z.string().trim() })
      .parse(req.body);
    const step = verifyTotp(body.secret, body.code, null);
    if (step === null)
      throw new HttpError(
        400,
        "That code does not match. Check the time on your phone and try the next code.",
      );
    await db
      .updateTable("users")
      .set({ totp_secret: body.secret, totp_last_step: step })
      .where("id", "=", req.user!.id)
      .execute();
    await audit(db, { actor: req.user!.email, action: "account.totp-enable", target: req.user!.id });
    return { ok: true };
  });

  app.post("/api/account/totp/disable", { preHandler: requireUser }, async (req) => {
    const { code } = z.object({ code: z.string().trim() }).parse(req.body);
    const user = await db
      .selectFrom("users")
      .selectAll()
      .where("id", "=", req.user!.id)
      .executeTakeFirstOrThrow();
    if (!user.totp_secret) return { ok: true };
    if (verifyTotp(user.totp_secret, code, user.totp_last_step) === null)
      throw new HttpError(400, "That code is wrong.");
    await db
      .updateTable("users")
      .set({ totp_secret: null, totp_last_step: null })
      .where("id", "=", user.id)
      .execute();
    await audit(db, { actor: user.email, action: "account.totp-disable", target: user.id });
    return { ok: true };
  });

  return { startSession };
}

/** The answer when the session is missing or over: the web UI takes `signedOut` as its cue to show the sign-in page. */
export const signedOut = () => new HttpError(401, "Sign in first.", { signedOut: true });

/** Signed in, perhaps still with the one-time password an administrator gave: enough to replace that, no more. */
export async function requireSignedIn(req: FastifyRequest) {
  if (!req.user) throw signedOut();
}

export async function requireUser(req: FastifyRequest) {
  if (!req.user) throw signedOut();
  if (req.user.mustChangePassword)
    throw new HttpError(403, "Choose your own password first.", { mustChangePassword: true });
}

export async function requireAdmin(req: FastifyRequest) {
  await requireUser(req);
  if (!req.user!.isAdmin) throw new HttpError(403, "Only administrators can do this.");
}
