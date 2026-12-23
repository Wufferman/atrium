import type { Manifest } from "@atrium/contract";

/** The demo Atrium's public URL, which the sample systems name in atriumUrls. */
export const DEMO_ATRIUM = "https://atrium.example.com";

/** Sample manifests for the browser demo. They follow the contract and pass `validateManifest`. */
const fathom: Manifest = {
  atrium: 1,
  id: "fathom",
  name: "Fathom",
  version: "2.4.0",
  description: "Information security management: risks, controls, documents and CVE watch.",
  baseUrl: "https://fathom.example.com",
  atriumUrls: [DEMO_ATRIUM],
  roles: [
    { id: "admin", label: "Administrator" },
    { id: "risk-owner", label: "Risk owner" },
    { id: "auditor", label: "Auditor" },
  ],
  auth: { oidc: { redirectUris: ["/auth/callback"] } },
  ui: {
    nav: [
      { label: { en: "Risks", da: "Risici" }, path: "/risks" },
      { label: { en: "Controls", da: "Kontroller" }, path: "/controls" },
      { label: { en: "Documents", da: "Dokumenter" }, path: "/documents" },
    ],
    settingsPath: "/settings",
  },
  provides: [
    { capability: "search@1", href: "/api/atrium/search" },
    { capability: "audit@1", href: "/api/atrium/audit" },
    { capability: "fathom.risk.summary@1", href: "/api/risks/summary", scope: "fathom:read" },
  ],
  requires: [{ capability: "inventory.sbom@1", description: "Software in use, for CVE watch." }],
  events: { emits: ["fathom.cve.matched@1", "fathom.risk.changed@1"] },
  mcp: { url: "/mcp" },
  health: "/api/health",
};

const archlensV1: Manifest = {
  atrium: 1,
  id: "archlens",
  name: "archlens",
  version: "1.8.2",
  description: "Architecture landscapes from code, infrastructure and Gitea.",
  baseUrl: "https://archlens.example.com",
  atriumUrls: [DEMO_ATRIUM],
  roles: ["admin", "architect", "viewer"],
  auth: { oidc: { redirectUris: ["/oidc/callback"] } },
  ui: {
    nav: [
      { label: "Landscape", path: "/" },
      { label: "Components", path: "/components" },
    ],
  },
  provides: [{ capability: "search@1", href: "/api/search" }],
  events: { emits: ["archlens.landscape.changed@1"] },
  health: "/healthz",
};

/** archlens after an upgrade: it now offers its software inventory and an MCP server, which need approval. */
const archlensV2: Manifest = {
  ...archlensV1,
  version: "1.9.0",
  ui: {
    nav: [
      { label: "Landscape", path: "/" },
      { label: "Components", path: "/components" },
      { label: "Services", path: "/services" },
    ],
  },
  provides: [
    { capability: "search@1", href: "/api/search" },
    {
      capability: "inventory.sbom@1",
      href: "/api/landscapes/sbom",
      description: "Detected services as CycloneDX.",
    },
  ],
  mcp: { url: "/mcp" },
};

const hello: Manifest = {
  atrium: 1,
  id: "hello",
  name: "Hello system",
  version: "0.1.0",
  description: "An example system that greets people.",
  baseUrl: "https://hello.example.com",
  atriumUrls: [DEMO_ATRIUM],
  icon: "hand",
  roles: [{ id: "viewer", label: { en: "Viewer", da: "Læser" } }],
  ui: { embed: "iframe", nav: [{ label: { en: "Hello", da: "Hej" }, path: "/", icon: "hand" }] },
  provides: [
    {
      capability: "hello.greeting@1",
      href: "/api/greeting",
      scope: "hello:read",
      description: "A greeting for a name.",
    },
    { capability: "search@1", href: "/api/atrium/search" },
  ],
  events: { emits: ["hello.greeted@1"] },
  health: "/api/health",
};

const wiki: Manifest = {
  atrium: 1,
  id: "wiki",
  name: "Team wiki",
  version: "3.2.1",
  description: "Pages, how-tos and runbooks.",
  baseUrl: "https://wiki.example.com",
  atriumUrls: [DEMO_ATRIUM],
  roles: ["editor", "reader"],
  ui: { nav: [{ label: "Wiki", path: "/" }] },
  provides: [{ capability: "search@1", href: "/search.json" }],
  requires: [{ capability: "notify@1" }],
  events: { subscribes: ["fathom.risk.changed@1"] },
  health: "/status",
};

const tickets: Manifest = {
  atrium: 1,
  id: "tickets",
  name: "Service desk",
  version: "5.0.0",
  description: "Requests and incidents.",
  baseUrl: "https://tickets.example.com",
  atriumUrls: [DEMO_ATRIUM],
  roles: ["agent", "requester"],
  ui: { embed: "link", nav: [{ label: "Tickets", path: "/queue" }] },
  provides: [{ capability: "search@1", href: "/api/search" }],
  events: { emits: ["tickets.incident.opened@1"], subscribes: ["fathom.cve.matched@1"] },
  mcp: { url: "/mcp" },
  health: "/health",
};

/** A system that belongs to another company's Atrium: the demo refuses to add it. */
const payroll: Manifest = {
  atrium: 1,
  id: "payroll",
  name: "Payroll",
  version: "2.3.0",
  description: "Another company's payroll system.",
  baseUrl: "https://payroll.other-company.example",
  atriumUrls: ["https://atrium.other-company.example"],
  health: "/health",
};

export const SAMPLE_SYSTEMS = { fathom, archlensV1, archlensV2, hello };

/** Systems the demo's "Add a system" can read, by origin. */
export const SAMPLE_URLS: Record<string, Manifest> = {
  [wiki.baseUrl]: wiki,
  [tickets.baseUrl]: tickets,
  [payroll.baseUrl]: payroll,
};
