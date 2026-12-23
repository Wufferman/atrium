import { describe, expect, it } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readFileSync } from "node:fs";
import {
  namesAtrium,
  expandHref,
  isOwnedBy,
  labelText,
  manifestUrlFor,
  parseVersionedName,
  registry,
  resolveUrl,
  templateVariables,
  validateManifest,
  type Manifest,
} from "../src/index.js";
import { outdated } from "../scripts/generate.js";

const base: Manifest = {
  atrium: 1,
  id: "archlens",
  name: "archlens",
  version: "0.4.0",
  baseUrl: "https://archlens.example.com",
  atriumUrls: ["https://atrium.example.com"],
  health: "/api/health",
  roles: ["admin", { id: "viewer", label: { en: "Viewer", da: "Læser" } }],
  ui: {
    nav: [
      { label: "Architecture", path: "/" },
      { label: "Admin", path: "/admin", roles: ["admin"] },
    ],
  },
  provides: [
    { capability: "inventory.sbom@1", href: "/api/sbom" },
    { capability: "archlens.landscape@1", href: "/api/landscapes/{id}" },
  ],
  requires: [{ capability: "notify@1" }],
  events: { emits: ["archlens.landscape.changed@1"], subscribes: ["fathom.vulnerability.found@1"] },
  mcp: { url: "/mcp" },
};

const messages = (input: unknown, opts = {}) =>
  validateManifest(input, opts).issues.map((i) => `${i.severity} ${i.path}: ${i.message}`);

describe("namesAtrium", () => {
  it("compares origin and path, ignoring case and a trailing /", () => {
    const m = { atriumUrls: ["https://Atrium.example.com/"] };
    expect(namesAtrium(m, "https://atrium.example.com")).toBe(true);
    expect(namesAtrium(m, "https://atrium.example.com/other")).toBe(false);
    expect(namesAtrium(m, "https://atrium.evil.example")).toBe(false);
    expect(namesAtrium({}, "https://atrium.example.com")).toBe(false);
  });
});

describe("names", () => {
  it("parses versioned names", () => {
    expect(parseVersionedName("inventory.sbom@1")).toEqual({
      base: "inventory.sbom",
      major: 1,
      name: "inventory.sbom@1",
    });
    expect(parseVersionedName("search@12")?.major).toBe(12);
    for (const bad of ["Inventory@1", "inventory", "inventory@0", "a..b@1", "a.b@v1", "a.b@1.2"]) {
      expect(parseVersionedName(bad), bad).toBeNull();
    }
  });

  it("knows which names a system owns", () => {
    expect(isOwnedBy("archlens.code.pushed@1", "archlens")).toBe(true);
    expect(isOwnedBy("archlensx.code@1", "archlens")).toBe(false);
  });
});

describe("hrefs", () => {
  it("fills placeholders and appends other parameters as query", () => {
    expect(templateVariables("/api/{a}/x/{b}")).toEqual(["a", "b"]);
    const url = expandHref("https://h.example/app/", "/api/landscapes/{id}/sbom", {
      id: "a b",
      scope: "x",
      skip: undefined,
    });
    expect(url.href).toBe("https://h.example/app/api/landscapes/a%20b/sbom?scope=x");
    expect(() => expandHref("https://h.example", "/a/{id}", {})).toThrow(/Missing value/);
  });

  it("keeps the base path", () => {
    expect(resolveUrl("https://h.example/archlens", "/api").href).toBe("https://h.example/archlens/api");
    expect(manifestUrlFor("https://h.example").href).toBe("https://h.example/.well-known/atrium.json");
  });

  it("picks a label language", () => {
    expect(labelText({ en: "Viewer", da: "Læser" }, "da")).toBe("Læser");
    expect(labelText({ en: "Viewer" }, "de")).toBe("Viewer");
    expect(labelText("Plain", "da")).toBe("Plain");
  });
});

