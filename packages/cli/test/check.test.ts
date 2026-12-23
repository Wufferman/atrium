import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { atriumSettings } from "@atrium/sdk";
import { startHello } from "@atrium/example-hello-system";
import {
  allowsAnyone,
  allowsFraming,
  checkSystem,
  formatReport,
  framingPolicy,
  type CheckReport,
} from "../src/index.js";

const ATRIUM = "https://atrium.example.com";
const statusOf = (report: CheckReport, id: string) => report.results.find((r) => r.id === id)?.status;

describe("check against hello-system", () => {
  let hello: Awaited<ReturnType<typeof startHello>>;
  beforeAll(async () => {
    hello = await startHello({ token: "secret", atrium: atriumSettings({ ATRIUM_URL: ATRIUM }) });
  });
  afterAll(() => hello.close());

  it("passes, and validates capability responses with a token", async () => {
    const report = await checkSystem(hello.url, { atriumOrigin: ATRIUM, token: "secret" });
    expect(report.results.filter((r) => r.status === "fail" || r.status === "warn")).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.system).toEqual({ id: "hello", name: "Hello system", version: "0.1.0" });
    expect(report.results.find((r) => r.id === "capability:search@1")?.detail).toMatch(
      /follows the registry schema/,
    );
  });

  it("fails framing for another Atrium origin", async () => {
    const report = await checkSystem(hello.url, { atriumOrigin: "https://other.example.com" });
    expect(statusOf(report, "framing")).toBe("fail");
    expect(report.ok).toBe(false);
  });

  it("formats a readable report", async () => {
    const text = formatReport(await checkSystem(hello.url, { atriumOrigin: ATRIUM }));
    expect(text).toContain("Checking Hello system (hello 0.1.0)");
    expect(text).toMatch(/OK: 7 passed, 0 warnings, 0 failed, 3 skipped$/);
  });
});

