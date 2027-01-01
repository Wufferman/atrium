/**
 * The MCP gateway: one MCP server (Streamable HTTP at /mcp) that offers AI clients the tools of every system a person
 * may use, as `<system id>__<tool>`. Atrium is an MCP client of each system's `mcp.url` and calls it with a 5-minute
 * token on the person's behalf (scope "mcp"), so each system still decides what that person may do.
 *
 * AI clients authenticate with a personal MCP token (atr_mcp_…) that a person creates on their account page, or (M10)
 * with an OAuth access token from Atrium's authorization server, after the person consented there.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { resolveUrl, type Manifest } from "@atrium/contract";
import { audit } from "./audit.js";
import { requireUser } from "./auth.js";
import { brandingOf } from "./branding.js";
import { mcpBundle, slug } from "./mcpb.js";
import type { Db } from "./db.js";
import type { Registry } from "./registry/service.js";
import { canUse, effectiveRoles, rolesOf } from "./users.js";
import { HttpError, newId, now, secret, sha256 } from "./util.js";

type Sign = (t: {
  caller: string;
  provider: { id: string; scope: string };
  capability: string;
  person?: { id: string; roles: string[]; email: string };
}) => Promise<string>;

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SEPARATOR = "__";
const CALL_TIMEOUT_MS = 30_000;
const LIST_TIMEOUT_MS = 8_000;
const SESSION_TTL_MS = 5 * 60_000;
/** A system that is slow to answer must not keep an AI client from connecting to the others. */
const CONNECT_TIMEOUT_MS = 3_000;
/** What one system may add to the instructions every AI client reads first. */
const MAX_INSTRUCTIONS = 1_000;
/** Requests one person may make per minute, on all their AI clients together. */
const MAX_PER_MINUTE = 600;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

interface Person {
  id: string;
  email: string;
  name: string;
}
interface Tool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: unknown;
}
type RpcResult = { result?: Record<string, unknown>; error?: { code: number; message: string } };

/** Reads a JSON-RPC answer for `id`, sent as JSON or as a server-sent event stream. */
async function readAnswer(res: Response, id: number): Promise<RpcResult> {
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  if (text.length > MAX_RESPONSE_BYTES) throw new Error("answered with more than 4 MB");
  if (type.includes("text/event-stream")) {
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      const msg = JSON.parse(data) as RpcResult & { id?: unknown };
      if (msg.id === id) return msg;
    }
    throw new Error("the event stream ended without an answer");
  }
  return JSON.parse(text) as RpcResult;
}