describe("validateManifest", () => {
  it("accepts a complete manifest", () => {
    const result = validateManifest(base, {
      manifestUrl: "https://archlens.example.com/.well-known/atrium.json",
    });
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.manifest?.id).toBe("archlens");
  });

  it("accepts the smallest manifest, with warnings about the Atrium it belongs to and health", () => {
    const minimal = { atrium: 1, id: "tiny", name: "Tiny", version: "1", baseUrl: "https://tiny.example" };
    expect(messages(minimal)).toEqual([
      "warning atriumUrls: name the Atrium this system belongs to (its ATRIUM_URL); until then no Atrium registers it",
      "warning health: declare a health endpoint so Atrium can show whether the system is up",
    ]);
  });

  it("reports shape errors with paths", () => {
    expect(
      messages({ ...base, atrium: 2, id: "Arch Lens", ui: { nav: [{ label: "", path: "x" }] } }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^error atrium: /),
        expect.stringMatching(/^error id: must be 2 to 32/),
        expect.stringMatching(/^error ui\.nav\[0\]\.path: must be a path/),
      ]),
    );
    expect(messages([])).toEqual(["error : the manifest must be a JSON object"]);
    expect(messages({ ...base, name: undefined })).toEqual(["error name: is required"]);
  });

  it("allows extensions but no other unknown fields", () => {
    expect(validateManifest({ ...base, "x-team": "platform" }).ok).toBe(true);
    expect(messages({ ...base, color: "red" })).toEqual([
      "error color: unknown field; extensions must start with x-",
    ]);
    expect(validateManifest({ ...base, ui: { nav: [], colour: "red" } }).ok).toBe(false);
  });

  it("enforces naming rules a schema cannot express", () => {
    expect(
      messages({
        ...base,
        id: "atrium",
        provides: [
          { capability: "inventory.sbom@1", href: "/a/{landscape}" },
          { capability: "risk.summary@1", href: "/b" },
          { capability: "inventory.sbom@1", href: "/c" },
        ],
        events: { emits: ["fathom.thing@1"] },
      }),
    ).toEqual(
      expect.arrayContaining([
        'error id: "atrium" is reserved by Atrium',
        "error provides: inventory.sbom@1 is provided twice",
        "error provides[0].href: {landscape} is not a parameter of inventory.sbom@1 (scope)",
        'error provides[1].capability: risk.summary@1 is not in the capability registry; use a registry name or one that starts with "atrium."',
        'error events.emits[0]: fathom.thing@1 must start with "atrium." (a system only emits its own events)',
      ]),
    );
  });

  it("checks references between fields", () => {
    const m = {
      ...base,
      ui: {
        nav: [
          { label: "A", path: "/", roles: ["owner"] },
          { label: "B", path: "/" },
        ],
      },
    };
    expect(messages(m)).toEqual(
      expect.arrayContaining([
        "error ui.nav: two items use the path /",
        'error ui.nav[0].roles: role "owner" is not declared in roles',
      ]),
    );
  });

  it("checks where the manifest came from", () => {
    expect(messages(base, { manifestUrl: "https://evil.example/.well-known/atrium.json" })).toEqual([
      "error baseUrl: the manifest is served from https://evil.example/.well-known/atrium.json, but baseUrl says it belongs at https://archlens.example.com/.well-known/atrium.json",
    ]);
  });

  it("warns about plain http outside local development and about required capabilities", () => {
    expect(messages({ ...base, baseUrl: "http://archlens.example.com" })).toEqual([
      "warning baseUrl: uses http; Atrium registers only https systems outside local development",
    ]);
    expect(validateManifest({ ...base, baseUrl: "http://localhost:3000" }).issues).toEqual([]);
    expect(messages({ ...base, requires: [{ capability: "notify@1", optional: false }] })).toEqual([
      "warning requires[0].optional: a required capability makes the system depend on others; prefer optional",
    ]);
  });
});

describe("registry", () => {
  it("ships the first capabilities", () => {
    expect(registry.list().map((c) => c.name)).toEqual([
      "audit@1",
      "health@1",
      "inventory.sbom@1",
      "notify@1",
      "search@1",
    ]);
    expect(registry.get("search@1")?.scope).toBe("search");
  });

  it("generated files are up to date", () => {
    expect(outdated()).toEqual([]);
  });

  it("the published JSON Schema agrees with the validator", () => {
    const ajv = new Ajv2020({ strict: false });
    addFormats.default(ajv);
    const schema = JSON.parse(
      readFileSync(new URL("../schema/manifest-1.schema.json", import.meta.url), "utf8"),
    );
    const check = ajv.compile(schema);
    expect(check(base), JSON.stringify(check.errors)).toBe(true);
    expect(check({ ...base, "x-team": "a" })).toBe(true);
    expect(check({ ...base, color: "red" })).toBe(false);
    expect(check({ ...base, id: "Bad Id" })).toBe(false);
  });
});
