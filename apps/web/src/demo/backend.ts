/**
 * An in-browser stand-in for the Atrium server, used only by the GitHub Pages demo (`vite build --mode demo`).
 * It keeps its state in localStorage and applies the same contract code (validation and approval diff) as the server.
 */
import { diffGrants, manifestUrlFor, needsApproval, validateManifest, type Manifest } from "@atrium/contract";
import type { AuditEvent, RegistrationToken, SystemDetail, SystemView } from "../types.js";
import { SAMPLE_SYSTEMS, SAMPLE_URLS } from "./samples.js";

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
  version: 1;
  signedIn: boolean;
  systems: SystemRow[];
  tokens: RegistrationToken[];
  audit: AuditEvent[];
}

const KEY = "atrium-demo-state";
const ADMIN = { id: "demo-admin", email: "admin@example.com", name: "Demo Admin", isAdmin: true };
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
    version: 1,
    signedIn: true,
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
        id: "1b3e0c1e-0000-4000-8000-000000000001",
        label: "fathom in production",
        created_by: ADMIN.email,
        created_at: ago(60 * 24 * 6 + 5),
        expires_at: null,
        revoked_at: null,
        system_id: "fathom",
        last_used_at: ago(60 * 5),
      },
      {
        id: "1b3e0c1e-0000-4000-8000-000000000002",
        label: "hello-system on the test server",
        created_by: ADMIN.email,
        created_at: ago(30),
        expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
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
      if (s.version === 1) return s;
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
const ok = (body: unknown, status = 200): Result => ({ status, body });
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
  if (route === "POST /api/admin/systems") {
    const got = await readManifest(String(b.url ?? ""));
    if (!got.manifest) return fail(422, got.error!);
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
    const id = crypto.randomUUID();
    const days = typeof b.expiresInDays === "number" ? b.expiresInDays : null;
    const token = `atr_reg_${Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => x.toString(16).padStart(2, "0")).join("")}`;
    const t: RegistrationToken = {
      id,
      label: String(b.label ?? ""),
      created_by: ADMIN.email,
      created_at: new Date().toISOString(),
      expires_at: days ? new Date(Date.now() + days * 86400_000).toISOString() : null,
      revoked_at: null,
      system_id: null,
      last_used_at: null,
    };
    state.tokens.unshift(t);
    audit("registration-token.create", id);
    save();
    return ok({ id, token, expiresAt: t.expires_at }, 201);
  }
  if ((m = path.match(/^\/api\/admin\/registration-tokens\/([0-9a-f-]+)\/revoke$/))) {
    const t = state.tokens.find((x) => x.id === m![1]);
    if (!t) return fail(404, "No active token with that id.");
    t.revoked_at = new Date().toISOString();
    audit("registration-token.revoke", t.id);
    save();
    return ok({ ok: true });
  }
  if (route === "GET /api/admin/audit") return ok({ events: state.audit.slice(0, 100) });
  return fail(404, "Not found.");
}
