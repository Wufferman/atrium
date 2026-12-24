import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { atriumSettings, registerWithAtrium } from "@atrium/sdk";
import { startHello } from "@atrium/example-hello-system";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase, type Db } from "../src/db.js";
import { answerConfirm, connectTokens } from "./helpers.js";

const ATRIUM = "http://localhost:4000";

/** A system whose manifest the test can change. */
async function fakeSystem() {
  let manifest: Record<string, unknown> = {};
  const server: Server = createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/.well-known/atrium-confirm") {
      let raw = "";
      for await (const c of req) raw += c;
      const r = await answerConfirm(ATRIUM, raw);
      res.writeHead(r.status, r.headers).end(r.body);
    } else if (req.url === "/.well-known/atrium.json") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(manifest));
    } else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    set(m: Record<string, unknown>) {
      manifest = {
        atrium: 1,
        id: "fake",
        name: "Fake",
        version: "1.0.0",
        baseUrl: url,
        health: "/health",
        ...m,
      };
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

let db: Db;
let atrium: Atrium;
let csrf: string;
let cookie: string;

async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await atrium.app.inject({
    method: method as "GET",
    url,
    headers: { cookie, "x-csrf-token": csrf, ...headers },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: res.statusCode, body: res.json() as Record<string, any> };
}

beforeEach(async () => {
  db = await openDatabase(":memory:");
  atrium = await buildApp({
    config: loadConfig({ ATRIUM_DATABASE: ":memory:", ATRIUM_REFRESH_MINUTES: "0" }),
    db,
  });
  const setup = await atrium.app.inject({
    method: "POST",
    url: "/api/setup",
    payload: { email: "admin@example.com", name: "Admin", password: "correct horse battery" },
  });
  expect(setup.statusCode).toBe(200);
  cookie = String(setup.headers["set-cookie"]).split(";")[0]!;
  csrf = "";
  csrf = (await call("GET", "/api/session")).body.csrf;
});

describe("setup and sign-in", () => {
  it("allows setup only once and protects admin routes", async () => {
    const again = await atrium.app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { email: "x@example.com", name: "X", password: "another long password" },
    });
    expect(again.statusCode).toBe(409);
    expect((await atrium.app.inject({ method: "GET", url: "/api/admin/systems" })).statusCode).toBe(401);
    expect(
      (await call("POST", "/api/admin/systems", { url: "http://127.0.0.1:1" }, { "x-csrf-token": "wrong" }))
        .status,
    ).toBe(403);
  });

  it("signs in with the right password only", async () => {
    const wrong = await atrium.app.inject({
      method: "POST",
      url: "/api/login",
      payload: { email: "admin@example.com", password: "nope" },
    });
    expect(wrong.statusCode).toBe(401);
    const right = await atrium.app.inject({
      method: "POST",
      url: "/api/login",
      payload: { email: "ADMIN@example.com", password: "correct horse battery" },
    });
    expect(right.statusCode).toBe(200);
    expect(String(right.headers["set-cookie"])).toMatch(/atrium_session=.+HttpOnly; SameSite=Lax/);
  });
});

