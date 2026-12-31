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

/** What the demo's systems say needs attention, for the ones this person may use. */
export function attention(visible: string[]) {
  const all = [
    {
      system: "watchkeeper",
      name: "Watchkeeper",
      title: "Checkout API is down",
      detail: "HTTP 503 from 2 of 2 locations for 14 minutes",
      severity: "critical",
      path: "/incidents",
    },
    {
      system: "fathom",
      name: "Fathom",
      title: "CVE-2026-1183 affects openssl 3.0.7",
      detail: "Critical, used by api-gateway",
      severity: "high",
      path: "/vulnerabilities",
    },
    {
      system: "fathom",
      name: "Fathom",
      title: "2 tasks are overdue",
      detail: "Review access rights, Restore test",
      severity: "medium",
      path: "/tasks",
    },
    {
      system: "archlens",
      name: "archlens",
      title: "Retail Group: 3 boxes are out of date with the code",
      detail: "Cart Service, Product API, Search Indexer",
      severity: "low",
      path: "/landscapes",
    },
  ];
  return {
    items: all
      .filter((i) => visible.includes(i.system))
      .map(({ path, ...i }) => ({ ...i, url: null, appPath: `/apps/${i.system}${path}` })),
  };
}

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
interface Check {
  at: string;
  status: Health;
  ms: number | null;
  detail: string | null;
}

/** Made-up incidents per system: [status, from hours ago, to hours ago (0: still going), detail]. */
const INCIDENTS: Record<string, [Health, number, number, string][]> = {
  archlens: [
    ["degraded", 2.6, 0, "gitea: degraded (sync 40 minutes behind)"],
    ["degraded", 70, 68.5, "database: degraded (slow queries)"],
  ],
  hello: [["down", 15.2, 14.7, "no answer in 5 s"]],
  fathom: [["down", 101, 100.6, "answered 502"]],
};
const BASE_MS: Record<string, number> = { fathom: 88, archlens: 150, hello: 13, wiki: 135 };

/** Checks every 10 minutes for 7 days, oldest first, the same for every visit within a minute. */
function checksOf(id: string): Check[] {
  if (!(id in BASE_MS)) return [];
  const step = 10 * 60_000;
  const end = Math.floor(Date.now() / 60_000) * 60_000;
  const out: Check[] = [];
  for (let t = end - 7 * 86400_000; t <= end; t += step) {
    const hAgo = (end - t) / 3600_000;
    const hit = (INCIDENTS[id] ?? []).find(([, from, to]) => hAgo <= from && hAgo >= to);
    const wobble = Math.round(BASE_MS[id]! * (0.8 + 0.4 * Math.abs(Math.sin(t / 3_700_000))));
    out.push({
      at: new Date(t).toISOString(),
      status: hit?.[0] ?? "ok",
      ms: hit?.[0] === "down" ? null : hit ? wobble * 3 : wobble,
      detail: hit?.[3] ?? null,
    });
  }
  return out;
}

const RANGES = { "24h": { buckets: 24, hours: 1 }, "7d": { buckets: 28, hours: 6 } } as const;
type Range = keyof typeof RANGES;
const rank = { ok: 0, degraded: 1, down: 2 } as const;

export function status(
  active: { id: string; name: string; version: string; health?: string }[],
  range: Range,
) {
  const r = RANGES[range] ?? RANGES["24h"];
  const bucketMs = r.hours * 3600_000;
  const since = Date.now() - r.buckets * bucketMs;
  return active.map((m) => {
    const mine = checksOf(m.id).filter((c) => Date.parse(c.at) >= since);
    const last = mine.at(-1);
    const timed = mine.filter((c) => c.ms !== null);
    return {
      id: m.id,
      name: m.name,
      version: m.version,
      monitored: !!m.health,
      status: last?.status ?? null,
      detail: last?.detail ?? null,
      checkedAt: last?.at ?? null,
      ms: last?.ms ?? null,
      avgMs: timed.length ? Math.round(timed.reduce((s, c) => s + c.ms!, 0) / timed.length) : null,
      uptime: mine.length
        ? Math.round((mine.filter((c) => c.status !== "down").length / mine.length) * 1000) / 10
        : null,
      hours: Array.from({ length: r.buckets }, (_, i) => {
        const from = since + i * bucketMs;
        const inIt = mine.filter((c) => Date.parse(c.at) >= from && Date.parse(c.at) < from + bucketMs);
        return inIt.length
          ? inIt.reduce<Health>((w, c) => (rank[c.status] > rank[w] ? c.status : w), "ok")
          : null;
      }),
      bucketHours: r.hours,
    };
  });
}

