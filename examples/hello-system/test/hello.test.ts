import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { atriumSettings, validateManifest } from "@atrium/sdk";
import { startHello } from "../src/app.js";

let hello: Awaited<ReturnType<typeof startHello>>;
const auth = { authorization: "Bearer secret" };
let mcpAuth: Record<string, string>;

beforeAll(async () => {
  // Atrium's keys, for a token as its MCP gateway sends one.
  const { publicKey, privateKey } = await generateKeyPair("ML-DSA-65");
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: "ML-DSA-65", kid: "k" }] });
  hello = await startHello({
    token: "secret",
    atrium: atriumSettings({ ATRIUM_URL: "https://atrium.example.com" }),
    jwks,
  });
  const token = await new SignJWT({ scope: "mcp", client_id: "atrium" })
    .setProtectedHeader({ alg: "ML-DSA-65", typ: "at+jwt", kid: "k" })
    .setIssuer("https://atrium.example.com/oidc")
    .setAudience("hello")
    .setSubject("p1")
    .setExpirationTime("5m")
    .sign(privateKey);
  mcpAuth = { authorization: `Bearer ${token}` };
});
afterAll(() => hello.close());

describe("hello-system", () => {
  it("serves a valid manifest for its own URL", async () => {
    const res = await fetch(`${hello.url}/.well-known/atrium.json`);
    expect(res.status).toBe(200);
    const result = validateManifest(await res.json(), { manifestUrl: res.url });
    expect(result.issues).toEqual([]);
  });

  it("answers health without a token", async () => {
    expect(await (await fetch(`${hello.url}/api/health`)).json()).toEqual({ status: "ok", version: "0.1.0" });
  });

  it("lets only Atrium frame its page", async () => {
    const res = await fetch(`${hello.url}/`);
    expect(res.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'self' https://atrium.example.com",
    );
  });

  it("protects capabilities", async () => {
    expect((await fetch(`${hello.url}/api/greeting?name=Ada`)).status).toBe(401);
    expect(
      (await fetch(`${hello.url}/api/greeting?name=Ada`, { headers: { authorization: "Bearer wrong!" } }))
        .status,
    ).toBe(401);
    const res = await fetch(`${hello.url}/api/greeting?name=Ada`, { headers: auth });
    expect(await res.json()).toEqual({ greeting: "Hello, Ada!" });
  });

  it("provides search@1", async () => {
    const res = await fetch(`${hello.url}/api/atrium/search?q=gr`, { headers: auth });
    expect(await res.json()).toEqual({
      results: [{ title: "Greeting for Grace", url: "/?name=Grace", type: "greeting" }],
    });
  });

  it("offers its tools over MCP, only with a token from Atrium", async () => {
    const rpc = (body: unknown, headers: Record<string, string> = mcpAuth) =>
      fetch(`${hello.url}/mcp`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, {})).status).toBe(401);
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, auth)).status).toBe(401);
    const init = (await (
      await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })
    ).json()) as any;
    expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "hello" } });
    const list = (await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as any;
    expect(list.result.tools.map((t: any) => t.name)).toEqual(["greet"]);
    const call = (await (
      await rpc({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "greet", arguments: { name: "Ada" } },
      })
    ).json()) as any;
    expect(call.result.content).toEqual([{ type: "text", text: "Hello, Ada!" }]);
    const bad = (await (
      await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "greet", arguments: {} } })
    ).json()) as any;
    expect(bad.result).toMatchObject({ isError: true });
    expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
  });
});
