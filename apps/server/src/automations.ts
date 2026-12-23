/**
 * Automations: when something happens in Atrium (an event, a schedule, a click), run steps with what Atrium offers:
 * conditions, notifications, capability calls, systems' MCP tools and code. Built only from the contract, so they work
 * with any system. Administrators write them; MCP tools run as the automation's creator.
 *
 * Text in a step may hold `{{path}}` placeholders, filled from the run's context:
 *   event.type, event.source, event.subject, event.time, event.data.…   (for event triggers)
 *   steps.0, steps.1, …                                                 (each earlier step's output)
 *   automation.name, now
 * A field that is only a placeholder keeps the value's type; inside other text, values are written as text or JSON.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { expandHref, registry as capabilities, resolveUrl, SYSTEM_ID_PATTERN } from "@atrium/contract";
import { audit } from "./audit.js";
import { requireAdmin } from "./auth.js";
import type { Db } from "./db.js";
import type { Registry } from "./registry/service.js";
import { runCode } from "./sandbox.js";
import { sendNotification } from "./services.js";
import { HttpError, newId, now } from "./util.js";

const text = z.string().max(4000);
const severity = z.enum(["info", "low", "medium", "high", "critical"]);

export const stepSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("condition"),
    left: text,
    op: z.enum(["equals", "not-equals", "contains", "greater", "less", "exists", "missing"]),
    right: text.optional(),
  }),
  z.strictObject({
    type: z.literal("notify"),
    title: text.min(1, "a notify step needs a title"),
    body: text.optional(),
    severity,
    audience: z
      .strictObject({
        users: z.array(z.string().max(200)).max(200).optional(),
        system: z.string().regex(SYSTEM_ID_PATTERN).optional(),
        roles: z.array(z.string().max(64)).max(32).optional(),
      })
      .optional(),
  }),
  z.strictObject({
    type: z.literal("capability"),
    capability: z.string().max(200),
    system: z.string().regex(SYSTEM_ID_PATTERN, "system must be a system id"),
    params: z.record(z.string(), text).optional(),
  }),
  z.strictObject({
    type: z.literal("tool"),
    tool: z.string().regex(/^[a-z][a-z0-9-]*__[A-Za-z0-9_.-]{1,64}$/, "tool must be <system>__<tool>"),
    arguments: z.record(z.string(), text).optional(),
  }),
  z.strictObject({ type: z.literal("code"), code: z.string().min(1).max(20_000) }),
]);
export type Step = z.infer<typeof stepSchema>;

export const triggerSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("event"),
    event: z.string().min(1).max(200),
    source: z.string().regex(SYSTEM_ID_PATTERN).optional(),
  }),
  z.strictObject({ type: z.literal("schedule"), minutes: z.number().int().min(5).max(10_080) }),
  z.strictObject({ type: z.literal("manual") }),
]);

const automationBody = z.strictObject({
  name: z.string().trim().min(1, "name must not be empty").max(100),
  enabled: z.boolean(),
  trigger: triggerSchema,
  steps: z.array(stepSchema).min(1, "add at least one step").max(25, "at most 25 steps"),
});
type Definition = Pick<z.infer<typeof automationBody>, "trigger" | "steps">;

export interface EventIn {
  id: string;
  type: string;
  source: string;
  subject: string | null;
  time: string;
  data: unknown;
}

// ------------------------------------------------------------------------------------------------- placeholders
function lookup(context: unknown, path: string): unknown {
  let v = context;
  for (const part of path.split(".")) {
    if (v === null || v === undefined || typeof v !== "object") return undefined;
    v = (v as Record<string, unknown>)[part];
  }
  return v;
}
const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

/** A field's value: the value itself when the field is one placeholder, otherwise text with values filled in. */
export function fill(template: string, context: unknown): unknown {
  const only = template.match(/^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/);
  if (only) return lookup(context, only[1]!);
  return template.replace(PLACEHOLDER, (_, path: string) => {
    const v = lookup(context, path);
    return v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v);
  });
}
const fillText = (t: string | undefined, c: unknown) => {
  const v = t === undefined ? undefined : fill(t, c);
  return v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v);
};

