import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { atriumSettings, validateManifest } from "@atrium/sdk";
import { startHello } from "../src/app.js";

let hello: Awaited<ReturnType<typeof startHello>>;
const auth = { authorization: "Bearer secret" };

beforeAll(async () => {
  hello = await startHello({
    token: "secret",
    atrium: atriumSettings({ ATRIUM_URL: "https://atrium.example.com" }),
  });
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

  it("offers its tools over MCP, only with a token", async () => {
    const rpc = (body: unknown, headers: Record<string, string> = auth) =>
      fetch(`${hello.url}/mcp`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, {})).status).toBe(401);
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
