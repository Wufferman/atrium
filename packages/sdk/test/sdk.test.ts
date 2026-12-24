import { describe, expect, it, vi } from "vitest";
import {
  confirmProof,
  confirmResponse,
  connectTokenHash,
  atriumClient,
  atriumSettings,
  defineManifest,
  frameAncestors,
  ManifestError,
  manifestResponse,
} from "../src/index.js";

const manifest = {
  atrium: 1,
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  baseUrl: "https://demo.example",
  health: "/health",
} as const;

describe("defineManifest", () => {
  it("returns a valid manifest unchanged", () => {
    expect(defineManifest(manifest)).toBe(manifest);
  });

  it("throws a readable error for an invalid manifest", () => {
    expect(() => defineManifest({ ...manifest, id: "Demo App" })).toThrow(ManifestError);
    expect(() => defineManifest({ ...manifest, id: "Demo App" })).toThrow(/- id: must be 2 to 32/);
  });

  it("reports warnings", () => {
    const onWarning = vi.fn();
    const { health: _h, ...noHealth } = manifest;
    defineManifest(noHealth, { onWarning });
    expect(onWarning).toHaveBeenCalledWith(expect.objectContaining({ path: "health" }));
  });

  it("serves it as JSON", () => {
    const res = manifestResponse(manifest);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(JSON.parse(res.body)).toEqual(manifest);
  });
});

describe("atriumSettings", () => {
  it("is off without ATRIUM_URL", () => {
    expect(atriumSettings({})).toEqual({ enabled: false });
    expect(frameAncestors(atriumSettings({}))).toBe("'self'");
  });

  it("reads the URL and connect token", () => {
    const s = atriumSettings({ ATRIUM_URL: "https://atrium.example.com/", ATRIUM_CONNECT_TOKEN: " t " });
    expect(s).toMatchObject({ enabled: true, origin: "https://atrium.example.com", connectToken: "t" });
    expect(frameAncestors(s)).toBe("'self' https://atrium.example.com");
  });

  it("rejects a typo or plain http", () => {
    expect(() => atriumSettings({ ATRIUM_URL: "atrium.example.com" })).toThrow(/not a URL/);
    expect(() => atriumSettings({ ATRIUM_URL: "http://atrium.example.com" })).toThrow(/https/);
    expect(atriumSettings({ ATRIUM_URL: "http://localhost:4000" }).enabled).toBe(true);
    expect(atriumSettings({ ATRIUM_URL: "http://atrium.localhost:4000" }).enabled).toBe(true);
  });
});

describe("confirmResponse", () => {
  const settings = atriumSettings({
    ATRIUM_URL: "https://atrium.example.com",
    ATRIUM_CONNECT_TOKEN: "atr_con_x",
  });
  const challenge = { atrium: "https://atrium.example.com/", system: "wiki", nonce: "0123456789abcdef" };

  it("proves the token to its own Atrium only", async () => {
    const ok = await confirmResponse(settings, { id: "wiki" }, challenge);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body).proof).toBe(
      await confirmProof(await connectTokenHash("atr_con_x"), challenge),
    );
    expect(ok.body).not.toContain("atr_con_x");

    expect(
      (
        await confirmResponse(
          settings,
          { id: "wiki" },
          { ...challenge, atrium: "https://atrium.evil.example" },
        )
      ).status,
    ).toBe(403);
    expect((await confirmResponse(settings, { id: "wiki" }, { ...challenge, system: "other" })).status).toBe(
      400,
    );
    expect((await confirmResponse(settings, { id: "wiki" }, { ...challenge, nonce: "short" })).status).toBe(
      400,
    );
    expect(
      (
        await confirmResponse(
          atriumSettings({ ATRIUM_URL: "https://atrium.example.com" }),
          { id: "wiki" },
          challenge,
        )
      ).status,
    ).toBe(404);
  });
});

describe("atriumClient.notify", () => {
  it("posts to Atrium's notify@1 with the system's credentials", async () => {
    const seen: { url: string; auth: string; body: unknown }[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      seen.push({
        url: String(url),
        auth: (init.headers as Record<string, string>).authorization!,
        body: JSON.parse(String(init.body)),
      });
      return new Response(JSON.stringify({ accepted: true, id: "n1" }), { status: 200 });
    }) as unknown as typeof fetch;
    const settings = atriumSettings({
      ATRIUM_URL: "https://atrium.example.com",
      ATRIUM_CLIENT_SECRET: "s3cret",
    });
    const r = await atriumClient(settings, "fathom", { fetch: fake }).notify({
      title: "CVE-1 in openssl",
      severity: "high",
      link: "/vulnerabilities",
    });
    expect(r).toEqual({ accepted: true, id: "n1" });
    expect(seen[0]).toEqual({
      url: "https://atrium.example.com/api/capabilities/notify",
      auth: `Basic ${Buffer.from("fathom:s3cret").toString("base64")}`,
      body: { title: "CVE-1 in openssl", severity: "high", link: "/vulnerabilities" },
    });
  });
});

describe("mcpServer annotations", () => {
  it("lists a tool's annotations", async () => {
    const { mcpServer } = await import("../src/index.js");
    const s = mcpServer({
      name: "t",
      version: "1",
      tools: [
        {
          name: "list",
          description: "List.",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
          call: () => "[]",
        },
      ],
    });
    const r = await s.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }, {});
    expect(JSON.parse(r.body).result.tools[0].annotations).toEqual({ readOnlyHint: true });
  });
});

describe("the client secret that follows from the connect token", () => {
  it("is what Atrium computes from the stored hash, and ATRIUM_CLIENT_SECRET wins over it", async () => {
    const { clientSecretFromConnectToken, connectTokenHash } = await import("@atrium/contract");
    const token = "atr_con_" + "x".repeat(40);
    const s = atriumSettings({ ATRIUM_URL: "https://atrium.example.com/", ATRIUM_CONNECT_TOKEN: token });
    expect(s.clientSecretDerived).toBe(true);
    expect(s.clientSecret).toBe(
      await clientSecretFromConnectToken(await connectTokenHash(token), "https://ATRIUM.example.com"),
    );
    const set = atriumSettings({
      ATRIUM_URL: "https://atrium.example.com",
      ATRIUM_CONNECT_TOKEN: token,
      ATRIUM_CLIENT_SECRET: "atr_cs_set",
    });
    expect(set).toMatchObject({ clientSecret: "atr_cs_set" });
    expect(set.clientSecretDerived).toBeUndefined();
  });
});
