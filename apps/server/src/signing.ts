/**
 * How Atrium signs what it sends to systems: capability tokens, MCP gateway tokens and event signatures.
 *
 * Two keys: RS256 (the OIDC provider's key, which every library verifies) and ML-DSA-65 (FIPS 204, quantum safe).
 * Each system says in its manifest (`tokenSigning`) which it verifies, preferred first (default ML-DSA-65); Atrium
 * signs for it with the first. Both public keys are at `/.well-known/atrium-jwks.json`, which the SDK reads. The OIDC provider's own
 * JWKS (`/oidc/jwks`) stays RS256 only, because sign-in libraries in other products reject keys they do not know.
 */
import { exportJWK, generateKeyPair, importJWK, type JWK } from "jose";
import { MANIFEST_DEFAULTS, type Manifest, type TokenSigningAlgorithm } from "@atrium/contract";
import type { Db } from "./db.js";
import { signingKeys } from "./oidc.js";
import { now, secret } from "./util.js";

export const JWKS_PATH = "/.well-known/atrium-jwks.json";

export interface Signer {
  alg: TokenSigningAlgorithm;
  kid: string;
  key: Awaited<ReturnType<typeof importJWK>>;
}

const PRIVATE_PARTS = ["d", "p", "q", "dp", "dq", "qi", "priv", "oth"];
const publicOf = (jwk: JWK): JWK =>
  Object.fromEntries(Object.entries(jwk).filter(([k]) => !PRIVATE_PARTS.includes(k))) as JWK;

/** True when this Node can sign with ML-DSA (WebCrypto has it from Node 24.7). */
export async function mlDsaAvailable(): Promise<boolean> {
  try {
    await crypto.subtle.generateKey(
      { name: "ML-DSA-65" } as unknown as Parameters<typeof crypto.subtle.generateKey>[0],
      false,
      ["sign"],
    );
    return true;
  } catch {
    return false;
  }
}

/** Atrium signs quantum-safe tokens, so it needs a Node with ML-DSA; it refuses to start without one. */
export async function requireMlDsa(): Promise<void> {
  if (!(await mlDsaAvailable()))
    throw new Error(
      `Atrium needs Node 24.7 or later, for quantum-safe (ML-DSA-65) signatures; this is ${process.version}. The Docker image has it.`,
    );
}

/** The ML-DSA-65 key, made at first use and kept with the server's other secrets. */
async function mlDsaKey(db: Db): Promise<JWK> {
  const row = await db
    .selectFrom("server_secrets")
    .select("value")
    .where("name", "=", "signing-key.ml-dsa-65")
    .executeTakeFirst();
  if (row) return JSON.parse(row.value) as JWK;
  const { privateKey } = await generateKeyPair("ML-DSA-65", { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), alg: "ML-DSA-65", use: "sig", kid: `mldsa-${secret(6)}` };
  await db
    .insertInto("server_secrets")
    .values({ name: "signing-key.ml-dsa-65", value: JSON.stringify(jwk), created_at: now() })
    .onConflict((c) => c.column("name").doNothing())
    .execute();
  return mlDsaKey(db); // another process may have made it first
}

export function signers(db: Db) {
  let loaded: Promise<{ signers: Map<TokenSigningAlgorithm, Signer>; jwks: JWK[] }> | undefined;
  const load = () =>
    (loaded ??= (async () => {
      const pq = await mlDsaKey(db);
      const rsa = await signingKeys(db);
      const rs = rsa[0]!;
      const map = new Map<TokenSigningAlgorithm, Signer>([
        ["ML-DSA-65", { alg: "ML-DSA-65", kid: pq.kid!, key: await importJWK(pq, "ML-DSA-65") }],
        ["RS256", { alg: "RS256", kid: rs.kid!, key: await importJWK(rs, "RS256") }],
      ]);
      return { signers: map, jwks: [publicOf(pq), ...rsa.map((k) => publicOf(k))] };
    })());

  return {
    /** The signer for tokens and events a system receives: the first algorithm of its `tokenSigning`. */
    async for(m: Pick<Manifest, "tokenSigning"> | null | undefined): Promise<Signer> {
      const alg = (m?.tokenSigning ?? MANIFEST_DEFAULTS.tokenSigning)[0]!;
      return (await load()).signers.get(alg)!;
    },
    /** The public keys systems verify with: ML-DSA-65 and RS256. */
    async jwks(): Promise<{ keys: JWK[] }> {
      return { keys: (await load()).jwks };
    },
  };
}

export type Signers = ReturnType<typeof signers>;
