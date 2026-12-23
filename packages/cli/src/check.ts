import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import {
  capabilityParams,
  effective,
  expandHref,
  isLocalUrl,
  labelText,
  manifestUrlFor,
  registry as defaultRegistry,
  resolveUrl,
  templateVariables,
  validateManifest,
  type CapabilityDefinition,
  type CapabilityRegistry,
  type JsonSchema,
  type Manifest,
} from "@atrium/contract";
import { allowsAnyone, allowsFraming, framingPolicy } from "./framing.js";

export type Status = "pass" | "warn" | "fail" | "skip";

export interface CheckResult {
  id: string;
  title: string;
  status: Status;
  detail?: string;
  fix?: string;
}

export interface CheckReport {
  target: string;
  manifestUrl: string;
  system?: { id: string; name: string; version: string };
  results: CheckResult[];
  summary: Record<Status, number>;
  ok: boolean;
}

export interface CheckOptions {
  /** Atrium's origin. When given, pages must let exactly this origin frame them. */
  atriumOrigin?: string;
  /** A bearer token to call capabilities with, so their responses can be checked against the registry. */
  token?: string;
  /** Allow http for a system that is not on localhost. */
  allowHttp?: boolean;
  timeoutMs?: number;
  registry?: CapabilityRegistry;
  fetch?: typeof fetch;
}

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

/** Checks a running system against the Atrium contract, the way Atrium will see it. */
export async function checkSystem(target: string, options: CheckOptions = {}): Promise<CheckReport> {
  const results: CheckResult[] = [];
  const add = (r: CheckResult) => results.push(r);
  const manifestUrl = target.endsWith(".json") ? new URL(target) : manifestUrlFor(target);
  const report = (system?: Manifest): CheckReport => {
    const summary = { pass: 0, warn: 0, fail: 0, skip: 0 };
    results.forEach((r) => summary[r.status]++);
    return {
      target,
      manifestUrl: manifestUrl.href,
      system: system && { id: system.id, name: system.name, version: system.version },
      results,
      summary,
      ok: summary.fail === 0,
    };
  };
  const http = client(options);

  if (manifestUrl.protocol !== "https:" && !isLocalUrl(manifestUrl.href) && !options.allowHttp) {
    add({
      id: "transport",
      title: "System uses https",
      status: "fail",
      detail: `${manifestUrl.origin} is plain http`,
      fix: "Serve the system over https, or pass --allow-http for a test setup.",
    });
    return report();
  }

  // 1. The manifest
  const got = await http(manifestUrl, { accept: "application/json" });
  if ("error" in got) {
    add({
      id: "manifest.fetch",
      title: "Manifest found",
      status: "fail",
      detail: got.error,
      fix: `Serve it at ${manifestUrl.href}.`,
    });
    return report();
  }
  const { res } = got;
  if (res.status >= 300 && res.status < 400) {
    add({
      id: "manifest.fetch",
      title: "Manifest found",
      status: "fail",
      detail: `${res.status} redirect to ${res.headers.get("location") ?? "(no location)"}`,
      fix: `Serve the manifest directly at ${manifestUrl.href}; Atrium does not follow redirects.`,
    });
    return report();
  }
  if (res.status !== 200) {
    add({
      id: "manifest.fetch",
      title: "Manifest found",
      status: "fail",
      detail: `GET ${manifestUrl.href} answered ${res.status}`,
      fix: `Serve the manifest at ${manifestUrl.href}, without authentication.`,
    });
    return report();
  }
  const text = await res.text();
  if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES) {
    add({ id: "manifest.fetch", title: "Manifest found", status: "fail", detail: "larger than 256 KiB" });
    return report();
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    add({ id: "manifest.fetch", title: "Manifest found", status: "fail", detail: "the body is not JSON" });
    return report();
  }
  const contentType = res.headers.get("content-type") ?? "";
  add({
    id: "manifest.fetch",
    title: "Manifest found",
    status: /^application\/([a-z.+-]*\+)?json/i.test(contentType) ? "pass" : "warn",
    detail: manifestUrl.href,
    fix: /json/i.test(contentType) ? undefined : "Serve it with content-type application/json.",
  });

  const validation = validateManifest(json, { manifestUrl: manifestUrl.href, registry: options.registry });
  const errors = validation.issues.filter((i) => i.severity === "error");
  const warnings = validation.issues.filter((i) => i.severity === "warning");
  const lines = (list: typeof errors) =>
    list.map((i) => `${i.path || "(manifest)"}: ${i.message}`).join("\n");
  if (!validation.ok || !validation.manifest) {
    add({
      id: "manifest.valid",
      title: "Manifest follows the contract",
      status: "fail",
      detail: lines(errors),
      fix: "See docs/CONTRACT.md in the Atrium repository.",
    });
    return report();
  }
  const m = validation.manifest;
  add({
    id: "manifest.valid",
    title: "Manifest follows the contract",
    status: warnings.length ? "warn" : "pass",
    detail: warnings.length ? lines(warnings) : `contract version ${m.atrium}`,
  });

  await checkHealth(m, http, add);
  await checkPages(m, http, add, options);
  await checkCapabilities(m, http, add, options);
  await checkMcp(m, http, add);
  await checkEvents(m, http, add);
  checkSignIn(m, add);

  return report(m);
}

