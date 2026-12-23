import { z } from "zod";
import { ROLE_ID_PATTERN, SYSTEM_ID_PATTERN, VERSIONED_NAME_PATTERN } from "./names.js";

/** The contract version this package implements. A manifest says which one it follows in `atrium`. */
export const CONTRACT_VERSION = 1;

/** A path under the system's base URL: starts with `/`, no fragment. */
const path = z
  .string()
  .max(512)
  .regex(/^\/(?!\/)[^\s#?]*$/, "must be a path that starts with / (no query, fragment or spaces)");

/** A path that may carry `{variable}` placeholders and a fixed query string. */
const hrefTemplate = z
  .string()
  .max(512)
  .regex(/^\/(?!\/)[^\s#]*$/, "must be a path that starts with / (no fragment or spaces)");

const versionedName = z
  .string()
  .regex(VERSIONED_NAME_PATTERN, "must look like area.what@1 (lower case segments, a major version)");

const roleId = z
  .string()
  .regex(ROLE_ID_PATTERN, "must be lower case letters, digits or -, starting with a letter");

/** A label, either one string or one per language (BCP 47 tags such as `en`, `da`); `en` is the fallback. */
const label = z.union([
  z.string().min(1).max(64),
  z
    .record(
      z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, "must be a language tag such as en or da"),
      z.string().min(1).max(64),
    )
    .refine((r) => typeof r.en === "string", "must include an en entry"),
]);

const icon = z
  .string()
  .max(512)
  .regex(
    /^(\/(?!\/)[^\s]*|https:\/\/[^\s]+|[a-z][a-z0-9-]{0,31})$/,
    "must be a path, an https URL or an icon name",
  );

const httpUrl = z
  .string()
  .max(512)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password;
    } catch {
      return false;
    }
  }, "must be an absolute http(s) URL without credentials");

const role = z.union([
  roleId,
  z.strictObject({ id: roleId, label: label.optional(), description: z.string().max(500).optional() }),
]);

const navItem = z.strictObject({
  label,
  path,
  icon: icon.optional(),
  /** Roles that see this item. Empty or absent: everyone with any role in the system. */
  roles: z.array(roleId).max(32).optional(),
});

const provided = z.strictObject({
  capability: versionedName,
  /** Where the capability is served, relative to `baseUrl`. `{name}` placeholders are filled from parameters. */
  href: hrefTemplate,
  /** The OAuth scope a caller's token must carry. Defaults to the registry's scope for the capability. */
  scope: z
    .string()
    .regex(/^[a-z][a-z0-9:._-]{0,63}$/, "must be a scope such as inventory:read")
    .optional(),
  description: z.string().max(500).optional(),
});

const required = z.strictObject({
  capability: versionedName,
  /** When true (the default) the system must work without it. */
  optional: z.boolean().optional(),
  description: z.string().max(500).optional(),
});

/** The manifest a system serves at `<baseUrl>/.well-known/atrium.json` (contract version 1). */
export const manifestSchema = z.looseObject({
  atrium: z.literal(CONTRACT_VERSION),
  id: z
    .string()
    .regex(SYSTEM_ID_PATTERN, "must be 2 to 32 lower case letters, digits or -, starting with a letter"),
  name: z.string().min(1).max(64),
  version: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  baseUrl: httpUrl,
  /**
   * The Atrium instances this system belongs to. An Atrium registers and uses a system only when it is named here, so
   * nobody can attach a system to their Atrium without its operator's consent. Usually the system's ATRIUM_URL.
   */
  atriumUrls: z.array(httpUrl).max(10).optional(),
  icon: icon.optional(),
  docs: httpUrl.optional(),
  auth: z
    .strictObject({
      oidc: z
        .strictObject({
          redirectUris: z.array(path).min(1).max(10),
          postLogoutRedirectUris: z.array(path).max(10).optional(),
          /** The ID token claim the system reads roles from. Defaults to `roles`. */
          roleClaim: z.string().min(1).max(64).optional(),
        })
        .optional(),
    })
    .optional(),
  roles: z.array(role).max(64).optional(),
  ui: z
    .strictObject({
      /** `iframe` (default): pages show inside the Atrium shell. `link`: they open in a new tab. */
      embed: z.enum(["iframe", "link"]).optional(),
      nav: z.array(navItem).max(20).optional(),
      settingsPath: path.optional(),
    })
    .optional(),
  provides: z.array(provided).max(100).optional(),
  requires: z.array(required).max(100).optional(),
  events: z
    .strictObject({
      emits: z.array(versionedName).max(200).optional(),
      subscribes: z.array(versionedName).max(200).optional(),
      /** Where Atrium delivers subscribed events. Defaults to `/api/atrium/events`. */
      endpoint: path.optional(),
    })
    .optional(),
  mcp: z.strictObject({ url: path, description: z.string().max(500).optional() }).optional(),
  /** A GET endpoint answering 2xx when the system is up, ideally with a `health@1` body. */
  health: path.optional(),
  /** A GET endpoint returning a JSON Schema for the system's Atrium-managed settings. */
  settings: path.optional(),
});

export type Manifest = z.infer<typeof manifestSchema>;
export type ManifestRole = NonNullable<Manifest["roles"]>[number];
export type NavItem = NonNullable<NonNullable<Manifest["ui"]>["nav"]>[number];
export type ProvidedCapability = NonNullable<Manifest["provides"]>[number];
export type RequiredCapability = NonNullable<Manifest["requires"]>[number];
export type Label = NavItem["label"];

/** Defaults the contract applies when a field is left out. */
export const MANIFEST_DEFAULTS = {
  embed: "iframe",
  eventsEndpoint: "/api/atrium/events",
  roleClaim: "roles",
  requiredOptional: true,
} as const;

export function roleIdOf(role: ManifestRole): string {
  return typeof role === "string" ? role : role.id;
}

/** The label in the requested language, falling back to English. */
export function labelText(value: Label, language = "en"): string {
  return typeof value === "string" ? value : (value[language] ?? value.en ?? Object.values(value)[0] ?? "");
}
