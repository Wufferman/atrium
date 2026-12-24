import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { atriumClient, atriumSettings, verifyAtriumEvent, type Manifest } from "@atrium/sdk";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { answerConfirm, connect, freePort } from "./helpers.js";

/** "tickets" emits tickets.opened@1; "chat" subscribes to it and verifies each delivery with the SDK. */
const servers: Server[] = [];
const manifests: Record<string, Manifest> = {};
const received: { type: string; sender: string; data: unknown }[] = [];
let chatAnswers = 204;
let atrium: Atrium;
let base: string;
let cookie = "";
let csrf = "";

async function serve(handler: (path: string, auth: string, body: string) => Promise<[number, unknown?]>) {
  const s = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      if (req.method === "POST" && req.url === "/.well-known/atrium-confirm") {
        const r = await answerConfirm(base, body);
        res.writeHead(r.status, r.headers).end(r.body);
        return;
      }
      const [status, out] = await handler(
        new URL(req.url!, "http://x").pathname,
        req.headers.authorization ?? "",
        body,
      );
      res
        .writeHead(status, { "content-type": "application/json" })
        .end(out === undefined ? undefined : JSON.stringify(out));
    });
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

async function admin(path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.getSetCookie();
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  return (await res.json()) as any;
}

let tickets: ReturnType<typeof atriumClient>;

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const settings = atriumSettings({ ATRIUM_URL: base });

  const ticketsUrl = await serve(async (path) =>
    path === "/.well-known/atrium.json" ? [200, manifests.tickets] : [404, {}],
  );
  manifests.tickets = {
    atrium: 1,
    id: "tickets",
    name: "Tickets",
    version: "1",
    baseUrl: ticketsUrl,
    events: { emits: ["tickets.opened@1"] },
  } as Manifest;
  const chatUrl = await serve(async (path, auth, body) => {
    if (path === "/.well-known/atrium.json") return [200, manifests.chat];
    if (path !== "/hooks/atrium") return [404, {}];
    try {
      const e = await verifyAtriumEvent(
        settings,
        { authorization: auth, body },
        { systemId: "chat", algorithms: ["ML-DSA-65"] },
      );
      if (chatAnswers >= 300) return [chatAnswers, {}];
      received.push({ type: e.type, sender: e.sender, data: e.data });
      return [204];
    } catch (err) {
      return [401, { error: (err as Error).message }];
    }
  });
  manifests.chat = {
    atrium: 1,
    id: "chat",
    name: "Chat",
    version: "1",
    baseUrl: chatUrl,
    events: { subscribes: ["tickets.opened@1"], endpoint: "/hooks/atrium" },
    // Event signatures for chat are quantum safe (and chat refuses any other).
    tokenSigning: ["ML-DSA-65"],
  } as Manifest;

  atrium = await buildApp({
    config: loadConfig({ ATRIUM_PUBLIC_URL: base, ATRIUM_REFRESH_MINUTES: "0", ATRIUM_ALLOW_HTTP: "1" }),
    db: await openDatabase(":memory:"),
  });
  await atrium.app.listen({ port, host: "127.0.0.1" });
  await admin("/api/setup", { email: "admin@example.com", name: "Admin", password: "correct horse battery" });
  csrf = (await admin("/api/session")).csrf;
  for (const m of [manifests.tickets, manifests.chat]) {
    await connect(admin, m!.id);
    const added = await admin("/api/admin/systems", { url: m!.baseUrl });
    await admin(`/api/admin/systems/${m!.id}/approve`, { hash: added.system.currentHash });
  }
  const secret = (await admin("/api/admin/systems/tickets/oidc/secret", {})).clientSecret;
  tickets = atriumClient(atriumSettings({ ATRIUM_URL: base, ATRIUM_CLIENT_SECRET: secret }), "tickets");
});

afterAll(async () => {
  await atrium.app.close();
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
});

describe("event hub", () => {
  it("delivers a signed CloudEvent to each subscriber", async () => {
    const sent = await tickets.emit("tickets.opened@1", { title: "Printer on fire" }, { subject: "T-1" });
    expect(sent.deliveries).toEqual(["chat"]);
    await atrium.deliverEvents();
    expect(received).toEqual([
      { type: "tickets.opened@1", sender: "tickets", data: { title: "Printer on fire" } },
    ]);
    const { events } = await admin("/api/admin/events");
    expect(events[0]).toMatchObject({
      specversion: "1.0",
      type: "tickets.opened@1",
      subject: "T-1",
      source: `${base}/systems/tickets`,
      deliveries: [{ target: "chat", status: "delivered", attempts: 1, lastStatus: 204 }],
    });
  });

  it("keeps one event per id, so a sender can retry safely", async () => {
    const first = await tickets.emit("tickets.opened@1", { n: 1 }, { id: "abc" });
    const again = await tickets.emit("tickets.opened@1", { n: 1 }, { id: "abc" });
    expect(again).toEqual({ id: first.id, duplicate: true });
  });

  it("refuses an event type the sender does not declare", async () => {
    await expect(tickets.emit("tickets.closed@1", {})).rejects.toThrow(
      /does not list tickets.closed@1 under events.emits/,
    );
  });

  it("retries a failed delivery later, and an administrator can retry at once", async () => {
    received.length = 0;
    chatAnswers = 503;
    const { id } = await tickets.emit("tickets.opened@1", { title: "Retry me" });
    await atrium.deliverEvents();
    let e = (await admin("/api/admin/events")).events.find((x: any) => x.id === id);
    expect(e.deliveries[0]).toMatchObject({ status: "pending", attempts: 1, lastStatus: 503 });
    expect(e.deliveries[0].lastError).toMatch(/answered 503/);
    expect(new Date(e.deliveries[0].nextAttemptAt).getTime()).toBeGreaterThan(Date.now() + 30_000);

    chatAnswers = 204;
    await admin(`/api/admin/events/${encodeURIComponent(id)}/deliveries/chat/retry`, {});
    e = (await admin("/api/admin/events")).events.find((x: any) => x.id === id);
    expect(e.deliveries[0]).toMatchObject({ status: "delivered", attempts: 2 });
    expect(received.map((r) => r.data)).toEqual([{ title: "Retry me" }]);
  });

  it("is rejected by the receiver when the body was changed or the signature is missing", async () => {
    const settings = atriumSettings({ ATRIUM_URL: base });
    await expect(verifyAtriumEvent(settings, { body: "{}" }, { systemId: "chat" })).rejects.toThrow(
      /required/,
    );
    const res = await fetch(`${manifests.chat!.baseUrl}/hooks/atrium`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
  });
});