export function registerMcp(
  app: FastifyInstance,
  db: Db,
  registry: Registry,
  opts: {
    sign: Sign;
    fetch?: typeof fetch;
    publicUrl: string;
    /** OAuth (M10): Atrium's issuer, and the check of an access token for /mcp. Absent when OAuth is off. */
    oauth?: {
      issuer: string;
      verify: (token: string) => Promise<{ userId: string; clientId: string } | null>;
    };
  },
) {
  const f = opts.fetch ?? fetch;
  /** One MCP session per system and person, reused for 5 minutes. */
  const sessions = new Map<
    string,
    { id: string | null; protocol: string; instructions: string; at: number }
  >();
  let nextId = 1;

  const busy = new Map<string, { count: number; ends: number }>();
  /** Counts a person's requests; true when they made too many. People in one office often share one address. */
  function tooMany(person: Person): boolean {
    const t = Date.now();
    for (const [id, b] of busy) if (b.ends <= t) busy.delete(id);
    const b = busy.get(person.id) ?? { count: 0, ends: t + 60_000 };
    busy.set(person.id, b);
    return ++b.count > MAX_PER_MINUTE;
  }

  async function post(
    m: Manifest,
    token: string,
    body: unknown,
    headers: Record<string, string>,
    timeoutMs: number,
  ): Promise<Response> {
    return f(resolveUrl(m.baseUrl, m.mcp!.url), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  /** Calls one method on a system's MCP server for a person, opening a session first when needed. */
  async function call(
    m: Manifest,
    person: Person,
    roles: string[],
    method: string,
    params: unknown,
    timeoutMs: number,
  ) {
    const token = await opts.sign({
      caller: "atrium",
      provider: { id: m.id, scope: "mcp" },
      capability: "mcp",
      person: { id: person.id, email: person.email, roles },
    });
    const key = `${m.id}\n${person.id}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      let session = sessions.get(key);
      if (!session || Date.now() - session.at > SESSION_TTL_MS) {
        const id = nextId++;
        const res = await post(
          m,
          token,
          {
            jsonrpc: "2.0",
            id,
            method: "initialize",
            params: {
              protocolVersion: PROTOCOL_VERSIONS[0],
              capabilities: {},
              clientInfo: { name: "atrium-gateway", version: "1" },
            },
          },
          {},
          timeoutMs,
        );
        if (!res.ok) {
          await res.body?.cancel();
          throw new Error(`initialize answered ${res.status}`);
        }
        const init = await readAnswer(res, id);
        if (init.error) throw new Error(`initialize failed: ${init.error.message}`);
        session = {
          id: res.headers.get("mcp-session-id"),
          protocol: String(init.result?.protocolVersion ?? PROTOCOL_VERSIONS[0]),
          instructions: String(init.result?.instructions ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, MAX_INSTRUCTIONS),
          at: Date.now(),
        };
        sessions.set(key, session);
        const sessionHeaders: Record<string, string> = { "mcp-protocol-version": session.protocol };
        if (session.id) sessionHeaders["mcp-session-id"] = session.id;
        await (
          await post(
            m,
            token,
            { jsonrpc: "2.0", method: "notifications/initialized" },
            sessionHeaders,
            timeoutMs,
          )
        ).body?.cancel();
      }
      const headers: Record<string, string> = { "mcp-protocol-version": session.protocol };
      if (session.id) headers["mcp-session-id"] = session.id;
      const id = nextId++;
      const res = await post(m, token, { jsonrpc: "2.0", id, method, params }, headers, timeoutMs);
      // An expired session: start a new one once.
      if (res.status === 404 && session.id && attempt === 0) {
        await res.body?.cancel();
        sessions.delete(key);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`${method} answered ${res.status}`);
      }
      const answer = await readAnswer(res, id);
      if (answer.error) throw new Error(answer.error.message);
      return answer.result ?? {};
    }
    throw new Error("the system keeps ending its MCP session");
  }

  /** The systems with an MCP server this person may use, with their roles there. */
  async function systemsFor(person: Person) {
    const assigned = await rolesOf(db, person.id);
    return (await registry.activeManifests())
      .filter((m) => m.mcp && canUse(m, assigned[m.id]))
      .map((m) => ({ m, roles: effectiveRoles(m, assigned[m.id]) }));
  }

  async function listTools(person: Person) {
    const systems = await systemsFor(person);
    return Promise.all(
      systems.map(async ({ m, roles }) => {
        try {
          const r = await call(m, person, roles, "tools/list", {}, LIST_TIMEOUT_MS);
          const tools = (Array.isArray(r.tools) ? (r.tools as Tool[]) : []).filter(
            (t) => typeof t?.name === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(t.name),
          );
          return { system: m, tools };
        } catch (err) {
          return { system: m, tools: [] as Tool[], error: (err as Error).message };
        }
      }),
    );
  }

  /** What an AI client is told once, when it connects: which systems there are and what each says about itself. */
  async function instructions(person: Person, product: string): Promise<string> {
    const about = await Promise.all(
      (await systemsFor(person)).map(async ({ m, roles }) => {
        // Opens a session, which is when a system gives its instructions. One that does not answer is only named.
        await call(m, person, roles, "ping", {}, CONNECT_TIMEOUT_MS).catch(() => undefined);
        const said = sessions.get(`${m.id}\n${person.id}`)?.instructions;
        return `- ${m.id}${SEPARATOR}…: ${said || m.name}`;
      }),
    );
    return [
      `Tools from the systems ${person.name} uses in ${product}, named <system>${SEPARATOR}<tool>. Each system decides what this person may do.`,
      ...about,
    ].join("\n");
  }

  /** Runs `<system>__<tool>` as a person; failures come back as an MCP error result, and every call is audited. */
  async function callTool(
    person: Person,
    name: string,
    args: unknown,
    via = "mcp",
  ): Promise<Record<string, unknown>> {
    const at = name.indexOf(SEPARATOR);
    const systemId = at > 0 ? name.slice(0, at) : "";
    const tool = name.slice(at + SEPARATOR.length);
    const target = (await systemsFor(person)).find((s) => s.m.id === systemId);
    if (!target || !tool) {
      return {
        content: [{ type: "text", text: `There is no tool "${name}" for ${person.email}.` }],
        isError: true,
      };
    }
    const started = Date.now();
    try {
      const result = await call(
        target.m,
        person,
        target.roles,
        "tools/call",
        { name: tool, arguments: args },
        CALL_TIMEOUT_MS,
      );
      await audit(db, {
        actor: person.email,
        action: "mcp.call",
        target: systemId,
        outcome: result.isError ? "failure" : "success",
        details: { tool, via, ms: Date.now() - started },
      });
      return result;
    } catch (err) {
      await audit(db, {
        actor: person.email,
        action: "mcp.call",
        target: systemId,
        outcome: "failure",
        details: { tool, via, error: (err as Error).message },
      });
      return {
        content: [
          { type: "text", text: `${target.m.name} could not run ${tool}: ${(err as Error).message}` },
        ],
        isError: true,
      };
    }
  }

  /** The person behind a personal MCP token or an OAuth access token. */
  async function personOf(req: FastifyRequest): Promise<Person | null> {
    const header = req.headers.authorization ?? "";
    // Personal tokens start with atr_mcp_; anything else may be an (opaque) OAuth access token from an MCP client.
    if (opts.oauth && header.startsWith("Bearer ") && !header.startsWith("Bearer atr_mcp_")) {
      const found = await opts.oauth.verify(header.slice(7).trim());
      if (!found) return null;
      const user = await db
        .selectFrom("users")
        .select(["id", "email", "name", "disabled_at"])
        .where("id", "=", found.userId)
        .executeTakeFirst();
      return user && !user.disabled_at ? { id: user.id, email: user.email, name: user.name } : null;
    }
    if (!header.startsWith("Bearer atr_mcp_")) return null;
    const row = await db
      .selectFrom("personal_tokens as t")
      .innerJoin("users as u", "u.id", "t.user_id")
      .select(["t.id as tokenId", "u.id", "u.email", "u.name", "u.disabled_at"])
      .where("t.token_hash", "=", sha256(header.slice(7)))
      .where("t.revoked_at", "is", null)
      .executeTakeFirst();
    if (!row || row.disabled_at) return null;
    await db
      .updateTable("personal_tokens")
      .set({ last_used_at: now() })
      .where("id", "=", row.tokenId)
      .execute();
    return { id: row.id, email: row.email, name: row.name };
  }

  const unauthorized = (reply: FastifyReply) =>
    reply
      .code(401)
      .header(
        "www-authenticate",
        `Bearer realm="atrium", resource_metadata="${opts.publicUrl}/.well-known/oauth-protected-resource"`,
      )
      .send({
        error: opts.oauth
          ? "Sign in with OAuth (your MCP client does this when you add Atrium's /mcp URL), or send a personal MCP token as Authorization: Bearer atr_mcp_…, created on your account page."
          : "Send a personal MCP token as Authorization: Bearer atr_mcp_…. Create one on your account page.",
      });

  // Where an MCP client learns how to authenticate (RFC 9728), also at the path-suffixed form some clients use.
  const resourceMetadata = async (_req: FastifyRequest, reply: FastifyReply) =>
    reply.header("access-control-allow-origin", "*").send({
      resource: `${opts.publicUrl}/mcp`,
      ...(opts.oauth ? { authorization_servers: [opts.oauth.issuer], scopes_supported: ["mcp"] } : {}),
      bearer_methods_supported: ["header"],
      resource_name: "Atrium",
      resource_documentation: `${opts.publicUrl}/account`,
    });
  app.get("/.well-known/oauth-protected-resource", resourceMetadata);
  app.get("/.well-known/oauth-protected-resource/mcp", resourceMetadata);

  app.get("/mcp", async (_req, reply) =>
    reply
      .code(405)
      .header("allow", "POST")
      .send({ error: "This MCP server answers POST requests only (no event stream)." }),
  );
  app.delete("/mcp", async (_req, reply) =>
    reply.code(405).header("allow", "POST").send({ error: "No sessions to end." }),
  );

  // Per address only against guessing tokens; who has one is counted by person.
  app.post("/mcp", { config: { rateLimit: { max: 1200, timeWindow: "1 minute" } } }, async (req, reply) => {
    const person = await personOf(req);
    if (!person) return unauthorized(reply);
    if (tooMany(person))
      return reply
        .code(429)
        .header("retry-after", 60)
        .send({ error: `More than ${MAX_PER_MINUTE} requests in a minute: try again shortly.` });
    const m = req.body as {
      jsonrpc?: string;
      id?: string | number | null;
      method?: unknown;
      params?: Record<string, unknown>;
    };
    const answer = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
    const fail = (code: number, message: string) => ({
      jsonrpc: "2.0",
      id: m?.id ?? null,
      error: { code, message },
    });
    if (!m || typeof m !== "object" || Array.isArray(m) || typeof m.method !== "string") {
      return reply.code(400).send(fail(-32600, "Expected one JSON-RPC request."));
    }
    if (m.id === undefined) return reply.code(202).send();

    switch (m.method) {
      case "initialize": {
        const asked = String(m.params?.protocolVersion ?? "");
        const b = await brandingOf(db);
        return answer({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: b.name, version: "1" },
          instructions: await instructions(person, b.name),
        });
      }
      case "ping":
        return answer({});
      case "tools/list": {
        const groups = await listTools(person);
        return answer({
          tools: groups.flatMap(({ system, tools }) =>
            tools.map((t) => ({
              ...t,
              name: `${system.id}${SEPARATOR}${t.name}`,
              title: t.title ? `${system.name}: ${t.title}` : undefined,
              // As the system wrote it: the name says whose it is, and a model reads every word on every turn.
              description: t.description ?? system.name,
            })),
          ),
        });
      }
      case "tools/call":
        return answer(await callTool(person, String(m.params?.name ?? ""), m.params?.arguments ?? {}));
      default:
        return fail(-32601, `Method not found: ${m.method}`);
    }
  });

  // ---- For people: their MCP tokens, and the tools they get.
  app.get("/api/account/mcp", { preHandler: requireUser }, async (req) => {
    const u = req.user!;
    const tokens = await db
      .selectFrom("personal_tokens")
      .select(["id", "label", "created_at", "last_used_at"])
      .where("user_id", "=", u.id)
      .where("revoked_at", "is", null)
      .orderBy("created_at", "desc")
      .execute();
    const groups = await listTools({ id: u.id, email: u.email, name: u.name });
    return {
      url: `${opts.publicUrl}/mcp`,
      tokens: tokens.map((t) => ({
        id: t.id,
        label: t.label,
        createdAt: t.created_at,
        lastUsedAt: t.last_used_at,
      })),
      systems: groups.map((g) => ({
        id: g.system.id,
        name: g.system.name,
        error: g.error,
        tools: g.tools.map((t) => ({
          name: `${g.system.id}${SEPARATOR}${t.name}`,
          title: t.title,
          description: t.description,
        })),
      })),
    };
  });

  /** A Claude Desktop extension for this Atrium. It holds the address, not a token: Claude asks for that at install. */
  app.get("/api/account/mcp/bundle.mcpb", { preHandler: requireUser }, async (_req, reply) => {
    const { name } = await brandingOf(db);
    const url = `${opts.publicUrl}/mcp`;
    const bundle = mcpBundle({ productName: name, mcpUrl: url, version: "1.0.0", host: new URL(url).host });
    return reply
      .header("content-type", "application/zip")
      .header("content-disposition", `attachment; filename="${slug(name)}.mcpb"`)
      .header("cache-control", "no-store")
      .send(bundle);
  });

  app.post("/api/account/mcp/tokens", { preHandler: requireUser }, async (req) => {
    const { label } = z
      .object({ label: z.string().trim().min(1, "label must not be empty").max(60) })
      .parse(req.body);
    const count = await db
      .selectFrom("personal_tokens")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("user_id", "=", req.user!.id)
      .where("revoked_at", "is", null)
      .executeTakeFirstOrThrow();
    if (Number(count.n) >= 20)
      throw new HttpError(400, "You have 20 MCP tokens; revoke one you no longer use first.");
    const token = `atr_mcp_${secret(32)}`;
    const id = newId();
    await db
      .insertInto("personal_tokens")
      .values({
        id,
        user_id: req.user!.id,
        label,
        token_hash: sha256(token),
        created_at: now(),
        last_used_at: null,
        revoked_at: null,
      })
      .execute();
    await audit(db, { actor: req.user!.email, action: "mcp-token.create", details: { label } });
    return { id, token };
  });

  app.delete<{ Params: { id: string } }>(
    "/api/account/mcp/tokens/:id",
    { preHandler: requireUser },
    async (req) => {
      const r = await db
        .updateTable("personal_tokens")
        .set({ revoked_at: now() })
        .where("id", "=", req.params.id)
        .where("user_id", "=", req.user!.id)
        .where("revoked_at", "is", null)
        .executeTakeFirst();
      if (!Number(r.numUpdatedRows)) throw new HttpError(404, "There is no such MCP token of yours.");
      await audit(db, { actor: req.user!.email, action: "mcp-token.revoke" });
      return { ok: true };
    },
  );

  return { listTools, callTool };
}
