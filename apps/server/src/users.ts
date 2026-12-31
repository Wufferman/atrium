import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { roleIdOf, SYSTEM_ID_PATTERN, type Manifest } from "@atrium/contract";
import { audit } from "./audit.js";
import { requireAdmin, type AuthHooks } from "./auth.js";
import { hashPassword } from "./password.js";
import type { Db } from "./db.js";
import type { Registry } from "./registry/service.js";
import { HttpError, newId, now, secret } from "./util.js";

/** The roles a person has in each system: { systemId: [role, ...] }. */
export async function rolesOf(db: Db, userId: string): Promise<Record<string, string[]>> {
  const rows = await db.selectFrom("role_assignments").selectAll().where("user_id", "=", userId).execute();
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.system_id] ??= []).push(r.role);
  for (const list of Object.values(out)) list.sort();
  return out;
}

/** The roles a person has in one system, limited to roles the approved manifest still declares. */
export function effectiveRoles(manifest: Manifest, assigned: string[] | undefined): string[] {
  const declared = new Set((manifest.roles ?? []).map(roleIdOf));
  return (assigned ?? []).filter((r) => declared.has(r));
}

/** A person may use a system when it declares no roles, or when they have at least one of its roles. */
export function canUse(manifest: Manifest, assigned: string[] | undefined): boolean {
  return !manifest.roles?.length || effectiveRoles(manifest, assigned).length > 0;
}

const createBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(1).max(100),
  isAdmin: z.boolean().default(false),
});
const idParam = z.object({ id: z.string().uuid() });

export function registerUserRoutes(app: FastifyInstance, db: Db, registry: Registry, hooks: AuthHooks) {
  const actor = (req: { user?: { email: string } }) => req.user?.email ?? "anonymous";
  const oneTimePassword = () => secret(12);

  app.get("/api/admin/users", { preHandler: requireAdmin }, async () => {
    const users = await db.selectFrom("users").selectAll().orderBy("name").execute();
    const roles = await db.selectFrom("role_assignments").selectAll().execute();
    return {
      users: users.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        isAdmin: u.is_admin === 1,
        disabled: !!u.disabled_at,
        totpEnabled: !!u.totp_secret,
        mustChangePassword: u.must_change_password === 1,
        createdAt: u.created_at,
        roles: roles
          .filter((r) => r.user_id === u.id)
          .reduce<Record<string, string[]>>((acc, r) => ((acc[r.system_id] ??= []).push(r.role), acc), {}),
      })),
    };
  });

  app.post("/api/admin/users", { preHandler: requireAdmin }, async (req, reply) => {
    const body = createBody.parse(req.body);
    if (await db.selectFrom("users").select("id").where("email", "=", body.email).executeTakeFirst()) {
      throw new HttpError(409, `${body.email} already has an account.`);
    }
    const id = newId();
    const password = oneTimePassword();
    await db
      .insertInto("users")
      .values({
        id,
        email: body.email,
        name: body.name,
        password_hash: await hashPassword(password),
        is_admin: body.isAdmin ? 1 : 0,
        created_at: now(),
        disabled_at: null,
        totp_secret: null,
        totp_last_step: null,
        must_change_password: 1,
      })
      .execute();
    await audit(db, {
      actor: actor(req),
      action: "user.create",
      target: id,
      details: { email: body.email, isAdmin: body.isAdmin },
    });
    reply.code(201);
    return { id, password };
  });

  async function mustUser(id: string) {
    const u = await db.selectFrom("users").selectAll().where("id", "=", id).executeTakeFirst();
    if (!u) throw new HttpError(404, "No such user.");
    return u;
  }
  async function guardLastAdmin(id: string) {
    const admins = await db
      .selectFrom("users")
      .select("id")
      .where("is_admin", "=", 1)
      .where("disabled_at", "is", null)
      .execute();
    if (admins.length === 1 && admins[0]!.id === id)
      throw new HttpError(409, "This is the last active administrator.");
  }

  app.post("/api/admin/users/:id/disable", { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    await mustUser(id);
    await guardLastAdmin(id);
    await db.updateTable("users").set({ disabled_at: now() }).where("id", "=", id).execute();
    await db.deleteFrom("sessions").where("user_id", "=", id).execute();
    await audit(db, { actor: actor(req), action: "user.disable", target: id });
    return { ok: true };
  });

  app.post("/api/admin/users/:id/enable", { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    await mustUser(id);
    await db.updateTable("users").set({ disabled_at: null }).where("id", "=", id).execute();
    await audit(db, { actor: actor(req), action: "user.enable", target: id });
    return { ok: true };
  });

  app.post("/api/admin/users/:id/admin", { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { isAdmin } = z.object({ isAdmin: z.boolean() }).parse(req.body);
    await mustUser(id);
    if (!isAdmin) await guardLastAdmin(id);
    await db
      .updateTable("users")
      .set({ is_admin: isAdmin ? 1 : 0 })
      .where("id", "=", id)
      .execute();
    await audit(db, {
      actor: actor(req),
      action: isAdmin ? "user.make-admin" : "user.remove-admin",
      target: id,
    });
    return { ok: true };
  });

  app.post("/api/admin/users/:id/reset-password", { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    await mustUser(id);
    const password = oneTimePassword();
    await db
      .updateTable("users")
      .set({ password_hash: await hashPassword(password), must_change_password: 1 })
      .where("id", "=", id)
      .execute();
    await db.deleteFrom("sessions").where("user_id", "=", id).execute();
    await hooks.endSso(id);
    await audit(db, { actor: actor(req), action: "user.reset-password", target: id });
    return { password };
  });

  app.post("/api/admin/users/:id/reset-totp", { preHandler: requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    await mustUser(id);
    await db
      .updateTable("users")
      .set({ totp_secret: null, totp_last_step: null })
      .where("id", "=", id)
      .execute();
    await db.deleteFrom("sessions").where("user_id", "=", id).execute();
    await audit(db, { actor: actor(req), action: "user.reset-totp", target: id });
    return { ok: true };
  });

  /** Sets a person's roles in one system to exactly the given list. */
  app.put("/api/admin/users/:id/roles/:systemId", { preHandler: requireAdmin }, async (req) => {
    const { id, systemId } = z
      .object({ id: z.string().uuid(), systemId: z.string().regex(SYSTEM_ID_PATTERN) })
      .parse(req.params);
    const { roles } = z.object({ roles: z.array(z.string()).max(50) }).parse(req.body);
    await mustUser(id);
    const system = await registry.detail(systemId);
    const declared = new Set((system.approved?.roles ?? []).map(roleIdOf));
    const unknown = roles.filter((r) => !declared.has(r));
    if (unknown.length) {
      throw new HttpError(
        400,
        `"${systemId}" has no approved role ${unknown.map((r) => `"${r}"`).join(", ")}.`,
      );
    }
    await db.transaction().execute(async (tx) => {
      await tx
        .deleteFrom("role_assignments")
        .where("user_id", "=", id)
        .where("system_id", "=", systemId)
        .execute();
      if (roles.length) {
        await tx
          .insertInto("role_assignments")
          .values([...new Set(roles)].map((role) => ({ user_id: id, system_id: systemId, role })))
          .execute();
      }
    });
    await audit(db, {
      actor: actor(req),
      action: "user.set-roles",
      target: id,
      details: { system: systemId, roles },
    });
    return { roles };
  });
}
