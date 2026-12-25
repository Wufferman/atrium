import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  CONFIRM_PATH,
  confirmProof,
  connectTokenHash,
  normalizeAtriumUrl,
  expandHref,
  isLocalUrl,
  MANIFEST_DEFAULTS,
  manifestUrlFor,
  validateManifest,
  WELL_KNOWN_PATH,
  type Issue,
  type Manifest,
  type TokenSigningAlgorithm,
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
  /** Where ATRIUM_URL is read, to tell whether the integration is on. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
}

/**
 * Validates a manifest when the system starts, so a broken manifest fails fast in development and CI
 * instead of at registration. Returns the manifest unchanged, except that `ML-DSA-65` is left out of `tokenSigning`
 * on a Node that cannot verify it (before 24.7), when another algorithm is listed.
 */
export function defineManifest<M extends Manifest>(manifest: M, options: DefineManifestOptions = {}): M {
  const result = validateManifest(manifest, options);
  // ML-DSA-65 only where this runtime can verify it: otherwise Atrium would sign tokens the system refuses.
  let served = manifest;
  const signing = manifest.tokenSigning ?? MANIFEST_DEFAULTS.tokenSigning;
  if (result.ok && signing.includes("ML-DSA-65") && !mlDsaHere()) {
    const rest = signing.filter((a) => a !== "ML-DSA-65");
    // Only an error with the integration on (ATRIUM_URL): without it the system must start exactly as before.
    const on = !!(options.env ?? process.env).ATRIUM_URL?.trim();
    result.issues.push({
      severity: rest.length || !on ? "warning" : "error",
      path: "tokenSigning",
      message: `ML-DSA-65${manifest.tokenSigning ? "" : " (the default)"} needs Node 24.7 or later (this is ${process.version})${
        rest.length
          ? `; the manifest lists only ${rest.join(", ")} until then`
          : ': upgrade Node, or set "tokenSigning": ["RS256"] (not quantum safe) until you can'
      }`,
    });
    if (rest.length) served = { ...manifest, tokenSigning: rest };
    else if (on) result.ok = false;
  }
  if (!result.ok) throw new ManifestError(result.issues);
  const warn = options.onWarning ?? ((i: Issue) => console.warn(`[atrium] ${i.path}: ${i.message}`));
  result.issues.filter((i) => i.severity === "warning").forEach((i) => warn(i));
  return served;
}

let mlDsa: boolean | undefined;
/** True when this runtime verifies ML-DSA (Node 24.7 and later). */
export function mlDsaHere(): boolean {
  if (mlDsa === undefined) {
    try {
      generateKeyPairSync("ml-dsa-65" as Parameters<typeof generateKeyPairSync>[0]);
      mlDsa = true;
    } catch {
      mlDsa = false;
    }
  }
  return mlDsa;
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
  /**
   * The connect token an Atrium administrator created for this system (ATRIUM_CONNECT_TOKEN). The system proves with
   * it that it consents to this Atrium (confirmResponse), and may register itself with it (registerWithAtrium). It is
   * never sent anywhere; keep it like a password.
   */
  connectToken?: string;
  /**
   * The system's Atrium client secret: for OIDC sign-in, events, notifications and capabilities. ATRIUM_CLIENT_SECRET
   * when set; otherwise it follows from the connect token (`clientSecretFromConnectToken`), so nothing more is copied.
   */
  clientSecret?: string;
  /** True when the client secret was derived from the connect token rather than set. */
  clientSecretDerived?: boolean;
}

/** Where the system answers Atrium's challenge: POST `<baseUrl>/.well-known/atrium-confirm`. */
export const confirmPath = CONFIRM_PATH;

/**
 * Answers Atrium's challenge, proving that this system holds the connect token Atrium issued (see `CONFIRM_PATH`).
 * Serve it for POST requests to `confirmPath`, passing the parsed JSON body. It answers only the Atrium in ATRIUM_URL,
 * only for this system's id, and 404 when the system has no connect token, so it reveals nothing to anyone else.
 */
