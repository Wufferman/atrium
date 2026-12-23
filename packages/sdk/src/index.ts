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
  /** A registration token that lets the system register itself with Atrium at start-up. */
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

export interface RegistrationResult {
  /** What happened: registered or re-read, skipped (Atrium or the token not configured), or failed. */
  outcome: "registered" | "skipped" | "failed";
  status?: "pending" | "active" | "disabled";
  /** True when an admin must approve what the manifest asks for before Atrium uses it. */
  needsApproval?: boolean;
  error?: string;
}

/**
 * Asks Atrium to read this system's manifest. Call it at start-up, after the server listens. It never throws, so a
 * system starts even when Atrium is down: the outcome is logged (pass `log`) and returned. Atrium also re-reads
 * every registered manifest periodically, so a missed registration heals itself once the system is registered.
 */
export async function registerWithAtrium(
  settings: AtriumSettings,
  manifest: Pick<Manifest, "baseUrl" | "id">,
  options: { fetch?: typeof fetch; log?: (message: string) => void; timeoutMs?: number } = {},
): Promise<RegistrationResult> {
  const log = options.log ?? ((m: string) => console.log(`[atrium] ${m}`));
  if (!settings.enabled || !settings.url || !settings.registrationToken) {
    return { outcome: "skipped" };
  }
  try {
    const res = await (options.fetch ?? fetch)(new URL("/api/register", settings.url), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      headers: { authorization: `Bearer ${settings.registrationToken}`, "content-type": "application/json" },
      body: JSON.stringify({ url: manifest.baseUrl }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      status?: RegistrationResult["status"];
      needsApproval?: boolean;
    };
    if (!res.ok) {
      const error = `registration of "${manifest.id}" failed (${res.status}): ${body.error ?? "no details"}`;
      log(error);
      return { outcome: "failed", error };
    }
    log(
      body.needsApproval
        ? `registered "${manifest.id}"; an Atrium admin must approve it before it is used`
        : `registered "${manifest.id}" (${body.status})`,
    );
    return { outcome: "registered", status: body.status, needsApproval: body.needsApproval };
  } catch (err) {
    const error = `could not reach Atrium at ${settings.url.origin}: ${(err as Error).message}`;
    log(error);
    return { outcome: "failed", error };
  }
}

/**
 * The OpenID Connect issuer to configure in the system's OIDC library, when the system signs people in through
 * Atrium: `<ATRIUM_URL>/oidc`. Discovery is at `<issuer>/.well-known/openid-configuration`. Ask for the scopes
 * `openid email profile roles`; the person's roles in this system arrive in the manifest's `roleClaim` (default
 * `roles`). The client id is the system's id; an Atrium administrator creates the client secret.
 */
export function oidcIssuer(settings: AtriumSettings): string | undefined {
  return settings.enabled && settings.url ? new URL("/oidc", settings.url).href : undefined;
}