function compare(op: string, left: unknown, right: unknown): boolean {
  const l = typeof left === "string" ? left : JSON.stringify(left ?? null);
  const r = typeof right === "string" ? right : JSON.stringify(right ?? null);
  switch (op) {
    case "equals":
      return l === r;
    case "not-equals":
      return l !== r;
    case "contains":
      return Array.isArray(left) ? left.map(String).includes(r) : l.toLowerCase().includes(r.toLowerCase());
    case "greater":
      return Number(left) > Number(right);
    case "less":
      return Number(left) < Number(right);
    case "exists":
      return left !== undefined && left !== null && left !== "";
    case "missing":
      return left === undefined || left === null || left === "";
  }
  return false;
}

// --------------------------------------------------------------------------------------------------- the engine
export function registerAutomations(
  app: FastifyInstance,
  db: Db,
  registry: Registry,
  opts: {
    sign: (t: {
      caller: string;
      provider: { id: string; scope: string };
      capability: string;
    }) => Promise<string>;
    providersOf: (
      capability: string,
    ) => Promise<{ id: string; name: string; baseUrl: string; href: string; scope: string }[]>;
    callTool: (
      person: { id: string; email: string; name: string },
      name: string,
      args: unknown,
      via?: string,
    ) => Promise<Record<string, unknown>>;
    listTools: (person: {
      id: string;
      email: string;
      name: string;
    }) => Promise<
      { system: { id: string; name: string }; tools: { name: string; description?: string }[] }[]
    >;
    fetch?: typeof fetch;
  },
) {
  const f = opts.fetch ?? fetch;
  /** Runs per automation in the last hour, to stop loops (an automation whose step causes its own trigger). */
  const recent = new Map<string, number[]>();
  const MAX_RUNS_PER_HOUR = 60;

  async function runStep(
    step: Step,
    context: Record<string, unknown>,
    creator: { id: string; email: string; name: string },
  ) {
    switch (step.type) {
      case "condition": {
        const left = fill(step.left, context);
        const right = step.right === undefined ? undefined : fill(step.right, context);
        return { passed: compare(step.op, left, right), left, right };
      }
      case "notify": {
        const sent = await sendNotification(db, "atrium", {
          title: fillText(step.title, context).slice(0, 200),
          body: step.body ? fillText(step.body, context).slice(0, 4000) : undefined,
          severity: step.severity,
          audience: step.audience
            ? {
                users: step.audience.users?.map((u) => fillText(u, context)),
                roles: step.audience.roles,
                roleSystem: step.audience.system,
              }
            : undefined,
        });
        return { notified: sent.recipients, id: sent.id };
      }
      case "capability": {
        const p = (await opts.providersOf(step.capability)).find((x) => x.id === step.system);
        if (!p) throw new Error(`${step.system} does not provide ${step.capability}, or is not active`);
        const params = Object.fromEntries(
          Object.entries(step.params ?? {}).map(([k, v]) => [k, fill(v, context)]),
        );
        const method = capabilities.get(step.capability)?.method ?? "GET";
        const token = await opts.sign({ caller: "atrium", provider: p, capability: step.capability });
        const url =
          method === "GET"
            ? expandHref(p.baseUrl, p.href, params as Record<string, string | number | undefined>)
            : resolveUrl(p.baseUrl, p.href);
        const res = await f(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            "content-type": "application/json",
          },
          body: method === "GET" ? undefined : JSON.stringify(params),
          redirect: "manual",
          signal: AbortSignal.timeout(15_000),
        });
        const body = await res.text();
        if (body.length > 1_000_000) throw new Error(`${p.name} answered with more than 1 MB`);
        if (!res.ok) throw new Error(`${p.name} answered ${res.status}: ${body.slice(0, 200)}`);
        try {
          return JSON.parse(body) as unknown;
        } catch {
          return body;
        }
      }
      case "tool": {
        const args = Object.fromEntries(
          Object.entries(step.arguments ?? {}).map(([k, v]) => [k, fill(v, context)]),
        );
        const result = await opts.callTool(creator, step.tool, args, "automation");
        const textOut = ((result.content as { type: string; text?: string }[]) ?? [])
          .filter((c) => c.type === "text")
          .map((c) => c.text)
          .join("\n");
        if (result.isError) throw new Error(textOut || "the tool reported an error");
        let parsed: unknown = textOut;
        try {
          parsed = JSON.parse(textOut);
        } catch {
          // plain text
        }
        return { text: textOut, json: parsed, structured: result.structuredContent };
      }
      case "code":
        return runCode(step.code, context);
    }
  }

  /** Runs an automation once; returns the run's id. */
  async function run(
    id: string,
    trigger: { kind: "event" | "schedule" | "manual"; event?: EventIn; by?: string },
  ) {
    const a = await db.selectFrom("automations").selectAll().where("id", "=", id).executeTakeFirst();
    if (!a) throw new HttpError(404, `There is no automation ${id}.`);
    const def = JSON.parse(a.definition) as Definition;
    const runId = newId();
    const started = now();
    const times = (recent.get(id) ?? []).filter((t) => t > Date.now() - 3600_000);
    const log: {
      step: number;
      type: string;
      status: string;
      ms?: number;
      output?: unknown;
      error?: string;
    }[] = [];
    const summary = trigger.event
      ? `${trigger.event.type} from ${trigger.event.source}`
      : trigger.kind === "manual"
        ? `run by ${trigger.by}`
        : "schedule";
    await db
      .insertInto("automation_runs")
      .values({
        id: runId,
        automation_id: id,
        started_at: started,
        finished_at: null,
        status: "running",
        trigger: summary,
        log: "[]",
      })
      .execute();
    await db.updateTable("automations").set({ last_run_at: started }).where("id", "=", id).execute();

    let status: "succeeded" | "stopped" | "failed" = "succeeded";
    if (times.length >= MAX_RUNS_PER_HOUR) {
      status = "failed";
      log.push({
        step: -1,
        type: "limit",
        status: "failed",
        error: `ran ${MAX_RUNS_PER_HOUR} times in the last hour; paused until fewer, to stop a loop`,
      });
    } else {
      times.push(Date.now());
      recent.set(id, times);
      // The trigger's data, so the editor can show real values and preview placeholders.
      if (trigger.event) log.push({ step: -1, type: "trigger", status: "ok", output: trigger.event });
      const creator = await db
        .selectFrom("users")
        .select(["id", "email", "name", "disabled_at"])
        .where("id", "=", a.created_by)
        .executeTakeFirst();
      const context: Record<string, unknown> = {
        event: trigger.event ?? null,
        steps: [] as unknown[],
        automation: { id, name: a.name },
        now: started,
      };
      for (const [i, step] of def.steps.entries()) {
        const t0 = Date.now();
        try {
          if (!creator || creator.disabled_at)
            throw new Error("the person who made this automation is disabled or gone");
          const output = await runStep(step, context, creator);
          (context.steps as unknown[]).push(output);
          if (step.type === "condition" && !(output as { passed: boolean }).passed) {
            log.push({ step: i, type: step.type, status: "stopped", ms: Date.now() - t0, output });
            status = "stopped";
            break;
          }
          log.push({ step: i, type: step.type, status: "ok", ms: Date.now() - t0, output });
        } catch (err) {
          log.push({
            step: i,
            type: step.type,
            status: "failed",
            ms: Date.now() - t0,
            error: (err as Error).message,
          });
          status = "failed";
          break;
        }
      }
    }
    const json = JSON.stringify(log);
    await db
      .updateTable("automation_runs")
      .set({
        finished_at: now(),
        status,
        log: json.length > 200_000 ? JSON.stringify(log.map(({ output: _o, ...rest }) => rest)) : json,
      })
      .where("id", "=", runId)
      .execute();
    // Keep the last 100 runs.
    const old = await db
      .selectFrom("automation_runs")
      .select("id")
      .where("automation_id", "=", id)
      .orderBy("started_at", "desc")
      .offset(100)
      .limit(1000)
      .execute();
    if (old.length)
      await db
        .deleteFrom("automation_runs")
        .where(
          "id",
          "in",
          old.map((o) => o.id),
        )
        .execute();
    return runId;
  }

  async function onEvent(e: EventIn) {
    const all = await db
      .selectFrom("automations")
      .select(["id", "definition"])
      .where("enabled", "=", 1)
      .execute();
    for (const a of all) {
      const t = (JSON.parse(a.definition) as Definition).trigger;
      if (t.type === "event" && t.event === e.type && (!t.source || t.source === e.source)) {
        void run(a.id, { kind: "event", event: e }).catch(() => undefined);
      }
    }
  }

  async function runDue() {
    const all = await db
      .selectFrom("automations")
      .select(["id", "definition", "last_run_at"])
      .where("enabled", "=", 1)
      .execute();
    for (const a of all) {
      const t = (JSON.parse(a.definition) as Definition).trigger;
      if (t.type !== "schedule") continue;
      if (a.last_run_at && Date.parse(a.last_run_at) > Date.now() - t.minutes * 60_000 + 5_000) continue;
      await run(a.id, { kind: "schedule" }).catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------------------------------------- routes
  const view = (a: {
    id: string;
    name: string;
    enabled: number;
    definition: string;
    created_by: string;
    created_at: string;
    updated_at: string;
    last_run_at: string | null;
  }) => ({
    id: a.id,
    name: a.name,
    enabled: a.enabled === 1,
    ...(JSON.parse(a.definition) as Definition),
    createdBy: a.created_by,
    updatedAt: a.updated_at,
    lastRunAt: a.last_run_at,
  });

  app.get("/api/admin/automations", { preHandler: requireAdmin }, async () => {
    const rows = await db.selectFrom("automations").selectAll().orderBy("name").execute();
    const last = await Promise.all(
      rows.map((a) =>
        db
          .selectFrom("automation_runs")
          .select(["status", "started_at"])
          .where("automation_id", "=", a.id)
          .orderBy("started_at", "desc")
          .limit(1)
          .executeTakeFirst(),
      ),
    );
    return { automations: rows.map((a, i) => ({ ...view(a), lastStatus: last[i]?.status ?? null })) };
  });

  app.get<{ Params: { id: string } }>(
    "/api/admin/automations/:id",
    { preHandler: requireAdmin },
    async (req) => {
      const a = await db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", req.params.id)
        .executeTakeFirst();
      if (!a) throw new HttpError(404, `There is no automation ${req.params.id}.`);
      const runs = await db
        .selectFrom("automation_runs")
        .selectAll()
        .where("automation_id", "=", a.id)
        .orderBy("started_at", "desc")
        .limit(30)
        .execute();
      return {
        automation: view(a),
        runs: runs.map((r) => ({
          id: r.id,
          startedAt: r.started_at,
          finishedAt: r.finished_at,
          status: r.status,
          trigger: r.trigger,
          log: JSON.parse(r.log) as unknown,
        })),
      };
    },
  );

  async function checkRefs(body: z.infer<typeof automationBody>) {
    for (const s of body.steps) {
      if (s.type === "capability" && !capabilities.get(s.capability)) {
        throw new HttpError(
          400,
          `${s.capability} is not a capability in the registry. Pick one from the list.`,
        );
      }
    }
  }

  app.post("/api/admin/automations", { preHandler: requireAdmin }, async (req) => {
    const body = automationBody.parse(req.body);
    await checkRefs(body);
    const id = newId();
    await db
      .insertInto("automations")
      .values({
        id,
        name: body.name,
        enabled: body.enabled ? 1 : 0,
        definition: JSON.stringify({ trigger: body.trigger, steps: body.steps }),
        created_by: req.user!.id,
        created_at: now(),
        updated_at: now(),
        last_run_at: null,
      })
      .execute();
    await audit(db, {
      actor: req.user!.email,
      action: "automation.create",
      target: id,
      details: { name: body.name },
    });
    return { id };
  });

  app.put<{ Params: { id: string } }>(
    "/api/admin/automations/:id",
    { preHandler: requireAdmin },
    async (req) => {
      const body = automationBody.parse(req.body);
      await checkRefs(body);
      // Whoever saves it becomes the person its MCP tools run as.
      const r = await db
        .updateTable("automations")
        .set({
          name: body.name,
          enabled: body.enabled ? 1 : 0,
          definition: JSON.stringify({ trigger: body.trigger, steps: body.steps }),
          created_by: req.user!.id,
          updated_at: now(),
        })
        .where("id", "=", req.params.id)
        .executeTakeFirst();
      if (!Number(r.numUpdatedRows)) throw new HttpError(404, `There is no automation ${req.params.id}.`);
      await audit(db, {
        actor: req.user!.email,
        action: "automation.update",
        target: req.params.id,
        details: { name: body.name, enabled: body.enabled },
      });
      return { ok: true };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/admin/automations/:id",
    { preHandler: requireAdmin },
    async (req) => {
      await db.deleteFrom("automations").where("id", "=", req.params.id).execute();
      await audit(db, { actor: req.user!.email, action: "automation.delete", target: req.params.id });
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/admin/automations/:id/run",
    { preHandler: requireAdmin },
    async (req) => {
      const sample = z
        .object({
          event: z.object({ type: z.string(), source: z.string(), data: z.unknown() }).partial().optional(),
        })
        .parse(req.body ?? {});
      const event = sample.event
        ? {
            id: `test-${newId()}`,
            type: sample.event.type ?? "test",
            source: sample.event.source ?? "atrium",
            subject: null,
            time: now(),
            data: sample.event.data ?? {},
          }
        : undefined;
      const runId = await run(req.params.id, { kind: "manual", event, by: req.user!.email });
      const r = await db
        .selectFrom("automation_runs")
        .selectAll()
        .where("id", "=", runId)
        .executeTakeFirstOrThrow();
      return { id: runId, status: r.status, log: JSON.parse(r.log) as unknown };
    },
  );

  /** What an editor can pick from: events systems emit, capabilities with providers, and the editor's MCP tools. */
  app.get("/api/admin/automations-catalog", { preHandler: requireAdmin }, async (req) => {
    const manifests = await registry.activeManifests();
    const events = manifests.flatMap((m) =>
      (m.events?.emits ?? []).map((type) => ({ type, source: m.id, sourceName: m.name })),
    );
    const caps = capabilities.list().filter((c) => c.providedBy !== "atrium");
    const providers = await Promise.all(
      caps.map(async (c) => ({
        capability: c.name,
        title: c.title,
        method: c.method,
        providers: (await opts.providersOf(c.name)).map((p) => ({ id: p.id, name: p.name })),
      })),
    );
    const u = req.user!;
    const tools = (await opts.listTools({ id: u.id, email: u.email, name: u.name })).flatMap((g) =>
      g.tools.map((t) => ({
        name: `${g.system.id}__${t.name}`,
        system: g.system.name,
        description: t.description,
      })),
    );
    const roles = manifests.map((m) => ({
      system: m.id,
      name: m.name,
      roles: (m.roles ?? []).map((r) => (typeof r === "string" ? r : r.id)),
    }));
    return { events, capabilities: providers.filter((p) => p.providers.length), tools, roles };
  });

  return { onEvent, runDue, run };
}
