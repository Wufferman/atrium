import { describe, expect, it, vi } from "vitest";
import {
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

  it("reads the URL and registration token", () => {
    const s = atriumSettings({ ATRIUM_URL: "https://atrium.example.com/", ATRIUM_REGISTRATION_TOKEN: " t " });
    expect(s).toMatchObject({ enabled: true, origin: "https://atrium.example.com", registrationToken: "t" });
    expect(frameAncestors(s)).toBe("'self' https://atrium.example.com");
  });

  it("rejects a typo or plain http", () => {
    expect(() => atriumSettings({ ATRIUM_URL: "atrium.example.com" })).toThrow(/not a URL/);
    expect(() => atriumSettings({ ATRIUM_URL: "http://atrium.example.com" })).toThrow(/https/);
    expect(atriumSettings({ ATRIUM_URL: "http://localhost:4000" }).enabled).toBe(true);
  });
});
