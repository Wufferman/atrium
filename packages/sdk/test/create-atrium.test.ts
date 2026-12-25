import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { atriumSettings, createAtrium, defineManifest, type Manifest } from "../src/index.js";

const ATRIUM = "https://atrium.example.com";
const TOKEN = "atr_con_" + "k".repeat(40);
let jwks: ReturnType<typeof createLocalJWKSet>;
let key: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let publicKey: Awaited<ReturnType<typeof generateKeyPair>>["publicKey"];

const manifest: Manifest = defineManifest({
  atrium: 1,
  id: "shop",
  name: "Shop",
  version: "1.0.0",
  baseUrl: "https://shop.example.com",
  provides: [{ capability: "search@1", href: "/api/search" }],
  events: { subscribes: ["crm.customer.created@1"] },
  mcp: { url: "/mcp" },
});

beforeAll(async () => {
  const pair = await generateKeyPair("ML-DSA-65"); // what Atrium signs with by default
  key = pair.privateKey;
  publicKey = pair.publicKey;
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: "ML-DSA-65", kid: "k" }] });
});

const accessToken = (scope: string, person?: { email: string; roles: string[] }) =>
  new SignJWT({
    scope,
    client_id: "desk",
    cap: "search@1",
    ...(person ? { act: { sub: "desk" }, email: person.email, roles: person.roles } : {}),
  })
    .setProtectedHeader({ alg: "ML-DSA-65", typ: "at+jwt", kid: "k" })
    .setIssuer(`${ATRIUM}/oidc`)
    .setAudience("shop")
    .setSubject(person ? "p1" : "desk")
    .setExpirationTime("5m")
    .sign(key);

const signedEvent = async (event: object) => {
  const body = JSON.stringify(event);
  const jwt = await new SignJWT({
    body_sha256: createHash("sha256").update(body).digest("base64url"),
    event_id: (event as { id: string }).id,
    event_type: (event as { type: string }).type,
  })
    .setProtectedHeader({ alg: "ML-DSA-65", typ: "atrium-event+jwt", kid: "k" })
    .setIssuer(`${ATRIUM}/oidc`)
    .setAudience("shop")
    .setSubject("crm")
    .setExpirationTime("5m")
    .sign(key);
  return { body, authorization: `Bearer ${jwt}` };
};

const make = (extra: Partial<Parameters<typeof createAtrium>[0]> = {}) => {
  const seen: unknown[] = [];
  const atrium = createAtrium({
    manifest,
    settings: atriumSettings({ ATRIUM_URL: ATRIUM, ATRIUM_CONNECT_TOKEN: TOKEN }),
    jwks,
    log: () => {},
    onEvent: (e) => void seen.push(e),
    mcp: {
      tools: (who) => [
        {
          name: "whoami",
          description: "Who is asking.",
          inputSchema: { type: "object" },
          call: async () => who.person?.email ?? "nobody",
        },
      ],
    },
    ...extra,
  });
  return { atrium, seen };
};
const req = (path: string, init?: RequestInit) => new Request(`https://shop.example.com${path}`, init);

