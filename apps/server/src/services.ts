/**
 * Atrium's shared services, built on the contract's capabilities:
 *   - notify@1, which Atrium provides: systems ask for people to be notified; people read them in Atrium.
 *   - search@1: one search box over every system a person may use, asked on that person's behalf.
 *   - attention@1: what a person should look at now, from every system they may use and from Atrium itself.
 *   - audit@1: each system's audit events, pulled into one timeline next to Atrium's own.
 *   - health: every system's health endpoint, polled for the status page.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { expandHref, resolveUrl, type Manifest } from "@atrium/contract";
import { audit } from "./audit.js";
import { requireAdmin, requireUser } from "./auth.js";
import type { Db } from "./db.js";
import type { Registry } from "./registry/service.js";
import { canUse, effectiveRoles, rolesOf } from "./users.js";
import { HttpError, newId, now } from "./util.js";

type Sign = (t: {
  caller: string;
  provider: { id: string; scope: string };
  capability: string;
  person?: { id: string; roles: string[]; email: string };
}) => Promise<string>;

type Provider = { id: string; name: string; baseUrl: string; href: string; scope: string };

/** The most serious first. */
const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
type Severity = (typeof SEVERITIES)[number];
interface AttentionItem {
  system: string;
  name: string;
  title: string;
  detail?: string;
  since?: string;
  severity: Severity;
  url: string | null;
  /** Where it opens inside Atrium; null: only `url`, or nowhere. */
  appPath: string | null;
}

const SEARCH_TIMEOUT_MS = 4000;
const HEALTH_TIMEOUT_MS = 5000;
const HEALTH_KEEP_DAYS = 7;
const AUDIT_PAGE = 500;
const AUDIT_MAX_PAGES = 10;

const notifyBody = z.strictObject({
  title: z.string().min(1).max(200),
  body: z.string().max(4000).optional(),
  severity: z.enum(["info", "low", "medium", "high", "critical"]),
  link: z.string().max(2000).optional(),
  audience: z
    .strictObject({
      roles: z.array(z.string()).max(32).optional(),
      users: z.array(z.string()).max(200).optional(),
    })
    .optional(),
  dedupeKey: z.string().max(200).optional(),
});

/** Where a link into a system opens: inside Atrium when the system's pages are framed, otherwise as is. */
export function shellLink(m: Manifest, url: string): { url: string; appPath: string | null } {
  const abs = /^[a-z][a-z0-9+.-]*:/i.test(url) ? new URL(url) : resolveUrl(m.baseUrl, url);
  // Only web links: a system must not be able to put javascript: or data: links in front of people.
  if (abs.protocol !== "https:" && abs.protocol !== "http:")
    throw new HttpError(400, `${url} is not an http(s) link.`);
  const base = new URL(m.baseUrl);
  const basePath = base.pathname.replace(/\/$/, "");
  const inside =
    abs.origin === base.origin && (abs.pathname === basePath || abs.pathname.startsWith(`${basePath}/`));
  const framed = m.ui?.embed !== "link";
  return {
    url: abs.href,
    appPath:
      inside && framed ? `/apps/${m.id}${abs.pathname.slice(basePath.length) || "/"}${abs.search}` : null,
  };
}

/**
 * Stores a notification from `from` (a system id, or "atrium") for its audience: people with one of `roles` in
 * `roleSystem` (default: the sender), named people (id or e-mail), or else the administrators.
 */
