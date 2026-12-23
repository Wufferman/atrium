import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { atriumSettings, mcpServer, verifyAtriumToken, type Manifest } from "@atrium/sdk";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { fill } from "../src/automations.js";
import { answerConfirm, Browser, connect, freePort } from "./helpers.js";

/** "crm" emits crm.deal.won@1 and has an MCP tool "log" that records what it is given, and who asked. */
let atrium: Atrium;
let base: string;
let admin: Browser;
let csrf: string;
let secret: string;
let server: Server;
const logged: { message: unknown; by: string }[] = [];

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const settings = atriumSettings({ ATRIUM_URL: base });
  const tools = mcpServer<{ email: string }>({
    name: "crm",
    version: "1",
    tools: [
      {
        name: "log",
        description: "Write to the CRM's log.",
        inputSchema: { type: "object", properties: { message: { type: "string" } } },
        call: (args, who) => {
          logged.push({ message: args.message, by: who.email });
          return JSON.stringify({ logged: true, count: logged.length });
        },
      },
    ],
  });
  const holder: { m?: Manifest } = {};
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const url = new URL(req.url!, "http://x");
    if (url.pathname === "/.well-known/atrium-confirm") {
      const r = await answerConfirm(base, raw);
      return void res.writeHead(r.status, r.headers).end(r.body);
    }
    if (url.pathname === "/.well-known/atrium.json") {
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(holder.m));
    }
    if (url.pathname === "/mcp") {
      const t = await verifyAtriumToken(settings, (req.headers.authorization ?? "").slice(7), {
        systemId: "crm",
        scope: "mcp",
      }).catch(() => null);
      if (!t) return void res.writeHead(401).end();
      const r = await tools.handle(JSON.parse(raw), { email: t.person?.email ?? "" });
      return void res.writeHead(r.status, r.headers).end(r.body);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  holder.m = {
    atrium: 1,
    id: "crm",
    name: "CRM",
    version: "1",
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    events: { emits: ["crm.deal.won@1"] },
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
  await connect(adminJson, "crm");
  const added = await adminJson("/api/admin/systems", { url: holder.m.baseUrl });
  await adminJson("/api/admin/systems/crm/approve", { hash: added.system.currentHash });
  secret = (await adminJson("/api/admin/systems/crm/oidc/secret", {})).clientSecret;
});
afterAll(async () => {
  await atrium.app.close();
  await new Promise<void>((r) => server.close(() => r()));
});

async function adminJson(path: string, body?: unknown) {
  return (await admin.json(path, body, csrf)).body;
}
const emit = (data: unknown) =>
  fetch(`${base}/api/events`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`crm:${secret}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ type: "crm.deal.won@1", data }),
  });
async function runsOf(id: string, n: number) {
  for (let i = 0; i < 50; i++) {
    const r = (await adminJson(`/api/admin/automations/${id}`)).runs;
    if (r.length >= n && r.every((x: any) => x.status !== "running")) return r;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error("no run");
}

const bigDeal = {
  name: "Big deals",
  enabled: true,
  trigger: { type: "event", event: "crm.deal.won@1", source: "crm" },
  steps: [
    { type: "condition", left: "{{event.data.amount}}", op: "greater", right: "1000" },
    {
      type: "code",
      code: "return { msg: `${input.event.data.customer} bought for ${input.event.data.amount / 1000}k` };",
    },
    { type: "tool", tool: "crm__log", arguments: { message: "{{steps.1.result.msg}}" } },
    {
      type: "notify",
      title: "Won: {{event.data.customer}}",
      body: "Logged as entry {{steps.2.json.count}}.",
      severity: "info",
    },
  ],
};

describe("automations", () => {
  it("fills placeholders, keeping a lone placeholder's type", () => {
    const c = { event: { data: { n: 5, tags: ["a"] } } };
    expect(fill("{{event.data.n}}", c)).toBe(5);
    expect(fill("n={{ event.data.n }}, tags={{event.data.tags}}, x={{nope}}", c)).toBe('n=5, tags=["a"], x=');
  });

  it("runs on an event: condition, code, an MCP tool as its creator, and a notification", async () => {
    const { id } = await adminJson("/api/admin/automations", bigDeal);
    expect((await emit({ customer: "Acme", amount: 25000 })).status).toBe(202);
    const [run] = await runsOf(id, 1);
    expect(run.status).toBe("succeeded");
    expect(run.trigger).toBe("crm.deal.won@1 from crm");
    expect(logged).toEqual([{ message: "Acme bought for 25k", by: "admin@example.com" }]);
    const n = (await admin.json("/api/notifications")).body.notifications[0];
    expect(n).toMatchObject({ title: "Won: Acme", body: "Logged as entry 1." });

    // A small deal stops at the condition.
    await emit({ customer: "Tiny", amount: 10 });
    const runs = await runsOf(id, 2);
    expect(runs[0].status).toBe("stopped");
    expect(logged).toHaveLength(1);
  });

  it("runs by hand with a sample event, and logs a failing step", async () => {
    const { id } = await adminJson("/api/admin/automations", {
      name: "Broken",
      enabled: false,
      trigger: { type: "manual" },
      steps: [
        { type: "code", code: "return input.event.data.x;" },
        { type: "tool", tool: "crm__nope", arguments: {} },
      ],
    });
    const r = await adminJson(`/api/admin/automations/${id}/run`, { event: { data: { x: 7 } } });
    expect(r.status).toBe("failed");
    expect(r.log[0]).toMatchObject({ type: "trigger", output: { data: { x: 7 } } });
    expect(r.log[1]).toMatchObject({ step: 0, status: "ok", output: { result: 7 } });
    expect(r.log[2]).toMatchObject({ step: 1, status: "failed" });
  });

  it("refuses unknown step types and capabilities, naming the problem", async () => {
    const bad = await admin.json(
      "/api/admin/automations",
      { ...bigDeal, steps: [{ type: "shell", cmd: "rm" }] },
      csrf,
    );
    expect(bad.status).toBe(400);
    const cap = await admin.json(
      "/api/admin/automations",
      { ...bigDeal, steps: [{ type: "capability", capability: "nope@1", system: "crm" }] },
      csrf,
    );
    expect(cap.body.error).toContain("nope@1");
  });

  it("lists what an editor can pick from", async () => {
    const c = await adminJson("/api/admin/automations-catalog");
    expect(c.events).toEqual([{ type: "crm.deal.won@1", source: "crm", sourceName: "CRM" }]);
    expect(c.tools.map((t: any) => t.name)).toEqual(["crm__log"]);
  });
});
