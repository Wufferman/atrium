/**
 * Connecting a system to an Atrium. A manifest is public, so a URL alone proves nothing: an Atrium registers and keeps
 * using a system only while the system proves it holds a connect token that this Atrium issued.
 *
 * The token never travels after the operator copies it into the system. Atrium sends a fresh random challenge to
 * `<baseUrl>/.well-known/atrium-confirm`; the system answers with an HMAC of the challenge keyed with the token.
 * Only the system at that URL, holding that token, can answer, and an answer is useless for any other challenge.
 */

/** Where a system answers Atrium's challenge (POST). */
export const CONFIRM_PATH = "/.well-known/atrium-confirm";

/** Connect tokens look like this; the SDK reads one from ATRIUM_CONNECT_TOKEN. */
export const CONNECT_TOKEN_PATTERN = /^atr_con_[A-Za-z0-9_-]{32,}$/;

/** The challenge Atrium sends. */
export interface ConfirmChallenge {
  /** The challenging Atrium's URL. A system answers only the Atrium in its own ATRIUM_URL. */
  atrium: string;
  /** The id of the system Atrium expects to find. */
  system: string;
  /** At least 16 random bytes, base64url. */
  nonce: string;
}

/** Origin and path, lower case, without a trailing /: how Atrium URLs compare. */
export function normalizeAtriumUrl(url: string | URL): string {
  const u = new URL(url);
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
}

const encoder = new TextEncoder();
const base64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** SHA-256 of a connect token, hex: what Atrium stores, and the key of the proof. */
export async function connectTokenHash(token: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
}

/**
 * The answer to a challenge: base64url HMAC-SHA256, keyed with the token's SHA-256 (hex), over
 * `atrium-confirm/1`, the normalized Atrium URL, the system id and the nonce, one per line.
 * Atrium computes it from the stored hash; the system from its token.
 */
export async function confirmProof(tokenHash: string, challenge: ConfirmChallenge): Promise<string> {
  const message = [
    "atrium-confirm/1",
    normalizeAtriumUrl(challenge.atrium),
    challenge.system,
    challenge.nonce,
  ].join("\n");
  return base64url(await hmac(tokenHash, message));
}

async function hmac(keyText: string, message: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(keyText),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", key, encoder.encode(message));
}

/**
 * The client secret that follows from a connect token, so a system needs only ATRIUM_URL and ATRIUM_CONNECT_TOKEN:
 * `atr_cs_` + base64url HMAC-SHA256, keyed with the token's SHA-256 (hex), over `atrium-client-secret/1`, the
 * normalized Atrium URL, one per line. Atrium computes it from the hash it stores, the system from its token; Atrium
 * never sends it. A connect token belongs to one system, so the secret does too, and it differs per Atrium. A client
 * secret an administrator creates (or pre-shares) replaces it.
 */
export async function clientSecretFromConnectToken(tokenHash: string, atrium: string | URL): Promise<string> {
  const message = ["atrium-client-secret/1", normalizeAtriumUrl(atrium)].join("\n");
  return `atr_cs_${base64url(await hmac(tokenHash, message))}`;
}
