/**
 * The event hub: systems send events to Atrium, and Atrium delivers them to the systems that subscribe.
 *
 * Events are CloudEvents 1.0 in structured JSON mode. Each delivery carries a short-lived JWT, signed with Atrium's
 * key, that names the receiver and the SHA-256 of the exact body, so receivers verify with Atrium's public keys and
 * need no shared secret. Failed deliveries are retried with back-off.
 */
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { SignJWT } from "jose";
import { z } from "zod";
import { MANIFEST_DEFAULTS, resolveUrl, VERSIONED_NAME_PATTERN, type Manifest } from "@atrium/contract";
import { audit } from "./audit.js";
import type { requireAdmin } from "./auth.js";
import type { Db } from "./db.js";
import type { Registry } from "./registry/service.js";
import { HttpError, newId, now } from "./util.js";

/** Minutes to wait after each failed attempt; after the last, the delivery fails. */
export const RETRY_MINUTES = [1, 5, 30, 120, 720];
const DELIVERY_TIMEOUT_MS = 10_000;
const MAX_DATA_BYTES = 64 * 1024;

export interface CloudEvent {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  subject?: string;
  time: string;
  datacontenttype: "application/json";
  data: unknown;
}

const emitBody = z.object({
  type: z.string().regex(VERSIONED_NAME_PATTERN, "type must look like <system>.<what>@1"),
  subject: z.string().max(500).optional(),
  data: z.unknown().optional(),
  /** Lets a system retry a send without the event being delivered twice. */
  id: z.string().min(1).max(100).optional(),
});

type SigningKey = (m: Manifest) => Promise<{ key: Parameters<SignJWT["sign"]>[0]; kid: string; alg: string }>;

