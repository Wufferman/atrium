/**
 * An in-browser stand-in for the Atrium server, used only by the GitHub Pages demo (`vite build --mode demo`).
 * It keeps its state in localStorage and applies the same contract code (validation and approval diff) as the server.
 */
import { diffGrants, manifestUrlFor, needsApproval, validateManifest, type Manifest } from "@atrium/contract";
import { effective, labelText, roleIdOf, SYSTEM_ID_PATTERN } from "@atrium/contract";
import type {
  AuditEvent,
  EventView,
  Person,
  RegistrationToken,
  ShellSystem,
  SystemDetail,
  SystemView,
} from "../types.js";
import { LIVE_DEMOS, SAMPLE_SYSTEMS, SAMPLE_URLS } from "./samples.js";
import * as services from "./services.js";
import { DEFAULT_BRANDING as DEMO_BRANDING, type Branding } from "../branding.js";

interface SystemRow {
  id: string;
  manifestUrl: string;
  status: SystemView["status"];
  current: Manifest;
  approved: Manifest | null;
  approvedAt: string | null;
  approvedBy: string | null;
  lastCheckedAt: string;
  lastError: string | null;
  registeredVia: SystemView["registeredVia"];
  createdAt: string;
  /** Demo only: the manifest the next "read again" returns. */
  next?: Manifest;
}

interface State {
  version: 5;
  people: Person[];
  branding?: Branding;
  mcpTokens?: { id: string; label: string; createdAt: string }[];
  automations?: unknown[];
  totpEnabled: boolean;
  signedIn: boolean;
  appDisconnected?: boolean;
  /** Systems whose administrator created a separate client secret (the rest use their connect token's). */
  createdSecrets?: string[];
  systems: SystemRow[];
  tokens: RegistrationToken[];
  audit: AuditEvent[];
}

const KEY = "atrium-demo-state";
const ADMIN = { id: "demo-admin", email: "admin@example.com", name: "Demo Admin", isAdmin: true };
function person(
  id: string,
  name: string,
  email: string,
  isAdmin: boolean,
  roles: Record<string, string[]>,
  totp: boolean,
  fresh = false,
): Person {
  return {
    id,
    name,
    email,
    isAdmin,
    roles,
    disabled: false,
    totpEnabled: totp,
    mustChangePassword: fresh,
    createdAt: ago(60 * 24 * 5),
  };
}
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function hash(m: unknown): string {
  const s = canonical(m);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

function initial(): State {
  const s = SAMPLE_SYSTEMS;
  return {
    version: 5,
    signedIn: true,
    totpEnabled: false,
    people: [
      person(
        ADMIN.id,
        ADMIN.name,
        ADMIN.email,
        true,
        { fathom: ["admin"], archlens: ["admin"], watchkeeper: ["admin"] },
        true,
      ),
      person(
        "p-anna",
        "Anna Berg",
        "anna@example.com",
        false,
        { fathom: ["risk-owner"], archlens: ["architect"], watchkeeper: ["responder"] },
        true,
      ),
      person("p-mads", "Mads Holm", "mads@example.com", false, { fathom: ["auditor"] }, false),
      person("p-sara", "Sara Lind", "sara@example.com", false, { archlens: ["viewer"] }, false, true),
      person(
        "p-jonas",
        "Jonas Kjær",
        "jonas@example.com",
        false,
        { fathom: ["auditor"], archlens: ["viewer"], watchkeeper: ["viewer"] },
        true,
      ),
      person("p-lea", "Lea Dahl", "lea@example.com", false, { fathom: ["risk-owner", "auditor"] }, true),
      person("p-omar", "Omar Nasser", "omar@example.com", false, {}, false),
    ],
    systems: [
      {
        id: "fathom",
        manifestUrl: manifestUrlFor(s.fathom.baseUrl).href,
        status: "active",
        current: s.fathom,
        approved: s.fathom,
        approvedAt: ago(60 * 24 * 6),
        approvedBy: ADMIN.email,
        lastCheckedAt: ago(12),
        lastError: null,
        registeredVia: "token",
        createdAt: ago(60 * 24 * 6),
      },
      {
        id: "archlens",
        manifestUrl: manifestUrlFor(s.archlensV1.baseUrl).href,
        status: "active",
        current: s.archlensV2,
        approved: s.archlensV1,
        approvedAt: ago(60 * 24 * 3),
        approvedBy: ADMIN.email,
        lastCheckedAt: ago(7),
        lastError: null,
        registeredVia: "admin",
        createdAt: ago(60 * 24 * 3),
      },
      {
        id: "watchkeeper",
        manifestUrl: manifestUrlFor(s.watchkeeper.baseUrl).href,
        status: "active",
        current: s.watchkeeper,
        approved: s.watchkeeper,
        approvedAt: ago(60 * 24 * 2),
        approvedBy: ADMIN.email,
        lastCheckedAt: ago(4),
        lastError: null,
        registeredVia: "token",
        createdAt: ago(60 * 24 * 2),
      },
      {
        id: "hello",
        manifestUrl: manifestUrlFor(s.hello.baseUrl).href,
        status: "pending",
        current: s.hello,
        approved: null,
        approvedAt: null,
        approvedBy: null,
        lastCheckedAt: ago(2),
        lastError: null,
        registeredVia: "token",
        createdAt: ago(2),
      },
    ],
    tokens: [
      {
        id: "1b3e0c1e-0000-4000-8000-000000000003",
        label: "archlens",
        created_by: ADMIN.email,
        created_at: ago(60 * 24 * 3 + 5),
        expires_at: null,
        revoked_at: null,
        system_id: "archlens",
        last_used_at: ago(7),
      },
      {
        id: "1b3e0c1e-0000-4000-8000-000000000001",
        label: "production",
        created_by: ADMIN.email,
        created_at: ago(60 * 24 * 6 + 5),
        expires_at: null,
        revoked_at: null,
        system_id: "fathom",
        last_used_at: ago(60 * 5),
      },
      {
        id: "1b3e0c1e-0000-4000-8000-000000000002",
        label: "test server",
        created_by: ADMIN.email,
        created_at: ago(30),
        expires_at: null,
        revoked_at: null,
        system_id: "hello",
        last_used_at: ago(2),
      },
    ],
    audit: [
      {
        at: ago(2),
        actor: "registration-token:hello-system on the test server",
        action: "system.register",
        target: "hello",
      },
      { at: ago(7), actor: "atrium", action: "system.change-requested", target: "archlens" },
      { at: ago(60 * 24 * 3), actor: ADMIN.email, action: "system.approve", target: "archlens" },
      { at: ago(60 * 24 * 3 + 1), actor: ADMIN.email, action: "system.register", target: "archlens" },
      { at: ago(60 * 24 * 6), actor: ADMIN.email, action: "system.approve", target: "fathom" },
      {
        at: ago(60 * 24 * 6 + 1),
        actor: "registration-token:fathom in production",
        action: "system.register",
        target: "fathom",
      },
      {
        at: ago(60 * 24 * 6 + 5),
        actor: ADMIN.email,
        action: "registration-token.create",
        target: "1b3e0c1e",
      },
      { at: ago(60 * 24 * 6 + 9), actor: ADMIN.email, action: "setup.first-admin", target: "demo-admin" },
    ].map((e, i, all) => ({ ...e, id: all.length - i, outcome: "success" as const, details: null })),
  };
}

let state: State = load();

function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw) as State;
      if (s.version === 5) return s;
    }
  } catch {
    // fall through
  }
  return initial();
}
const save = () => localStorage.setItem(KEY, JSON.stringify(state));

