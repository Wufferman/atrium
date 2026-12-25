/**
 * The whole integration in one object. A system describes itself and says what to do with events and MCP calls; this
 * serves Atrium's endpoints, checks every token and signature, registers at start-up and holds the broker client.
 *
 *   const atrium = createAtrium({ manifest, onEvent, mcp: { tools } });
 *   // web frameworks (Hono, Next.js, Bun, Deno):      const r = await atrium.handle(request); if (r) return r;
 *   // node:http, Express, Fastify (onRequest hook):   if (await atrium.node(req, res)) return;
 *   await atrium.start();                               // after listening: registers with Atrium
 *   const who = await atrium.authorize(req.headers.authorization, "inventory.sbom@1"); // in a capability endpoint
 *
 * With ATRIUM_URL unset, `enabled` is false and every part is inert: `handle` answers nothing, `emit` and `notify` do
 * nothing, `authorize` refuses, so the system behaves exactly as before.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { MANIFEST_DEFAULTS, registry, type Manifest } from "@atrium/contract";
import type { jwtVerify } from "jose";
import {
  atriumClient,
  atriumSettings,
  AtriumTokenError,
  confirmPath,
  confirmResponse,
  frameAncestors,
  manifestPath,
  manifestResponse,
  registerWithAtrium,
  verifyAtriumEvent,
  verifyAtriumToken,
  type AtriumEvent,
  type AtriumSettings,
  type AtriumToken,
  type RegistrationResult,
} from "./index.js";
import { mcpServer, type McpTool } from "./mcp.js";

export interface CreateAtriumOptions {
  /** The system's manifest, from defineManifest. */
  manifest: Manifest;
  /** Defaults to atriumSettings(): ATRIUM_URL, ATRIUM_CONNECT_TOKEN and, optionally, ATRIUM_CLIENT_SECRET. */
  settings?: AtriumSettings;
  /**
   * Handles an event the system subscribes to, after its signature is checked. Return once it is handled; throw to
   * have Atrium retry. Deliveries can repeat: handle each `id` once.
   */
  onEvent?: (event: AtriumEvent & { sender: string }) => unknown;
  /**
   * MCP tools, offered at the manifest's `mcp.url`. Each call carries the verified token: `who.person` is the person
   * Atrium calls for, with their roles in this system. A function gets the token first, to list only what they may use.
   */
  mcp?: {
    tools: McpTool<AtriumToken>[] | ((who: AtriumToken) => McpTool<AtriumToken>[]);
    instructions?: string;
  };
  /** Where messages go. Defaults to console.log with an "[atrium]" prefix. */
  log?: (message: string) => void;
  /** For tests: another fetch, and keys instead of Atrium's JWKS. */
  fetch?: typeof fetch;
  jwks?: Parameters<typeof jwtVerify>[1];
}

/** The most a request body to Atrium's endpoints may be. */
const MAX_BODY = 1_000_000;

