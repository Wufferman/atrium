import type { z } from "zod";
import { capabilityParams, type CapabilityRegistry } from "./capability.js";
import { manifestUrlFor, templateVariables } from "./href.js";
import { manifestSchema, MANIFEST_DEFAULTS, roleIdOf, type Manifest } from "./manifest.js";
import { isOwnedBy, RESERVED_SYSTEM_IDS } from "./names.js";
import { registry as defaultRegistry } from "./registry.js";

export interface Issue {
  severity: "error" | "warning";
  /** Where in the manifest, for example `provides[0].capability`. Empty for the whole document. */
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  /** The parsed manifest, when there are no errors. */
  manifest?: Manifest;
  issues: Issue[];
}

export interface ValidateOptions {
  /** The registry of known capabilities. Defaults to the one shipped with this package. */
  registry?: CapabilityRegistry;
  /** The URL the manifest was fetched from. When given, it must match `baseUrl`. */
  manifestUrl?: string;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return LOCAL_HOSTS.has(host) || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

/**
 * Checks a manifest against the contract: its shape (the JSON Schema), then the rules a schema cannot
 * express, such as names a system may use and references between fields.
 */
export function validateManifest(input: unknown, options: ValidateOptions = {}): ValidationResult {
  const parsed = manifestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: zodIssues(parsed.error, input) };
  const m = parsed.data;
  const issues: Issue[] = [];
  const error = (path: string, message: string) => issues.push({ severity: "error", path, message });
  const warning = (path: string, message: string) => issues.push({ severity: "warning", path, message });
  const registry = options.registry ?? defaultRegistry;

  for (const key of Object.keys(m)) {
    if (!(key in manifestSchema.shape) && !key.startsWith("x-")) {
      error(key, "unknown field; extensions must start with x-");
    }
  }

  if (RESERVED_SYSTEM_IDS.has(m.id)) error("id", `"${m.id}" is reserved by Atrium`);

  const base = new URL(m.baseUrl);
  if (base.search || base.hash) error("baseUrl", "must not have a query or fragment");
  if (base.pathname.length > 1 && base.pathname.endsWith("/")) warning("baseUrl", "drop the trailing /");
  if (base.protocol === "http:" && !isLocalUrl(m.baseUrl)) {
    warning("baseUrl", "uses http; Atrium registers only https systems outside local development");
  }
  if (options.manifestUrl) {
    const expected = manifestUrlFor(m.baseUrl).href;
    if (new URL(options.manifestUrl).href !== expected) {
      error(
        "baseUrl",
        `the manifest is served from ${options.manifestUrl}, but baseUrl says it belongs at ${expected}`,
      );
    }
  }

  const roleIds = (m.roles ?? []).map(roleIdOf);
  duplicates(roleIds).forEach((id) => error("roles", `role "${id}" is declared twice`));
  const declaredRoles = new Set(roleIds);

  const nav = m.ui?.nav ?? [];
  duplicates(nav.map((n) => n.path)).forEach((p) => error("ui.nav", `two items use the path ${p}`));
  nav.forEach((item, i) =>
    (item.roles ?? []).forEach((r) => {
      if (!declaredRoles.has(r)) error(`ui.nav[${i}].roles`, `role "${r}" is not declared in roles`);
    }),
  );

  const provides = m.provides ?? [];
  duplicates(provides.map((p) => p.capability)).forEach((c) => error("provides", `${c} is provided twice`));
  provides.forEach((p, i) => {
    const at = `provides[${i}]`;
    const def = registry.get(p.capability);
    const vars = templateVariables(p.href);
    if (!def) {
      if (!isOwnedBy(p.capability, m.id)) {
        error(
          `${at}.capability`,
          `${p.capability} is not in the capability registry; use a registry name or one that starts with "${m.id}."`,
        );
      }
      return;
    }
    if (def.providedBy === "atrium")
      warning(`${at}.capability`, `${p.capability} is normally provided by Atrium itself`);
    if (def.status === "deprecated") warning(`${at}.capability`, `${p.capability} is deprecated`);
    const params = capabilityParams(def);
    vars
      .filter((v) => !params.all.includes(v))
      .forEach((v) =>
        error(
          `${at}.href`,
          `{${v}} is not a parameter of ${p.capability} (${params.all.join(", ") || "none"})`,
        ),
      );
  });

  const provided = new Set(provides.map((p) => p.capability));
  const requires = m.requires ?? [];
  duplicates(requires.map((r) => r.capability)).forEach((c) => error("requires", `${c} is required twice`));
  requires.forEach((r, i) => {
    if (provided.has(r.capability))
      warning(`requires[${i}]`, `${r.capability} is also provided by this system`);
    if (r.optional === false) {
      warning(
        `requires[${i}].optional`,
        "a required capability makes the system depend on others; prefer optional",
      );
    }
  });

  (m.events?.emits ?? []).forEach((e, i) => {
    if (!isOwnedBy(e, m.id))
      error(`events.emits[${i}]`, `${e} must start with "${m.id}." (a system only emits its own events)`);
  });
  duplicates(m.events?.emits ?? []).forEach((e) => error("events.emits", `${e} is listed twice`));
  duplicates(m.events?.subscribes ?? []).forEach((e) => error("events.subscribes", `${e} is listed twice`));

  if (!m.atriumUrls?.length)
    warning(
      "atriumUrls",
      "name the Atrium this system belongs to (its ATRIUM_URL); until then no Atrium registers it",
    );
  if (!m.health) warning("health", "declare a health endpoint so Atrium can show whether the system is up");

  const errors = issues.some((i) => i.severity === "error");
  return { ok: !errors, manifest: errors ? undefined : m, issues };
}

/** The defaults applied to fields a manifest leaves out. */
export function effective(m: Manifest) {
  return {
    embed: m.ui?.embed ?? MANIFEST_DEFAULTS.embed,
    eventsEndpoint: m.events?.endpoint ?? MANIFEST_DEFAULTS.eventsEndpoint,
    roleClaim: m.auth?.oidc?.roleClaim ?? MANIFEST_DEFAULTS.roleClaim,
  };
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const v of values) (seen.has(v) ? dup : seen).add(v);
  return [...dup];
}

function zodIssues(error: z.ZodError, input: unknown): Issue[] {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return [{ severity: "error", path: "", message: "the manifest must be a JSON object" }];
  }
  return error.issues.map((i) => ({
    severity: "error" as const,
    path: i.path
      .map((p, n) => (typeof p === "number" ? `[${p}]` : n === 0 ? String(p) : `.${String(p)}`))
      .join(""),
    message: i.code === "invalid_type" && i.message.includes("undefined") ? "is required" : i.message,
  }));
}