describe("registry", () => {
  let hello: Awaited<ReturnType<typeof startHello>>;
  let fake: Awaited<ReturnType<typeof fakeSystem>>;
  /** hello's settings: the test hands it the connect token an administrator creates. */
  const helloSettings = atriumSettings({ ATRIUM_URL: ATRIUM });
  const tokenIds: Record<string, string> = {};
  beforeAll(async () => {
    hello = await startHello({ token: "t", atrium: helloSettings });
    fake = await fakeSystem();
  });
  beforeEach(async () => {
    // An administrator creates a connect token per system, and each operator sets it in their system.
    for (const id of ["hello", "fake"]) {
      const created = await call("POST", "/api/admin/registration-tokens", { systemId: id });
      connectTokens[id] = created.body.token;
      tokenIds[id] = created.body.id;
    }
    helloSettings.connectToken = connectTokens.hello;
  });
  afterAll(async () => {
    await hello.close();
    await fake.close();
  });

  it("adds a system by URL as pending, shows what it asks for, and activates it on approval", async () => {
    const added = await call("POST", "/api/admin/systems", { url: hello.url });
    expect(added.status).toBe(201);
    const sys = added.body.system;
    expect(sys).toMatchObject({
      id: "hello",
      status: "pending",
      needsApproval: true,
      registeredVia: "admin",
    });
    const provides = sys.diff.find((d: any) => d.category === "provides");
    expect(provides.added.map((i: any) => i.key)).toEqual(["hello.greeting@1", "search@1"]);

    const approved = await call("POST", "/api/admin/systems/hello/approve", { hash: sys.currentHash });
    expect(approved.body.system).toMatchObject({
      status: "active",
      needsApproval: false,
      approvedBy: "admin@example.com",
    });
    expect((await atrium.registry.activeManifests()).map((m) => m.id)).toEqual(["hello"]);
  });

  it("refuses a system that cannot prove it holds its own connect token", async () => {
    fake.set({});
    const own = connectTokens.fake!;
    for (const held of [
      undefined,
      "atr_con_from-another-atrium-aaaaaaaaaaaaaaaaaaaaaaaaaaa",
      connectTokens.hello,
    ]) {
      if (held) connectTokens.fake = held;
      else delete connectTokens.fake;
      const r = await call("POST", "/api/admin/systems", { url: fake.url });
      expect(r.status).toBe(403);
      expect(r.body.error).toMatch(/"fake" did not prove it holds a connect token from this Atrium/);
    }
    expect((await call("GET", "/api/admin/systems")).body.systems).toEqual([]);
    connectTokens.fake = own;
    expect((await call("POST", "/api/admin/systems", { url: fake.url })).status).toBe(201);
  });

  it("refuses a system without a connect token created for it", async () => {
    fake.set({});
    await call("POST", `/api/admin/registration-tokens/${tokenIds.fake}/revoke`);
    const r = await call("POST", "/api/admin/systems", { url: fake.url });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/There is no valid connect token for "fake"/);
  });

  it("stops using a system once it no longer proves its consent, until it does again", async () => {
    fake.set({});
    const added = await call("POST", "/api/admin/systems", { url: fake.url });
    await call("POST", "/api/admin/systems/fake/approve", { hash: added.body.system.currentHash });
    expect((await atrium.registry.activeManifests()).map((m) => m.id)).toEqual(["fake"]);

    const own = connectTokens.fake!;
    delete connectTokens.fake; // the operator removed the token from the system
    const withdrawn = (await call("POST", "/api/admin/systems/fake/refresh")).body.system;
    expect(withdrawn.status).toBe("disabled");
    expect(withdrawn.lastError).toMatch(/did not prove it holds a connect token/);
    expect(await atrium.registry.activeManifests()).toEqual([]);
    expect((await call("POST", "/api/admin/systems/fake/enable")).status).toBe(403);

    connectTokens.fake = own;
    await call("POST", "/api/admin/systems/fake/refresh");
    expect((await call("POST", "/api/admin/systems/fake/enable")).status).toBe(200);
    expect((await atrium.registry.activeManifests()).map((m) => m.id)).toEqual(["fake"]);

    // Revoking the token in Atrium stops the system at once.
    const revoked = await call("POST", `/api/admin/registration-tokens/${tokenIds.fake}/revoke`);
    expect(revoked.body.disabled).toBe("fake");
    expect(await atrium.registry.activeManifests()).toEqual([]);
  });

  it("refuses an approval for a manifest the admin did not see", async () => {
    fake.set({});
    await call("POST", "/api/admin/systems", { url: fake.url });
    const r = await call("POST", "/api/admin/systems/fake/approve", { hash: "stale" });
    expect(r.status).toBe(409);
  });

  it("holds a change that asks for more until it is approved, and applies removals at once", async () => {
    fake.set({ provides: [{ capability: "search@1", href: "/search" }] });
    const { body } = await call("POST", "/api/admin/systems", { url: fake.url });
    await call("POST", "/api/admin/systems/fake/approve", { hash: body.system.currentHash });

    // Cosmetic change: applies without approval.
    fake.set({ version: "1.1.0", provides: [{ capability: "search@1", href: "/search" }] });
    let r = await call("POST", "/api/admin/systems/fake/refresh");
    expect(r.body.system).toMatchObject({ version: "1.1.0", needsApproval: false });

    // Asking for more: held; the approved manifest stays in use.
    fake.set({
      version: "1.2.0",
      provides: [
        { capability: "search@1", href: "/search" },
        { capability: "inventory.sbom@1", href: "/sbom" },
      ],
      mcp: { url: "/mcp" },
    });
    r = await call("POST", "/api/admin/systems/fake/refresh");
    expect(r.body.system.needsApproval).toBe(true);
    const added = r.body.system.diff.flatMap((d: any) => d.added.map((i: any) => `${d.category}:${i.key}`));
    expect(added).toEqual(["provides:inventory.sbom@1", "mcp:/mcp"]);
    const [active] = await atrium.registry.activeManifests();
    expect(active!.provides?.map((p) => p.capability)).toEqual(["search@1"]);
    expect(active!.version).toBe("1.2.0"); // cosmetic fields follow the current manifest

    // Removing everything it asked for: applies at once.
    fake.set({ version: "1.3.0" });
    r = await call("POST", "/api/admin/systems/fake/refresh");
    expect(r.body.system.needsApproval).toBe(false);
    expect((await atrium.registry.activeManifests())[0]!.provides).toBeUndefined();
  });

  it("keeps the approved manifest when the system breaks or changes its id", async () => {
    fake.set({});
    const { body } = await call("POST", "/api/admin/systems", { url: fake.url });
    await call("POST", "/api/admin/systems/fake/approve", { hash: body.system.currentHash });
    fake.set({ id: "other" });
    let r = await call("POST", "/api/admin/systems/fake/refresh");
    expect(r.body.system.lastError).toMatch(/now says its id is "other"/);
    fake.set({ baseUrl: "https://elsewhere.example.com" });
    r = await call("POST", "/api/admin/systems/fake/refresh");
    expect(r.body.system.lastError).toMatch(/does not follow the contract/);
    expect(r.body.system.status).toBe("active");
  });

  it("explains why a system cannot be added", async () => {
    const r = await call("POST", "/api/admin/systems", { url: "http://system.example.com" });
    expect(r).toMatchObject({
      status: 422,
      body: { error: expect.stringMatching(/plain http.*ATRIUM_ALLOW_HTTP/) },
    });
    const bad = await call("POST", "/api/admin/systems", { url: "ftp://x" });
    expect(bad.status).toBe(422);
  });

  it("disables, enables and removes", async () => {
    fake.set({});
    const { body } = await call("POST", "/api/admin/systems", { url: fake.url });
    expect((await call("POST", "/api/admin/systems/fake/enable")).status).toBe(409);
    await call("POST", "/api/admin/systems/fake/approve", { hash: body.system.currentHash });
    expect((await call("POST", "/api/admin/systems/fake/disable")).body.system.status).toBe("disabled");
    expect(await atrium.registry.activeManifests()).toEqual([]);
    expect((await call("POST", "/api/admin/systems/fake/enable")).body.system.status).toBe("active");
    await db
      .insertInto("oidc_clients")
      .values({ system_id: "fake", secret: "old", created_at: "2026-01-01", created_by: "admin" })
      .execute();
    expect((await call("DELETE", "/api/admin/systems/fake")).status).toBe(200);
    expect((await call("GET", "/api/admin/systems/fake")).status).toBe(404);
    // Its secret is gone, so it does not come back to life if the id is added again.
    expect(await db.selectFrom("oidc_clients").selectAll().where("system_id", "=", "fake").execute()).toEqual(
      [],
    );
  });

  it("lets a system register itself with its connect token, which works for that system only", async () => {
    const created = await call("POST", "/api/admin/registration-tokens", {
      systemId: "hello",
      label: "hello in staging",
    });
    expect(created.status).toBe(201);
    const token = created.body.token as string;
    expect(token).toMatch(/^atr_con_/);
    helloSettings.connectToken = token;

    // The SDK, talking to Atrium through inject.
    const viaInject: typeof fetch = async (input, init) => {
      const res = await atrium.app.inject({
        method: init!.method as "POST",
        url: new URL(String(input)).pathname,
        headers: init!.headers as Record<string, string>,
        payload: init!.body as string,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: { "content-type": "application/json" },
      });
    };
    const settings = atriumSettings({ ATRIUM_URL: ATRIUM, ATRIUM_CONNECT_TOKEN: token });
    const result = await registerWithAtrium(settings, hello.manifest, { fetch: viaInject, log: () => {} });
    expect(result).toEqual({ outcome: "registered", status: "pending", needsApproval: true });
    expect((await call("GET", "/api/admin/systems/hello")).body.system.registeredVia).toBe("token");

    // The token was created for "hello"; it cannot register another system.
    fake.set({});
    const other = await registerWithAtrium(
      settings,
      { id: "fake", baseUrl: fake.url },
      { fetch: viaInject, log: () => {} },
    );
    expect(other).toMatchObject({
      outcome: "failed",
      error: expect.stringContaining('belongs to the system "hello"'),
    });

    // A revoked token stops working; Atrium is never required for a system to start.
    await call("POST", `/api/admin/registration-tokens/${created.body.id}/revoke`);
    expect(
      (await registerWithAtrium(settings, hello.manifest, { fetch: viaInject, log: () => {} })).outcome,
    ).toBe("failed");
    expect(await registerWithAtrium(atriumSettings({}), hello.manifest)).toEqual({ outcome: "skipped" });

    const tokens = (await call("GET", "/api/admin/registration-tokens")).body.tokens;
    expect(tokens.find((t: any) => t.id === created.body.id)).toMatchObject({
      label: "hello in staging",
      system_id: "hello",
    });
    expect(JSON.stringify(tokens)).not.toContain(token);
  });

  it("records an audit trail", async () => {
    fake.set({});
    await call("POST", "/api/admin/systems", { url: fake.url });
    const events = (await call("GET", "/api/admin/audit")).body.events.map((e: any) => e.action);
    expect(events).toEqual([
      "system.register",
      "connect-token.create",
      "connect-token.create",
      "setup.first-admin",
    ]);
  });
});