export function resetDemo() {
  state = initial();
  save();
}

function audit(action: string, target: string | null, actor = ADMIN.email) {
  const id = (state.audit[0]?.id ?? 0) + 1;
  state.audit.unshift({
    id,
    at: new Date().toISOString(),
    actor,
    action,
    target,
    outcome: "success",
    details: null,
  });
}

/** Icons an administrator picked for systems, kept in this browser. */
const iconChoices = (): Record<string, { icon?: string; color?: string }> =>
  JSON.parse(localStorage.getItem("atrium.demo.icons") ?? "{}");

function view(r: SystemRow): SystemView {
  const m = r.current;
  const currentHash = hash(m);
  const approvedHash = r.approved ? hash(r.approved) : null;
  return {
    id: r.id,
    name: m.name,
    version: m.version,
    description: m.description,
    icon: m.icon,
    iconChoice: iconChoices()[r.id],
    baseUrl: m.baseUrl,
    manifestUrl: r.manifestUrl,
    status: r.status,
    registeredVia: r.registeredVia,
    createdAt: r.createdAt,
    lastCheckedAt: r.lastCheckedAt,
    lastError: r.lastError,
    approvedAt: r.approvedAt,
    approvedBy: r.approvedBy,
    needsApproval: currentHash !== approvedHash && (!r.approved || needsApproval(diffGrants(r.approved, m))),
    currentHash,
    approvedHash,
  };
}
const detail = (r: SystemRow): SystemDetail => ({
  ...view(r),
  diff: diffGrants(r.approved, r.current),
  manifest: r.current,
  approved: r.approved,
});

type Result = { status: number; body: unknown };
// A copy, as a real server's JSON would be: the page must never hold the demo's own state, or changing it changes
// what the page still shows (an automation's switch then told the opposite of what it did, and Undo undid nothing).
const ok = (body: unknown, status = 200): Result => ({
  status,
  body: body === undefined ? body : JSON.parse(JSON.stringify(body)),
});
const fail = (status: number, error: string): Result => ({ status, body: { error } });

async function readManifest(
  input: string,
): Promise<{ manifest?: Manifest; manifestUrl?: string; error?: string }> {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { error: `${input} is not a URL.` };
  }
  const manifestUrl = url.pathname.endsWith(".json") ? url.href : manifestUrlFor(url.href).href;
  let json: unknown = SAMPLE_URLS[url.origin];
  if (!json) {
    try {
      const res = await fetch(manifestUrl, { redirect: "error" });
      if (!res.ok) return { error: `${manifestUrl} answered ${res.status}.` };
      json = await res.json();
    } catch {
      return {
        error: `The demo runs in your browser, so it can only read manifests served with CORS. Try one of the sample systems: ${Object.keys(SAMPLE_URLS).join(", ")}.`,
      };
    }
  }
  const r = validateManifest(json, { manifestUrl });
  if (!r.ok || !r.manifest) {
    return {
      error: `The manifest at ${manifestUrl} does not follow the contract: ${r.issues
        .filter((i) => i.severity === "error")
        .slice(0, 5)
        .map((i) => `${i.path || "(manifest)"}: ${i.message}`)
        .join("; ")}`,
    };
  }
  return { manifest: r.manifest, manifestUrl };
}

