import { hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { audit } from "./audit.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { HttpError, newId, now, secret, sha256 } from "./util.js";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  csrf: string;
}

declare module "fastify" {
  interface FastifyRequest {
    user?: SessionUser;
  }
}

const SESSION_HOURS = 12;
const ARGON2 = { memoryCost: 19456, timeCost: 2, parallelism: 1 };
// Verifying against this keeps unknown accounts as slow as wrong passwords.
const DUMMY_HASH = await argon2Hash("atrium-dummy-password", ARGON2);

export const hashPassword = (password: string) => argon2Hash(password, ARGON2);

const credentials = z.object({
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

export function registerAuth(app: FastifyInstance, db: Db, config: Config) {
  const cookie = cookieName(config);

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
        "sessions.csrf",
        "sessions.expires_at",
      ])
      .where("sessions.id_hash", "=", sha256(token))
      .executeTakeFirst();
    if (!row || row.disabled_at || row.expires_at < now()) return;
    req.user = { id: row.id, email: row.email, name: row.name, isAdmin: row.is_admin === 1, csrf: row.csrf };
  });

  // CSRF: every state-changing request from a browser session carries the session's token.
  app.addHook("preHandler", async (req) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" || !req.user) return;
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
      expires,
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
      const user = await db
        .selectFrom("users")
        .selectAll()
        .where("email", "=", body.email)
        .executeTakeFirst();
      const ok = await argon2Verify(user?.password_hash ?? DUMMY_HASH, body.password);
      if (!user || !ok || user.disabled_at || !user.password_hash) {
        await audit(db, {
          actor: body.email,
          action: "login",
          outcome: "failure",
          details: { reason: !user ? "unknown" : !ok ? "password" : "disabled" },
        });
        throw new HttpError(401, "Wrong e-mail or password.");
      }
      await startSession(reply, user.id);
      await audit(db, { actor: user.email, action: "login", target: user.id });
      return { ok: true };
    },
  );

  app.post("/api/logout", async (req, reply) => {
    const token = req.cookies[cookie];
    if (token) await db.deleteFrom("sessions").where("id_hash", "=", sha256(token)).execute();
    reply.clearCookie(cookie, { path: "/" });
    return { ok: true };
  });
}

export async function requireUser(req: FastifyRequest) {
  if (!req.user) throw new HttpError(401, "Sign in first.");
}

export async function requireAdmin(req: FastifyRequest) {
  if (!req.user) throw new HttpError(401, "Sign in first.");
  if (!req.user.isAdmin) throw new HttpError(403, "Only administrators can do this.");
}