describe("external systems (M12)", () => {
  const grafana = {
    atrium: 1,
    id: "grafana",
    name: "Grafana",
    version: "11.0.0",
    baseUrl: "https://grafana.example.com",
    health: "/api/health",
    ui: { nav: [{ label: "Dashboards", path: "/dashboards" }] },
  };

  it("shows a declared MDI icon, or the one an administrator picks, until reset", async () => {
    await call("POST", "/api/admin/systems/external", { manifest: { ...grafana, icon: "mdi:chart-line" } });
    const shellIcon = async () => (await call("GET", "/api/shell")).body.systems[0];
    expect(await shellIcon()).toMatchObject({ icon: "mdi:chart-line" });

    const set = await call("PUT", "/api/admin/systems/grafana/icon", {
      icon: "mdi:rocket-launch",
      color: "#e03131",
    });
    expect(set.status).toBe(200);
    expect(await shellIcon()).toMatchObject({ icon: "mdi:rocket-launch", iconColor: "#e03131" });
    expect((await call("GET", "/api/admin/systems/grafana")).body.system.iconChoice).toEqual({
      icon: "mdi:rocket-launch",
      color: "#e03131",
    });

    const bad = await call("PUT", "/api/admin/systems/grafana/icon", { icon: "https://evil.example/x.svg" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/icon: an icon is a Material Design Icon/);

    await call("PUT", "/api/admin/systems/grafana/icon", {});
    expect((await shellIcon()).icon).toBe("mdi:chart-line");
    expect((await shellIcon()).iconColor).toBeUndefined();
  });

  it("adds a product described by an administrator, active at once and never refetched", async () => {
    const added = await call("POST", "/api/admin/systems/external", { manifest: grafana });
    expect(added.status).toBe(201);
    expect(added.body.system).toMatchObject({ id: "grafana", status: "active", registeredVia: "external" });
    const shell = await call("GET", "/api/shell");
    expect(JSON.stringify(shell.body)).toContain("Dashboards");
    expect(shell.body.systems[0]).toMatchObject({ id: "grafana", external: true });
    // Refresh does not try to fetch a manifest it cannot have.
    const refreshed = await call("POST", "/api/admin/systems/grafana/refresh");
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.system?.lastError ?? refreshed.body.lastError ?? null).toBeNull();
    // Editing it replaces the manifest.
    const edited = await call("POST", "/api/admin/systems/external", {
      manifest: { ...grafana, name: "Grafana (ops)" },
    });
    expect(edited.status).toBe(200);
    expect(edited.body.system.name).toBe("Grafana (ops)");
  });

  it("refuses capabilities, events and MCP, naming the field", async () => {
    const r = await call("POST", "/api/admin/systems/external", {
      manifest: { ...grafana, mcp: { url: "/mcp" } },
    });
    expect(r.status).toBe(422);
    expect(r.body.error).toContain("mcp: an external system cannot offer MCP tools");
    const bad = await call("POST", "/api/admin/systems/external", { manifest: { ...grafana, id: "" } });
    expect(bad.status).toBe(422);
  });

  it("cannot replace a connected system", async () => {
    await db
      .insertInto("systems")
      .values({
        id: "grafana",
        manifest_url: "https://grafana.example.com/.well-known/atrium.json",
        status: "active",
        current_manifest: JSON.stringify(grafana),
        current_hash: "x",
        approved_manifest: null,
        approved_hash: null,
        approved_at: null,
        approved_by: null,
        last_checked_at: "now",
        last_error: null,
        registered_via: "token",
        created_at: "now",
      })
      .execute();
    const r = await call("POST", "/api/admin/systems/external", { manifest: grafana });
    expect(r.status).toBe(409);
  });
});
