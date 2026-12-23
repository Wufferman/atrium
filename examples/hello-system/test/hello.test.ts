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
});