type Http = (
  url: URL,
  headers?: Record<string, string>,
  init?: RequestInit,
) => Promise<{ res: Response } | { error: string }>;

function client(options: CheckOptions): Http {
  const f = options.fetch ?? fetch;
  return async (url, headers = {}, init = {}) => {
    try {
      const res = await f(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        ...init,
        headers: { "user-agent": "atrium-check", ...headers },
      });
      return { res };
    } catch (err) {
      return { error: networkError(err) };
    }
  };
}

/** The most useful text in a fetch error: the system error code (ECONNREFUSED, ENOTFOUND, ...) when there is one. */
function networkError(err: unknown): string {
  type E = { name?: string; message?: string; code?: string; cause?: unknown; errors?: unknown[] };
  const e = err as E;
  if (e?.name === "TimeoutError") return "timed out";
  for (let c = e?.cause as E | undefined, depth = 0; c && depth < 5; c = c.cause as E | undefined, depth++) {
    if (c.code) return c.code;
    const inner = c.errors?.find((x) => (x as E)?.code) as E | undefined;
    if (inner?.code) return inner.code;
  }
  return (e?.cause as E | undefined)?.message ?? e?.message ?? String(err);
}

async function readJson(res: Response): Promise<{ json?: unknown; error?: string }> {
  const text = await res.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return { error: "body larger than 5 MiB" };
  try {
    return { json: JSON.parse(text) };
  } catch {
    return { error: "body is not JSON" };
  }
}

async function checkHealth(m: Manifest, http: Http, add: (r: CheckResult) => void) {
  const title = "Health endpoint answers";
  if (!m.health) {
    add({
      id: "health",
      title,
      status: "warn",
      detail: "no health endpoint declared",
      fix: 'Add "health": "/api/health".',
    });
    return;
  }
  const url = resolveUrl(m.baseUrl, m.health);
  const got = await http(url, { accept: "application/json" });
  if ("error" in got)
    return add({ id: "health", title, status: "fail", detail: `${url.href}: ${got.error}` });
  if (got.res.status < 200 || got.res.status >= 300) {
    return add({
      id: "health",
      title,
      status: "fail",
      detail: `${url.href} answered ${got.res.status}`,
      fix: "Answer 2xx without a token while the system is up.",
    });
  }
  const { json } = await readJson(got.res);
  const def = defaultRegistry.get("health@1");
  const invalid = def && json !== undefined ? schemaErrors(def.response.schema, json) : "body is not JSON";
  add({
    id: "health",
    title,
    status: invalid ? "warn" : "pass",
    detail: invalid ? `the body does not follow health@1: ${invalid}` : url.href,
    fix: invalid ? 'Answer with { "status": "ok", "version": "..." }.' : undefined,
  });
}

