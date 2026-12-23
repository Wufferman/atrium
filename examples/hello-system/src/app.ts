/**
 * hello-system: the smallest complete system that integrates with Atrium.
 *
 * It uses only `node:http`, so the same steps apply to any stack:
 *   1. serve a manifest at /.well-known/atrium.json (built and checked with defineManifest),
 *   2. answer a health endpoint without a token,
 *   3. protect every capability: accept tokens Atrium's broker issues for this system and the capability's scope,
 *   4. allow Atrium, and only Atrium, to frame the pages (frame-ancestors),
 *   5. answer Atrium's connect challenge with ATRIUM_CONNECT_TOKEN, so only the Atrium it was connected to can use it.
 *
 * For calls from outside Atrium, capabilities also accept one static token (HELLO_TOKEN), when it is set.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  defineManifest,
  frameAncestors,
  manifestPath,
  manifestResponse,
  atriumClient,
  confirmPath,
  confirmResponse,
  registry,
  verifyAtriumToken,
  mcpServer,
  type AtriumSettings,
  type Manifest,
} from "@atrium/sdk";

export const VERSION = "0.1.0";

export function helloManifest(baseUrl: string): Manifest {
  return defineManifest({
    atrium: 1,
    id: "hello",
    name: "Hello system",
    version: VERSION,
    description: "An example system that greets people.",
    baseUrl,
    icon: "hand",
    roles: [{ id: "viewer", label: { en: "Viewer", da: "Læser" } }],
    ui: { embed: "iframe", nav: [{ label: { en: "Hello", da: "Hej" }, path: "/", icon: "hand" }] },
    provides: [
      {
        capability: "hello.greeting@1",
        href: "/api/greeting",
        scope: "hello:read",
        description: "A greeting for a name.",
      },
      { capability: "search@1", href: "/api/atrium/search" },
    ],
    events: { emits: ["hello.greeted@1"] },
    health: "/api/health",
    mcp: { url: "/mcp", description: "Greets people by name." },
  });
}

export interface HelloOptions {
  /** A static bearer token capabilities also accept, for callers outside Atrium. */
  token?: string;
  /** Atrium's settings; decides which origin may frame the pages. */
  atrium: AtriumSettings;
  /** The public URL. Defaults to http://<host>:<port> after listening. */
  baseUrl?: string;
}

const NAMES = ["Ada", "Grace", "Linus", "Margaret"];

