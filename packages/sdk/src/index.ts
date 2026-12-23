import {
  manifestUrlFor,
  validateManifest,
  WELL_KNOWN_PATH,
  type Issue,
  type Manifest,
  type ValidateOptions,
} from "@atrium/contract";

export * from "@atrium/contract";

/** Thrown by {@link defineManifest} when a manifest breaks the contract. */
export class ManifestError extends Error {
  constructor(readonly issues: Issue[]) {
    super(
      `Invalid Atrium manifest:\n${issues
        .filter((i) => i.severity === "error")
        .map((i) => `  - ${i.path || "(manifest)"}: ${i.message}`)
        .join("\n")}`,
    );
    this.name = "ManifestError";
  }
}

export interface DefineManifestOptions extends ValidateOptions {
  /** Called with each warning. Defaults to `console.warn`; pass `() => {}` to silence. */
  onWarning?: (issue: Issue) => void;
}

/**
 * Validates a manifest when the system starts, so a broken manifest fails fast in development and CI
 * instead of at registration. Returns the manifest unchanged.
 */
export function defineManifest<M extends Manifest>(manifest: M, options: DefineManifestOptions = {}): M {
  const result = validateManifest(manifest, options);
  if (!result.ok) throw new ManifestError(result.issues);
  const warn = options.onWarning ?? ((i: Issue) => console.warn(`[atrium] ${i.path}: ${i.message}`));
  result.issues.filter((i) => i.severity === "warning").forEach((i) => warn(i));
  return manifest;
}

/** The HTTP answer for `GET <baseUrl>/.well-known/atrium.json`, for any server framework. */
export function manifestResponse(manifest: Manifest): {
  status: 200;
  headers: Record<string, string>;
  body: string;
} {
  return {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
    body: JSON.stringify(manifest),
  };
}

/** The path the manifest is served at, relative to the system's base URL. */
export const manifestPath = WELL_KNOWN_PATH;

export interface AtriumSettings {
  /** True when the system should integrate (ATRIUM_URL is set). Everything Atrium-related stays off otherwise. */
  enabled: boolean;
  /** Atrium's URL, for example https://atrium.example.com. */
  url?: URL;
  /** Atrium's origin: the one value a system adds to `frame-ancestors` so its pages can show in the shell. */
  origin?: string;
  /** A one-time token that lets the system register itself at start-up (used from milestone M2). */
  registrationToken?: string;
}

/**
 * Reads the standard settings from the environment: `ATRIUM_URL` and `ATRIUM_REGISTRATION_TOKEN`.
 * An invalid ATRIUM_URL throws, so a typo is found at start-up rather than as a silent "off".
 */
export function atriumSettings(env: Record<string, string | undefined> = process.env): AtriumSettings {
  const raw = env.ATRIUM_URL?.trim();
  if (!raw) return { enabled: false };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`ATRIUM_URL is not a URL: ${raw}`);
  }
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("ATRIUM_URL must use https (http is accepted only for localhost)");
  }
  return {
    enabled: true,
    url,
    origin: url.origin,
    registrationToken: env.ATRIUM_REGISTRATION_TOKEN?.trim() || undefined,
  };
}

/**
 * The `frame-ancestors` source list that lets Atrium show the system's pages, and nobody else:
 * `'self' <atrium origin>` when Atrium is configured, `'self'` otherwise.
 */
export function frameAncestors(settings: AtriumSettings): string {
  return settings.origin ? `'self' ${settings.origin}` : "'self'";
}

export { manifestUrlFor };