export async function sendNotification(
  db: Db,
  from: string,
  n: {
    title: string;
    body?: string;
    severity: "info" | "low" | "medium" | "high" | "critical";
    link?: string | null;
    audience?: { roles?: string[]; users?: string[]; roleSystem?: string };
    dedupeKey?: string;
  },
): Promise<{ id: string; recipients: number; duplicate?: boolean }> {
  if (n.dedupeKey) {
    const since = new Date(Date.now() - 86400_000).toISOString();
    const dup = await db
      .selectFrom("notifications")
      .select("id")
      .where("system_id", "=", from)
      .where("dedupe_key", "=", n.dedupeKey)
      .where("created_at", ">", since)
      .executeTakeFirst();
    if (dup) return { id: dup.id, recipients: 0, duplicate: true };
  }
  const people = await db
    .selectFrom("users")
    .select(["id", "email", "is_admin"])
    .where("disabled_at", "is", null)
    .execute();
  const recipients = new Set<string>();
  if (n.audience?.roles?.length) {
    const rows = await db
      .selectFrom("role_assignments")
      .select("user_id")
      .where("system_id", "=", n.audience.roleSystem ?? from)
      .where("role", "in", n.audience.roles)
      .execute();
    const active = new Set(people.map((p) => p.id));
    rows.filter((r) => active.has(r.user_id)).forEach((r) => recipients.add(r.user_id));
  }
  for (const who of n.audience?.users ?? []) {
    const p = people.find((x) => x.id === who || x.email.toLowerCase() === who.toLowerCase());
    if (p) recipients.add(p.id);
  }
  if (!n.audience || (!n.audience.roles?.length && !n.audience.users?.length)) {
    people.filter((p) => p.is_admin === 1).forEach((p) => recipients.add(p.id));
  }
  const id = newId();
  await db.transaction().execute(async (tx) => {
    await tx
      .insertInto("notifications")
      .values({
        id,
        system_id: from,
        title: n.title,
        body: n.body ?? null,
        severity: n.severity,
        link: n.link ?? null,
        dedupe_key: n.dedupeKey ?? null,
        created_at: now(),
      })
      .execute();
    for (const user_id of recipients) {
      await tx
        .insertInto("notification_recipients")
        .values({ notification_id: id, user_id, read_at: null })
        .execute();
    }
  });
  return { id, recipients: recipients.size };
}