describe("check against a broken system", () => {
  let server: Server;
  let url: string;
  const routes: Record<
    string,
    (body: string) => { status: number; headers?: Record<string, string>; body?: unknown }
  > = {};

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const route = routes[`${req.method} ${req.url}`];
        const r = route ? route(body) : { status: 404, body: { error: "not found" } };
        res.writeHead(r.status, { "content-type": "application/json", ...r.headers });
        res.end(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const serve = (manifest: Record<string, unknown>) => {
    routes["GET /.well-known/atrium.json"] = () => ({
      status: 200,
      body: { atrium: 1, version: "1", baseUrl: url, ...manifest },
    });
  };

  it("reports every problem it finds", async () => {
    serve({
      id: "broken",
      name: "Broken",
      health: "/health",
      ui: {
        nav: [
          { label: "Home", path: "/" },
          { label: "Gone", path: "/gone" },
        ],
      },
      provides: [
        { capability: "search@1", href: "/search" },
        { capability: "inventory.sbom@1", href: "/sbom" },
        { capability: "broken.thing@1", href: "/thing/{id}" },
      ],
      events: { subscribes: ["other.happened@1"] },
      mcp: { url: "/mcp" },
    });
    routes["GET /health"] = () => ({ status: 200, body: { up: true } });
    routes["GET /"] = () => ({ status: 200, headers: { "x-frame-options": "DENY" }, body: "<html></html>" });
    routes["GET /search?q=atrium"] = () => ({ status: 200, body: { hits: [] } });
    routes["GET /sbom"] = () => ({ status: 401 });
    routes["POST /api/atrium/events"] = () => ({ status: 202 });
    routes["POST /mcp"] = () => ({ status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } });

    const report = await checkSystem(url, { atriumOrigin: ATRIUM });
    const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));
    expect(byId["health"]).toMatchObject({
      status: "warn",
      detail: expect.stringContaining("does not follow health@1"),
    });
    expect(byId["pages"]).toMatchObject({ status: "fail", detail: "Gone (/gone): 404" });
    expect(byId["framing"]).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("X-Frame-Options DENY"),
    });
    expect(byId["capability:search@1"]).toMatchObject({
      status: "warn",
      detail: expect.stringContaining("answers without a token"),
    });
    expect(byId["capability:search@1"]!.detail).toContain("must have required property 'results'");
    expect(byId["capability:inventory.sbom@1"]?.status).toBe("pass");
    expect(byId["capability:broken.thing@1"]?.status).toBe("skip");
    expect(byId["events"]).toMatchObject({
      status: "fail",
      detail: "/api/atrium/events accepted an unsigned event",
    });
    expect(byId["mcp"]?.status).toBe("warn");
    expect(report.ok).toBe(false);
  });

  it("stops at an invalid manifest and explains why", async () => {
    serve({ id: "Broken!", name: "Broken" });
    const report = await checkSystem(url);
    expect(report.results.map((r) => r.id)).toEqual(["manifest.fetch", "manifest.valid"]);
    expect(report.results[1]).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/^id: must be 2 to 32/),
    });
  });

  it("refuses a manifest that claims another base URL", async () => {
    serve({ id: "broken", name: "Broken", baseUrl: "https://elsewhere.example.com" });
    const report = await checkSystem(url);
    expect(report.results[1]?.detail).toMatch(/but baseUrl says it belongs at https:\/\/elsewhere/);
  });

  it("does not follow redirects for the manifest", async () => {
    routes["GET /.well-known/atrium.json"] = () => ({
      status: 302,
      headers: { location: "https://evil.example/m.json" },
    });
    const report = await checkSystem(url);
    expect(report.results).toEqual([
      expect.objectContaining({ status: "fail", detail: "302 redirect to https://evil.example/m.json" }),
    ]);
  });

  it("reports an unreachable system and refuses plain http elsewhere", async () => {
    const spare = createServer();
    await new Promise<void>((r) => spare.listen(0, "127.0.0.1", r));
    const port = (spare.address() as AddressInfo).port;
    await new Promise<void>((r) => spare.close(() => r()));
    const closed = await checkSystem(`http://127.0.0.1:${port}`, { timeoutMs: 2000 });
    expect(closed.results[0]).toMatchObject({ status: "fail", detail: "ECONNREFUSED" });
    const http = await checkSystem("http://system.example.com");
    expect(http.results[0]).toMatchObject({ id: "transport", status: "fail" });
  });
});

describe("framing rules", () => {
  const policy = (h: Record<string, string>) => framingPolicy(new Headers(h));
  const page = "https://app.example.com";

  it("follows frame-ancestors over X-Frame-Options", () => {
    const p = policy({
      "content-security-policy": `default-src 'self'; frame-ancestors 'self' ${ATRIUM}`,
      "x-frame-options": "DENY",
    });
    expect(allowsFraming(p, ATRIUM, page)).toBe(true);
    expect(allowsFraming(p, "https://evil.example", page)).toBe(false);
    expect(allowsAnyone(p)).toBe(false);
  });

  it("understands wildcards, ports and 'none'", () => {
    expect(
      allowsFraming(policy({ "content-security-policy": "frame-ancestors *.example.com" }), ATRIUM, page),
    ).toBe(true);
    expect(
      allowsFraming(
        policy({ "content-security-policy": "frame-ancestors https://atrium.example.com:8443" }),
        ATRIUM,
        page,
      ),
    ).toBe(false);
    expect(allowsFraming(policy({ "content-security-policy": "frame-ancestors 'none'" }), page, page)).toBe(
      false,
    );
    expect(allowsFraming(policy({ "x-frame-options": "SAMEORIGIN" }), page, page)).toBe(true);
    expect(allowsAnyone(policy({}))).toBe(true);
    expect(allowsAnyone(policy({ "content-security-policy": "frame-ancestors https:" }))).toBe(true);
  });

  it("requires every policy that sets frame-ancestors to allow the origin", () => {
    const p = policy({ "content-security-policy": `frame-ancestors ${ATRIUM}, frame-ancestors 'self'` });
    expect(allowsFraming(p, ATRIUM, page)).toBe(false);
  });
});