const startedAt = Date.now();
let arrived = false;

export async function handle(method: string, path: string, body?: unknown): Promise<Result> {
  await new Promise((r) => setTimeout(r, 120)); // feel like a network
  const b = (body ?? {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;
  const route = `${method} ${path}`;

  if (route === "GET /api/session")
    return ok(
      state.signedIn
        ? { user: ADMIN, csrf: "demo", setupRequired: false }
        : { user: null, setupRequired: false },
    );
  if (route === "POST /api/login") {
    state.signedIn = true;
    save();
    return ok({ ok: true });
  }
  if (route === "POST /api/logout") {
    state.signedIn = false;
    save();
    return ok({ ok: true });
  }
  if (!state.signedIn) return fail(401, "Sign in first.");

  if (route === "GET /api/admin/systems") return ok({ systems: state.systems.map(view) });
  const iconRoute = route.match(/^PUT \/api\/admin\/systems\/([a-z0-9-]+)\/icon$/);
  if (iconRoute) {
    const all = iconChoices();
    const c = b as { icon?: string; color?: string };
    if (c.icon && !/^mdi:[a-z0-9]+(-[a-z0-9]+)*$/.test(c.icon))
      return fail(400, "icon: an icon is a Material Design Icon such as mdi:rocket-launch");
    if (c.icon || c.color) all[iconRoute[1]!] = { icon: c.icon, color: c.color };
    else delete all[iconRoute[1]!];
    localStorage.setItem("atrium.demo.icons", JSON.stringify(all));
    audit("system.icon", iconRoute[1]!);
    return ok({ ok: true, ...c });
  }
  if (route === "POST /api/admin/systems") {
    const got = await readManifest(String(b.url ?? ""));
    if (!got.manifest) return fail(422, got.error!);
    // The demo plays each sample system's operator: a system "holds" the token once you create one for it. Payroll
    // belongs to another company, whose operator never sets a token from this Atrium.
    const holds =
      got.manifest.id !== "payroll" &&
      state.tokens.some((t) => t.system_id === got.manifest!.id && !t.revoked_at);
    if (!holds) {
      audit("system.register", got.manifest.id);
      state.audit[0]!.outcome = "failure";
      save();
      return fail(
        403,
        state.tokens.some((t) => t.system_id === got.manifest!.id && !t.revoked_at)
          ? `"${got.manifest.id}" did not prove it holds a connect token from this Atrium. It belongs to another organization: only its operator can connect it, by setting a token you create, so nobody can attach a system without its owner's consent.`
          : `There is no valid connect token for "${got.manifest.id}". Create one under Connect tokens and give it to the system's operator (in the demo, creating it is enough), then add the system again.`,
      );
    }
    const existing = state.systems.find((s) => s.id === got.manifest!.id);
    if (existing) return ok({ system: detail(existing), created: false });
    const t = new Date().toISOString();
    const row: SystemRow = {
      id: got.manifest.id,
      manifestUrl: got.manifestUrl!,
      status: "pending",
      current: got.manifest,
      approved: null,
      approvedAt: null,
      approvedBy: null,
      lastCheckedAt: t,
      lastError: null,
      registeredVia: "admin",
      createdAt: t,
    };
    state.systems.push(row);
    state.systems.sort((a, z) => a.id.localeCompare(z.id));
    audit("system.register", row.id);
    save();
    return ok({ system: detail(row), created: true }, 201);
  }
  // ---- External systems (M12): the administrator writes the manifest; the same rules as the server.
  if (route === "POST /api/admin/systems/external") {
    const r = validateManifest(b.manifest);
    const errors = r.issues
      .filter((i) => i.severity === "error")
      .map((i) => `${i.path || "(manifest)"}: ${i.message}`);
    const mf = r.manifest;
    if (mf)
      for (const [field, what] of [
        ["provides", "provide capabilities"],
        ["requires", "use capabilities"],
        ["events", "send or receive events"],
        ["mcp", "offer MCP tools through Atrium"],
      ] as const)
        if (mf[field])
          errors.push(
            `${field}: an external system cannot ${what}: it cannot prove which Atrium it trusts. Remove "${field}", or connect the system with a connect token (or through a bridge) instead.`,
          );
    if (!mf || errors.length)
      return fail(422, `This manifest cannot be used: ${errors.slice(0, 5).join("; ")}`);
    const existing = state.systems.find((x) => x.id === mf.id);
    if (existing && existing.registeredVia !== "external")
      return fail(
        409,
        `"${mf.id}" is a connected system that describes itself; it cannot be replaced by a written manifest. Choose another id.`,
      );
    const t = new Date().toISOString();
    const row: SystemRow = existing ?? {
      id: mf.id,
      manifestUrl: `external:${mf.id}`,
      status: "active",
      current: mf,
      approved: mf,
      approvedAt: t,
      approvedBy: ADMIN.email,
      lastCheckedAt: t,
      lastError: null,
      registeredVia: "external",
      createdAt: t,
    };
    Object.assign(row, { current: mf, approved: mf, approvedAt: t, lastCheckedAt: t });
    if (!existing) {
      state.systems.push(row);
      state.systems.sort((x, z) => x.id.localeCompare(z.id));
    }
    audit(existing ? "system.external-update" : "system.external-add", row.id);
    save();
    return ok({ system: detail(row), created: !existing }, existing ? 200 : 201);
  }
  // ---- What a system uses, and its credentials (before the general system route)
  if ((m = path.match(/^\/api\/admin\/systems\/([a-z0-9-]+)\/uses$/))) {
    const sys = state.systems.find((x) => x.id === m![1]);
    const active = state.systems.filter((x) => x.status === "active" && x.approved && x.id !== m![1]);
    return ok({
      uses: (sys?.approved?.requires ?? []).map((r) => ({
        capability: r.capability,
        providers: active
          .filter((x) => x.approved!.provides?.some((p) => p.capability === r.capability))
          .map((x) => x.id),
      })),
    });
  }
  if ((m = path.match(/^\/api\/admin\/systems\/([a-z0-9-]+)\/oidc(\/secret)?$/))) {
    const issuer = "https://atrium.example.com/oidc";
    const id = m[1]!;
    const created = (state.createdSecrets ??= ["fathom"]);
    if (m[2] && method === "DELETE") {
      state.createdSecrets = created.filter((x) => x !== id);
      save();
      return { status: 204, body: undefined };
    }
    if (m[2]) {
      if (!created.includes(id)) created.push(id);
      save();
      return ok({ clientId: id, clientSecret: `atr_cs_${randomText(43)}`, issuer });
    }
    const own = created.includes(id);
    const row = state.systems.find((x) => x.id === id);
    return ok({
      issuer,
      discovery: `${issuer}/.well-known/openid-configuration`,
      clientId: id,
      secretCreatedAt: own ? ago(60 * 24 * 6) : null,
      secretCreatedBy: own ? ADMIN.email : null,
      secretFromConnectToken: !own && row?.registeredVia !== "external",
    });
  }
  if ((m = path.match(/^\/api\/admin\/systems\/([a-z0-9-]+)\/check$/)) && method === "POST") {
    const row = state.systems.find((x) => x.id === m![1]);
    if (!row) return fail(404, `No system with the id "${m[1]}".`);
    return ok(demoCheck(row.current));
  }
  if (route === "POST /api/admin/probe") return ok(demoProbe(String((body as { url?: string })?.url ?? "")));
  if ((m = path.match(/^\/api\/admin\/systems\/([a-z0-9-]+)(?:\/([a-z]+))?$/))) {
    const row = state.systems.find((s) => s.id === m![1]);
    if (!row) return fail(404, `No system with the id "${m[1]}".`);
    const action = m[2];
    if (method === "GET" && !action) return ok({ system: detail(row) });
    if (method === "DELETE" && !action) {
      state.systems = state.systems.filter((s) => s !== row);
      audit("system.remove", row.id);
      save();
      return ok({ ok: true });
    }
    if (action === "refresh") {
      row.lastCheckedAt = new Date().toISOString();
      if (row.next) {
        row.current = row.next;
        delete row.next;
      }
    } else if (action === "approve") {
      if (b.hash !== hash(row.current))
        return fail(409, "The manifest changed after you opened it. Review it and approve again.");
      audit(row.approved ? "system.approve-change" : "system.approve", row.id);
      row.approved = row.current;
      row.approvedAt = new Date().toISOString();
      row.approvedBy = ADMIN.email;
      if (row.status === "pending") row.status = "active";
    } else if (action === "disable" || action === "enable") {
      if (action === "enable" && !row.approved)
        return fail(409, `"${row.id}" has never been approved. Approve it to make it active.`);
      row.status = action === "disable" ? "disabled" : "active";
      audit(`system.${action}`, row.id);
    } else return fail(404, "Not found.");
    save();
    return ok({ system: detail(row) });
  }

  if (route === "GET /api/admin/registration-tokens") return ok({ tokens: state.tokens });
  if (route === "POST /api/admin/registration-tokens") {
    const systemId = String(b.systemId ?? "");
    if (!SYSTEM_ID_PATTERN.test(systemId))
      return fail(400, "systemId: must be the system's id, as in its manifest");
    const id = crypto.randomUUID();
    const token = `atr_con_${Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => x.toString(16).padStart(2, "0")).join("")}`;
    const t: RegistrationToken = {
      id,
      label: String(b.label || systemId),
      created_by: ADMIN.email,
      created_at: new Date().toISOString(),
      expires_at: null,
      revoked_at: null,
      system_id: systemId,
      last_used_at: null,
    };
    state.tokens.unshift(t);
    audit("connect-token.create", systemId);
    save();
    return ok({ id, token, expiresAt: null }, 201);
  }
  if ((m = path.match(/^\/api\/admin\/registration-tokens\/([0-9a-f-]+)\/revoke$/))) {
    const t = state.tokens.find((x) => x.id === m![1]);
    if (!t) return fail(404, "No active token with that id.");
    t.revoked_at = new Date().toISOString();
    audit("connect-token.revoke", t.system_id);
    // Without a valid token the system can no longer prove its consent: it stops being used at once.
    const sys = state.systems.find((x) => x.id === t.system_id);
    const others = state.tokens.some((x) => x.system_id === t.system_id && !x.revoked_at);
    let disabled: string | null = null;
    if (sys && !others && sys.status === "active") {
      sys.status = "disabled";
      sys.lastError = `There is no valid connect token for "${sys.id}" any more.`;
      audit("system.disable", sys.id);
      disabled = sys.id;
    }
    save();
    return ok({ ok: true, disabled });
  }

  // ---- Automations (simulated runs)
  {
    state.automations ??= services.sampleAutomations();
    const list = state.automations as (ReturnType<typeof services.sampleAutomations>[number] & {
      runs?: unknown[];
    })[];
    const one = path.match(/^\/api\/admin\/automations\/([^/]+)(\/run)?$/);
    if (route === "GET /api/admin/automations-catalog") return ok(services.automationCatalog);
    if (route === "GET /api/admin/automations") return ok({ automations: list });
    if (route === "POST /api/admin/automations") {
      const id = `a${Date.now()}`;
      list.push({
        ...(b as object),
        id,
        lastRunAt: null,
        lastStatus: null,
        runs: [],
      } as unknown as (typeof list)[number]);
      save();
      return ok({ id });
    }
    if (one) {
      const a = list.find((x) => x.id === one[1]);
      if (!a) return fail(404, `There is no automation ${one[1]}.`);
      const runs = (a.runs ??= a.lastRunAt
        ? [
            {
              ...services.simulateRun(
                a.steps,
                a.trigger.type === "event"
                  ? `${a.trigger.event} from ${a.trigger.source ?? "a system"}`
                  : "schedule",
                a.trigger.type === "event" ? a.trigger.event : undefined,
              ),
              startedAt: a.lastRunAt,
            },
          ]
        : []);
      if (method === "GET" && !one[2]) return ok({ automation: a, runs });
      if (method === "PUT") {
        Object.assign(a, b);
        save();
        return ok({ ok: true });
      }
      if (method === "DELETE") {
        state.automations = list.filter((x) => x !== a);
        save();
        return ok({ ok: true });
      }
      if (method === "POST" && one[2]) {
        const r = services.simulateRun(
          a.steps,
          "run by admin@example.com",
          a.trigger.type === "event" ? a.trigger.event : undefined,
        );
        runs.unshift(r);
        a.lastRunAt = r.startedAt;
        a.lastStatus = r.status;
        save();
        return ok(r);
      }
    }
  }

  // ---- MCP gateway (AI clients)
  // M10: the demo has no identity provider; one AI app is shown as connected.
  if (route === "GET /api/sso") return ok({ name: null });
  if (route === "GET /api/account/apps")
    return ok({
      enabled: true,
      apps: state.appDisconnected
        ? []
        : [
            {
              id: "demo-grant",
              name: "ChatGPT",
              host: "chatgpt.com",
              connectedAt: "2026-12-20T09:12:00.000Z",
            },
          ],
    });
  if (method === "DELETE" && path.startsWith("/api/account/apps/")) {
    state.appDisconnected = true;
    save();
    return ok({ ok: true });
  }
  if (route === "GET /api/account/mcp") {
    return ok({
      url: "https://atrium.example.com/mcp",
      tokens: (state.mcpTokens ?? []).map(({ id, label, createdAt }) => ({
        id,
        label,
        createdAt,
        lastUsedAt: null,
      })),
      systems: services.mcpSystems.filter((s) => shell().some((x) => x.id === s.id)),
    });
  }
  if (route === "POST /api/account/mcp/tokens") {
    const label = String(b.label ?? "").trim();
    if (!label) return fail(400, "label must not be empty");
    const id = `t${Date.now()}`;
    state.mcpTokens = [{ id, label, createdAt: new Date().toISOString() }, ...(state.mcpTokens ?? [])];
    save();
    return ok({ id, token: `atr_mcp_demo${Math.random().toString(36).slice(2, 14)}` });
  }
  if (method === "DELETE" && path.startsWith("/api/account/mcp/tokens/")) {
    const id = path.split("/").pop();
    state.mcpTokens = (state.mcpTokens ?? []).filter((t) => t.id !== id);
    save();
    return ok({ ok: true });
  }

  // ---- Branding (kept in the demo's own state)
  if (route === "GET /api/branding") return ok(state.branding ?? DEMO_BRANDING);
  if (route === "PUT /api/admin/branding") {
    const { name, accent, sidebar, loginMessage } = b as Record<string, string>;
    if (!/^#[0-9a-fA-F]{6}$/.test(accent ?? "") || !/^#[0-9a-fA-F]{6}$/.test(sidebar ?? ""))
      return fail(400, "accent and sidebar must be colours such as #3b5bdb");
    if (!name?.trim() || name.length > 40) return fail(400, "name must be 1 to 40 characters");
    state.branding = {
      ...(state.branding ?? DEMO_BRANDING),
      name: name.trim(),
      accent: accent!,
      sidebar: sidebar!,
      loginMessage: loginMessage ?? "",
    };
    save();
    return ok(state.branding);
  }
  if (route === "PUT /api/admin/branding/logo") {
    const dataUrl = String(b.dataUrl ?? "");
    if (!/^data:image\/(png|svg\+xml|jpeg|webp);base64,/.test(dataUrl))
      return fail(400, "dataUrl must be a PNG, SVG, JPEG or WebP image");
    state.branding = { ...(state.branding ?? DEMO_BRANDING), logo: dataUrl };
    save();
    return ok(state.branding);
  }
  if (route === "DELETE /api/admin/branding/logo") {
    state.branding = { ...(state.branding ?? DEMO_BRANDING), logo: null };
    save();
    return ok(state.branding);
  }

  // ---- Notifications, search, status, timeline
  if (route === "GET /api/notifications" || route.startsWith("GET /api/notifications?")) {
    // Half a minute in, a new one arrives, so the demo shows how Atrium tells of it.
    if (!arrived && Date.now() - startedAt > 30_000) {
      arrived = true;
      services.notifications.unshift({
        id: "n5",
        system: "fathom",
        systemName: "Fathom",
        title: "Control review overdue: Access reviews",
        body: "A.5.18 was due for review yesterday.",
        severity: "medium",
        link: "https://fathom.example.com/controls",
        appPath: "/apps/fathom/documents",
        createdAt: new Date().toISOString(),
        readAt: null as unknown as string,
      });
    }
    return ok({
      unread: services.notifications.filter((n) => !n.readAt).length,
      notifications: services.notifications,
    });
  }
  if (route === "POST /api/notifications/read") {
    const ids = Array.isArray(b.ids) ? (b.ids as string[]) : null;
    for (const n of services.notifications)
      if (!n.readAt && (!ids || ids.includes(n.id))) n.readAt = new Date().toISOString();
    return ok({ ok: true });
  }
  if (route === "GET /api/attention") return ok(services.attention(shell().map((x) => x.id)));
  if (method === "GET" && path.split("?")[0] === "/api/search") {
    const q = new URL(path, "https://x").searchParams.get("q") ?? "";
    return ok({
      q,
      groups: services.search(
        q,
        shell().map((x) => x.id),
      ),
    });
  }
  if (method === "GET" && (m = path.match(/^\/api\/status(?:\/([a-z0-9-]+))?(?:\?|$)/))) {
    const range = (new URL(path, "https://x").searchParams.get("range") ?? "24h") as "24h" | "7d";
    const visible = new Set(shell().map((x) => x.id));
    const active = state.systems
      .filter((r) => r.status === "active" && r.approved && visible.has(r.id))
      .map((r) => ({ ...r.approved!, name: r_name(r.id) ?? r.approved!.name }));
    if (m[1]) {
      const one = active.find((x) => x.id === m![1]);
      return one
        ? ok(services.statusHistory(one, range))
        : fail(404, `No system "${m[1]}" that you can see.`);
    }
    return ok({ systems: services.status(active, range) });
  }
  if (route === "POST /api/admin/status/check") return ok({ ok: true });
  if (method === "GET" && path.split("?")[0] === "/api/admin/timeline") {
    const system = new URL(path, "https://x").searchParams.get("system");
    const own = state.audit.map((e) => ({
      system: "atrium",
      id: String(e.id),
      at: e.at,
      action: e.action,
      actor: e.actor,
      target: e.target,
      outcome: e.outcome,
      details: null,
    }));
    const all = [...own, ...services.systemAudit]
      .filter((e) => !system || e.system === system)
      .sort((a, z) => z.at.localeCompare(a.at));
    return ok({
      events: all,
      sources: [
        { system: "archlens", pulledAt: new Date(Date.now() - 2 * 60_000).toISOString(), error: null },
        { system: "fathom", pulledAt: new Date(Date.now() - 2 * 60_000).toISOString(), error: null },
      ],
    });
  }

  if (route === "GET /api/shell") return ok({ systems: shell(), issuer: "https://atrium.example.com/oidc" });
  // The person's sidebar arrangement, kept apart from the rest so "Reset the demo" keeps it too.
  if (route === "GET /api/me/sidebar")
    return ok(JSON.parse(localStorage.getItem("atrium.demo.sidebar") ?? '{"items":[],"hidden":[]}'));
  if (route === "PUT /api/me/sidebar") {
    localStorage.setItem("atrium.demo.sidebar", JSON.stringify(body));
    return ok(body);
  }

  // ---- People
  if (route === "GET /api/admin/users") return ok({ users: state.people });
  if (route === "POST /api/admin/users") {
    const email = String(b.email ?? "")
      .trim()
      .toLowerCase();
    if (state.people.some((p) => p.email === email)) return fail(409, `${email} already has an account.`);
    const p = person(crypto.randomUUID(), String(b.name ?? ""), email, !!b.isAdmin, {}, false, true);
    p.createdAt = new Date().toISOString();
    state.people.push(p);
    state.people.sort((a, z) => a.name.localeCompare(z.name));
    audit("user.create", p.id);
    save();
    return ok({ id: p.id, password: randomText(16) }, 201);
  }
  if ((m = path.match(/^\/api\/admin\/users\/([\w-]+)\/roles\/([a-z0-9-]+)$/)) && method === "PUT") {
    const p = state.people.find((x) => x.id === m![1]);
    const sys = state.systems.find((x) => x.id === m![2]);
    if (!p || !sys?.approved) return fail(404, "Not found.");
    const declared = new Set((sys.approved.roles ?? []).map(roleIdOf));
    const roles = (b.roles as string[]).filter((r) => declared.has(r));
    if (roles.length) p.roles[sys.id] = roles;
    else delete p.roles[sys.id];
    audit("user.set-roles", p.id);
    save();
    return ok({ roles });
  }
  if ((m = path.match(/^\/api\/admin\/users\/([\w-]+)\/([a-z-]+)$/)) && method === "POST") {
    const p = state.people.find((x) => x.id === m![1]);
    if (!p) return fail(404, "No such user.");
    const action = m[2];
    if (
      (action === "disable" || (action === "admin" && !b.isAdmin)) &&
      p.isAdmin &&
      state.people.filter((x) => x.isAdmin && !x.disabled).length === 1
    ) {
      return fail(409, "This is the last active administrator.");
    }
    if (action === "disable") p.disabled = true;
    else if (action === "enable") p.disabled = false;
    else if (action === "admin") p.isAdmin = !!b.isAdmin;
    else if (action === "reset-totp") p.totpEnabled = false;
    else if (action === "reset-password") {
      p.mustChangePassword = true;
      audit("user.reset-password", p.id);
      save();
      return ok({ password: randomText(16) });
    } else return fail(404, "Not found.");
    audit(`user.${action}`, p.id);
    save();
    return ok({ ok: true });
  }

  // ---- The demo administrator's own account
  if (route === "POST /api/account/password") return ok({ ok: true });
  if (route === "POST /api/account/totp/start") {
    const secret = Array.from(
      crypto.getRandomValues(new Uint8Array(32)),
      (x) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[x % 32],
    ).join("");
    return ok({ secret, uri: `otpauth://totp/Atrium%3Aadmin%40example.com?secret=${secret}&issuer=Atrium` });
  }
  if (route === "POST /api/account/totp/enable" || route === "POST /api/account/totp/disable") {
    if (!/^\d{6}$/.test(String(b.code ?? "")))
      return fail(400, "Enter the 6-digit code. (In the demo, any 6 digits work.)");
    state.totpEnabled = route.endsWith("enable");
    save();
    return ok({ ok: true });
  }

  if (method === "GET" && path.split("?")[0] === "/api/admin/events") {
    const type = new URL(path, "https://x").searchParams.get("type");
    return ok({ events: demoEvents.filter((e) => !type || e.type === type) });
  }
  if ((m = path.match(/^\/api\/admin\/events\/([^/]+)\/deliveries\/([a-z0-9-]+)\/retry$/))) {
    const d = demoEvents
      .find((e) => e.id === decodeURIComponent(m![1]!))
      ?.deliveries.find((x) => x.target === m![2]);
    if (!d) return fail(404, "No undelivered delivery of that event to that system.");
    Object.assign(d, {
      status: "delivered",
      attempts: d.attempts + 1,
      lastStatus: 204,
      lastError: null,
      nextAttemptAt: null,
      deliveredAt: new Date().toISOString(),
    });
    audit("event.retry", m[2]!);
    save();
    return ok({ ok: true });
  }
  if (route === "GET /api/admin/audit") return ok({ events: state.audit.slice(0, 100) });
  return fail(404, "Not found.");
}

function randomText(n: number) {
  return Array.from(
    crypto.getRandomValues(new Uint8Array(n)),
    (x) => "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x % 56],
  ).join("");
}

/** What the demo administrator sees: active systems they have a role in, with pages served by demo-systems/page.html. */
function shell(): ShellSystem[] {
  const me = state.people.find((p) => p.id === ADMIN.id)!;
  return state.systems
    .filter((r) => r.status === "active" && r.approved)
    .map((r) => {
      const m = r.approved!;
      const declared = (m.roles ?? []).map(roleIdOf);
      const roles = (me.roles[m.id] ?? []).filter((x) => declared.includes(x));
      return {
        m,
        roles,
        open: !declared.length || roles.length > 0,
        external: r.registeredVia === "external",
      };
    })
    .filter((x) => x.open)
    .map(({ m, roles, external }) => ({
      id: m.id,
      name: r_name(m.id) ?? m.name,
      description: m.description,
      icon: iconChoices()[m.id]?.icon ?? m.icon,
      iconColor: iconChoices()[m.id]?.color,
      baseUrl: m.baseUrl,
      embed: effective(m).embed,
      ...(external ? { external: true as const } : {}),
      roles,
      pages: (m.ui?.nav ?? [])
        .filter((n) => !n.roles?.length || n.roles.some((x) => roles.includes(x)))
        .map((n) => ({
          label: labelText(n.label),
          path: n.path,
          // A product an administrator added is opened at its real address, as Atrium would; samples have pages here.
          url: external
            ? new URL(n.path.replace(/^\//, ""), m.baseUrl.endsWith("/") ? m.baseUrl : `${m.baseUrl}/`).href
            : LIVE_DEMOS[m.id]
              ? `${LIVE_DEMOS[m.id]}${n.path}`
              : `${location.origin}${import.meta.env.BASE_URL}demo-systems/page.html?system=${m.id}&path=${encodeURIComponent(n.path)}`,
        })),
    }));
}
function r_name(id: string) {
  return state.systems.find((s) => s.id === id)?.current.name;
}

/** Sample events: kept in memory, so the demo's history starts over on reload. */
const delivered = (target: string, minutes: number): EventView["deliveries"][number] => ({
  target,
  status: "delivered",
  attempts: 1,
  nextAttemptAt: null,
  lastStatus: 204,
  lastError: null,
  deliveredAt: ago(minutes),
});
const demoEvents: EventView[] = [
  {
    id: "e5",
    system: "fathom",
    type: "fathom.cve.matched@1",
    subject: "CVE-2026-31337",
    time: ago(4),
    data: {
      cve: "CVE-2026-31337",
      package: "openssl",
      version: "3.0.7",
      severity: "high",
      components: ["api-gateway"],
    },
    deliveries: [
      {
        target: "tickets",
        status: "pending",
        attempts: 2,
        nextAttemptAt: new Date(Date.now() + 26 * 60_000).toISOString(),
        lastStatus: 503,
        lastError: "https://tickets.example.com/api/atrium/events answered 503",
        deliveredAt: null,
      },
    ],
  },
  {
    id: "e4",
    system: "archlens",
    type: "archlens.landscape.changed@1",
    subject: "production",
    time: ago(7),
    data: { landscape: "production", added: ["redis"], removed: [] },
    deliveries: [],
  },
  {
    id: "e3",
    system: "fathom",
    type: "fathom.risk.changed@1",
    subject: "R-12",
    time: ago(42),
    data: { risk: "R-12", title: "Phishing against finance team", level: "high", previous: "medium" },
    deliveries: [delivered("wiki", 42)],
  },
  {
    id: "e2",
    system: "hello",
    type: "hello.greeted@1",
    subject: "Ada",
    time: ago(95),
    data: { name: "Ada" },
    deliveries: [],
  },
  {
    id: "e1",
    system: "fathom",
    type: "fathom.cve.matched@1",
    subject: "CVE-2026-29001",
    time: ago(60 * 26),
    data: { cve: "CVE-2026-29001", package: "log4j-core", version: "2.17.0", severity: "medium" },
    deliveries: [
      {
        target: "tickets",
        status: "failed",
        attempts: 6,
        nextAttemptAt: null,
        lastStatus: null,
        lastError: "https://tickets.example.com/api/atrium/events: connect ECONNREFUSED",
        deliveredAt: null,
      },
    ],
  },
];

/** What `atrium check` reports, for the demo: worked out from the manifest, since the browser cannot reach systems. */
function demoCheck(m: Manifest) {
  type R = {
    id: string;
    title: string;
    status: "pass" | "warn" | "fail" | "skip";
    detail?: string;
    fix?: string;
  };
  const results: R[] = [
    { id: "manifest.fetch", title: "The manifest is served at /.well-known/atrium.json", status: "pass" },
    { id: "manifest.valid", title: "The manifest follows the contract", status: "pass" },
    { id: "confirm", title: "It answers the connect challenge for this Atrium", status: "pass" },
    m.health
      ? { id: "health", title: `Health answers 2xx at ${m.health}`, status: "pass" }
      : {
          id: "health",
          title: "No health endpoint",
          status: "warn",
          fix: 'Add "health": "/api/health", answering 2xx without a token, so the status page can show it.',
        },
    ...(m.ui?.nav ?? []).slice(0, 3).map((p): R => ({
      id: `frame.${p.path}`,
      title: `${p.path} lets this Atrium, and only it, frame the page`,
      status: "pass",
    })),
    ...(m.provides ?? []).map((p): R => ({
      id: `auth.${p.capability}`,
      title: `${p.capability} refuses calls without a token`,
      status: "pass",
    })),
    ...(m.mcp
      ? [{ id: "mcp", title: "The MCP server refuses calls without a token", status: "pass" } as R]
      : []),
  ];
  const wanted = m.tokenSigning ?? ["ML-DSA-65"];
  results.push(
    wanted[0] === "ML-DSA-65"
      ? {
          id: "atrium.quantum-safe",
          title: "Tokens and events for it are signed with ML-DSA-65 (quantum safe)",
          status: wanted.includes("RS256") ? "warn" : "pass",
          ...(wanted.includes("RS256")
            ? {
                detail: "It still accepts RS256 as well.",
                fix: 'Once every place it runs can verify ML-DSA-65, take "RS256" out of its tokenSigning.',
              }
            : {}),
        }
      : {
          id: "atrium.quantum-safe",
          title: "Tokens and events for it are signed with RS256 (not quantum safe)",
          status: "warn",
          detail: "Its tokenSigning puts RS256 first.",
          fix: "Leave tokenSigning out (ML-DSA-65 is the default). See docs/QUANTUM-SAFETY.md.",
        },
  );
  const summary = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const r of results) summary[r.status]++;
  return { target: m.baseUrl, results, summary, ok: !summary.fail };
}

/** The address test, for the demo: the browser cannot read another site's headers, so this follows well-known products. */
function demoProbe(raw: string) {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { url: raw, reachable: false, error: "Write a web address such as https://grafana.example.com." };
  }
  const host = url.hostname.split(".")[0] ?? url.hostname;
  const known: Record<string, { title: string; framable: boolean; header: string }> = {
    grafana: { title: "Grafana", framable: false, header: "X-Frame-Options: deny" },
    gitea: { title: "Gitea: Git with a cup of tea", framable: false, header: "X-Frame-Options: SAMEORIGIN" },
    wiki: { title: "Team wiki", framable: true, header: "" },
  };
  const k = known[host] ?? { title: host[0]!.toUpperCase() + host.slice(1), framable: true, header: "" };
  return {
    url: url.origin + "/",
    reachable: true,
    status: 200,
    title: k.title,
    icon: `${url.origin}/favicon.ico`,
    framing: {
      allowed: k.framable,
      reason: k.framable
        ? "(Demo) It lets this Atrium show it in a frame."
        : `(Demo) It refuses to be shown inside other sites (${k.header}). Open it in a new tab, or allow this Atrium in the product's settings and test again.`,
    },
    signIn: !k.framable,
  };
}
