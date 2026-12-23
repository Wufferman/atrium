import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { atriumSettings, mcpServer, verifyAtriumToken, type Manifest } from "@atrium/sdk";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { answerConfirm, Browser, connect, freePort } from "./helpers.js";

/**
 * "desk" has an MCP server that answers as an event stream and uses sessions, as many MCP servers do. Its tool
 * "whoami" tells who Atrium called it for. Rita has the "agent" role in desk; Bob has none.
 */
let atrium: Atrium;
let base: string;
let admin: Browser;
let csrf: string;
let server: Server;
const sessionsSeen = new Set<string>();

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const settings = atriumSettings({ ATRIUM_URL: base });
  const desk = mcpServer<{ email: string; roles: string[] }>({
    name: "desk",
    version: "1",
    tools: [
      {
        name: "whoami",
        description: "Who is asking.",
        inputSchema: { type: "object" },
        call: (_args, who) => `${who.email} as ${who.roles.join(",")}`,
      },
    ],
  });
  const deskManifest: { value?: Manifest } = {};
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const url = new URL(req.url!, "http://x");
    if (req.method === "POST" && url.pathname === "/.well-known/atrium-confirm") {
      const r = await answerConfirm(base, raw);
      res.writeHead(r.status, r.headers).end(r.body);
      return;
    }
    if (url.pathname === "/.well-known/atrium.json") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(deskManifest.value));
      return;
    }
    if (url.pathname === "/mcp") {
      const t = await verifyAtriumToken(settings, (req.headers.authorization ?? "").slice(7), {
        systemId: "desk",
        scope: "mcp",
      }).catch(() => null);
      if (!t) return void res.writeHead(401).end();
      const body = JSON.parse(raw);
      if (body.method !== "initialize") {
        const sid = String(req.headers["mcp-session-id"] ?? "");
        if (!sessionsSeen.has(sid)) return void res.writeHead(404).end();
      }
      const r = await desk.handle(body, { email: t.person?.email ?? "", roles: t.person?.roles ?? [] });
      const headers: Record<string, string> = { "content-type": "text/event-stream" };
      if (body.method === "initialize") {
        const sid = `s${sessionsSeen.size + 1}`;
        sessionsSeen.add(sid);
        headers["mcp-session-id"] = sid;
      }
      if (r.status !== 200) return void res.writeHead(r.status).end();
      res.writeHead(200, headers).end(`event: message\ndata: ${r.body}\n\n`);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const deskUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  deskManifest.value = {
    atrium: 1,
    id: "desk",
    name: "Help desk",
    version: "1",
    baseUrl: deskUrl,
    roles: ["agent"],
    mcp: { url: "/mcp" },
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
  const adminJson = async (path: string, body?: unknown) => (await admin.json(path, body, csrf)).body;
  await connect(adminJson, "desk");
  const added = await adminJson("/api/admin/systems", { url: deskUrl });
  await adminJson("/api/admin/systems/desk/approve", { hash: added.system.currentHash });
  for (const [email, roles] of [
    ["rita@example.com", ["agent"]],
    ["bob@example.com", []],
  ] as const) {
    const u = await adminJson("/api/admin/users", { email, name: email.split("@")[0] });
    await admin.go(`/api/admin/users/${u.id}/roles/desk`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-csrf-token": csrf },
      body: JSON.stringify({ roles }),
    });
    people[email] = u.password;
  }
});
const people: Record<string, string> = {};
afterAll(async () => {
  await atrium.app.close();
  await new Promise<void>((r) => server.close(() => r()));
});

async function tokenFor(email: string) {
  const b = new Browser(base);
  await b.json("/api/login", { email, password: people[email] });
  const c = (await b.json("/api/session")).body.csrf;
  return {
    browser: b,
    csrf: c,
    token: (await b.json("/api/account/mcp/tokens", { label: "Claude" }, c)).body.token as string,
  };
}
const rpc = (token: string, body: unknown) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });

describe("MCP gateway", () => {
  it("refuses without a personal token, and points to how to get one", async () => {
    const res = await rpc("nope", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("lists and calls each system's tools as the person, through the system's own session", async () => {
    const { token } = await tokenFor("rita@example.com");
    const init = (await (
      await rpc(token, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      })
    ).json()) as any;
    expect(init.result.serverInfo.name).toBe("Atrium");
    const list = (await (await rpc(token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as any;
    expect(list.result.tools).toEqual([
      expect.objectContaining({ name: "desk__whoami", description: "[Help desk] Who is asking." }),
    ]);
    const call = (await (
      await rpc(token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "desk__whoami" } })
    ).json()) as any;
    expect(call.result.content[0].text).toBe("rita@example.com as agent");
    expect(sessionsSeen.size).toBe(1); // the session was reused
    const audit = (await admin.json("/api/admin/audit")).body.events;
    expect(audit[0]).toMatchObject({ action: "mcp.call", actor: "rita@example.com", target: "desk" });
  });

  it("offers nothing from systems the person has no role in, and refuses revoked tokens", async () => {
    const bob = await tokenFor("bob@example.com");
    const list = (await (
      await rpc(bob.token, { jsonrpc: "2.0", id: 1, method: "tools/list" })
    ).json()) as any;
    expect(list.result.tools).toEqual([]);
    const call = (await (
      await rpc(bob.token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "desk__whoami" } })
    ).json()) as any;
    expect(call.result.isError).toBe(true);

    const mine = (await bob.browser.json("/api/account/mcp")).body;
    expect(mine.tokens).toHaveLength(1);
    await bob.browser.go(`/api/account/mcp/tokens/${mine.tokens[0].id}`, {
      method: "DELETE",
      headers: { "x-csrf-token": bob.csrf },
    });
    expect((await rpc(bob.token, { jsonrpc: "2.0", id: 3, method: "ping" })).status).toBe(401);
  });
});
