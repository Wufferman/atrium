import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  CONFIRM_PATH,
  confirmProof,
  isLocalUrl,
  manifestUrlFor,
  resolveUrl,
  validateManifest,
  type Issue,
  type Manifest,
} from "@atrium/contract";

const MAX_BYTES = 256 * 1024;

export interface FetchOptions {
  allowHttp: boolean;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export type FetchResult =
  | { ok: true; manifest: Manifest; manifestUrl: string; warnings: Issue[] }
  | { ok: false; manifestUrl?: string; error: string; issues?: Issue[] };

/** Where the manifest of a system given by URL lives: the URL itself if it ends in .json, else the well-known path. */
export function manifestUrlOf(input: string): URL {
  const url = new URL(input);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("must be an http(s) URL");
  if (url.username || url.password) throw new Error("must not contain credentials");
  return url.pathname.endsWith(".json") ? url : manifestUrlFor(url.href);
}

/**
 * Reads and validates a system's manifest the way `atrium check` does: no redirects, a size cap, a timeout, https
 * outside localhost, and the manifest must describe the URL it was read from.
 */
export async function fetchManifest(input: string, options: FetchOptions): Promise<FetchResult> {
  let url: URL;
  try {
    url = manifestUrlOf(input);
  } catch (err) {
    return { ok: false, error: `${input} ${(err as Error).message}` };
  }
  const manifestUrl = url.href;
  if (url.protocol !== "https:" && !isLocalUrl(manifestUrl) && !options.allowHttp) {
    return {
      ok: false,
      manifestUrl,
      error: `${url.origin} is plain http. Serve the system over https, or set ATRIUM_ALLOW_HTTP=true for a test setup.`,
    };
  }
  let res: Response;
  try {
    res = await (options.fetch ?? fetch)(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
      headers: { accept: "application/json", "user-agent": "atrium" },
    });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    const reason = e.name === "TimeoutError" ? "timed out" : (e.cause?.code ?? e.cause?.message ?? e.message);
    return { ok: false, manifestUrl, error: `Could not reach ${manifestUrl}: ${reason}` };
  }
  if (res.status >= 300 && res.status < 400) {
    return {
      ok: false,
      manifestUrl,
      error: `${manifestUrl} redirects (${res.status}). Serve the manifest directly; Atrium does not follow redirects.`,
    };
  }
  if (res.status !== 200) {
    return {
      ok: false,
      manifestUrl,
      error: `${manifestUrl} answered ${res.status}; expected 200 with the manifest.`,
    };
  }
  const text = await readLimited(res, MAX_BYTES);
  if (text === null) return { ok: false, manifestUrl, error: `${manifestUrl} is larger than 256 KiB.` };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, manifestUrl, error: `${manifestUrl} is not JSON.` };
  }
  const result = validateManifest(json, { manifestUrl });
  const errors = result.issues.filter((i) => i.severity === "error");
  if (!result.ok || !result.manifest) {
    return {
      ok: false,
      manifestUrl,
      error: `The manifest at ${manifestUrl} does not follow the contract: ${errors
        .slice(0, 5)
        .map((i) => `${i.path || "(manifest)"}: ${i.message}`)
        .join("; ")}`,
      issues: result.issues,
    };
  }
  return {
    ok: true,
    manifest: result.manifest,
    manifestUrl,
    warnings: result.issues.filter((i) => i.severity === "warning"),
  };
}

async function readLimited(res: Response, max: number): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export type ConfirmResult =
  /** The system proved it holds this token. */
  | { ok: true; tokenId: string }
  /** The system answered, without a valid proof: it does not consent (any more). */
  | { ok: false; refused: true; error: string }
  /** The system could not be reached: nothing is known. */
  | { ok: false; refused: false; error: string };

/**
 * Challenges a system to prove it holds one of the given connect tokens (by their stored SHA-256). See CONFIRM_PATH
 * in the contract. The token itself never leaves the system.
 */
export async function challengeSystem(
  m: Manifest,
  atriumUrl: string,
  tokens: { id: string; token_hash: string }[],
  options: FetchOptions,
): Promise<ConfirmResult> {
  const url = resolveUrl(m.baseUrl, CONFIRM_PATH);
  const challenge = { atrium: atriumUrl, system: m.id, nonce: randomBytes(24).toString("base64url") };
  let res: Response;
  try {
    res = await (options.fetch ?? fetch)(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(challenge),
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (err) {
    return { ok: false, refused: false, error: `Could not reach ${url.href}: ${(err as Error).message}` };
  }
  if (res.status >= 500) {
    await res.body?.cancel();
    return { ok: false, refused: false, error: `${url.href} answered ${res.status}` };
  }
  const body = (await res.json().catch(() => ({}))) as { proof?: unknown };
  if (res.ok && typeof body.proof === "string") {
    for (const t of tokens) {
      const expected = await confirmProof(t.token_hash, challenge);
      if (
        expected.length === body.proof.length &&
        timingSafeEqual(Buffer.from(expected), Buffer.from(body.proof))
      ) {
        return { ok: true, tokenId: t.id };
      }
    }
  }
  return {
    ok: false,
    refused: true,
    error: `"${m.id}" did not prove it holds a connect token from this Atrium (${url.href} answered ${res.status}). Create a connect token for "${m.id}" under Connect tokens, set it in the system as ATRIUM_CONNECT_TOKEN with ATRIUM_URL=${atriumUrl}, and restart it. Only the system's operator can do this, so nobody can attach a system without its owner's consent.`,
  };
}
