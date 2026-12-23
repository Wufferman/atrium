import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SYSTEM_ID_PATTERN } from "@atrium/contract";
import { audit } from "../audit.js";
import { requireAdmin } from "../auth.js";
import type { Db } from "../db.js";
import { HttpError, newId, now, secret, sha256 } from "../util.js";
import type { Registry } from "./service.js";

const urlBody = z.object({ url: z.string().trim().min(1).max(2048) });
const idParam = z.object({ id: z.string().regex(SYSTEM_ID_PATTERN) });
const tokenBody = z.object({
  label: z.string().trim().min(1).max(100),
  expiresInDays: z.number().int().min(1).max(3650).optional(),
});

export function registerRegistryRoutes(app: FastifyInstance, db: Db, registry: Registry) {
  const actor = (req: { user?: { email: string } }) => req.user?.email ?? "anonymous";

  // ---- Admin: systems
  app.get("/api/admin/systems", { preHandler: requireAdmin }, async () => ({
    systems: await registry.list(),
  }));

  app.post("/api/admin/systems", { preHandler: requireAdmin }, async (req, reply) => {
    const { url } = urlBody.parse(req.body);
    const r = await registry.register(url, "admin", actor(req));
    reply.code(r.created ? 201 : 200);
    return r;
  });

  app.get("/api/admin/systems/:id", { preHandler: requireAdmin }, async (req) => ({
    system: await registry.detail(idParam.parse(req.params).id),
  }));

  app.post("/api/admin/systems/:id/refresh", { preHandler: requireAdmin }, async (req) => ({
    system: await registry.refresh(idParam.parse(req.params).id, actor(req)),
  }));

  app.post("/api/admin/systems/:id/approve", { preHandler: requireAdmin }, async (req) => {
    const { hash } = z.object({ hash: z.string().min(1) }).parse(req.body);
    return { system: await registry.approve(idParam.parse(req.params).id, hash, actor(req)) };
  });

  app.post("/api/admin/systems/:id/disable", { preHandler: requireAdmin }, async (req) => ({
    system: await registry.setStatus(idParam.parse(req.params).id, "disabled", actor(req)),
  }));

  app.post("/api/admin/systems/:id/enable", { preHandler: requireAdmin }, async (req) => ({
    system: await registry.setStatus(idParam.parse(req.params).id, "active", actor(req)),
  }));

  app.delete("/api/admin/systems/:id", { preHandler: requireAdmin }, async (req) => {
    await registry.remove(idParam.parse(req.params).id, actor(req));
    return { ok: true };
  });

  // ---- Admin: registration tokens
  app.get("/api/admin/registration-tokens", { preHandler: requireAdmin }, async () => ({
    tokens: await db
      .selectFrom("registration_tokens")
      .select([
        "id",
        "label",
        "created_by",
        "created_at",
        "expires_at",
        "revoked_at",
        "system_id",
        "last_used_at",
      ])
      .orderBy("created_at", "desc")
      .execute(),
  }));

  app.post("/api/admin/registration-tokens", { preHandler: requireAdmin }, async (req, reply) => {
    const body = tokenBody.parse(req.body);
    const token = `atr_reg_${secret()}`;
    const id = newId();
    const expires = body.expiresInDays
      ? new Date(Date.now() + body.expiresInDays * 86400_000).toISOString()
      : null;
    await db
      .insertInto("registration_tokens")
      .values({
        id,
        label: body.label,
        token_hash: sha256(token),
        created_by: actor(req),
        created_at: now(),
        expires_at: expires,
        revoked_at: null,
        system_id: null,
        last_used_at: null,
      })
      .execute();
    await audit(db, {
      actor: actor(req),
      action: "registration-token.create",
      target: id,
      details: { label: body.label },
    });
    reply.code(201);
    return { id, token, expiresAt: expires };
  });

  app.post("/api/admin/registration-tokens/:id/revoke", { preHandler: requireAdmin }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const r = await db
      .updateTable("registration_tokens")
      .set({ revoked_at: now() })
      .where("id", "=", id)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    if (!r.numUpdatedRows) throw new HttpError(404, "No active token with that id.");
    await audit(db, { actor: actor(req), action: "registration-token.revoke", target: id });
    return { ok: true };
  });

  // ---- Systems registering themselves
  app.post(
    "/api/register",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const header = req.headers.authorization ?? "";
      const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
      const row = token
        ? await db
            .selectFrom("registration_tokens")
            .selectAll()
            .where("token_hash", "=", sha256(token))
            .executeTakeFirst()
        : undefined;
      if (!row || row.revoked_at || (row.expires_at && row.expires_at < now())) {
        await audit(db, {
          actor: "registration-token",
          action: "system.register",
          outcome: "failure",
          details: { reason: "token" },
        });
        reply.header("www-authenticate", 'Bearer realm="atrium-registration"');
        throw new HttpError(401, "A valid registration token is required (ATRIUM_REGISTRATION_TOKEN).");
      }
      const { url } = urlBody.parse(req.body);
      const r = await registry.register(
        url,
        "token",
        `registration-token:${row.label}`,
        row.system_id ?? undefined,
      );
      await db
        .updateTable("registration_tokens")
        .set({ system_id: r.system.id, last_used_at: now() })
        .where("id", "=", row.id)
        .execute();
      reply.code(r.created ? 201 : 200);
      return {
        id: r.system.id,
        status: r.system.status,
        needsApproval: r.system.needsApproval,
        warnings: r.warnings,
      };
    },
  );
}