async function checkPages(m: Manifest, http: Http, add: (r: CheckResult) => void, options: CheckOptions) {
  const nav = m.ui?.nav ?? [];
  if (!nav.length) {
    add({ id: "pages", title: "Pages are reachable", status: "skip", detail: "no pages declared (ui.nav)" });
    return;
  }
  const broken: string[] = [];
  let first: Response | undefined;
  for (const item of nav) {
    const url = resolveUrl(m.baseUrl, item.path);
    const got = await http(url, { accept: "text/html" });
    if ("error" in got) broken.push(`${labelText(item.label)} (${url.pathname}): ${got.error}`);
    else if (got.res.status >= 400 && got.res.status !== 401 && got.res.status !== 403) {
      broken.push(`${labelText(item.label)} (${url.pathname}): ${got.res.status}`);
    } else first ??= got.res;
  }
  add({
    id: "pages",
    title: "Pages are reachable",
    status: broken.length ? "fail" : "pass",
    detail: broken.length ? broken.join("\n") : `${nav.length} page${nav.length === 1 ? "" : "s"}`,
    fix: broken.length ? "Every ui.nav path must answer (a redirect to sign-in is fine)." : undefined,
  });

  const title = "Pages can be shown in Atrium";
  if (effective(m).embed === "link") {
    add({ id: "framing", title, status: "skip", detail: "ui.embed is link: pages open in a new tab" });
    return;
  }
  if (!first) return;
  const policy = framingPolicy(first.headers);
  const pageOrigin = new URL(m.baseUrl).origin;
  const describe =
    policy.frameAncestors.map((s) => `frame-ancestors ${s.join(" ")}`).join("; ") ||
    (policy.xFrameOptions
      ? `X-Frame-Options ${policy.xFrameOptions}`
      : "no frame-ancestors or X-Frame-Options");
  const fixFor = (origin: string) =>
    `Send Content-Security-Policy: frame-ancestors 'self' ${origin} when ATRIUM_URL is set (frameAncestors() in @atrium/sdk), or set ui.embed to "link".`;

  if (options.atriumOrigin) {
    const origin = new URL(options.atriumOrigin).origin;
    if (!allowsFraming(policy, origin, pageOrigin)) {
      return add({
        id: "framing",
        title,
        status: "fail",
        detail: `${describe} does not allow ${origin}`,
        fix: fixFor(origin),
      });
    }
    if (allowsAnyone(policy)) {
      return add({
        id: "framing",
        title,
        status: "warn",
        detail: `${describe}: any site can frame these pages`,
        fix: `Allow only Atrium: frame-ancestors 'self' ${origin}.`,
      });
    }
    return add({ id: "framing", title, status: "pass", detail: describe });
  }
  if (allowsAnyone(policy)) {
    return add({
      id: "framing",
      title,
      status: "warn",
      detail: `${describe}: any site can frame these pages (clickjacking)`,
      fix: "Send frame-ancestors 'self' plus the Atrium origin when ATRIUM_URL is set.",
    });
  }
  if (!allowsFraming(policy, "https://atrium.invalid", pageOrigin)) {
    return add({
      id: "framing",
      title,
      status: "warn",
      detail: `${describe}: only the system itself can frame these pages; pass --atrium-origin to check a configured system`,
      fix: fixFor("<ATRIUM_URL origin>"),
    });
  }
  add({ id: "framing", title, status: "pass", detail: describe });
}

async function checkCapabilities(
  m: Manifest,
  http: Http,
  add: (r: CheckResult) => void,
  options: CheckOptions,
) {
  const registry = options.registry ?? defaultRegistry;
  for (const p of m.provides ?? []) {
    const id = `capability:${p.capability}`;
    const title = `Capability ${p.capability}`;
    const def = registry.get(p.capability);
    if (def?.method === "POST") {
      add({
        id,
        title,
        status: "skip",
        detail: "POST capabilities are not called by check (they may change data)",
      });
      continue;
    }
    let url: URL;
    try {
      url = expandHref(m.baseUrl, p.href, def ? sampleParams(def) : {});
    } catch {
      add({
        id,
        title,
        status: "skip",
        detail: `${p.href} has placeholders check cannot fill (${templateVariables(p.href).join(", ")})`,
      });
      continue;
    }
    const accept = def?.response.contentType ?? "application/json";
    const anonymous = await http(url, { accept });
    if ("error" in anonymous) {
      add({ id, title, status: "fail", detail: `${url.href}: ${anonymous.error}` });
      continue;
    }
    const status = anonymous.res.status;
    if (status === 404 || status >= 500) {
      add({
        id,
        title,
        status: "fail",
        detail: `GET ${url.pathname}${url.search} answered ${status}`,
        fix: `Serve the capability at ${p.href}.`,
      });
      continue;
    }
    if (status >= 200 && status < 300) {
      add({
        id,
        title,
        status: "warn",
        detail: `answers without a token${def ? `; ${(await responseProblem(def, anonymous.res)) ?? "response follows the registry schema"}` : ""}`,
        fix: "Require a bearer token. From milestone M4 Atrium issues tokens scoped to the capability.",
      });
      continue;
    }
    if (status !== 401 && status !== 403) {
      add({ id, title, status: "warn", detail: `answered ${status} without a token (expected 401)` });
      continue;
    }
    if (!options.token) {
      add({
        id,
        title,
        status: "pass",
        detail: "protected (401 without a token); pass --token to check the response",
      });
      continue;
    }
    const authed = await http(url, { accept, authorization: `Bearer ${options.token}` });
    if ("error" in authed) {
      add({ id, title, status: "fail", detail: `${url.href}: ${authed.error}` });
    } else if (authed.res.status < 200 || authed.res.status >= 300) {
      add({ id, title, status: "fail", detail: `answered ${authed.res.status} with the token` });
    } else if (!def) {
      add({
        id,
        title,
        status: "pass",
        detail: "protected, and answers with the token (system-defined, no registry schema)",
      });
    } else {
      const problem = await responseProblem(def, authed.res);
      add({
        id,
        title,
        status: problem ? "fail" : "pass",
        detail: problem ?? "protected; the response follows the registry schema",
        fix: problem ? `See packages/contract/capabilities/${def.name}.json.` : undefined,
      });
    }
  }
}

