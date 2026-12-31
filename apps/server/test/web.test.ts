import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  cacheAssets,
  clientKey,
  cookieHeader,
  cookies,
  parseCookies,
  rateLimits,
  securityHeaders,
  staticFiles,
  trustProxy,
} from "../src/web.js";

describe("cookies", () => {
  it("reads what a browser sends", () => {
    const c = parseCookies('a=1; b="two"; a=3; c=%C3%A6; d=%zz; __proto__=x; =y; e');
    expect({ ...c }).toMatchObject({ a: "1", b: "two", c: "æ", d: "%zz" });
    expect(({} as { x?: string }).x).toBeUndefined();
    expect(parseCookies(undefined).toString).toBeUndefined();
  });

  it("writes and clears them", async () => {
    const app = Fastify();
    cookies(app);
    app.get("/", async (req, reply) => {
      reply.setCookie("s", "a b;c", { path: "/", httpOnly: true, secure: true, sameSite: "lax", maxAge: 60 });
      reply.clearCookie("old", { path: "/" });
      return { was: req.cookies.s };
    });
    const res = await app.inject({ url: "/", headers: { cookie: "s=a%20b" } });
    expect(res.json()).toEqual({ was: "a b" });
    expect(res.headers["set-cookie"]).toEqual([
      "s=a%20b%3Bc; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Lax",
      "old=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    ]);
    expect(() => cookieHeader("a;b", "")).toThrow();
    expect(() => cookieHeader("a", "", { path: "/; Domain=x" })).toThrow();
  });
});

describe("rate limits", () => {
  it("counts an address, or an IPv6 network, as one", () => {
    expect(clientKey("10.0.0.1")).toBe("10.0.0.1");
    expect(clientKey("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(clientKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2");
    expect(clientKey("2001:DB8:1:2::9")).toBe("2001:db8:1:2");
    expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0");
    expect(clientKey("::1")).toBe("0:0:0:0");
  });

  it("stops one client on one route, before the route's own checks", async () => {
    const app = Fastify({ trustProxy: true });
    rateLimits(app);
    let checked = 0;
    const config = { rateLimit: { max: 2, timeWindow: "1 minute" as const } };
    app.get("/a", { config, onRequest: async () => void checked++ }, async () => "ok");
    app.get("/b", { config }, async () => "ok");
    app.get("/free", async () => "ok");
    const get = (url: string, ip = "10.0.0.1") => app.inject({ url, headers: { "x-forwarded-for": ip } });
    expect((await get("/a")).headers["x-ratelimit-remaining"]).toBe("1");
    expect((await get("/a")).statusCode).toBe(200);
    const stopped = await get("/a");
    expect(stopped.statusCode).toBe(429);
    expect(stopped.headers["retry-after"]).toBe("60");
    expect(stopped.json().message).toBe("Too many requests: try again in 60 seconds.");
    expect(checked).toBe(3);
    expect((await get("/a", "10.0.0.2")).statusCode).toBe(200);
    expect((await get("/b")).statusCode).toBe(200);
    expect((await get("/free")).headers["x-ratelimit-limit"]).toBeUndefined();
  });
});

describe("files and headers", () => {
  const root = mkdtempSync(join(tmpdir(), "web-"));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "index.html"), "<p>page</p>");
  writeFileSync(join(root, "favicon.svg"), "<svg/>");
  writeFileSync(join(root, "assets/a-1.js"), "let a = 1;");
  writeFileSync(join(root, "assets/a-1.js.gz"), gzipSync("let a = 1;"));
  const app = Fastify();
  securityHeaders(app, { csp: { "default-src": ["'self'"], "object-src": ["'none'"] }, frame: "DENY" });
  staticFiles(app, root, cacheAssets);
  app.get("/own", async (_req, reply) => reply.header("content-security-policy", "sandbox").send("x"));

  it("serves the build's files, compressed where the browser takes it", async () => {
    const plain = await app.inject("/assets/a-1.js");
    expect(plain.body).toBe("let a = 1;");
    expect(plain.headers).toMatchObject({
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=31536000, immutable",
      vary: "accept-encoding",
    });
    const zipped = await app.inject({ url: "/assets/a-1.js", headers: { "accept-encoding": "br, gzip" } });
    expect(zipped.headers["content-encoding"]).toBe("gzip");
    expect(zipped.rawPayload.equals(gzipSync("let a = 1;"))).toBe(true);
    const no = await app.inject({ url: "/assets/a-1.js", headers: { "accept-encoding": "gzip;q=0" } });
    expect(no.headers["content-encoding"]).toBeUndefined();
    const again = await app.inject({
      url: "/favicon.svg",
      headers: { "if-none-match": String((await app.inject("/favicon.svg")).headers.etag) },
    });
    expect([again.statusCode, again.body]).toEqual([304, ""]);
    expect((await app.inject({ method: "HEAD", url: "/favicon.svg" })).headers["content-length"]).toBe("6");
  });

  it("serves nothing else", async () => {
    for (const url of [
      "/index.html",
      "/assets/",
      "/assets/a-1.js.gz",
      "/..%2f..%2fetc/passwd",
      "/assets/../../x",
    ])
      expect((await app.inject(url)).statusCode, url).toBe(404);
  });

  it("sends the security headers with everything, and lets a route have its own", async () => {
    expect((await app.inject("/nothing")).headers).toMatchObject({
      "content-security-policy": "default-src 'self';object-src 'none'",
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
    });
    const own = await app.inject("/own");
    expect(own.headers["content-security-policy"]).toBe("sandbox");
    expect(own.headers["strict-transport-security"]).toBeUndefined();
  });
});

describe("the client's address behind proxies", () => {
  const seen = async (setting: string | undefined, forwarded: string, remoteAddress = "172.18.0.2") => {
    const app = Fastify({ trustProxy: trustProxy(setting) });
    app.get("/", async (req) => req.ip);
    return (await app.inject({ url: "/", remoteAddress, headers: { "x-forwarded-for": forwarded } })).body;
  };

  it("cannot be forged from the internet, through one proxy or two", async () => {
    expect(await seen(undefined, "203.0.113.7")).toBe("203.0.113.7");
    expect(await seen(undefined, "1.1.1.1, 203.0.113.7")).toBe("203.0.113.7");
    expect(await seen(undefined, "1.1.1.1, 203.0.113.7, 192.168.1.10")).toBe("203.0.113.7");
    // Calling the server directly, whatever the header says.
    expect(await seen(undefined, "1.1.1.1", "203.0.113.7")).toBe("203.0.113.7");
  });

  it("follows TRUST_PROXY, and refuses a number of hops", async () => {
    expect(await seen("false", "203.0.113.7")).toBe("172.18.0.2");
    expect(await seen("true", "1.1.1.1, 203.0.113.7")).toBe("1.1.1.1");
    expect(await seen("172.18.0.0/16", "1.1.1.1, 192.168.1.10")).toBe("192.168.1.10");
    expect(() => trustProxy("1")).toThrow(/not a number/);
  });
});
