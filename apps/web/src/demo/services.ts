/** Demo data for notifications, search, status and the audit timeline. Kept in memory: a reload starts over. */
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const notifications = [
  {
    id: "n4",
    system: "fathom",
    systemName: "Fathom",
    title: "CVE-2026-31337 affects api-gateway",
    body: "openssl 3.0.7 in the production landscape. Severity high; a fix is available in 3.0.15.",
    severity: "high" as const,
    link: "https://fathom.example.com/risks",
    appPath: "/apps/fathom/risks",
    createdAt: ago(4),
    readAt: null as string | null,
  },
  {
    id: "n3",
    system: "archlens",
    systemName: "archlens",
    title: "New component discovered: redis",
    body: "Found in Gitea repository shop/infra, deployed to production.",
    severity: "info" as const,
    link: "https://archlens.example.com/landscapes",
    appPath: "/apps/archlens/landscapes",
    createdAt: ago(7),
    readAt: null as string | null,
  },
  {
    id: "n2",
    system: "fathom",
    systemName: "Fathom",
    title: "Risk review due: Phishing against finance team",
    body: "Review date Jan 4. You are the risk owner.",
    severity: "medium" as const,
    link: "https://fathom.example.com/risks",
    appPath: "/apps/fathom/risks",
    createdAt: ago(60 * 5),
    readAt: ago(60 * 4),
  },
  {
    id: "n1",
    system: "fathom",
    systemName: "Fathom",
    title: "Statement of Applicability approved",
    body: null,
    severity: "low" as const,
    link: null,
    appPath: null,
    createdAt: ago(60 * 30),
    readAt: ago(60 * 29),
  },
];

const RECORDS: Record<string, { title: string; snippet: string; type: string; path: string }[]> = {
  fathom: [
    {
      title: "Unpatched OpenSSL in archlens landscape",
      snippet: "Risk R-21 · High · Mitigate · Owner Anna Berg",
      type: "risk",
      path: "/risks",
    },
    {
      title: "A.8.8 Management of technical vulnerabilities",
      snippet: "Control · Implemented · Evidence: patch reports",
      type: "control",
      path: "/soa",
    },
    {
      title: "Phishing against finance team",
      snippet: "Risk R-12 · High · Mitigate",
      type: "risk",
      path: "/risks",
    },
    {
      title: "Information security policy",
      snippet: "Document · v4 · Approved Dec 2",
      type: "document",
      path: "/documents",
    },
    {
      title: "Backup and restore procedure",
      snippet: "Document · v2 · Review due Feb 1",
      type: "document",
      path: "/documents",
    },
  ],
  archlens: [
    {
      title: "api-gateway",
      snippet: "Component · production · openssl 3.0.7, nginx 1.25",
      type: "component",
      path: "/landscapes",
    },
    {
      title: "Payments",
      snippet: "Service · production · depends on PostgreSQL, Redis",
      type: "service",
      path: "/",
    },
    { title: "PostgreSQL", snippet: "Component · production · 16.2", type: "component", path: "/landscapes" },
    { title: "Web shop", snippet: "Service · production · public", type: "service", path: "/" },
  ],
};

export function search(q: string, visible: string[]) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const names: Record<string, string> = { fathom: "Fathom", archlens: "archlens" };
  return Object.entries(RECORDS)
    .filter(([id]) => visible.includes(id))
    .map(([id, records], i) => ({
      system: id,
      name: names[id]!,
      ms: 38 + i * 51,
      results: records
        .filter((r) => words.every((w) => `${r.title} ${r.snippet} ${r.type}`.toLowerCase().includes(w)))
        .map((r) => ({
          title: r.title,
          snippet: r.snippet,
          type: r.type,
          url: `https://${id}.example.com${r.path}`,
          appPath: `/apps/${id}${r.path}`,
        })),
    }));
}

type Health = "ok" | "degraded" | "down";
const hours = (pattern: Partial<Record<number, Health>>): (Health | null)[] =>
  Array.from({ length: 24 }, (_, i) => pattern[i] ?? "ok");

export function status(active: { id: string; name: string; version: string; health?: string }[]) {
  const sample: Record<string, object> = {
    fathom: { status: "ok", detail: null, ms: 84, avgMs: 91, uptime: 100, hours: hours({}) },
    archlens: {
      status: "degraded",
      detail: "gitea: degraded (sync 40 minutes behind)",
      ms: 412,
      avgMs: 160,
      uptime: 100,
      hours: hours({ 21: "degraded", 22: "degraded", 23: "degraded" }),
    },
    hello: { status: "ok", detail: null, ms: 12, avgMs: 14, uptime: 97.9, hours: hours({ 9: "down" }) },
    wiki: { status: "ok", detail: null, ms: 140, avgMs: 133, uptime: 100, hours: hours({}) },
  };
  return active.map((m) => ({
    id: m.id,
    name: m.name,
    version: m.version,
    monitored: !!m.health,
    checkedAt: ago(0.5),
    ...(sample[m.id] ?? {
      status: null,
      detail: null,
      ms: null,
      avgMs: null,
      uptime: null,
      hours: hours({}),
    }),
  }));
}

export const systemAudit = [
  {
    system: "fathom",
    id: "f-981",
    at: ago(3),
    action: "risk.update",
    actor: "Anna Berg",
    target: "risk: R-21",
    outcome: "success",
  },
  {
    system: "archlens",
    id: "a-1204",
    at: ago(7),
    action: "landscape.sync",
    actor: "gitea",
    target: "landscape: production",
    outcome: "success",
  },
  {
    system: "fathom",
    id: "f-980",
    at: ago(26),
    action: "document.approve",
    actor: "Mads Holm",
    target: "document: Information security policy",
    outcome: "success",
  },
  {
    system: "archlens",
    id: "a-1203",
    at: ago(55),
    action: "component.delete",
    actor: "Sara Lind",
    target: "component: legacy-ftp",
    outcome: "failure",
  },
  {
    system: "fathom",
    id: "f-979",
    at: ago(60 * 3),
    action: "login",
    actor: "Anna Berg",
    target: null,
    outcome: "success",
  },
].map((e) => ({ ...e, details: null }));

export const mcpSystems = [
  {
    id: "fathom",
    name: "Fathom",
    tools: [
      { name: "fathom__list_risks", description: "List risks, filtered by status, owner or level." },
      { name: "fathom__get_risk", description: "One risk with its treatments, controls and history." },
      { name: "fathom__create_task", description: "Create a task, for example to treat a risk." },
      { name: "fathom__cve_watch", description: "Open CVEs affecting your components, by severity." },
    ],
  },
  {
    id: "archlens",
    name: "archlens",
    tools: [
      { name: "archlens__search_components", description: "Find components by name, technology or version." },
      { name: "archlens__dependencies", description: "What a service depends on, and what depends on it." },
      {
        name: "archlens__landscape_summary",
        description: "Services, components and environments in a landscape.",
      },
    ],
  },
];