export function createAtrium(options: CreateAtriumOptions) {
  const settings = options.settings ?? atriumSettings();
  const { manifest } = options;
  const log = options.log ?? ((m: string) => console.log(`[atrium] ${m}`));
  const enabled = settings.enabled;
  const client =
    enabled && settings.clientSecret
      ? atriumClient(settings, manifest.id, { fetch: options.fetch })
      : undefined;

  // Paths are the manifest's, relative to the base URL; the system serves them from its own root.
  const basePath = new URL(manifest.baseUrl).pathname.replace(/\/+$/, "");
  const local = (href: string) => {
    const path = new URL(href, `${manifest.baseUrl.replace(/\/+$/, "")}/`).pathname;
    return basePath && path.startsWith(basePath) ? path.slice(basePath.length) || "/" : path;
  };
  const eventsPath =
    options.onEvent && manifest.events?.subscribes?.length
      ? local(manifest.events.endpoint ?? "/api/atrium/events")
      : undefined;
  const mcpPath = options.mcp && manifest.mcp ? local(manifest.mcp.url) : undefined;
  if (options.onEvent && !eventsPath) log("onEvent is given, but the manifest subscribes to no events");
  if (options.mcp && !mcpPath) log('mcp tools are given, but the manifest has no "mcp": { "url": ... }');

  const mcp = options.mcp
    ? mcpServer<AtriumToken>({
        name: manifest.id,
        version: manifest.version,
        instructions: options.mcp.instructions,
        tools: options.mcp.tools,
      })
    : undefined;

  type Kind = "manifest" | "confirm" | "event" | "mcp";
  const route = (method: string, path: string): Kind | undefined => {
    if (!enabled) return undefined;
    const get = method === "GET" || method === "HEAD";
    if (get && path === manifestPath) return "manifest";
    if (method === "POST" && path === confirmPath) return "confirm";
    if (method === "POST" && path === eventsPath) return "event";
    if (path === mcpPath) return "mcp";
    return undefined;
  };

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
    });
  const unauthorized = (message: string) =>
    json(401, { error: message }, { "www-authenticate": 'Bearer error="invalid_token"' });

  /** Answers one of Atrium's endpoints, given the method, the path and the raw body. */
  async function answer(kind: Kind, method: string, headers: Headers, body: string): Promise<Response> {
    switch (kind) {
      case "manifest": {
        const r = manifestResponse(manifest);
        return new Response(method === "HEAD" ? null : r.body, { status: r.status, headers: r.headers });
      }
      case "confirm": {
        const r = await confirmResponse(settings, manifest, parse(body));
        return new Response(r.body, { status: r.status, headers: r.headers });
      }
      case "event": {
        let event;
        try {
          event = await verifyAtriumEvent(
            settings,
            { authorization: headers.get("authorization"), body },
            {
              systemId: manifest.id,
              jwks: options.jwks,
              algorithms: manifest.tokenSigning ?? MANIFEST_DEFAULTS.tokenSigning,
            },
          );
        } catch (err) {
          if (err instanceof AtriumTokenError) return unauthorized(err.message);
          throw err;
        }
        try {
          await options.onEvent!(event);
        } catch (err) {
          log(`handling ${event.type} (${event.id}) failed; Atrium will retry: ${(err as Error).message}`);
          return json(500, { error: "the event could not be handled; retry later" });
        }
        return json(200, { ok: true });
      }
      case "mcp": {
        if (method !== "POST") return json(405, { error: "Use POST (Streamable HTTP)" }, { allow: "POST" });
        let who: AtriumToken;
        try {
          who = await authorize(headers.get("authorization"), "mcp");
        } catch (err) {
          if (err instanceof AtriumTokenError) return unauthorized(err.message);
          throw err;
        }
        const r = await mcp!.handle(parse(body), who);
        return new Response(r.body, { status: r.status, headers: r.headers });
      }
    }
  }

  /**
   * Checks a bearer token from Atrium for this system. Pass the Authorization header and the capability the endpoint
   * provides (its scope comes from the manifest or the registry), a scope, or nothing to accept any of this system's
   * tokens. Throws AtriumTokenError: answer 401 then.
   */
  async function authorize(authorization: string | null | undefined, capabilityOrScope?: string) {
    if (!enabled) throw new AtriumTokenError("Atrium is not configured (ATRIUM_URL)");
    const token = /^Bearer\s+(.+)$/i.exec(authorization ?? "")?.[1];
    if (!token) throw new AtriumTokenError("a bearer token from Atrium is required");
    let scope = capabilityOrScope;
    if (capabilityOrScope?.includes("@")) {
      const provided = manifest.provides?.find((p) => p.capability === capabilityOrScope);
      scope = provided?.scope ?? registry.get(capabilityOrScope)?.scope;
      if (!scope) throw new Error(`${capabilityOrScope} is not in the manifest's "provides" or the registry`);
    }
    return verifyAtriumToken(settings, token, {
      systemId: manifest.id,
      scope,
      jwks: options.jwks,
      algorithms: manifest.tokenSigning ?? MANIFEST_DEFAULTS.tokenSigning,
    });
  }

  let warned = false;
  const quietly = async <T>(what: string, run: (c: NonNullable<typeof client>) => Promise<T>) => {
    if (!enabled) return undefined;
    if (!client) {
      if (!warned) log(`cannot ${what}: set ATRIUM_CONNECT_TOKEN (or ATRIUM_CLIENT_SECRET)`);
      warned = true;
      return undefined;
    }
    try {
      return await run(client);
    } catch (err) {
      log(`could not ${what}: ${(err as Error).message}`);
      return undefined;
    }
  };

  return {
    /** True when ATRIUM_URL is set. */
    enabled,
    settings,
    manifest,
    /** The broker client, when the system has a client secret (from its connect token or ATRIUM_CLIENT_SECRET). */
    client,
    /** The `frame-ancestors` sources for the system's pages: `'self'` and, when enabled, Atrium's origin. */
    frameAncestors: frameAncestors(settings),
    authorize,

    /** Answers Atrium's endpoints from a web Request; undefined for every other request. */
    async handle(request: Request): Promise<Response | undefined> {
      const url = new URL(request.url);
      const kind = route(request.method, url.pathname);
      if (!kind) return undefined;
      const body = request.method === "POST" ? await request.text() : "";
      if (body.length > MAX_BODY) return json(413, { error: "the body is too large" });
      return answer(kind, request.method, request.headers, body);
    },

    /**
     * Answers Atrium's endpoints on Node (node:http, Express, Connect, and Fastify from an onRequest hook with
     * `req.raw` and `reply.raw`). Resolves true when it answered; otherwise it calls `next` if given and resolves
     * false, without reading the body. Mount it before any body parser: events are verified over the raw bytes.
     */
    async node(req: IncomingMessage, res: ServerResponse, next?: (err?: unknown) => void): Promise<boolean> {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      const kind = route(req.method ?? "GET", path);
      if (!kind) {
        next?.();
        return false;
      }
      try {
        let body = "";
        if (req.method === "POST") {
          const parsed = (req as { body?: unknown }).body; // a parser already read it: raw text or bytes only
          if (typeof parsed === "string" || parsed instanceof Uint8Array)
            body = Buffer.from(parsed).toString();
          else {
            for await (const chunk of req) {
              body += chunk;
              if (body.length > MAX_BODY) break;
            }
          }
        }
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
        const r =
          body.length > MAX_BODY
            ? json(413, { error: "the body is too large" })
            : await answer(kind, req.method ?? "GET", headers, body);
        res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
      } catch (err) {
        if (next) next(err);
        else if (!res.headersSent)
          res.writeHead(500, { "content-type": "application/json" }).end('{"error":"internal"}');
      }
      return true;
    },

    /** Registers with Atrium (needs ATRIUM_CONNECT_TOKEN). Call after the server listens; never throws. */
    start(): Promise<RegistrationResult> {
      if (enabled && settings.clientSecretDerived) log("the client secret follows from the connect token");
      return registerWithAtrium(settings, manifest, { fetch: options.fetch, log });
    },

    /** Sends an event listed under events.emits. Never throws: a failure is logged and resolves undefined. */
    emit(type: string, data?: unknown, o?: { subject?: string; id?: string }) {
      return quietly(`send ${type}`, (c) => c.emit(type, data, o));
    },

    /** Asks Atrium to notify people (notify@1, under requires). Never throws: a failure is logged. */
    notify(n: Parameters<NonNullable<typeof client>["notify"]>[0]) {
      return quietly("send a notification", (c) => c.notify(n));
    },
  };
}

export type Atrium = ReturnType<typeof createAtrium>;

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