export async function confirmResponse(
  settings: AtriumSettings,
  manifest: Pick<Manifest, "id">,
  body: unknown,
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  const answer = (status: number, value: object) => ({
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify(value),
  });
  if (!settings.enabled || !settings.url || !settings.connectToken) {
    return answer(404, { error: "this system is not connected to an Atrium" });
  }
  const c = body as { atrium?: unknown; system?: unknown; nonce?: unknown } | null;
  if (!c || typeof c.atrium !== "string" || typeof c.system !== "string" || typeof c.nonce !== "string") {
    return answer(400, { error: "expected { atrium, system, nonce }" });
  }
  if (c.nonce.length < 16 || c.nonce.length > 200)
    return answer(400, { error: "nonce must be 16 to 200 characters" });
  let sameAtrium = false;
  try {
    sameAtrium = normalizeAtriumUrl(c.atrium) === normalizeAtriumUrl(settings.url);
  } catch {
    /* not a URL */
  }
  if (!sameAtrium) return answer(403, { error: "this system belongs to another Atrium" });
  if (c.system !== manifest.id) return answer(400, { error: `this is "${manifest.id}", not "${c.system}"` });
  const proof = await confirmProof(await connectTokenHash(settings.connectToken), {
    atrium: c.atrium,
    system: c.system,
    nonce: c.nonce,
  });
  return answer(200, { proof });
}

