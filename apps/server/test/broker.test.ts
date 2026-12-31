import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { decodeProtectedHeader } from "jose";
import type { AddressInfo } from "node:net";
import { atriumClient, atriumSettings, verifyAtriumToken, type Manifest } from "@atrium/sdk";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { answerConfirm, Browser, connect, oidcTokens, setOwnPassword } from "./helpers.js";

/** Two systems: "wiki" provides search@1 and checks Atrium's tokens; "desk" requires it. */
const servers: Server[] = [];
const manifests: Record<string, Manifest> = {};
let atrium: Atrium;
let base: string;
let cookie = "";
let csrf = "";

async function serve(handler: (url: URL, auth: string) => Promise<[number, unknown]>) {
  const s = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    if (req.method === "POST" && url.pathname === "/.well-known/atrium-confirm") {
      let raw = "";
      for await (const c of req) raw += c;
      const r = await answerConfirm(base, raw);
      res.writeHead(r.status, r.headers).end(r.body);
      return;
    }
    const [status, body] = await handler(url, req.headers.authorization ?? "");
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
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

let kioskToken = "";

async function addSystem(m: Manifest) {
  const { token } = await connect(admin, m.id);
  if (m.id === "kiosk") kioskToken = token;
  const added = await admin("/api/admin/systems", { url: m.baseUrl });
  await admin(`/api/admin/systems/${m.id}/approve`, { hash: added.system.currentHash });
  return (await admin(`/api/admin/systems/${m.id}/oidc/secret`, {})).clientSecret as string;
}

let deskSecret: string;
const seen: unknown[] = [];
const algs: string[] = [];

beforeAll(async () => {
  const atriumServer = createServer();
  await new Promise<void>((r) => atriumServer.listen(0, "127.0.0.1", r));
  const port = (atriumServer.address() as AddressInfo).port;
  await new Promise<void>((r) => atriumServer.close(() => r()));
  base = `http://127.0.0.1:${port}`;
  const settings = atriumSettings({ ATRIUM_URL: base });

  const wikiUrl = await serve(async (url, auth) => {
    if (url.pathname === "/.well-known/atrium.json") return [200, manifests.wiki];
    if (url.pathname !== "/api/search") return [404, {}];
    try {
      // wiki accepts quantum-safe tokens only, checked against Atrium's published keys.
      const t = await verifyAtriumToken(settings, auth.replace(/^Bearer /, ""), {
        systemId: "wiki",
        scope: "search",
        algorithms: ["ML-DSA-65"],
      });
      seen.push(t);
      algs.push(decodeProtectedHeader(auth.replace(/^Bearer /, "")).alg!);
      return [200, { results: [{ title: `About ${url.searchParams.get("q")}` }] }];
    } catch (err) {
      return [401, { error: (err as Error).message }];
    }
  });
  manifests.wiki = {
    atrium: 1,
    id: "wiki",
    name: "Wiki",
    version: "1",
    baseUrl: wikiUrl,
    roles: [{ id: "reader" }],
    provides: [{ capability: "search@1", href: "/api/search" }],
    tokenSigning: ["ML-DSA-65"],
  } as Manifest;
  const deskUrl = await serve(async (url) =>
    url.pathname === "/.well-known/atrium.json" ? [200, manifests.desk] : [404, {}],
  );
  manifests.desk = {
    atrium: 1,
    id: "desk",
    name: "Desk",
    version: "1",
    baseUrl: deskUrl,
    auth: { oidc: { redirectUris: ["/callback"] } },
    requires: [{ capability: "search@1" }],
  } as Manifest;
  const otherUrl = await serve(async (url) =>
    url.pathname === "/.well-known/atrium.json" ? [200, manifests.other] : [404, {}],
  );
  manifests.other = {
    atrium: 1,
    id: "other",
    name: "Other",
    version: "1",
    baseUrl: otherUrl,
  } as Manifest;

  const kioskUrl = await serve(async (url) =>
    url.pathname === "/.well-known/atrium.json" ? [200, manifests.kiosk] : [404, {}],
  );
  manifests.kiosk = {
    atrium: 1,
    id: "kiosk",
    name: "Kiosk",
    version: "1",
    baseUrl: kioskUrl,
    requires: [{ capability: "search@1" }],
  } as Manifest;

  atrium = await buildApp({
    config: loadConfig({ ATRIUM_PUBLIC_URL: base, ATRIUM_REFRESH_MINUTES: "0", ATRIUM_ALLOW_HTTP: "1" }),
    db: await openDatabase(":memory:"),
  });
  await atrium.app.listen({ port, host: "127.0.0.1" });
  await admin("/api/setup", { email: "admin@example.com", name: "Admin", password: "correct horse battery" });
  csrf = (await admin("/api/session")).csrf;
  await addSystem(manifests.wiki);
  deskSecret = await addSystem(manifests.desk);
  await addSystem(manifests.other);
  await addSystem(manifests.kiosk);
  // kiosk uses the secret that follows from its connect token: remove the one addSystem created.
  await fetch(`${base}/api/admin/systems/kiosk/oidc/secret`, {
    method: "DELETE",
    headers: { cookie, "x-csrf-token": csrf },
  });
});

afterAll(async () => {
  await atrium.app.close();
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
});

const settingsWith = (secret: string) => atriumSettings({ ATRIUM_URL: base, ATRIUM_CLIENT_SECRET: secret });

describe("capability broker", () => {
  it("lets a system call a capability it requires, with a short-lived token the provider verifies", async () => {
    const desk = atriumClient(settingsWith(deskSecret), "desk");
    expect(await desk.providers("search@1")).toEqual([
      expect.objectContaining({ id: "wiki", href: "/api/search", scope: "search" }),
    ]);
    const res = await desk.call("search@1", { params: { q: "atrium" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ results: [{ title: "About atrium" }] });
    expect(seen.at(-1)).toMatchObject({
      subject: "desk",
      caller: "desk",
      capability: "search@1",
      scope: "search",
    });

    const audit = await admin("/api/admin/audit");
    expect(JSON.stringify(audit)).toContain("broker.token");
  });

  it("refuses a capability the caller's approved manifest does not require", async () => {
    const otherSecret = (await admin("/api/admin/systems/other/oidc/secret", {})).clientSecret;
    const other = atriumClient(settingsWith(otherSecret), "other");
    await expect(other.call("search@1")).rejects.toThrow(/does not list search@1 under "requires"/);
  });

  it("refuses a wrong client secret", async () => {
    const desk = atriumClient(settingsWith("atr_cs_wrong"), "desk");
    await expect(desk.token("search@1")).rejects.toThrow(/\(401\)/);
  });

  it("issues tokens the provider rejects for another audience or scope", async () => {
    const desk = atriumClient(settingsWith(deskSecret), "desk");
    const { token } = await desk.token("search@1");
    const settings = atriumSettings({ ATRIUM_URL: base });
    await expect(verifyAtriumToken(settings, token, { systemId: "desk" })).rejects.toThrow(/aud/);
    await expect(verifyAtriumToken(settings, token, { systemId: "wiki", scope: "admin" })).rejects.toThrow(
      /scope/,
    );
  });

  it("stops issuing tokens once the provider is disabled", async () => {
    await admin("/api/admin/systems/wiki/disable", {});
    const desk = atriumClient(settingsWith(deskSecret), "desk");
    await expect(desk.token("search@1")).rejects.toThrow(/No active system provides search@1/);
    await admin("/api/admin/systems/wiki/enable", {});
  });
});

describe("calls on behalf of a person", () => {
  it("passes the person and their roles in the provider, and refuses people without access", async () => {
    const people: Record<string, { id: string; password: string }> = {};
    for (const email of ["rita@example.com", "nora@example.com"]) {
      people[email] = await admin("/api/admin/users", { email, name: email.split("@")[0] });
    }
    await fetch(`${base}/api/admin/users/${people["rita@example.com"]!.id}/roles/wiki`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json", "x-csrf-token": csrf },
      body: JSON.stringify({ roles: ["reader"] }),
    });
    const desk = atriumClient(settingsWith(deskSecret), "desk");

    const tokenFor = async (email: string) => {
      const b = new Browser(base);
      await b.json("/api/login", { email, password: people[email]!.password });
      await setOwnPassword(b, people[email]!.password);
      return (await oidcTokens(b, base, "desk", deskSecret, `${manifests.desk!.baseUrl}/callback`))
        .access_token;
    };

    const res = await desk.call("search@1", {
      params: { q: "x" },
      onBehalfOf: await tokenFor("rita@example.com"),
    });
    expect(res.status).toBe(200);
    expect(seen.at(-1)).toMatchObject({
      caller: "desk",
      subject: people["rita@example.com"]!.id,
      person: { email: "rita@example.com", roles: ["reader"] },
    });

    await expect(desk.call("search@1", { onBehalfOf: await tokenFor("nora@example.com") })).rejects.toThrow(
      /nora@example.com has no access to Wiki/,
    );
    await expect(desk.call("search@1", { onBehalfOf: "not-a-token" })).rejects.toThrow(/\(401\)/);
  });
});

describe("one secret: the client secret follows from the connect token", () => {
  it("lets a system with only ATRIUM_URL and ATRIUM_CONNECT_TOKEN call capabilities", async () => {
    const settings = atriumSettings({ ATRIUM_URL: base, ATRIUM_CONNECT_TOKEN: kioskToken });
    expect(settings.clientSecretDerived).toBe(true);
    expect(await admin("/api/admin/systems/kiosk/oidc")).toMatchObject({ secretFromConnectToken: true });
    const res = await atriumClient(settings, "kiosk").call("search@1", { params: { q: "one" } });
    expect(res.status).toBe(200);
  });

  it("is per Atrium and is replaced by a created secret", async () => {
    const elsewhere = atriumSettings({
      ATRIUM_URL: "https://other-atrium.example.com",
      ATRIUM_CONNECT_TOKEN: kioskToken,
    });
    const here = atriumSettings({ ATRIUM_URL: base, ATRIUM_CONNECT_TOKEN: kioskToken });
    expect(elsewhere.clientSecret).not.toBe(here.clientSecret);
    // Another system's derived secret does not authenticate as kiosk.
    await expect(
      atriumClient(
        atriumSettings({ ATRIUM_URL: base, ATRIUM_CLIENT_SECRET: elsewhere.clientSecret }),
        "kiosk",
      ).providers("search@1"),
    ).rejects.toThrow(/\(401\)/);

    const created = (await admin("/api/admin/systems/kiosk/oidc/secret", {})).clientSecret as string;
    await expect(atriumClient(here, "kiosk").providers("search@1")).rejects.toThrow(/\(401\)/);
    expect(await atriumClient(settingsWith(created), "kiosk").providers("search@1")).toHaveLength(1);

    await fetch(`${base}/api/admin/systems/kiosk/oidc/secret`, {
      method: "DELETE",
      headers: { cookie, "x-csrf-token": csrf },
    });
    expect(await atriumClient(here, "kiosk").providers("search@1")).toHaveLength(1);
  });
});

describe("quantum-safe signing", () => {
  it("publishes both keys and signs ML-DSA-65 for a system that asks for it", async () => {
    const jwks = (await (await fetch(`${base}/.well-known/atrium-jwks.json`)).json()) as {
      keys: { kty: string; alg: string; priv?: string; d?: string }[];
    };
    expect(jwks.keys.map((k) => k.alg)).toEqual(["ML-DSA-65", "RS256"]);
    expect(jwks.keys.some((k) => k.priv || k.d)).toBe(false);
    // The OIDC provider's keys stay RS256, for sign-in libraries in other products.
    const oidc = (await (await fetch(`${base}/oidc/jwks`)).json()) as { keys: { kty: string }[] };
    expect(oidc.keys.every((k) => k.kty === "RSA")).toBe(true);

    algs.length = 0;
    const res = await atriumClient(settingsWith(deskSecret), "desk").call("search@1", {
      params: { q: "pq" },
    });
    expect(res.status).toBe(200);
    expect(algs).toEqual(["ML-DSA-65"]);
  });
});
