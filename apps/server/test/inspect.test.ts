import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { atriumSettings } from "@atrium/sdk";
import { startHello } from "@atrium/example-hello-system";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { Browser, freePort } from "./helpers.js";

let atrium: Atrium;
let base: string;
let admin: Browser;
let csrf: string;
let hello: Awaited<ReturnType<typeof startHello>>;
let product: Server;
let productUrl: string;

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  atrium = await buildApp({
    config: loadConfig({ ATRIUM_PUBLIC_URL: base, ATRIUM_REFRESH_MINUTES: "0", ATRIUM_ALLOW_HTTP: "1" }),
    db: await openDatabase(":memory:"),
  });
  await atrium.app.listen({ port, host: "127.0.0.1" });
  admin = new Browser(base);
  await admin.json("/api/setup", {
    email: "admin@example.com",
    name: "Admin",
    password: "correct horse battery",
  });
  csrf = (await admin.json("/api/session")).body.csrf;

  // hello joins with nothing but ATRIUM_URL and its connect token.
  const { token } = (await admin.json("/api/admin/registration-tokens", { systemId: "hello" }, csrf)).body;
  hello = await startHello({ atrium: atriumSettings({ ATRIUM_URL: base, ATRIUM_CONNECT_TOKEN: token }) });
  const added = await admin.json("/api/admin/systems", { url: hello.url }, csrf);
  await admin.json(`/api/admin/systems/hello/approve`, { hash: added.body.system.currentHash }, csrf);

  // An external product: one page that may not be framed, one that may.
  product = createServer((req, res) => {
    if (req.url === "/old") return void res.writeHead(302, { location: "/" }).end();
    const framable = req.url?.startsWith("/embed");
    res.writeHead(200, {
      "content-type": "text/html",
      ...(framable
        ? { "content-security-policy": `frame-ancestors ${base}` }
        : { "x-frame-options": "SAMEORIGIN" }),
    });
    res.end(
      `<html><head><title>Grafana &amp; friends</title><link rel="icon" type="image/svg+xml" href="/public/logo.svg"></head></html>`,
    );
  });
  await new Promise<void>((r) => product.listen(0, "127.0.0.1", r));
  productUrl = `http://127.0.0.1:${(product.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await hello.close();
  await new Promise<void>((r) => product.close(() => r()));
  await atrium.app.close();
});

describe("checking from Atrium", () => {
  it("runs the conformance check against a connected system, as this Atrium sees it", async () => {
    const r = await admin.json("/api/admin/systems/hello/check", {}, csrf);
    expect(r.status).toBe(200);
    expect(r.body.summary.fail).toBe(0);
    expect(r.body.results.map((x: { id: string }) => x.id)).toContain("atrium.quantum-safe");
    const pq = r.body.results.find((x: { id: string }) => x.id === "atrium.quantum-safe");
    expect(pq.status).toBe("pass"); // hello lists ML-DSA-65 alone
  });

  it("tests an external product's address: framing, title, icon", async () => {
    const denied = await admin.json("/api/admin/probe", { url: `${productUrl}/old` }, csrf);
    expect(denied.body).toMatchObject({
      reachable: true,
      url: `${productUrl}/`,
      title: "Grafana & friends",
      icon: `${productUrl}/public/logo.svg`,
      framing: { allowed: false },
    });
    expect(denied.body.framing.reason).toMatch(/X-Frame-Options: SAMEORIGIN.*new tab/);
    const ok = await admin.json("/api/admin/probe", { url: `${productUrl}/embed` }, csrf);
    expect(ok.body.framing.allowed).toBe(true);
    const gone = await admin.json("/api/admin/probe", { url: "http://127.0.0.1:1" }, csrf);
    expect(gone.body).toMatchObject({ reachable: false });
  });

  it("is for administrators only", async () => {
    const stranger = new Browser(base);
    expect((await stranger.json("/api/admin/probe", { url: productUrl })).status).toBe(401);
  });
});
