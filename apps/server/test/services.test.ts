import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { atriumSettings, verifyAtriumToken, type Manifest } from "@atrium/sdk";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { linkedIcons } from "../src/logos.js";
import { answerConfirm, Browser, connect, freePort, setOwnPassword } from "./helpers.js";

/**
 * "crm" provides search@1 and audit@1, has a health endpoint and requires notify@1; people need its "agent" role.
 * "vault" also provides search@1, but nobody here has a role in it.
 */
const servers: Server[] = [];
const manifests: Record<string, Manifest> = {};
const health: { status: number; body: unknown } = { status: 200, body: { status: "ok" } };
const auditLog = [
  {
    id: "a1",
    at: "2026-12-01T10:00:00Z",
    action: "customer.create",
    actor: { name: "Rita" },
    target: { type: "customer", name: "Acme" },
  },
  {
    id: "a2",
    at: "2026-12-01T11:00:00Z",
    action: "customer.delete",
    outcome: "failure",
    target: { type: "customer", id: "7" },
  },
];
let atrium: Atrium;
let base: string;
let admin: Browser;
let csrf: string;
let crmSecret: string;
let rita: Browser;

async function serve(id: string, handle: (url: URL, auth: string) => Promise<[number, unknown]>) {
  const s = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    if (req.method === "POST" && url.pathname === "/.well-known/atrium-confirm") {
      let raw = "";
      for await (const c of req) raw += c;
      const r = await answerConfirm(base, raw);
      res.writeHead(r.status, r.headers).end(r.body);
      return;
    }
    if (url.pathname === "/.well-known/atrium.json") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(manifests[id]));
      return;
    }
    if (id === "crm" && url.pathname === "/") {
      res
        .writeHead(200, { "content-type": "text/html" })
        .end(
          `<html><head><link rel="stylesheet" href="/a.css"><link rel=icon href="/static/logo.svg"></head></html>`,
        );
      return;
    }
    if (id === "crm" && url.pathname === "/static/logo.svg") {
      res
        .writeHead(200, { "content-type": "image/svg+xml" })
        .end(`<svg xmlns="http://www.w3.org/2000/svg"/>`);
      return;
    }
    const [status, body] = await handle(url, req.headers.authorization ?? "");
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

const adminJson = async (path: string, body?: unknown) => (await admin.json(path, body, csrf)).body;

let attention: unknown[] | null = [];
beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const settings = atriumSettings({ ATRIUM_URL: base });
  const searchAs =
    (id: string) =>
    async (url: URL, auth: string): Promise<[number, unknown]> => {
      const t = await verifyAtriumToken(settings, auth.slice(7), {
        systemId: id,
        scope: { "/api/search": "search", "/api/attention": "attention" }[url.pathname] ?? "audit:read",
      }).catch(() => null);
      if (!t) return [401, { error: "token" }];
      if (url.pathname === "/api/search") {
        return [
          200,
          {
            results: [
              {
                title: `${id}: ${url.searchParams.get("q")} for ${t.person?.email} as ${t.person?.roles.join(",")}`,
                url: "/customers/7",
                type: "customer",
              },
            ],
          },
        ];
      }
      if (url.pathname === "/api/attention") {
        if (attention === null) return [500, { error: "broken" }];
        return [200, { items: attention }];
      }
      const since = url.searchParams.get("since");
      return [200, since ? { events: [] } : { events: auditLog, next: "after-a2" }];
    };
  const crmUrl = await serve("crm", async (url, auth) => {
    if (url.pathname === "/health") return [health.status, health.body];
    return searchAs("crm")(url, auth);
  });
  manifests.crm = {
    atrium: 1,
    id: "crm",
    name: "CRM",
    version: "4.1",
    baseUrl: crmUrl,
    roles: ["agent"],
    provides: [
      { capability: "search@1", href: "/api/search" },
      { capability: "audit@1", href: "/api/audit" },
      { capability: "attention@1", href: "/api/attention" },
    ],
    requires: [{ capability: "notify@1" }],
    health: "/health",
    icon: "https://elsewhere.example/logo.png",
  } as Manifest;
  const vaultUrl = await serve("vault", searchAs("vault"));
  manifests.vault = {
    atrium: 1,
    id: "vault",
    name: "Vault",
    version: "1",
    baseUrl: vaultUrl,
    roles: ["keeper"],
    provides: [{ capability: "search@1", href: "/api/search" }],
  } as Manifest;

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
  for (const id of ["crm", "vault"]) {
    await connect(adminJson, id);
    const added = await adminJson("/api/admin/systems", { url: manifests[id]!.baseUrl });
    await adminJson(`/api/admin/systems/${id}/approve`, { hash: added.system.currentHash });
  }
  crmSecret = (await adminJson("/api/admin/systems/crm/oidc/secret", {})).clientSecret;

  const created = await adminJson("/api/admin/users", { email: "rita@example.com", name: "Rita" });
  await admin.go(`/api/admin/users/${created.id}/roles/crm`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-csrf-token": csrf },
    body: JSON.stringify({ roles: ["agent"] }),
  });
  rita = new Browser(base);
  await rita.json("/api/login", { email: "rita@example.com", password: created.password });
  await setOwnPassword(rita, created.password);
});