/**
 * Reads the standard settings from the environment: `ATRIUM_URL`, `ATRIUM_CONNECT_TOKEN` and `ATRIUM_CLIENT_SECRET`.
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
  // The same rule as manifests: plain http only on this machine (localhost, *.localhost, loopback addresses).
  if (url.protocol !== "https:" && !isLocalUrl(url.href)) {
    throw new Error("ATRIUM_URL must use https (http is accepted only for localhost and *.localhost)");
  }
  const connectToken = env.ATRIUM_CONNECT_TOKEN?.trim() || undefined;
  const set = env.ATRIUM_CLIENT_SECRET?.trim() || undefined;
  const derived = !set && connectToken ? deriveClientSecret(connectToken, url) : undefined;
  return {
    enabled: true,
    url,
    origin: url.origin,
    connectToken,
    clientSecret: set ?? derived,
    ...(derived ? { clientSecretDerived: true } : {}),
  };
}

/** `clientSecretFromConnectToken` from @atrium/contract, synchronously, so settings stay a plain object. */
function deriveClientSecret(token: string, atrium: URL): string {
  const hash = createHash("sha256").update(token).digest("hex");
  const message = ["atrium-client-secret/1", normalizeAtriumUrl(atrium)].join("\n");
  return `atr_cs_${createHmac("sha256", hash).update(message).digest("base64url")}`;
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
  if (!settings.enabled || !settings.url || !settings.connectToken) {
    return { outcome: "skipped" };
  }
  try {
    const res = await (options.fetch ?? fetch)(new URL("/api/register", settings.url), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      headers: { authorization: `Bearer ${settings.connectToken}`, "content-type": "application/json" },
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

// ---------------------------------------------------------------------------------------------------------------
// Capabilities: providers verify Atrium's tokens; callers get tokens from Atrium's broker.

/** What a provider learns from a valid Atrium token. */
export interface AtriumToken {
  /** The calling system, or the person when the call is on someone's behalf. */
  subject: string;
  /** The calling system. */
  caller: string;
  capability: string;
  scope: string;
  /** Set when the call is on behalf of a person: their roles in this (the providing) system. */
  person?: { id: string; email?: string; roles: string[] };
}

export class AtriumTokenError extends Error {}

type KeySource = Parameters<typeof jwtVerify>[1];
const jwksCache = new Map<string, KeySource>();

/** Where Atrium publishes the keys it signs tokens and events for systems with (ML-DSA-65 and RS256). */
export const ATRIUM_JWKS_PATH = "/.well-known/atrium-jwks.json";

/** Atrium's keys for systems (ML-DSA-65 and RS256), from its JWKS. */
function atriumKeys(settings: AtriumSettings): KeySource {
  const url = new URL(ATRIUM_JWKS_PATH, settings.url).href;
  let keys = jwksCache.get(url);
  if (!keys) jwksCache.set(url, (keys = createRemoteJWKSet(new URL(url)) as unknown as KeySource));
  return keys;
}

/**
 * The algorithms a token may be signed with: those given, else both. ML-DSA-65 only where the runtime has it.
 * Pass the manifest's `tokenSigning` to refuse RS256 once the system lists ML-DSA-65 alone.
 */
function algorithmsFor(given?: readonly TokenSigningAlgorithm[]): TokenSigningAlgorithm[] {
  const wanted = given?.length ? [...given] : (["ML-DSA-65", "RS256"] as TokenSigningAlgorithm[]);
  return wanted.filter((a) => a !== "ML-DSA-65" || mlDsaHere());
}

/**
 * Verifies a bearer token issued by Atrium for this system: signature (Atrium's JWKS), issuer, audience (this system's
 * id), expiry and, when given, scope. Throws AtriumTokenError; answer 401 then.
 */
export async function verifyAtriumToken(
  settings: AtriumSettings,
  token: string,
  expected: {
    systemId: string;
    scope?: string;
    jwks?: Parameters<typeof jwtVerify>[1];
    /** The manifest's tokenSigning: the algorithms to accept. Defaults to ML-DSA-65 and RS256. */
    algorithms?: readonly TokenSigningAlgorithm[];
  },
): Promise<AtriumToken> {
  const issuer = oidcIssuer(settings);
  if (!issuer) throw new AtriumTokenError("Atrium is not configured (ATRIUM_URL)");
  const keys = expected.jwks ?? atriumKeys(settings);
  try {
    const { payload } = await jwtVerify(token, keys as Parameters<typeof jwtVerify>[1] & object, {
      issuer,
      audience: expected.systemId,
      typ: "at+jwt",
      algorithms: algorithmsFor(expected.algorithms),
    });
    const scope = String(payload.scope ?? "");
    if (expected.scope && !scope.split(" ").includes(expected.scope)) {
      throw new AtriumTokenError(`the token's scope is "${scope}", not "${expected.scope}"`);
    }
    const act = payload.act as { sub?: string } | undefined;
    return {
      subject: String(payload.sub),
      caller: String(payload.client_id),
      capability: String(payload.cap),
      scope,
      person: act?.sub
        ? {
            id: String(payload.sub),
            email: payload.email as string | undefined,
            roles: (payload.roles as string[]) ?? [],
          }
        : undefined,
    };
  } catch (err) {
    if (err instanceof AtriumTokenError) throw err;
    throw new AtriumTokenError((err as Error).message);
  }
}

export interface ProviderInfo {
  id: string;
  name: string;
  baseUrl: string;
  href: string;
  scope: string;
}

export interface CapabilityCall {
  /** Which provider to use when several provide the capability. */
  provider?: string;
  /** Parameters: they fill {placeholders} in the provider's href; the rest become query parameters. */
  params?: Record<string, string | number | boolean | undefined>;
  /** Call on behalf of a person: their Atrium access token from signing in (RFC 8693 token exchange). */
  onBehalfOf?: string;
  init?: RequestInit;
}

/**
 * A client for the capabilities this system `requires`. Atrium tells it who provides each and gives it a short-lived
 * token; the system never stores another system's URL or key.
 *
 *   const atrium = atriumClient(atriumSettings(), "fathom");
 *   const res = await atrium.call("inventory.sbom@1");
 */
export function atriumClient(
  settings: AtriumSettings,
  systemId: string,
  options: { fetch?: typeof fetch } = {},
) {
  const f = options.fetch ?? fetch;
  const cache = new Map<string, { token: string; provider: ProviderInfo; until: number }>();
  const auth = () => {
    if (!settings.enabled || !settings.url || !settings.clientSecret) {
      throw new Error(
        "Atrium capabilities need ATRIUM_URL and ATRIUM_CONNECT_TOKEN (or ATRIUM_CLIENT_SECRET)",
      );
    }
    return `Basic ${Buffer.from(`${encodeURIComponent(systemId)}:${encodeURIComponent(settings.clientSecret)}`).toString("base64")}`;
  };
  const brokerError = async (res: Response) => {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return new Error(`Atrium broker (${res.status}): ${body.error ?? "no details"}`);
  };

  return {
    /** The active systems that provide a capability. */
    async providers(capability: string): Promise<ProviderInfo[]> {
      const res = await f(
        new URL(`/api/broker/providers?capability=${encodeURIComponent(capability)}`, settings.url),
        {
          headers: { authorization: auth() },
        },
      );
      if (!res.ok) throw await brokerError(res);
      return ((await res.json()) as { providers: ProviderInfo[] }).providers;
    },

    /** A token for a capability (cached until shortly before it expires; never cached for a person). */
    async token(capability: string, provider?: string, onBehalfOf?: string) {
      const key = `${capability} ${provider ?? ""}`;
      const hit = !onBehalfOf && cache.get(key);
      if (hit && hit.until > Date.now()) return hit;
      const res = await f(new URL("/api/broker/token", settings.url), {
        method: "POST",
        headers: { authorization: auth(), "content-type": "application/json" },
        body: JSON.stringify({
          capability,
          provider,
          ...(onBehalfOf
            ? { grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: onBehalfOf }
            : {}),
        }),
      });
      if (!res.ok) throw await brokerError(res);
      const body = (await res.json()) as { access_token: string; expires_in: number; provider: ProviderInfo };
      const entry = {
        token: body.access_token,
        provider: body.provider,
        until: Date.now() + (body.expires_in - 30) * 1000,
      };
      if (!onBehalfOf) cache.set(key, entry);
      return entry;
    },

    /**
     * Sends an event the system lists under events.emits. Atrium delivers it to subscribers and retries for them.
     * Give `id` to make a retried send safe: Atrium keeps one event per id.
     */
    async emit(type: string, data?: unknown, options: { subject?: string; id?: string } = {}) {
      const res = await f(new URL("/api/events", settings.url), {
        method: "POST",
        headers: { authorization: auth(), "content-type": "application/json" },
        body: JSON.stringify({ type, data, ...options }),
      });
      if (!res.ok) throw await brokerError(res);
      return (await res.json()) as { id: string; deliveries?: string[]; duplicate?: boolean };
    },

    /**
     * Asks Atrium to notify people (notify@1, which Atrium provides itself; list it under `requires`). Atrium delivers
     * to its notification centre and its configured channels. Leave `audience` out for the system's admins.
     */
    async notify(n: {
      title: string;
      severity: "info" | "low" | "medium" | "high" | "critical";
      body?: string;
      /** A path in this system, or a URL under its base URL. */
      link?: string;
      audience?: { roles?: string[]; users?: string[] };
      /** Notifications with the same key within 24 hours are sent once. */
      dedupeKey?: string;
    }) {
      const res = await f(new URL("/api/capabilities/notify", settings.url), {
        method: "POST",
        headers: { authorization: auth(), "content-type": "application/json" },
        body: JSON.stringify(n),
      });
      if (!res.ok) throw await brokerError(res);
      return (await res.json()) as { accepted: boolean; id?: string; duplicate?: boolean };
    },

    /** Calls a capability: finds the provider, gets a token, and sends the request. */
    async call(capability: string, call: CapabilityCall = {}): Promise<Response> {
      const { token, provider } = await this.token(capability, call.provider, call.onBehalfOf);
      const url = expandHref(provider.baseUrl, provider.href, call.params ?? {});
      return f(url, {
        ...call.init,
        headers: {
          accept: "application/json",
          ...(call.init?.headers as Record<string, string>),
          authorization: `Bearer ${token}`,
        },
      });
    },
  };
}

/** An event as Atrium delivers it: CloudEvents 1.0, structured JSON. */
export interface AtriumEvent<T = unknown> {
  specversion: "1.0";
  id: string;
  /** `<ATRIUM_URL>/systems/<id>` of the sending system. */
  source: string;
  type: string;
  subject?: string;
  time: string;
  datacontenttype: "application/json";
  data: T;
}

/**
 * Verifies an event delivered to this system's events endpoint: the Authorization header must hold a JWT from Atrium
 * for this system whose body_sha256 matches the exact body received. Pass the raw body, not a re-serialized object.
 * Throws AtriumTokenError; answer 401 then, and 2xx once the event is handled (Atrium retries anything else).
 */
export async function verifyAtriumEvent<T = unknown>(
  settings: AtriumSettings,
  request: { authorization?: string | null; body: string | Uint8Array },
  expected: {
    systemId: string;
    jwks?: Parameters<typeof jwtVerify>[1];
    /** The manifest's tokenSigning: the algorithms to accept. Defaults to ML-DSA-65 and RS256. */
    algorithms?: readonly TokenSigningAlgorithm[];
  },
): Promise<AtriumEvent<T> & { sender: string }> {
  const issuer = oidcIssuer(settings);
  if (!issuer) throw new AtriumTokenError("Atrium is not configured (ATRIUM_URL)");
  const token = (request.authorization ?? "").replace(/^Bearer /, "");
  if (!token) throw new AtriumTokenError("an Atrium event signature (Authorization: Bearer) is required");
  const keys = expected.jwks ?? atriumKeys(settings);
  let payload;
  try {
    ({ payload } = await jwtVerify(token, keys as Parameters<typeof jwtVerify>[1] & object, {
      issuer,
      audience: expected.systemId,
      typ: "atrium-event+jwt",
      algorithms: algorithmsFor(expected.algorithms),
    }));
  } catch (err) {
    throw new AtriumTokenError((err as Error).message);
  }
  const bytes = typeof request.body === "string" ? new TextEncoder().encode(request.body) : request.body;
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("base64url");
  if (digest !== payload.body_sha256) throw new AtriumTokenError("the body does not match the signature");
  const event = JSON.parse(new TextDecoder().decode(bytes)) as AtriumEvent<T>;
  if (event.id !== payload.event_id || event.type !== payload.event_type) {
    throw new AtriumTokenError("the event does not match the signature");
  }
  return { ...event, sender: String(payload.sub) };
}
export * from "./mcp.js";
export * from "./atrium.js";
