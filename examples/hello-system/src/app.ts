/**
 * hello-system: the smallest complete system that integrates with Atrium.
 *
 * It uses only `node:http`, so the same steps apply to any stack. `createAtrium` from the SDK does the Atrium part:
 * it serves the manifest and the connect challenge, checks Atrium's tokens for MCP, and registers at start-up. The
 * system itself only:
 *   1. describes itself (helloManifest),
 *   2. answers a health endpoint without a token,
 *   3. checks Atrium's token in each capability endpoint (atrium.authorize),
 *   4. lets Atrium, and only Atrium, frame its pages (atrium.frameAncestors).
 *
 * With ATRIUM_URL unset, all of that is off. For calls from outside Atrium, capabilities also accept one static
 * token (HELLO_TOKEN), when it is set. ATRIUM_URL and ATRIUM_CONNECT_TOKEN are the only Atrium settings it needs.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  AtriumTokenError,
  createAtrium,
  defineManifest,
  type Atrium,
  type AtriumSettings,
  type CreateAtriumOptions,
  type Manifest,
  type McpTool,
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
    // Accept only quantum-safe signatures from Atrium (needs Node 24.7 or later).
    tokenSigning: ["ML-DSA-65"],
  });
}

export interface HelloOptions {
  /** A static bearer token capabilities also accept, for callers outside Atrium. */
  token?: string;
  /** Atrium's settings. */
  atrium: AtriumSettings;
  /** The public URL. Defaults to http://<host>:<port> after listening. */
  baseUrl?: string;
  /** For tests: keys instead of Atrium's JWKS. */
  jwks?: CreateAtriumOptions["jwks"];
}

const NAMES = ["Ada", "Grace", "Linus", "Margaret"];

export async function startHello(options: HelloOptions & { port?: number; host?: string }) {
  // The manifest needs the address, which is known only after listening; requests wait for it.
  const ref: { atrium?: Atrium } = {};
  const server = createServer((req, res) => {
    route(req, res, ref.atrium!, options).catch((err: unknown) => {
      send(res, 500, { error: "internal error" });
      console.error(err);
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve),
  );
  const { port } = server.address() as AddressInfo;
  const url = options.baseUrl ?? `http://${options.host ?? "127.0.0.1"}:${port}`;
  const manifest = helloManifest(url);
  const atrium = (ref.atrium = createAtrium({
    manifest,
    settings: options.atrium,
    jwks: options.jwks,
    mcp: { tools: [greet(() => ref.atrium!)] },
  }));
  return {
    url,
    manifest,
    atrium,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function route(req: IncomingMessage, res: ServerResponse, atrium: Atrium, options: HelloOptions) {
  // Atrium's endpoints: the manifest, the connect challenge and MCP.
  if (await atrium.node(req, res)) return;

  const url = new URL(req.url ?? "/", "http://localhost");
  const get = req.method === "GET" || req.method === "HEAD";
  if (get && url.pathname === "/api/health") {
    send(res, 200, { status: "ok", version: VERSION });
    return;
  }
  if (get && url.pathname === "/") {
    page(res, atrium);
    return;
  }
  const capability = atrium.manifest.provides?.find((p) => p.href === url.pathname)?.capability;
  if (get && capability) {
    const denied = await unauthorized(req.headers.authorization, atrium, capability, options.token);
    if (denied) {
      res.setHeader("www-authenticate", 'Bearer realm="hello"');
      send(res, 401, { error: denied });
      return;
    }
    if (capability === "hello.greeting@1") {
      const name = (url.searchParams.get("name") ?? "world").slice(0, 100);
      send(res, 200, { greeting: `Hello, ${name}!` });
      void atrium.emit("hello.greeted@1", { name }, { subject: name });
      return;
    }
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

/** hello's MCP tool. Atrium's gateway shows it to AI clients as hello__greet. */
const greet = (atrium: () => Atrium): McpTool<unknown> => ({
  name: "greet",
  title: "Greet someone",
  description: "Returns a friendly greeting for a name.",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string", maxLength: 100 } },
    required: ["name"],
  },
  annotations: { readOnlyHint: true },
  async call(args) {
    const name = String(args.name ?? "").slice(0, 100);
    if (!name) throw new Error("name is required");
    void atrium().emit("hello.greeted@1", { name }, { subject: name });
    return `Hello, ${name}!`;
  },
});

/** Undefined when the request may go on, otherwise why not: HELLO_TOKEN, or a token from Atrium for the capability. */
async function unauthorized(
  header: string | undefined,
  atrium: Atrium,
  capability: string,
  token: string | undefined,
): Promise<string | undefined> {
  const given = /^Bearer (.+)$/.exec(header ?? "")?.[1];
  if (given && token) {
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    if (a.length === b.length && timingSafeEqual(a, b)) return undefined;
  }
  try {
    await atrium.authorize(header, capability);
    return undefined;
  } catch (err) {
    if (err instanceof AtriumTokenError) return `the token is not valid: ${err.message}`;
    throw err;
  }
}

function page(res: ServerResponse, atrium: Atrium) {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": `default-src 'self'; style-src 'unsafe-inline'; frame-ancestors ${atrium.frameAncestors}`,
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