export function statusHistory(m: { id: string; name: string; health?: string }, range: Range) {
  const r = RANGES[range] ?? RANGES["24h"];
  const since = Date.now() - r.buckets * r.hours * 3600_000;
  const checks = checksOf(m.id).filter((c) => Date.parse(c.at) >= since);
  const incidents: {
    status: Health;
    from: string;
    to: string | null;
    detail: string | null;
    checks: number;
  }[] = [];
  for (const c of checks) {
    const open = incidents.at(-1);
    if (c.status === "ok") {
      if (open && open.to === null) open.to = c.at;
      continue;
    }
    if (open && open.to === null && open.status === c.status) open.checks++;
    else {
      if (open && open.to === null) open.to = c.at;
      incidents.push({ status: c.status, from: c.at, to: null, detail: c.detail, checks: 1 });
    }
  }
  return { id: m.id, name: m.name, monitored: !!m.health, checks, incidents: incidents.reverse() };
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

/** Two sample automations, and a simulated run that shows what each step would give. */
export function sampleAutomations() {
  return [
    {
      id: "a-cve",
      name: "Critical CVEs: tell security and open a task",
      enabled: true,
      trigger: { type: "event", event: "fathom.cve.matched@1", source: "fathom" },
      steps: [
        { type: "condition", left: "{{event.data.severity}}", op: "equals", right: "critical" },
        {
          type: "tool",
          tool: "archlens__dependencies",
          arguments: { component: "{{event.data.component}}" },
        },
        {
          type: "code",
          code: "// Which services are hit, from archlens's answer.\nconst services = input.steps[1].json.dependents.map((d) => d.name);\nreturn { services, summary: `${input.event.data.cve} affects ${services.join(', ')}` };",
        },
        {
          type: "notify",
          title: "Critical: {{event.data.cve}} in {{event.data.component}}",
          body: "{{steps.2.result.summary}}",
          severity: "critical",
          audience: { system: "fathom", roles: ["admin", "risk-owner"] },
        },
        {
          type: "tool",
          tool: "fathom__create_task",
          arguments: { title: "Patch {{event.data.component}} ({{event.data.cve}})", due: "7d" },
        },
      ],
      lastRunAt: ago(4),
      lastStatus: "succeeded",
    },
    {
      id: "a-weekly",
      name: "Weekly landscape summary",
      enabled: true,
      trigger: { type: "schedule", minutes: 10080 },
      steps: [
        { type: "tool", tool: "archlens__landscape_summary", arguments: { landscape: "production" } },
        {
          type: "notify",
          title: "This week in production",
          body: "{{steps.0.text}}",
          severity: "info",
        },
      ],
      lastRunAt: ago(60 * 24 * 2),
      lastStatus: "succeeded",
    },
  ];
}

const SAMPLE_OUTPUT: Record<string, unknown> = {
  condition: { passed: true, left: "critical", right: "critical" },
  tool: {
    text: '{"dependents":[{"name":"Payments"},{"name":"Web shop"}]}',
    json: { dependents: [{ name: "Payments" }, { name: "Web shop" }] },
  },
  code: {
    result: { services: ["Payments", "Web shop"], summary: "CVE-2026-31337 affects Payments, Web shop" },
    logs: [],
  },
  notify: { notified: 3 },
  capability: { results: [] },
};

const TOOL_OUTPUT: Record<string, unknown> = {
  fathom__create_task: {
    text: '{"id":"T-112","url":"/tasks/T-112"}',
    json: { id: "T-112", url: "/tasks/T-112" },
  },
  archlens__landscape_summary: {
    text: "Production: 14 services, 61 components; 3 new this week (redis, keycloak 24, nginx 1.27).",
    json: null,
  },
};

const SAMPLE_EVENTS: Record<string, unknown> = {
  "fathom.cve.matched@1": {
    id: "e-81f2",
    type: "fathom.cve.matched@1",
    source: "fathom",
    subject: "openssl",
    time: ago(4),
    data: {
      cve: "CVE-2026-31337",
      severity: "critical",
      component: "openssl",
      version: "3.0.13",
      score: 9.8,
    },
  },
};

export function simulateRun(steps: { type: string; tool?: string }[], trigger: string, event?: string) {
  return {
    id: `r${Date.now()}`,
    startedAt: new Date().toISOString(),
    status: "succeeded",
    trigger,
    log: [
      ...(event && SAMPLE_EVENTS[event]
        ? [{ step: -1, type: "trigger", status: "ok", output: SAMPLE_EVENTS[event] }]
        : []),
      ...steps.map((s, i) => ({
        step: i,
        type: s.type,
        status: "ok",
        ms: 20 + ((i * 37) % 90),
        output: (s.tool && TOOL_OUTPUT[s.tool]) ?? SAMPLE_OUTPUT[s.type],
      })),
    ],
  };
}

export const automationCatalog = {
  events: [
    { type: "fathom.cve.matched@1", source: "fathom", sourceName: "Fathom" },
    { type: "fathom.risk.changed@1", source: "fathom", sourceName: "Fathom" },
    { type: "archlens.landscape.changed@1", source: "archlens", sourceName: "archlens" },
  ],
  capabilities: [
    {
      capability: "search@1",
      title: "Search",
      method: "GET",
      providers: [
        { id: "fathom", name: "Fathom" },
        { id: "archlens", name: "archlens" },
      ],
    },
  ],
  tools: [] as { name: string; system: string; description?: string }[],
  roles: [
    { system: "fathom", name: "Fathom", roles: ["admin", "risk-owner", "auditor"] },
    { system: "archlens", name: "archlens", roles: ["admin", "architect", "viewer"] },
  ],
};
automationCatalog.tools = mcpSystems.flatMap((s) => s.tools.map((t) => ({ ...t, system: s.name })));
