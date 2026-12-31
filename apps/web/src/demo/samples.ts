import type { Manifest } from "@atrium/contract";

/** Sample manifests for the browser demo. They follow the contract and pass `validateManifest`. */
const fathom: Manifest = {
  atrium: 1,
  id: "fathom",
  name: "Fathom",
  version: "2.4.0",
  description: "Information security management: risks, controls, documents and CVE watch.",
  baseUrl: "https://fathom.example.com",
  roles: [
    { id: "admin", label: "Administrator" },
    { id: "risk-owner", label: "Risk owner" },
    { id: "auditor", label: "Auditor" },
  ],
  auth: { oidc: { redirectUris: ["/auth/callback"] } },
  ui: {
    nav: [
      { label: { en: "Dashboard", da: "Overblik" }, path: "/" },
      { label: { en: "Risks", da: "Risici" }, path: "/risks" },
      { label: { en: "Assets", da: "Aktiver" }, path: "/assets" },
      { label: { en: "Documents", da: "Dokumenter" }, path: "/documents" },
      { label: { en: "Statement of Applicability", da: "Anvendelseserklæring" }, path: "/soa" },
    ],
    settingsPath: "/settings",
  },
  provides: [
    { capability: "search@1", href: "/api/atrium/search" },
    { capability: "attention@1", href: "/api/atrium/attention" },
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
  roles: ["admin", "architect", "viewer"],
  auth: { oidc: { redirectUris: ["/oidc/callback"] } },
  ui: {
    nav: [
      { label: "Home", path: "/" },
      { label: "Landscapes", path: "/landscapes" },
      { label: "Map", path: "/map" },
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
      { label: "Home", path: "/" },
      { label: "Landscapes", path: "/landscapes" },
      { label: "Map", path: "/map" },
      { label: "Connections", path: "/connections" },
    ],
  },
  provides: [
    { capability: "search@1", href: "/api/search" },
    { capability: "attention@1", href: "/api/attention" },
    {
      capability: "inventory.sbom@1",
      href: "/api/landscapes/sbom",
      description: "Detected services as CycloneDX.",
    },
  ],
  mcp: { url: "/mcp" },
};

/** Watchkeeper: checks, alerts, on-call and status pages; monitors come from archlens's services. */
const watchkeeper: Manifest = {
  atrium: 1,
  id: "watchkeeper",
  name: "Watchkeeper",
  version: "0.1.0",
  description: "Uptime checks, alerts, on-call, incidents and status pages.",
  baseUrl: "https://watchkeeper.example.com",
  icon: "mdi:heart-pulse",
  roles: [
    { id: "admin", label: "Administrator" },
    { id: "responder", label: "Responder" },
    { id: "viewer", label: "Viewer" },
  ],
  auth: { oidc: { redirectUris: ["/api/sso/callback"], roleClaim: "roles" } },
  ui: {
    embed: "iframe",
    nav: [
      { label: { en: "Overview", da: "Overblik" }, path: "/" },
      { label: { en: "Incidents", da: "Hændelser" }, path: "/incidents" },
      { label: { en: "On-call", da: "Vagtplan" }, path: "/oncall" },
      { label: { en: "Status pages", da: "Statussider" }, path: "/pages" },
      { label: { en: "Reports", da: "Rapporter" }, path: "/reports" },
    ],
    settingsPath: "/settings",
  },
  provides: [{ capability: "uptime.status@1", href: "/api/atrium/uptime" }],
  requires: [
    {
      capability: "inventory.services@1",
      optional: true,
      description: "Services to watch, with their dependencies.",
    },
    { capability: "incident.create@1", optional: true, description: "Records incidents in the ISMS." },
    { capability: "notify@1", optional: true, description: "Alerts through Atrium's channels." },
  ],
  events: {
    emits: [
      "watchkeeper.monitor.down@1",
      "watchkeeper.monitor.up@1",
      "watchkeeper.incident.opened@1",
      "watchkeeper.incident.resolved@1",
    ],
  },
  mcp: { url: "/mcp" },
  health: "/api/health",
};

const hello: Manifest = {
  atrium: 1,
  id: "hello",
  name: "Hello system",
  version: "0.1.0",
  description: "An example system that greets people.",
  baseUrl: "https://hello.example.com",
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
    { capability: "attention@1", href: "/api/atrium/attention" },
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
  health: "/health",
};

export const SAMPLE_SYSTEMS = { fathom, archlensV1, archlensV2, watchkeeper, hello };

/** Systems the demo's "Add a system" can read, by origin. */
export const SAMPLE_URLS: Record<string, Manifest> = {
  [wiki.baseUrl]: wiki,
  [tickets.baseUrl]: tickets,
  [payroll.baseUrl]: payroll,
};

/**
 * Systems with a public in-browser demo of their own: the Atrium demo frames those instead of a stand-in page.
 * Fathom and archlens use hash routes on GitHub Pages, so a page's path goes after "#"; Watchkeeper uses paths.
 */
export const LIVE_DEMOS: Record<string, string> = {
  fathom: "https://wufferman.github.io/fathom/#",
  archlens: "https://wufferman.github.io/archlens/#",
  watchkeeper: "https://wufferman.github.io/watchkeeper",
};