export function registerServices(
  app: FastifyInstance,
  db: Db,
  registry: Registry,
  opts: {
    sign: Sign;
    providersOf: (capability: string) => Promise<Provider[]>;
    caller: (req: FastifyRequest) => Promise<Manifest>;
    /** Why the last nightly backup failed; null when it worked. */
    backupFailure?: () => string | null;
    fetch?: typeof fetch;
  },
) {
  const f = opts.fetch ?? fetch;

  // ------------------------------------------------------------------------------------------------- notify@1
  app.post("/api/capabilities/notify", async (req, reply) => {
    const m = await opts.caller(req);
    if (!m.requires?.some((r) => r.capability === "notify@1")) {
      throw new HttpError(
        403,
        `"${m.id}" does not list notify@1 under "requires" in its approved manifest. Add it, and have an administrator approve the change.`,
      );
    }
    const n = notifyBody.parse(req.body);
    let link: string | null = null;
    if (n.link) {
      const resolved = shellLink(m, n.link);
      if (!resolved.appPath && new URL(resolved.url).origin !== new URL(m.baseUrl).origin) {
        throw new HttpError(
          400,
          `link must be a path or a URL under ${m.baseUrl}, so a notification cannot point elsewhere.`,
        );
      }
      link = resolved.url;
    }
    const sent = await sendNotification(db, m.id, { ...n, link });
    if (sent.duplicate) return { accepted: true, id: sent.id, duplicate: true };
    reply.code(202);
    return { accepted: true, id: sent.id, recipients: sent.recipients };
  });

  app.get("/api/notifications", { preHandler: requireUser }, async (req) => {
    // ?limit= lets a poll fetch just the newest few; the unread count always covers all of them.
    const limit = Math.min(Math.max(Number((req.query as { limit?: string }).limit) || 100, 1), 100);
    const unread = await db
      .selectFrom("notification_recipients")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("user_id", "=", req.user!.id)
      .where("read_at", "is", null)
      .executeTakeFirstOrThrow();
    const rows = await db
      .selectFrom("notification_recipients as r")
      .innerJoin("notifications as n", "n.id", "r.notification_id")
      .select([
        "n.id",
        "n.system_id",
        "n.title",
        "n.body",
        "n.severity",
        "n.link",
        "n.created_at",
        "r.read_at",
      ])
      .where("r.user_id", "=", req.user!.id)
      .orderBy("n.created_at", "desc")
      .limit(limit)
      .execute();
    const manifests = new Map((await registry.activeManifests()).map((m) => [m.id, m]));
    return {
      unread: Number(unread.n),
      notifications: rows.map((r) => {
        const m = manifests.get(r.system_id);
        return {
          id: r.id,
          system: r.system_id,
          systemName: m?.name ?? (r.system_id === "atrium" ? "Automations" : r.system_id),
          title: r.title,
          body: r.body,
          severity: r.severity,
          link: r.link,
          appPath: r.link && m ? shellLink(m, r.link).appPath : null,
          createdAt: r.created_at,
          readAt: r.read_at,
        };
      }),
    };
  });

  app.post("/api/notifications/read", { preHandler: requireUser }, async (req) => {
    const { ids } = z.object({ ids: z.array(z.string()).max(500).optional() }).parse(req.body ?? {});
    let q = db
      .updateTable("notification_recipients")
      .set({ read_at: now() })
      .where("user_id", "=", req.user!.id)
      .where("read_at", "is", null);
    if (ids) q = q.where("notification_id", "in", ids.length ? ids : [""]);
    await q.execute();
    return { ok: true };
  });

  // ---------------------------------------------------------------------------------------------------- search
  /** Asks every system the person may use that provides `capability`, at the same time, on the person's behalf. */
  async function askEach<T>(
    user: NonNullable<FastifyRequest["user"]>,
    capability: string,
    params: Record<string, string | number>,
    read: (body: unknown, m: Manifest) => T[],
  ): Promise<{ system: string; name: string; ms: number; results: T[]; error?: string }[]> {
    const assigned = await rolesOf(db, user.id);
    const manifests = new Map((await registry.activeManifests()).map((m) => [m.id, m]));
    const providers = (await opts.providersOf(capability)).filter((p) => {
      const m = manifests.get(p.id);
      return m && canUse(m, assigned[p.id]);
    });
    return Promise.all(
      providers.map(async (p) => {
        const m = manifests.get(p.id)!;
        const started = Date.now();
        const about = { system: p.id, name: m.name };
        try {
          const token = await opts.sign({
            caller: "atrium",
            provider: p,
            capability,
            person: { id: user.id, email: user.email, roles: effectiveRoles(m, assigned[p.id]) },
          });
          const res = await f(expandHref(p.baseUrl, p.href, params), {
            headers: { authorization: `Bearer ${token}`, accept: "application/json" },
            redirect: "manual",
            signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
          });
          if (!res.ok) throw new Error(`answered ${res.status}`);
          return { ...about, ms: Date.now() - started, results: read(await res.json(), m) };
        } catch (err) {
          return {
            ...about,
            ms: Date.now() - started,
            results: [] as T[],
            error: (err as Error).message,
          };
        }
      }),
    );
  }

  /** The entries of an answer that have a title and a link people may follow, with where the link opens. */
  function linked(m: Manifest, list: unknown, limit: number) {
    return (Array.isArray(list) ? list : []).slice(0, limit).flatMap((r: Record<string, unknown> | null) => {
      if (typeof r?.title !== "string" || typeof r.url !== "string") return [];
      try {
        return [{ raw: r, title: r.title.slice(0, 200), ...shellLink(m, r.url) }];
      } catch {
        return [];
      }
    });
  }
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);

  app.get(
    "/api/search",
    { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req) => {
      const { q, limit } = z
        .object({
          q: z.string().trim().min(1).max(200),
          limit: z.coerce.number().int().min(1).max(50).default(10),
        })
        .parse(req.query);
      const groups = await askEach(req.user!, "search@1", { q, limit }, (body, m) =>
        linked(m, (body as { results?: unknown }).results, limit).map(({ raw, ...r }) => ({
          ...r,
          snippet: text(raw.snippet, 500),
          type: text(raw.type, 64),
          updatedAt: text(raw.updatedAt, 64),
        })),
      );
      return { q, groups };
    },
  );

  // ------------------------------------------------------------------------------------------------ attention@1
  /** What Atrium itself knows: systems that are down, and for administrators what waits for them. */
  async function ownAttention(user: NonNullable<FastifyRequest["user"]>): Promise<AttentionItem[]> {
    const items: AttentionItem[] = [];
    const seen = await visibleSystems(user);
    const watched = seen.filter((m) => m.health);
    if (watched.length) {
      // The minute's check may still be running: the last one of the past five minutes counts.
      const recent = await db
        .selectFrom("health_checks")
        .select(["system_id", "at", "status", "detail"])
        .where(
          "system_id",
          "in",
          watched.map((m) => m.id),
        )
        .where("at", ">=", new Date(Date.now() - 5 * 60_000).toISOString())
        .orderBy("at", "asc")
        .execute();
      const last = new Map(recent.map((c) => [c.system_id, c]));
      for (const m of watched) {
        const c = last.get(m.id);
        if (!c || c.status === "ok") continue;
        items.push({
          system: m.id,
          name: m.name,
          title: c.status === "down" ? `${m.name} is down` : `${m.name} has a problem`,
          detail: c.detail ?? undefined,
          severity: c.status === "down" ? "critical" : "medium",
          url: null,
          appPath: "/status",
        });
      }
    }
    if (user.isAdmin) {
      for (const s of await registry.list()) {
        if (s.status === "disabled" || !(s.status === "pending" || s.needsApproval)) continue;
        items.push({
          system: "atrium",
          name: "Atrium",
          title:
            s.status === "pending" ? `${s.name} waits for your approval` : `${s.name} asks for new access`,
          severity: "medium",
          url: null,
          appPath: `/admin/systems/${s.id}`,
        });
      }
      const failure = opts.backupFailure?.();
      if (failure)
        items.push({
          system: "atrium",
          name: "Atrium",
          title: "Atrium's nightly backup failed",
          detail: failure,
          severity: "high",
          url: null,
          appPath: null,
        });
    }
    return items;
  }

  app.get(
    "/api/attention",
    { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req) => {
      const limit = 20;
      const [own, systems] = await Promise.all([
        ownAttention(req.user!),
        askEach(req.user!, "attention@1", { limit }, (body, m) =>
          linked(m, (body as { items?: unknown }).items, limit).map(({ raw, ...r }) => ({
            ...r,
            detail: text(raw.detail, 500),
            since: text(raw.since, 64),
            severity: SEVERITIES.includes(raw.severity as Severity) ? (raw.severity as Severity) : "medium",
          })),
        ),
      ]);
      const items: AttentionItem[] = [
        ...own,
        ...systems.flatMap((s) => s.results.map((r) => ({ system: s.system, name: s.name, ...r }))),
      ];
      items.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
      // A system that does not answer is told of by the status page; here its part is only missing.
      return { items, asked: systems.map(({ system, name, error }) => ({ system, name, error })) };
    },
  );

  // ---------------------------------------------------------------------------------------------- audit@1 pull
  async function pullAudit(): Promise<void> {
    for (const p of await opts.providersOf("audit@1")) {
      const state = await db
        .selectFrom("audit_cursors")
        .selectAll()
        .where("system_id", "=", p.id)
        .executeTakeFirst();
      let cursor = state?.cursor ?? undefined;
      let error: string | null = null;
      try {
        const token = await opts.sign({ caller: "atrium", provider: p, capability: "audit@1" });
        for (let page = 0; page < AUDIT_MAX_PAGES; page++) {
          const res = await f(expandHref(p.baseUrl, p.href, { since: cursor, limit: AUDIT_PAGE }), {
            headers: { authorization: `Bearer ${token}`, accept: "application/json" },
            redirect: "manual",
            signal: AbortSignal.timeout(10_000),
          });
          if (!res.ok) throw new Error(`${p.href} answered ${res.status}`);
          const body = (await res.json()) as { events?: AuditIn[]; next?: string };
          for (const e of (body.events ?? []).filter(validAuditEvent)) {
            await db
              .insertInto("system_audit")
              .values({
                system_id: p.id,
                id: e.id.slice(0, 200),
                at: new Date(e.at).toISOString(),
                action: e.action.slice(0, 200),
                actor: e.actor ? (e.actor.name ?? e.actor.id ?? null) : null,
                target: e.target
                  ? [e.target.type, e.target.name ?? e.target.id].filter(Boolean).join(": ")
                  : null,
                outcome: e.outcome === "failure" ? "failure" : "success",
                details: e.details ? JSON.stringify(e.details).slice(0, 4000) : null,
              })
              .onConflict((oc) => oc.doNothing())
              .execute();
          }
          // Without `next` there is nothing more now; the same cursor asks again next time.
          if (!body.next || body.next === cursor) break;
          cursor = body.next;
        }
      } catch (err) {
        error = (err as Error).message;
      }
      await db
        .insertInto("audit_cursors")
        .values({ system_id: p.id, cursor: cursor ?? null, pulled_at: now(), last_error: error })
        .onConflict((oc) =>
          oc.column("system_id").doUpdateSet({ cursor: cursor ?? null, pulled_at: now(), last_error: error }),
        )
        .execute();
    }
  }

  app.get("/api/admin/timeline", { preHandler: requireAdmin }, async (req) => {
    const q = z
      .object({
        system: z.string().optional(),
        before: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      })
      .parse(req.query);
    const own =
      !q.system || q.system === "atrium"
        ? (
            await db
              .selectFrom("audit_events")
              .selectAll()
              .$if(!!q.before, (qb) => qb.where("at", "<", q.before!))
              .orderBy("at", "desc")
              .limit(q.limit)
              .execute()
          ).map((e) => ({
            system: "atrium",
            id: String(e.id),
            at: e.at,
            action: e.action,
            actor: e.actor,
            target: e.target,
            outcome: e.outcome,
            details: e.details ? (JSON.parse(e.details) as unknown) : null,
          }))
        : [];
    const theirs =
      q.system === "atrium"
        ? []
        : (
            await db
              .selectFrom("system_audit")
              .selectAll()
              .$if(!!q.system, (qb) => qb.where("system_id", "=", q.system!))
              .$if(!!q.before, (qb) => qb.where("at", "<", q.before!))
              .orderBy("at", "desc")
              .limit(q.limit)
              .execute()
          ).map((e) => ({
            system: e.system_id,
            id: e.id,
            at: e.at,
            action: e.action,
            actor: e.actor,
            target: e.target,
            outcome: e.outcome,
            details: e.details ? (JSON.parse(e.details) as unknown) : null,
          }));
    const events = [...own, ...theirs].sort((a, b) => b.at.localeCompare(a.at)).slice(0, q.limit);
    const sources = await db.selectFrom("audit_cursors").selectAll().execute();
    return {
      events,
      sources: sources.map((s) => ({ system: s.system_id, pulledAt: s.pulled_at, error: s.last_error })),
    };
  });

  // ---------------------------------------------------------------------------------------------- health polling
  async function checkHealth(only?: string): Promise<void> {
    const manifests = (await registry.activeManifests()).filter((m) => m.health && (!only || m.id === only));
    await Promise.all(
      manifests.map(async (m) => {
        const started = Date.now();
        let status: "ok" | "degraded" | "down" = "down";
        let detail: string | null = null;
        let ms: number | null = null;
        try {
          const res = await f(resolveUrl(m.baseUrl, m.health!), {
            headers: { accept: "application/json" },
            redirect: "manual",
            signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
          });
          ms = Date.now() - started;
          if (res.ok) {
            const body = (await res.json().catch(() => ({}))) as {
              status?: unknown;
              checks?: Record<string, { status?: string; detail?: string }>;
            };
            status = body.status === "degraded" || body.status === "down" ? body.status : "ok";
            const notOk = Object.entries(body.checks ?? {}).filter(([, c]) => c?.status && c.status !== "ok");
            if (notOk.length)
              detail = notOk
                .map(([k, c]) => `${k}: ${c.status}${c.detail ? ` (${c.detail})` : ""}`)
                .join("; ")
                .slice(0, 500);
          } else {
            await res.body?.cancel();
            detail = `answered ${res.status}`;
          }
        } catch (err) {
          detail =
            (err as Error).name === "TimeoutError"
              ? `no answer in ${HEALTH_TIMEOUT_MS / 1000} s`
              : (err as Error).message;
        }
        await db
          .insertInto("health_checks")
          .values({ system_id: m.id, at: now(), status, ms, detail })
          .execute();
      }),
    );
    await db
      .deleteFrom("health_checks")
      .where("at", "<", new Date(Date.now() - HEALTH_KEEP_DAYS * 86400_000).toISOString())
      .execute();
  }

  /** The active systems this person may see on the status page. */
  async function visibleSystems(user: NonNullable<FastifyRequest["user"]>) {
    const assigned = await rolesOf(db, user.id);
    return (await registry.activeManifests()).filter((m) => user.isAdmin || canUse(m, assigned[m.id]));
  }
  const RANGES = { "24h": { buckets: 24, hours: 1 }, "7d": { buckets: 28, hours: 6 } } as const;
  const rangeOf = (q: unknown) => {
    const r = (q as { range?: string }).range ?? "24h";
    if (!(r in RANGES)) throw new HttpError(400, `range must be 24h or 7d, not "${r}".`);
    return RANGES[r as keyof typeof RANGES];
  };

  app.get("/api/status", { preHandler: requireUser }, async (req) => {
    const manifests = await visibleSystems(req.user!);
    const range = rangeOf(req.query);
    const bucketMs = range.hours * 3600_000;
    const since = new Date(Date.now() - range.buckets * bucketMs);
    const checks = manifests.length
      ? await db
          .selectFrom("health_checks")
          .selectAll()
          .where(
            "system_id",
            "in",
            manifests.map((m) => m.id),
          )
          .where("at", ">=", since.toISOString())
          .orderBy("at", "asc")
          .execute()
      : [];
    const rank = { ok: 0, degraded: 1, down: 2 } as const;
    return {
      systems: manifests.map((m) => {
        const mine = checks.filter((c) => c.system_id === m.id);
        const last = mine.at(-1);
        // Buckets (an hour, or 6 hours for 7 days), oldest first, each the worst status seen in it.
        const hours = Array.from({ length: range.buckets }, (_, i) => {
          const from = since.getTime() + i * bucketMs;
          const inHour = mine.filter((c) => {
            const t = Date.parse(c.at);
            return t >= from && t < from + bucketMs;
          });
          return inHour.length
            ? inHour.reduce((w, c) => (rank[c.status] > rank[w] ? c.status : w), "ok" as keyof typeof rank)
            : null;
        });
        const up = mine.filter((c) => c.status !== "down").length;
        const timed = mine.filter((c) => c.ms !== null);
        return {
          id: m.id,
          name: m.name,
          version: m.version,
          monitored: !!m.health,
          status: last?.status ?? null,
          detail: last?.detail ?? null,
          checkedAt: last?.at ?? null,
          ms: last?.ms ?? null,
          avgMs: timed.length ? Math.round(timed.reduce((s, c) => s + c.ms!, 0) / timed.length) : null,
          uptime: mine.length ? Math.round((up / mine.length) * 1000) / 10 : null,
          hours,
          bucketHours: range.hours,
        };
      }),
    };
  });

  /** One system's checks over the range, and its incidents: each stretch that was not "ok". */
  app.get("/api/status/:id", { preHandler: requireUser }, async (req) => {
    const { id } = req.params as { id: string };
    const m = (await visibleSystems(req.user!)).find((x) => x.id === id);
    if (!m) throw new HttpError(404, `No system "${id}" that you can see.`);
    const range = rangeOf(req.query);
    const since = new Date(Date.now() - range.buckets * range.hours * 3600_000).toISOString();
    const checks = await db
      .selectFrom("health_checks")
      .select(["at", "status", "ms", "detail"])
      .where("system_id", "=", id)
      .where("at", ">=", since)
      .orderBy("at", "asc")
      .execute();
    const incidents: {
      status: "degraded" | "down";
      from: string;
      to: string | null;
      detail: string | null;
      checks: number;
    }[] = [];
    for (const c of checks) {
      const open = incidents.at(-1);
      if (c.status === "ok") {
        if (open && open.to === null) open.to = c.at;
        continue;
      }
      if (open && open.to === null && open.status === c.status) open.checks++;
      else {
        if (open && open.to === null) open.to = c.at;
        incidents.push({ status: c.status, from: c.at, to: null, detail: c.detail, checks: 1 });
      }
    }
    return { id, name: m.name, monitored: !!m.health, checks, incidents: incidents.reverse() };
  });

  app.post("/api/admin/status/check", { preHandler: requireAdmin }, async (req) => {
    const only = (req.body as { system?: unknown } | undefined)?.system;
    if (only !== undefined && typeof only !== "string")
      throw new HttpError(400, "system must be a system id.");
    await checkHealth(only);
    await audit(db, { actor: req.user!.email, action: "status.check", ...(only ? { target: only } : {}) });
    return { ok: true };
  });

  return { pullAudit, checkHealth };
}

interface AuditIn {
  id: string;
  at: string;
  action: string;
  actor?: { id?: string; name?: string };
  target?: { type: string; id?: string; name?: string };
  outcome?: string;
  details?: object;
}

function validAuditEvent(e: unknown): e is AuditIn {
  const x = e as AuditIn;
  return (
    !!x &&
    typeof x.id === "string" &&
    typeof x.action === "string" &&
    typeof x.at === "string" &&
    !Number.isNaN(Date.parse(x.at))
  );
}