async function checkMcp(m: Manifest, http: Http, add: (r: CheckResult) => void) {
  const title = "MCP server is protected";
  if (!m.mcp) return add({ id: "mcp", title, status: "skip", detail: "no MCP server declared" });
  const url = resolveUrl(m.baseUrl, m.mcp.url);
  const got = await http(
    url,
    { accept: "application/json, text/event-stream", "content-type": "application/json" },
    {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "atrium-check", version: "0" },
        },
      }),
    },
  );
  if ("error" in got) return add({ id: "mcp", title, status: "fail", detail: `${url.href}: ${got.error}` });
  const s = got.res.status;
  if (s === 401)
    return add({ id: "mcp", title, status: "pass", detail: `${url.pathname} answers 401 without a token` });
  if (s >= 200 && s < 300) {
    return add({
      id: "mcp",
      title,
      status: "warn",
      detail: "the MCP server answers without a token",
      fix: "Require a bearer token.",
    });
  }
  add({
    id: "mcp",
    title,
    status: "fail",
    detail: `POST ${url.pathname} answered ${s}`,
    fix: "Serve MCP (Streamable HTTP) at mcp.url.",
  });
}

async function checkEvents(m: Manifest, http: Http, add: (r: CheckResult) => void) {
  const title = "Event endpoint rejects unsigned events";
  if (!m.events?.subscribes?.length)
    return add({ id: "events", title, status: "skip", detail: "subscribes to no events" });
  const url = resolveUrl(m.baseUrl, effective(m).eventsEndpoint);
  const got = await http(
    url,
    { "content-type": "application/cloudevents+json" },
    {
      method: "POST",
      body: JSON.stringify({
        specversion: "1.0",
        id: "atrium-check",
        source: "atrium-check",
        type: m.events.subscribes[0]!.replace(/@\d+$/, ""),
        data: {},
      }),
    },
  );
  if ("error" in got)
    return add({ id: "events", title, status: "fail", detail: `${url.href}: ${got.error}` });
  const s = got.res.status;
  if (s === 400 || s === 401 || s === 403)
    return add({ id: "events", title, status: "pass", detail: `${url.pathname} answered ${s}` });
  if (s >= 200 && s < 300) {
    return add({
      id: "events",
      title,
      status: "fail",
      detail: `${url.pathname} accepted an unsigned event`,
      fix: "Verify Atrium's signature header before acting on an event.",
    });
  }
  add({
    id: "events",
    title,
    status: "fail",
    detail: `POST ${url.pathname} answered ${s}`,
    fix: "Serve the events endpoint.",
  });
}

function checkSignIn(m: Manifest, add: (r: CheckResult) => void) {
  const oidc = m.auth?.oidc;
  if (!oidc) {
    add({ id: "sign-in", title: "Sign-in through Atrium", status: "skip", detail: "auth.oidc not declared" });
    return;
  }
  add({
    id: "sign-in",
    title: "Sign-in through Atrium",
    status: "pass",
    detail: `redirect URIs: ${oidc.redirectUris.map((u) => resolveUrl(m.baseUrl, u).href).join(", ")}`,
  });
}

/** Values for a capability's required parameters, from the schema's examples or defaults. */
function sampleParams(def: CapabilityDefinition): Record<string, string> {
  const props = (def.params?.properties ?? {}) as Record<
    string,
    { examples?: unknown[]; default?: unknown; type?: string }
  >;
  const out: Record<string, string> = {};
  for (const name of capabilityParams(def).required) {
    const p = props[name] ?? {};
    out[name] = String(p.examples?.[0] ?? p.default ?? (p.type === "integer" ? 1 : "test"));
  }
  return out;
}

async function responseProblem(def: CapabilityDefinition, res: Response): Promise<string | undefined> {
  const { json, error } = await readJson(res);
  if (error) return error;
  const type = res.headers.get("content-type") ?? "";
  const problem = schemaErrors(def.response.schema, json);
  if (problem) return `the response does not follow ${def.name}: ${problem}`;
  if (!type.toLowerCase().startsWith(def.response.contentType)) {
    return type.includes("json")
      ? undefined
      : `content-type is ${type || "missing"}, expected ${def.response.contentType}`;
  }
  return undefined;
}

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
const compiled = new WeakMap<JsonSchema, ValidateFunction>();

function schemaErrors(schema: JsonSchema, value: unknown): string | undefined {
  let validate = compiled.get(schema);
  if (!validate) compiled.set(schema, (validate = ajv.compile(schema)));
  if (validate(value)) return undefined;
  return (validate.errors ?? [])
    .slice(0, 3)
    .map((e) => `${e.instancePath || "(body)"} ${e.message}`)
    .join("; ");
}
