import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { sha256 } from "../src/util.js";

const token = `atr_con_${"a".repeat(40)}`;
const secret = `atr_cs_${"b".repeat(40)}`;
const env = {
  ATRIUM_DATABASE: ":memory:",
  ATRIUM_REFRESH_MINUTES: "0",
  ATRIUM_CONNECT_TOKENS: `fathom=${token}`,
  ATRIUM_CLIENT_SECRETS: `fathom=${secret}`,
};

describe("connect tokens and client secrets from the environment", () => {
  it("writes them once, and keeps a secret made in Atrium", async () => {
    const db = await openDatabase(":memory:");
    await buildApp({ config: loadConfig(env), db });
    await buildApp({ config: loadConfig(env), db }); // a restart adds nothing twice
    const tokens = await db.selectFrom("registration_tokens").selectAll().execute();
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ system_id: "fathom", token_hash: sha256(token), revoked_at: null });
    expect(await db.selectFrom("oidc_clients").select(["system_id", "secret"]).execute()).toEqual([
      { system_id: "fathom", secret },
    ]);
    await db.updateTable("oidc_clients").set({ secret: "made-in-atrium" }).execute();
    await buildApp({ config: loadConfig(env), db });
    expect((await db.selectFrom("oidc_clients").select("secret").executeTakeFirstOrThrow()).secret).toBe(
      "made-in-atrium",
    );
  });

  it("names the variable and the fix for a bad value", () => {
    expect(() => loadConfig({ ...env, ATRIUM_CONNECT_TOKENS: "fathom" })).toThrow(
      /ATRIUM_CONNECT_TOKENS: "fathom" must be <system id>=<value>/,
    );
    expect(() => loadConfig({ ...env, ATRIUM_CLIENT_SECRETS: "fathom=short" })).toThrow(
      /the value for "fathom" must be atr_cs_ and at least 32/,
    );
    expect(() => loadConfig({ ...env, ATRIUM_CONNECT_TOKENS: `a=${token}` })).toThrow(/<system id>=<value>/);
  });
});