export async function startHello(options: HelloOptions & { port?: number; host?: string }) {
  const state: { manifest?: Manifest } = {};
  // With a client secret, hello tells Atrium about each greeting; without one it simply does not.
  const atrium =
    options.atrium.enabled && options.atrium.clientSecret ? atriumClient(options.atrium, "hello") : undefined;
  const greeted = (name: string) =>
    atrium?.emit("hello.greeted@1", { name }, { subject: name }).catch((err: unknown) => {
      console.warn(`Could not send hello.greeted@1 to Atrium: ${(err as Error).message}`);
    });
  const server = createServer((req, res) => {
    route(req, res, state.manifest!, options, greeted).catch((err: unknown) => {
      send(res, 500, { error: "internal error" });
      console.error(err);
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve),
  );
  const { port } = server.address() as AddressInfo;
  const url = options.baseUrl ?? `http://${options.host ?? "127.0.0.1"}:${port}`;
  const manifest = (state.manifest = helloManifest(url));
  return {
    url,
    manifest,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function route(
  req: IncomingMessage,
  res: ServerResponse,
  manifest: Manifest,
  options: HelloOptions,
  greeted: (name: string) => unknown,
) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const get = req.method === "GET" || req.method === "HEAD";

  if (get && url.pathname === manifestPath) {
    const r = manifestResponse(manifest);
    res.writeHead(r.status, r.headers).end(r.body);
    return;
  }
  // Atrium's challenge: proves this system holds the connect token, without sending it.
  if (req.method === "POST" && url.pathname === confirmPath) {
    const r = await confirmResponse(options.atrium, manifest, await readJson(req));
    res.writeHead(r.status, r.headers).end(r.body);
    return;
  }
  if (get && url.pathname === "/api/health") {
    send(res, 200, { status: "ok", version: VERSION });
    return;
  }
  if (get && url.pathname === "/") {
    page(res, options.atrium);
    return;
  }
  const capability = manifest.provides?.find((p) => p.href === url.pathname);
  if (url.pathname.startsWith("/api/") || url.pathname === "/mcp") {
    const scope =
      url.pathname === "/mcp"
        ? "mcp"
        : capability
          ? (capability.scope ?? registry.get(capability.capability)?.scope)
          : undefined;
    const denied = await unauthorized(req, manifest, options, scope);
    if (denied) {
      res.setHeader("www-authenticate", `Bearer realm="hello"${scope ? `, scope="${scope}"` : ""}`);
      send(res, 401, { error: denied });
      return;
    }
  }
  if (req.method === "POST" && url.pathname === "/mcp") {
    const r = await helloMcp.handle(await readJson(req), { greeted });
    res.writeHead(r.status, r.headers).end(r.body);
    return;
  }
  if (get && url.pathname === "/api/greeting") {
    const name = (url.searchParams.get("name") ?? "world").slice(0, 100);
    send(res, 200, { greeting: `Hello, ${name}!` });
    void greeted(name);
    return;
  }
  if (get && url.pathname === "/api/atrium/search") {
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const limit = Math.min(Number(url.searchParams.get("limit")) || 10, 50);
    const results = NAMES.filter((n) => n.toLowerCase().includes(q))
      .slice(0, limit)
      .map((n) => ({ title: `Greeting for ${n}`, url: `/?name=${encodeURIComponent(n)}`, type: "greeting" }));
    send(res, 200, { results });
    return;
  }
  send(res, 404, { error: "not found" });
}

/** hello's MCP tools. Atrium's gateway shows them to AI clients as hello__greet. */
const helloMcp = mcpServer<{ greeted: (name: string) => unknown }>({
  name: "hello",
  version: VERSION,
  tools: [
    {
      name: "greet",
      title: "Greet someone",
      description: "Returns a friendly greeting for a name.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", maxLength: 100 } },
        required: ["name"],
      },
      async call(args, { greeted }) {
        const name = String(args.name ?? "").slice(0, 100);
        if (!name) throw new Error("name is required");
        void greeted(name);
        return `Hello, ${name}!`;
      },
    },
  ],
});

async function readJson(req: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) return null;
  }
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** Undefined when the request may go on, otherwise why not. */
async function unauthorized(
  req: IncomingMessage,
  manifest: Manifest,
  options: HelloOptions,
  scope: string | undefined,
): Promise<string | undefined> {
  const header = req.headers.authorization ?? "";
  if (!header.startsWith("Bearer ")) return "a bearer token is required";
  const given = header.slice(7);
  if (options.token) {
    const a = Buffer.from(given);
    const b = Buffer.from(options.token);
    if (a.length === b.length && timingSafeEqual(a, b)) return undefined;
  }
  if (!options.atrium.enabled) return "the token is not valid";
  try {
    await verifyAtriumToken(options.atrium, given, { systemId: manifest.id, scope });
    return undefined;
  } catch (err) {
    return `the token is not valid: ${(err as Error).message}`;
  }
}

function page(res: ServerResponse, atrium: AtriumSettings) {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": `default-src 'self'; style-src 'unsafe-inline'; frame-ancestors ${frameAncestors(atrium)}`,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Hello system</title></head>
<body style="font-family: system-ui, sans-serif; margin: 2rem">
  <h1>Hello!</h1>
  <p>This page is served by hello-system${atrium.enabled ? " and may be shown inside Atrium" : ""}.</p>
</body>
</html>`);
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
}
