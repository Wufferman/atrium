/**
 * How Atrium signs what it sends to systems: capability tokens, MCP gateway tokens and event signatures.
 *
 * Two keys: RS256 (the OIDC provider's key, which every library verifies) and ML-DSA-65 (FIPS 204, quantum safe).
 * Each system says in its manifest (`tokenSigning`) which it verifies, preferred first; Atrium signs for it with the
 * first it has. Both public keys are at `/.well-known/atrium-jwks.json`, which the SDK reads. The OIDC provider's own
 * JWKS (`/oidc/jwks`) stays RS256 only, because sign-in libraries in other products reject keys they do not know.
 */
import { exportJWK, generateKeyPair, importJWK, type JWK } from "jose";
import { MANIFEST_DEFAULTS, type Manifest, type TokenSigningAlgorithm } from "@atrium/contract";
import type { Db } from "./db.js";
import { signingKeys } from "./oidc.js";
import { HttpError, now, secret } from "./util.js";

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

/** The ML-DSA-65 key, made at first use and kept with the server's other secrets; undefined without ML-DSA. */
async function mlDsaKey(db: Db): Promise<JWK | undefined> {
  const row = await db
    .selectFrom("server_secrets")
    .select("value")
    .where("name", "=", "signing-key.ml-dsa-65")
    .executeTakeFirst();
  if (row) return JSON.parse(row.value) as JWK;
  if (!(await mlDsaAvailable())) return undefined;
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
      const map = new Map<TokenSigningAlgorithm, Signer>();
      const jwks: JWK[] = [];
      const [rs] = await signingKeys(db);
      map.set("RS256", { alg: "RS256", kid: rs!.kid!, key: await importJWK(rs!, "RS256") });
      jwks.push(...(await signingKeys(db)).map((k) => publicOf(k)));
      const pq = await mlDsaKey(db);
      if (pq && (await mlDsaAvailable())) {
        map.set("ML-DSA-65", { alg: "ML-DSA-65", kid: pq.kid!, key: await importJWK(pq, "ML-DSA-65") });
        jwks.unshift(publicOf(pq));
      }
      return { signers: map, jwks };
    })());

  return {
    /** The signer for tokens and events a system receives: the first of its `tokenSigning` that Atrium has. */
    async for(m: Pick<Manifest, "id" | "tokenSigning"> | null | undefined): Promise<Signer> {
      const { signers } = await load();
      const wanted = m?.tokenSigning ?? MANIFEST_DEFAULTS.tokenSigning;
      for (const alg of wanted) {
        const s = signers.get(alg);
        if (s) return s;
      }
      throw new HttpError(
        503,
        `"${m?.id}" accepts only ${wanted.join(", ")}, which this Atrium cannot sign with: run Atrium on Node 24.7 or later (the Docker image does), or add "RS256" to its tokenSigning.`,
      );
    },
    /** The public keys systems verify with: ML-DSA-65 (when available) and RS256. */
    async jwks(): Promise<{ keys: JWK[] }> {
      return { keys: (await load()).jwks };
    },
    async algorithms(): Promise<TokenSigningAlgorithm[]> {
      return [...(await load()).signers.keys()];
    },
  };
}

export type Signers = ReturnType<typeof signers>;