export function registerEvents(
  app: FastifyInstance,
  db: Db,
  registry: Registry,
  opts: {
    issuer: string;
    publicUrl: string;
    caller: (req: FastifyRequest) => Promise<Manifest>;
    signingKey: SigningKey;
    requireAdmin: typeof requireAdmin;
    fetch?: typeof fetch;
    /** Called for every accepted event, after it is stored (automations listen here). */
    onEvent?: (e: {
      id: string;
      type: string;
      source: string;
      subject: string | null;
      time: string;
      data: unknown;
    }) => unknown;
  },
) {
  const f = opts.fetch ?? fetch;

  const envelope = (row: {
    id: string;
    source: string;
    type: string;
    subject: string | null;
    time: string;
    data: string;
  }): CloudEvent => ({
    specversion: "1.0",
    id: row.id,
    source: new URL(`/systems/${row.source}`, opts.publicUrl).href,
    type: row.type,
    ...(row.subject ? { subject: row.subject } : {}),
    time: row.time,
    datacontenttype: "application/json",
    data: JSON.parse(row.data),
  });

  /** Sends one delivery and records the outcome. */
  async function attempt(eventId: string, target: string) {
    const row = await db.selectFrom("events").selectAll().where("id", "=", eventId).executeTakeFirst();
    const d = await db
      .selectFrom("deliveries")
      .selectAll()
      .where("event_id", "=", eventId)
      .where("target", "=", target)
      .executeTakeFirst();
    if (!row || !d) return;
    const m = await registry.activeManifest(target);
    const attempts = d.attempts + 1;
    let status: number | null = null;
    let error: string | null = null;
    if (!m?.events?.subscribes?.includes(row.type)) {
      error = `${target} is no longer active or no longer subscribes to ${row.type}`;
    } else {
      const body = JSON.stringify(envelope(row));
      const { key, kid, alg } = await opts.signingKey(m);
      const token = await new SignJWT({
        event_id: row.id,
        event_type: row.type,
        body_sha256: createHash("sha256").update(body).digest("base64url"),
      })
        .setProtectedHeader({ alg, kid, typ: "atrium-event+jwt" })
        .setIssuer(opts.issuer)
        .setAudience(target)
        .setSubject(row.source)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(key);
      const endpoint = resolveUrl(m.baseUrl, m.events.endpoint ?? MANIFEST_DEFAULTS.eventsEndpoint);
      try {
        const res = await f(endpoint, {
          method: "POST",
          headers: { "content-type": "application/cloudevents+json", authorization: `Bearer ${token}` },
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
        });
        status = res.status;
        await res.body?.cancel();
        if (!res.ok) error = `${endpoint.href} answered ${res.status}`;
      } catch (err) {
        error = `${endpoint.href}: ${(err as Error).message}`;
      }
    }
    if (!error) {
      await db
        .updateTable("deliveries")
        .set({
          status: "delivered",
          attempts,
          last_status: status,
          last_error: null,
          next_attempt_at: null,
          delivered_at: now(),
        })
        .where("event_id", "=", eventId)
        .where("target", "=", target)
        .execute();
      return;
    }
    const wait = RETRY_MINUTES[attempts - 1];
    await db
      .updateTable("deliveries")
      .set({
        status: wait === undefined ? "failed" : "pending",
        attempts,
        last_status: status,
        last_error: error,
        next_attempt_at: wait === undefined ? null : new Date(Date.now() + wait * 60_000).toISOString(),
      })
      .where("event_id", "=", eventId)
      .where("target", "=", target)
      .execute();
  }

  /** Delivers everything that is due. Runs in the background and after each new event. */
  let running: Promise<void> | undefined;
  function deliverDue(): Promise<void> {
    running ??= (async () => {
      try {
        for (;;) {
          const due = await db
            .selectFrom("deliveries")
            .select(["event_id", "target"])
            .where("status", "=", "pending")
            .where("next_attempt_at", "<=", now())
            .limit(50)
            .execute();
          if (!due.length) return;
          await Promise.all(due.map((d) => attempt(d.event_id, d.target)));
        }
      } finally {
        running = undefined;
      }
    })();
    return running;
  }

  app.post("/api/events", async (req, reply) => {
    const m = await opts.caller(req);
    const body = emitBody.parse(req.body);
    if (!m.events?.emits?.includes(body.type)) {
      throw new HttpError(
        403,
        `"${m.id}" does not list ${body.type} under events.emits in its approved manifest. Add it, and have an administrator approve the change.`,
      );
    }
    const data = JSON.stringify(body.data ?? null);
    if (Buffer.byteLength(data) > MAX_DATA_BYTES)
      throw new HttpError(413, `Event data is limited to ${MAX_DATA_BYTES / 1024} KiB.`);
    const id = body.id ? `${m.id}:${body.id}` : newId();
    const existing = await db.selectFrom("events").select("id").where("id", "=", id).executeTakeFirst();
    if (existing) return reply.code(200).send({ id, duplicate: true });

    const subscribers = (await registry.activeManifests())
      .filter((s) => s.id !== m.id && s.events?.subscribes?.includes(body.type))
      .map((s) => s.id);
    const time = now();
    await db.transaction().execute(async (tx) => {
      await tx
        .insertInto("events")
        .values({ id, source: m.id, type: body.type, subject: body.subject ?? null, time, data })
        .execute();
      for (const target of subscribers) {
        await tx
          .insertInto("deliveries")
          .values({
            event_id: id,
            target,
            status: "pending",
            attempts: 0,
            next_attempt_at: time,
            last_status: null,
            last_error: null,
            delivered_at: null,
          })
          .execute();
      }
    });
    void deliverDue();
    if (opts.onEvent) {
      void Promise.resolve(
        opts.onEvent({
          id,
          type: body.type,
          source: m.id,
          subject: body.subject ?? null,
          time,
          data: body.data ?? null,
        }),
      ).catch(() => undefined);
    }
    return reply.code(202).send({ id, deliveries: subscribers });
  });

  // ---- Administrators
  app.get("/api/admin/events", { preHandler: opts.requireAdmin }, async (req) => {
    const q = z
      .object({
        type: z.string().optional(),
        source: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      })
      .parse(req.query);
    let query = db.selectFrom("events").selectAll().orderBy("time", "desc").limit(q.limit);
    if (q.type) query = query.where("type", "=", q.type);
    if (q.source) query = query.where("source", "=", q.source);
    const events = await query.execute();
    const deliveries = events.length
      ? await db
          .selectFrom("deliveries")
          .selectAll()
          .where(
            "event_id",
            "in",
            events.map((e) => e.id),
          )
          .execute()
      : [];
    return {
      events: events.map((e) => ({
        ...envelope(e),
        system: e.source,
        deliveries: deliveries
          .filter((d) => d.event_id === e.id)
          .map((d) => ({
            target: d.target,
            status: d.status,
            attempts: d.attempts,
            nextAttemptAt: d.next_attempt_at,
            lastStatus: d.last_status,
            lastError: d.last_error,
            deliveredAt: d.delivered_at,
          })),
      })),
    };
  });

  app.post(
    "/api/admin/events/:id/deliveries/:target/retry",
    { preHandler: opts.requireAdmin },
    async (req) => {
      const { id, target } = req.params as { id: string; target: string };
      const res = await db
        .updateTable("deliveries")
        .set({ status: "pending", next_attempt_at: now() })
        .where("event_id", "=", id)
        .where("target", "=", target)
        .where("status", "!=", "delivered")
        .executeTakeFirst();
      if (!res.numUpdatedRows)
        throw new HttpError(404, "No undelivered delivery of that event to that system.");
      await audit(db, { actor: req.user!.email, action: "event.retry", target, details: { event: id } });
      await deliverDue();
      return { ok: true };
    },
  );

  return { deliverDue };
}