afterAll(async () => {
  await atrium.app.close();
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
});

const notify = (body: unknown, secret = crmSecret) =>
  fetch(`${base}/api/capabilities/notify`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`crm:${secret}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

describe("notify@1", () => {
  it("notifies people by role, once per dedupe key, and links into the system inside Atrium", async () => {
    const sent = await notify({
      title: "New lead",
      severity: "info",
      link: "/leads/9",
      audience: { roles: ["agent"] },
      dedupeKey: "lead-9",
    });
    expect(sent.status).toBe(202);
    expect(await sent.json()).toMatchObject({ accepted: true, recipients: 1 });
    const again = (await (
      await notify({
        title: "New lead",
        severity: "info",
        dedupeKey: "lead-9",
        audience: { roles: ["agent"] },
      })
    ).json()) as any;
    expect(again.duplicate).toBe(true);

    const mine = (await rita.json("/api/notifications")).body;
    expect(mine.unread).toBe(1);
    expect(mine.notifications[0]).toMatchObject({
      title: "New lead",
      systemName: "CRM",
      appPath: "/apps/crm/leads/9",
    });
    await rita.json("/api/notifications/read", {}, (await rita.json("/api/session")).body.csrf);
    expect((await rita.json("/api/notifications")).body.unread).toBe(0);

    // Without an audience, Atrium's administrators are notified.
    await notify({ title: "Import failed", severity: "high" });
    expect((await admin.json("/api/notifications")).body.notifications[0].title).toBe("Import failed");
  });

  it("refuses links to other sites, unknown fields, and a wrong secret", async () => {
    expect((await notify({ title: "x", severity: "info", link: "https://phish.example/login" })).status).toBe(
      400,
    );
    expect((await notify({ title: "x", severity: "info", link: "javascript:alert(1)" })).status).toBe(400);
    expect((await notify({ title: "x", severity: "info", colour: "red" })).status).toBe(400);
    expect((await notify({ title: "x", severity: "info" }, "atr_cs_wrong")).status).toBe(401);
  });
});

describe("search", () => {
  it("asks every system the person may use, on their behalf, and links results into Atrium", async () => {
    const { groups } = (await rita.json("/api/search?q=acme")).body;
    expect(groups).toEqual([
      expect.objectContaining({
        system: "crm",
        results: [
          expect.objectContaining({
            title: "crm: acme for rita@example.com as agent",
            appPath: "/apps/crm/customers/7",
            type: "customer",
          }),
        ],
      }),
    ]);
  });
});

describe("audit timeline", () => {
  it("pulls systems' audit events with a cursor and merges them with Atrium's own", async () => {
    await atrium.pullAudit();
    await atrium.pullAudit(); // the second pull starts from the cursor and adds nothing
    const t = await adminJson("/api/admin/timeline?system=crm");
    expect(t.events.map((e: any) => [e.action, e.actor, e.target, e.outcome])).toEqual([
      ["customer.delete", null, "customer: 7", "failure"],
      ["customer.create", "Rita", "customer: Acme", "success"],
    ]);
    expect(t.sources).toEqual([expect.objectContaining({ system: "crm", error: null })]);
    const all = await adminJson("/api/admin/timeline");
    expect(new Set(all.events.map((e: any) => e.system))).toEqual(new Set(["atrium", "crm"]));
  });
});

describe("status page", () => {
  it("polls health and shows the person's systems", async () => {
    await atrium.checkHealth();
    health.body = { status: "degraded", checks: { database: { status: "degraded", detail: "slow" } } };
    await atrium.checkHealth();
    const crm = (await rita.json("/api/status")).body.systems;
    expect(crm).toEqual([
      expect.objectContaining({
        id: "crm",
        status: "degraded",
        detail: "database: degraded (slow)",
        uptime: 100,
      }),
    ]);
    health.status = 503;
    await atrium.checkHealth();
    const all = (await admin.json("/api/status")).body.systems;
    expect(all.find((s: any) => s.id === "crm")).toMatchObject({ status: "down", detail: "answered 503" });
    expect(all.find((s: any) => s.id === "vault")).toMatchObject({ monitored: false, status: null });
  });

  it("shows one system's checks and incidents, over 24 hours or 7 days", async () => {
    health.status = 200;
    health.body = { status: "ok" };
    await atrium.checkHealth();
    const history = (await rita.json("/api/status/crm")).body;
    expect(history.checks.length).toBeGreaterThanOrEqual(4);
    // newest first: the outage (503) is closed by the last ok check, the degraded stretch before it by the outage.
    expect(history.incidents.map((i: any) => [i.status, i.to !== null])).toEqual([
      ["down", true],
      ["degraded", true],
    ]);
    const week = (await rita.json("/api/status?range=7d")).body.systems[0];
    expect(week).toMatchObject({ bucketHours: 6 });
    expect(week.hours).toHaveLength(28);
    expect((await rita.json("/api/status?range=1y")).status).toBe(400);
    expect((await rita.json("/api/status/vault")).status).toBe(404);
  });
});

describe("logos", () => {
  it("serves the icon a system's start page links to, from Atrium, and only from the system's own origin", async () => {
    const res = await rita.go("/api/systems/crm/logo");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(await res.text()).toContain("<svg");
    expect((await rita.go("/api/systems/vault/logo")).status).toBe(404);
    expect((await new Browser(base).go("/api/systems/crm/logo")).status).toBe(401);
  });

  it("prefers SVG icons, then apple-touch-icon", () => {
    const page = new URL("https://x.example/app/");
    const html = `<link rel="shortcut icon" href="/favicon.png"><link href='touch.png' rel="apple-touch-icon"><link rel=icon type="image/svg+xml" href=/i.svg>`;
    expect(linkedIcons(html, page).map((u) => u.href)).toEqual([
      "https://x.example/i.svg",
      "https://x.example/app/touch.png",
      "https://x.example/favicon.png",
    ]);
  });
});

describe("attention", () => {
  it("lists what needs attention in the systems the person may use, the most serious first", async () => {
    attention = [
      { title: "2 calls are overdue", url: "/calls?overdue", severity: "low" },
      { title: "The phone line is down", url: "/line", severity: "critical", detail: "Since 9:12" },
      { title: "Bad link", url: "javascript:alert(1)", severity: "high" },
      { title: "Odd severity", url: "/odd", severity: "huge" },
    ];
    const mine = (await rita.json("/api/attention")).body;
    expect(mine.items.map((i: any) => [i.system, i.title, i.severity, i.appPath])).toEqual([
      ["crm", "The phone line is down", "critical", "/apps/crm/line"],
      ["crm", "Odd severity", "medium", "/apps/crm/odd"],
      ["crm", "2 calls are overdue", "low", "/apps/crm/calls?overdue"],
    ]);
    // Someone without a role there is told nothing of it.
    const theirs = (await admin.json("/api/attention")).body;
    expect(theirs.items.filter((i: any) => i.system === "crm")).toEqual([]);
  });

  it("adds systems that are down, and leaves out a system that does not answer", async () => {
    attention = null;
    health.status = 503;
    await atrium.checkHealth();
    const mine = (await rita.json("/api/attention")).body;
    expect(mine.items).toEqual([
      expect.objectContaining({ title: "CRM is down", severity: "critical", appPath: "/status" }),
    ]);
    expect(mine.asked).toEqual([{ system: "crm", name: "CRM", error: "answered 500" }]);
    health.status = 200;
    attention = [];
    await atrium.checkHealth();
    expect((await rita.json("/api/attention")).body.items).toEqual([]);
  });
});