describe("createAtrium", () => {
  it("is inert without ATRIUM_URL", async () => {
    const atrium = createAtrium({ manifest, settings: atriumSettings({}), log: () => {} });
    expect(atrium.enabled).toBe(false);
    expect(await atrium.handle(req("/.well-known/atrium.json"))).toBeUndefined();
    expect(await atrium.emit("shop.sold@1")).toBeUndefined();
    await expect(atrium.authorize("Bearer x")).rejects.toThrow(/not configured/);
    expect(atrium.frameAncestors).toBe("'self'");
  });

  it("serves the manifest and the connect challenge, and leaves other requests alone", async () => {
    const { atrium } = make();
    expect(atrium.client).toBeDefined(); // the connect token gives the client secret
    const m = await atrium.handle(req("/.well-known/atrium.json"));
    expect(m?.status).toBe(200);
    expect(await m?.json()).toMatchObject({ id: "shop" });
    const c = await atrium.handle(
      req("/.well-known/atrium-confirm", {
        method: "POST",
        body: JSON.stringify({ atrium: ATRIUM, system: "shop", nonce: "n".repeat(20) }),
      }),
    );
    expect(await c?.json()).toEqual({ proof: expect.any(String) });
    expect(await atrium.handle(req("/api/search"))).toBeUndefined();
    expect(atrium.frameAncestors).toBe(`'self' ${ATRIUM}`);
  });

  it("verifies events before handing them over, and asks for a retry when handling fails", async () => {
    const { atrium, seen } = make();
    const event = { specversion: "1.0", id: "e1", type: "crm.customer.created@1", data: { name: "Ada" } };
    const { body, authorization } = await signedEvent(event);
    const ok = await atrium.handle(
      req("/api/atrium/events", { method: "POST", body, headers: { authorization } }),
    );
    expect(ok?.status).toBe(200);
    expect(seen).toEqual([expect.objectContaining({ id: "e1", sender: "crm", data: { name: "Ada" } })]);

    const tampered = await atrium.handle(
      req("/api/atrium/events", {
        method: "POST",
        body: body.replace("Ada", "Eve"),
        headers: { authorization },
      }),
    );
    expect(tampered?.status).toBe(401);
    const unsigned = await atrium.handle(req("/api/atrium/events", { method: "POST", body }));
    expect(unsigned?.status).toBe(401);

    const failing = make({ onEvent: () => Promise.reject(new Error("db down")) }).atrium;
    const retry = await failing.handle(
      req("/api/atrium/events", { method: "POST", body, headers: { authorization } }),
    );
    expect(retry?.status).toBe(500);
  });

  it("answers MCP only with an mcp token, as the person Atrium calls for", async () => {
    const { atrium } = make();
    const call = (token?: string) =>
      atrium.handle(
        req("/mcp", {
          method: "POST",
          headers: token ? { authorization: `Bearer ${token}` } : {},
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami" } }),
        }),
      );
    expect((await call())?.status).toBe(401);
    expect((await call(await accessToken("search")))?.status).toBe(401);
    const r = await call(await accessToken("mcp", { email: "ada@example.com", roles: ["clerk"] }));
    expect(JSON.stringify(await r?.json())).toContain("ada@example.com");
    expect((await atrium.handle(req("/mcp")))?.status).toBe(405);
  });

  it("authorizes a capability endpoint with the capability's scope", async () => {
    const { atrium } = make();
    expect(await atrium.authorize(`Bearer ${await accessToken("search")}`, "search@1")).toMatchObject({
      caller: "desk",
    });
    await expect(atrium.authorize(`Bearer ${await accessToken("mcp")}`, "search@1")).rejects.toThrow(/scope/);
    await expect(atrium.authorize(undefined, "search@1")).rejects.toThrow(/bearer token/);
  });

  it("works as Node middleware, before any body parser", async () => {
    const { atrium, seen } = make();
    const server = createServer(async (req, res) => {
      if (await atrium.node(req, res)) return;
      res.writeHead(200).end("the system's own");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(await (await fetch(`${base}/.well-known/atrium.json`)).json()).toMatchObject({ id: "shop" });
      expect(await (await fetch(`${base}/anything`)).text()).toBe("the system's own");
      const { body, authorization } = await signedEvent({
        id: "e2",
        type: "crm.customer.created@1",
        data: {},
      });
      const r = await fetch(`${base}/api/atrium/events`, {
        method: "POST",
        body,
        headers: { authorization },
      });
      expect(r.status).toBe(200);
      expect(seen).toHaveLength(1);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("quantum-safe tokens (ML-DSA-65)", () => {
  it("accepts only ML-DSA-65 by default, and RS256 only where the manifest lists it", async () => {
    const rs = await generateKeyPair("RS256");
    const keys = createLocalJWKSet({
      keys: [
        { ...(await exportJWK(publicKey)), alg: "ML-DSA-65", kid: "k" },
        { ...(await exportJWK(rs.publicKey)), alg: "RS256", kid: "rs" },
      ],
    });
    const rsToken = await new SignJWT({ scope: "search", client_id: "desk", cap: "search@1" })
      .setProtectedHeader({ alg: "RS256", typ: "at+jwt", kid: "rs" })
      .setIssuer(`${ATRIUM}/oidc`)
      .setAudience("shop")
      .setSubject("desk")
      .setExpirationTime("5m")
      .sign(rs.privateKey);
    const byDefault = make({ jwks: keys }).atrium;
    expect(await byDefault.authorize(`Bearer ${await accessToken("search")}`, "search@1")).toMatchObject({
      caller: "desk",
    });
    // An RS256 token, even a valid one, is refused unless the manifest lists RS256.
    await expect(byDefault.authorize(`Bearer ${rsToken}`, "search@1")).rejects.toThrow(/alg/);
    const withRsa = createAtrium({
      manifest: defineManifest({ ...manifest, tokenSigning: ["ML-DSA-65", "RS256"] }),
      settings: atriumSettings({ ATRIUM_URL: ATRIUM }),
      jwks: keys,
      log: () => {},
    });
    expect(await withRsa.authorize(`Bearer ${rsToken}`, "search@1")).toMatchObject({ caller: "desk" });
  });
});
