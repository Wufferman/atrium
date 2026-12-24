/** A system id: lower case, starts with a letter, 2 to 32 characters. Used as prefix for its own names. */
export const SYSTEM_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

/** Ids a system may not take, because Atrium uses them itself (for example as MCP tool prefix). */
export const RESERVED_SYSTEM_IDS: ReadonlySet<string> = new Set([
  "atrium",
  "admin",
  "api",
  "mcp",
  "system",
  "www",
]);

const SEGMENT = "[a-z][a-z0-9-]*";

/**
 * A versioned name: dot-separated segments and a major version, for example `inventory.sbom@1` or
 * `archlens.landscape.changed@1`. Capability names and event types share this format.
 */
export const VERSIONED_NAME_PATTERN = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})*@[1-9][0-9]{0,3}$`);

/** A role id: lower case, starts with a letter. */
export const ROLE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

export interface VersionedName {
  /** The name without the version, for example `inventory.sbom`. */
  base: string;
  /** The major version, for example `1`. */
  major: number;
  /** The full name, for example `inventory.sbom@1`. */
  name: string;
}

export function parseVersionedName(name: string): VersionedName | null {
  if (!VERSIONED_NAME_PATTERN.test(name)) return null;
  const at = name.lastIndexOf("@");
  return { base: name.slice(0, at), major: Number(name.slice(at + 1)), name };
}

/** True when the name belongs to the system: it starts with `<systemId>.`. */
export function isOwnedBy(name: string, systemId: string): boolean {
  return name.startsWith(`${systemId}.`);
}

/**
 * The JWS algorithms Atrium can sign tokens and events with. ML-DSA-65 (FIPS 204, NIST security category 3) is the
 * quantum-safe one; RS256 is for verifiers that do not support it yet.
 */
export const TOKEN_SIGNING_ALGORITHMS = ["ML-DSA-65", "RS256"] as const;
export type TokenSigningAlgorithm = (typeof TOKEN_SIGNING_ALGORITHMS)[number];
