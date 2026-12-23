import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { audit } from "./audit.js";
import { newId, now, sha256 } from "./util.js";

/**
 * Writes the connect tokens and client secrets given in the environment (ATRIUM_CONNECT_TOKENS, ATRIUM_CLIENT_SECRETS),
 * so a deployment such as Docker Compose can give the same value to Atrium and to each system up front.
 *
 * - A connect token is added unless it is already there. It lets the system ask to join; an administrator still
 *   approves it. Revoking it under Connect tokens holds until the value changes.
 * - A client secret is written only when the system has none: one made later in Atrium's UI wins. It works only
 *   once the system is approved and active.
 */
export async function writePreshared(db: Db, preshared: Config["preshared"], log: (msg: string) => void) {
  for (const [systemId, token] of Object.entries(preshared.connectTokens)) {
    const hash = sha256(token);
    const known = await db
      .selectFrom("registration_tokens")
      .select("id")
      .where("token_hash", "=", hash)
      .executeTakeFirst();
    if (known) continue;
    await db
      .insertInto("registration_tokens")
      .values({
        id: newId(),
        label: `${systemId} (ATRIUM_CONNECT_TOKENS)`,
        token_hash: hash,
        created_by: "environment",
        created_at: now(),
        expires_at: null,
        revoked_at: null,
        system_id: systemId,
        last_used_at: null,
      })
      .execute();
    await audit(db, { actor: "environment", action: "connect-token.create", target: systemId });
    log(`Added the connect token for "${systemId}" from ATRIUM_CONNECT_TOKENS.`);
  }
  for (const [systemId, secret] of Object.entries(preshared.clientSecrets)) {
    const current = await db
      .selectFrom("oidc_clients")
      .select("secret")
      .where("system_id", "=", systemId)
      .executeTakeFirst();
    if (current) {
      if (current.secret !== secret)
        log(`"${systemId}" has a client secret made in Atrium; ATRIUM_CLIENT_SECRETS for it is not used.`);
      continue;
    }
    await db
      .insertInto("oidc_clients")
      .values({ system_id: systemId, secret, created_at: now(), created_by: "environment" })
      .execute();
    await audit(db, { actor: "environment", action: "oidc.client-secret", target: systemId });
    log(`Set the client secret for "${systemId}" from ATRIUM_CLIENT_SECRETS.`);
  }
}
