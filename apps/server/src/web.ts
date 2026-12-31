/**
 * The few things a web server needs beside its routes: cookies, security headers, limits per address and the built
 * web app's files. Written here instead of taken from packages, so there is less to trust in what we ship.
 */
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { stat } from "node:fs/promises";
import { isIPv6 } from "node:net";
import { extname, join, relative, sep } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export interface CookieOptions {
  path?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "strict" | "lax" | "none";
  /** Seconds. */
  maxAge?: number;
}

export interface RateLimit {
  /** Requests one address may make to the route in the time window. */
  max: number;
  timeWindow: "1 minute" | "1 hour";
}

declare module "fastify" {
  interface FastifyRequest {
    cookies: Record<string, string | undefined>;
  }
  interface FastifyReply {
    setCookie(name: string, value: string, options?: CookieOptions): FastifyReply;
    clearCookie(name: string, options?: CookieOptions): FastifyReply;
  }
  interface FastifyContextConfig {
    rateLimit?: RateLimit;
  }
}

export function parseCookies(header: string | undefined): Record<string, string | undefined> {
  // No prototype: a cookie named "__proto__" is only a cookie.
  const out = Object.create(null) as Record<string, string | undefined>;
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    // The first one counts: browsers send the cookie with the most specific path first.
    if (!name || out[name] !== undefined) continue;
    const value = part
      .slice(eq + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1");
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function cookieHeader(name: string, value: string, o: CookieOptions = {}): string {
  if (!/^[\w!#$%&'*+.^`|~-]+$/.test(name)) throw new Error(`"${name}" cannot be the name of a cookie`);
  if (o.path && !/^\/[\x21-\x3a\x3c-\x7e]*$/.test(o.path))
    throw new Error(`"${o.path}" cannot be the path of a cookie`);
  let s = `${name}=${encodeURIComponent(value)}`;
  if (o.maxAge !== undefined) s += `; Max-Age=${Math.trunc(o.maxAge)}`;
  if (o.path) s += `; Path=${o.path}`;
  if (o.httpOnly) s += "; HttpOnly";
  if (o.secure) s += "; Secure";
  if (o.sameSite) s += `; SameSite=${o.sameSite[0]!.toUpperCase()}${o.sameSite.slice(1)}`;
  return s;
}

/** Adds `req.cookies`, `reply.setCookie` and `reply.clearCookie`. */
export function cookies(app: FastifyInstance) {
  const parsed = Symbol("cookies");
  app.decorateRequest("cookies", {
    getter(this: FastifyRequest) {
      const req = this as FastifyRequest & { [parsed]?: Record<string, string | undefined> };
      return (req[parsed] ??= parseCookies(req.headers.cookie));
    },
  });
  // Fastify keeps every set-cookie header, not only the last.
  app.decorateReply("setCookie", function (this: FastifyReply, name, value, options) {
    return this.header("set-cookie", cookieHeader(name, value, options));
  });
  app.decorateReply("clearCookie", function (this: FastifyReply, name, options) {
    return this.header(
      "set-cookie",
      `${cookieHeader(name, "", { ...options, maxAge: 0 })}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
    );
  });
}

export interface SecurityHeaders {
  /** The content security policy: each directive with its sources. */
  csp: Record<string, string[]>;
  /** X-Frame-Options, or null where only the policy's frame-ancestors decides. */
  frame: "DENY" | "SAMEORIGIN" | null;
}

/**
 * Sends the security headers with every answer. There is no HSTS among them: a browser applies it to the whole host
 * name, on every port, so it would also force HTTPS on other services there. HTTPS is the reverse proxy's choice.
 */
export function securityHeaders(app: FastifyInstance, { csp, frame }: SecurityHeaders) {
  const headers: [string, string][] = [
    [
      "Content-Security-Policy",
      Object.entries(csp)
        .map(([directive, sources]) => [directive, ...sources].join(" "))
        .join(";"),
    ],
    ["Cross-Origin-Opener-Policy", "same-origin"],
    ["Cross-Origin-Resource-Policy", "same-origin"],
    ["Origin-Agent-Cluster", "?1"],
    ["Referrer-Policy", "no-referrer"],
    ["X-Content-Type-Options", "nosniff"],
    ["X-DNS-Prefetch-Control", "off"],
    ["X-Download-Options", "noopen"],
    ["X-Permitted-Cross-Domain-Policies", "none"],
    // The old filter this turns off had holes of its own.
    ["X-XSS-Protection", "0"],
  ];
  if (frame) headers.push(["X-Frame-Options", frame]);
  app.addHook("onRequest", async (_req, reply) => {
    // On the raw answer, so answers written without Fastify have them too. A route's own header replaces one of these.
    for (const [name, value] of headers) reply.raw.setHeader(name, value);
  });
}

/**
 * Which proxies to believe about who is calling (TRUST_PROXY), for Fastify's `trustProxy`. By default those on a
 * private network: the client is then the last address in X-Forwarded-For that is not one of them. A caller from
 * the internet cannot forge that, because the proxy adds their real address after whatever they wrote themselves.
 * "true" believes the caller's own first entry, so it is only for a proxy that replaces the header.
 */
export function trustProxy(value: string | undefined): boolean | string {
  const v = value?.trim();
  if (!v) return "loopback, linklocal, uniquelocal";
  if (v === "true" || v === "false") return v === "true";
  // Fastify ignores a number of hops, and would then see every client as the proxy.
  if (/^\d+$/.test(v))
    throw new Error("TRUST_PROXY must be true, false or the proxies' addresses (10.0.0.0/8), not a number");
  return v;
}

/** Who a request counts for: the address, or for IPv6 the network (/64), as one person has a whole one of those. */
export function clientKey(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return v4;
  if (!isIPv6(ip)) return ip;
  const [head = "", tail] = new URL(`http://[${ip.split("%")[0]}]`).hostname.slice(1, -1).split("::");
  const a = head ? head.split(":") : [];
  const b = tail ? tail.split(":") : [];
  const groups = tail === undefined ? a : [...a, ...Array<string>(8 - a.length - b.length).fill("0"), ...b];
  return groups.slice(0, 4).join(":");
}

const WINDOW_MS = { "1 minute": 60_000, "1 hour": 3_600_000 };
/** Addresses remembered per route, so that many different ones cannot fill the memory. */
const MAX_CLIENTS = 5000;

/** Limits every route that has `config: { rateLimit }`, per client. Register it before those routes. */
export function rateLimits(app: FastifyInstance) {
  app.addHook("onRoute", (route) => {
    const limit = route.config?.rateLimit;
    if (!limit) return;
    const windowMs = WINDOW_MS[limit.timeWindow];
    const clients = new Map<string, { count: number; ends: number }>();
    const check = async (req: FastifyRequest, reply: FastifyReply) => {
      const key = clientKey(req.ip);
      const now = Date.now();
      let c = clients.get(key);
      if (!c || c.ends <= now) c = { count: 0, ends: now + windowMs };
      c.count++;
      // Again at the end of the map: the start is who has been quiet for longest.
      clients.delete(key);
      clients.set(key, c);
      if (clients.size > MAX_CLIENTS) clients.delete(clients.keys().next().value!);
      const seconds = Math.ceil((c.ends - now) / 1000);
      reply.header("x-ratelimit-limit", limit.max);
      reply.header("x-ratelimit-remaining", Math.max(0, limit.max - c.count));
      reply.header("x-ratelimit-reset", seconds);
      if (c.count <= limit.max) return;
      reply.header("retry-after", seconds);
      const wait = seconds > 60 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;
      throw Object.assign(new Error(`Too many requests: try again in ${wait}.`), { statusCode: 429 });
    };
    route.onRequest = [route.onRequest ?? [], check].flat();
  });
}

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** Whether an accept-encoding header takes an encoding ("br;q=0" does not). */
const accepts = (header: string, encoding: string) =>
  header
    .toLowerCase()
    .split(",")
    .some((e) => {
      const [name, ...params] = e.split(";").map((p) => p.trim());
      return name === encoding && !params.some((p) => /^q=0(\.0*)?$/.test(p));
    });

/**
 * Serves the files of a folder, each as a route of its own: only what is there at the start can be asked for, so no
 * path leads out of the folder. The build's .br and .gz copies go to browsers that accept them. index.html is left out:
 * apps send it themselves, for every page.
 */
export function staticFiles(
  app: FastifyInstance,
  root: string,
  /** The cache-control header of a file, by its path in the folder ("assets/x.js"). */
  cacheControl: (file: string) => string,
) {
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => relative(root, join(f.parentPath, f.name)).split(sep).join("/"));
  const all = new Set(files);
  for (const file of files) {
    // A copy is only another way to send its original; the page itself is for the app to send.
    if (file === "index.html" || (/\.(br|gz)$/.test(file) && all.has(file.replace(/\.(br|gz)$/, ""))))
      continue;
    const copies = (["br", "gzip"] as const)
      .map((encoding) => ({ encoding, file: `${file}.${encoding === "br" ? "br" : "gz"}` }))
      .filter((c) => all.has(c.file));
    app.get(`/${encodeURI(file)}`, async (req, reply) => {
      const accept = String(req.headers["accept-encoding"] ?? "");
      const copy = copies.find((c) => accepts(accept, c.encoding));
      const path = join(root, copy?.file ?? file);
      if (!existsSync(path)) return reply.callNotFound();
      const { size, mtimeMs, mtime } = await stat(path);
      const etag = `W/"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
      reply
        .header("cache-control", cacheControl(file))
        .header("etag", etag)
        .header("last-modified", mtime.toUTCString());
      if (copies.length) reply.header("vary", "accept-encoding");
      if (copy) reply.header("content-encoding", copy.encoding);
      if (req.headers["if-none-match"]?.split(",").some((t) => t.trim() === etag))
        return reply.code(304).send();
      return reply
        .type(TYPES[extname(file).toLowerCase()] ?? "application/octet-stream")
        .header("content-length", size)
        .send(createReadStream(path));
    });
  }
}

/** Build output with a hash of its content in the name never changes; everything else is checked at every use. */
export const cacheAssets = (file: string) =>
  file.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache";
