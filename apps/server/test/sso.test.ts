import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { Browser, freePort } from "./helpers.js";

const IDP = "https://idp.example.com/tenant";
let key: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let jwk: Record<string, unknown>;
const pending = new Map<string, { challenge: string; nonce: string; claims: Record<string, unknown> }>();
const tokenAuth: string[] = [];
/** What the provider's userinfo endpoint answers (Synology puts the name only there). */
let userinfo: Record<string, unknown> | null = null;

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const idp = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url === `${IDP}/.well-known/openid-configuration`)
    return json({
      issuer: IDP,
      authorization_endpoint: `${IDP}/authorize`,
      token_endpoint: `${IDP}/token`,
      jwks_uri: `${IDP}/keys`,
      userinfo_endpoint: `${IDP}/userinfo`,
    });
  if (url === `${IDP}/userinfo`)
    return userinfo && new Headers(init?.headers).get("authorization") === "Bearer at"
      ? json(userinfo)
      : json({ error: "invalid_token" }, 401);
  if (url === `${IDP}/keys`) return json({ keys: [jwk] });
  if (url === `${IDP}/token`) {
    const form = new URLSearchParams(String(init?.body));
    tokenAuth.push(form.get("client_secret") ?? "");
    const p = pending.get(form.get("code") ?? "");
    const verifier = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    if (!p || p.challenge !== verifier) return json({ error: "invalid_grant" }, 400);
    const id_token = await new SignJWT({ nonce: p.nonce, ...p.claims })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(IDP)
      .setAudience("atrium")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key);
    return json({ access_token: "at", id_token, token_type: "Bearer" });
  }
  return json({ error: "not found" }, 404);
}) as typeof fetch;

async function start(env: Record<string, string>) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const atrium = await buildApp({
    config: loadConfig({ ATRIUM_PUBLIC_URL: base, ATRIUM_REFRESH_MINUTES: "0", ...env }),
    db: await openDatabase(":memory:"),
    fetch: idp,
  });
  await atrium.app.listen({ port, host: "127.0.0.1" });
  return { atrium, base };
}

/** A browser signing in at the fake provider, which answers with `claims`. Returns where Atrium sends it. */
async function signIn(b: Browser, claims: Record<string, unknown>, nextPath = "") {
  const start = await b.go(`/api/sso/start${nextPath ? `?next=${encodeURIComponent(nextPath)}` : ""}`);
  const to = new URL(start.headers.get("location")!);
  expect(to.origin + to.pathname).toBe(`${IDP}/authorize`);
  expect(to.searchParams.get("code_challenge_method")).toBe("S256");
  const code = `c${pending.size}`;
  pending.set(code, {
    challenge: to.searchParams.get("code_challenge")!,
    nonce: to.searchParams.get("nonce")!,
    claims,
  });
  const back = await b.go(`/api/sso/callback?code=${code}&state=${to.searchParams.get("state")}`);
  return new URL(back.headers.get("location")!, "http://atrium");
}

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  key = pair.privateKey;
  jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
});

describe("config", () => {
  it("is off without ATRIUM_SSO_ISSUER and explains what is missing", async () => {
    expect(loadConfig({}).sso).toBeUndefined();
    expect(() => loadConfig({ ATRIUM_SSO_ISSUER: IDP })).toThrow(
      /ATRIUM_SSO_CLIENT_ID.*\/api\/sso\/callback/,
    );
    expect(() =>
      loadConfig({
        ATRIUM_SSO_ISSUER: "http://idp.example.com",
        ATRIUM_SSO_CLIENT_ID: "a",
        ATRIUM_SSO_CLIENT_SECRET: "b",
      }),
    ).toThrow(/https/);
    expect(() =>
      loadConfig({
        ATRIUM_SSO_ISSUER: IDP,
        ATRIUM_SSO_CLIENT_ID: "a",
        ATRIUM_SSO_CLIENT_SECRET: "b",
        ATRIUM_SSO_TOKEN_AUTH: "jwt",
      }),
    ).toThrow(/ATRIUM_SSO_TOKEN_AUTH/);
  });
});

describe("sign-in through an upstream provider", () => {
  let atrium: Atrium;
  let base: string;
  let admin: Browser;
  let csrf: string;
  const env = {
    ATRIUM_SSO_ISSUER: IDP,
    ATRIUM_SSO_CLIENT_ID: "atrium",
    ATRIUM_SSO_CLIENT_SECRET: "idp-secret",
    ATRIUM_SSO_NAME: "Example ID",
    ATRIUM_SSO_ALLOWED_DOMAINS: "example.com",
  };

  beforeAll(async () => {
    ({ atrium, base } = await start(env));
    admin = new Browser(base);
    await admin.json("/api/setup", {
      email: "admin@example.com",
      name: "Admin",
      password: "correct horse battery",
    });
    csrf = (await admin.json("/api/session")).body.csrf;
  });
  afterAll(() => atrium.app.close());

  it("tells the sign-in page about the provider", async () => {
    expect((await new Browser(base).json("/api/sso")).body).toEqual({
      name: "Example ID",
      start: "/api/sso/start",
    });
  });

  it("links an existing account by verified e-mail, then finds it by subject", async () => {
    const b = new Browser(base);
    const to = await signIn(b, {
      sub: "s-admin",
      email: "Admin@Example.com",
      email_verified: true,
      name: "A",
    });
    expect(to.pathname).toBe("/");
    expect(tokenAuth.at(-1)).toBe("idp-secret");
    const me = (await b.json("/api/session")).body.user;
    expect(me).toMatchObject({ email: "admin@example.com", isAdmin: true });

    // Later the provider changes the address; the subject still finds the same person.
    const b2 = new Browser(base);
    await signIn(b2, { sub: "s-admin", email: "ada.admin@example.com", email_verified: false });
    expect((await b2.json("/api/session")).body.user.email).toBe("admin@example.com");
  });

  it("returns to a sign-in interaction, and nowhere outside Atrium", async () => {
    const b = new Browser(base);
    const to = await signIn(
      b,
      { sub: "s-admin", email: "admin@example.com", email_verified: true },
      "/oidc-interaction/abc123",
    );
    expect(to.pathname).toBe("/oidc-interaction/abc123");
    const away = await signIn(
      new Browser(base),
      { sub: "s-admin", email: "admin@example.com" },
      "https://evil.example.com/",
    );
    expect(away.href).toBe("http://atrium/");
  });

  it("refuses unverified addresses, other domains and unknown people, with reasons", async () => {
    const reason = (to: URL) => to.searchParams.get("sso_error") ?? "";
    expect(reason(await signIn(new Browser(base), { sub: "s2", email: "admin@example.com" }))).toMatch(
      /verified/,
    );
    expect(
      reason(await signIn(new Browser(base), { sub: "s3", email: "x@other.com", email_verified: true })),
    ).toMatch(/other\.com cannot sign in/);
    expect(
      reason(await signIn(new Browser(base), { sub: "s4", email: "new@example.com", email_verified: true })),
    ).toMatch(/no Atrium account for new@example.com/);
    expect(reason(await signIn(new Browser(base), { sub: "s5" }))).toMatch(/no e-mail address/);
  });

  it("rejects a forged callback (state) and a disabled account", async () => {
    const b = new Browser(base);
    await b.go("/api/sso/start");
    const forged = await b.go("/api/sso/callback?code=c0&state=wrong");
    expect(new URL(forged.headers.get("location")!, base).searchParams.get("sso_error")).toMatch(/expired/);

    const created = await admin.json(
      "/api/admin/users",
      { email: "bo@example.com", name: "Bo", isAdmin: false },
      csrf,
    );
    expect(created.status, JSON.stringify(created.body)).toBeLessThan(300);
    const bo = ((await admin.json("/api/admin/users")).body.users as { id: string; email: string }[]).find(
      (u) => u.email === "bo@example.com",
    )!;
    await admin.json(`/api/admin/users/${bo.id}/disable`, {}, csrf);
    const to = await signIn(new Browser(base), {
      sub: "s-bo",
      email: "bo@example.com",
      email_verified: true,
    });
    expect(to.searchParams.get("sso_error")).toMatch(/disabled/);
  });
});

describe("creating accounts", () => {
  it("creates a person without roles when ATRIUM_SSO_CREATE_USERS is on, sending the secret by Basic auth", async () => {
    const { atrium, base } = await start({
      ATRIUM_SSO_ISSUER: IDP,
      ATRIUM_SSO_CLIENT_ID: "atrium",
      ATRIUM_SSO_CLIENT_SECRET: "idp-secret",
      ATRIUM_SSO_CREATE_USERS: "true",
      ATRIUM_SSO_EMAIL_CLAIM: "preferred_username",
      ATRIUM_SSO_TRUST_EMAIL: "true",
      ATRIUM_SSO_TOKEN_AUTH: "basic",
    });
    const b = new Browser(base);
    const to = await signIn(b, { sub: "entra-1", preferred_username: "Cy@Corp.example", name: "Cy" });
    expect(to.pathname).toBe("/");
    expect(tokenAuth.at(-1)).toBe("");
    expect((await b.json("/api/session")).body.user).toMatchObject({
      email: "cy@corp.example",
      name: "Cy",
      isAdmin: false,
    });
    await atrium.app.close();
  });

  it("takes the name from userinfo when the ID token has none, and names accounts still named by their address", async () => {
    const { atrium, base } = await start({
      ATRIUM_SSO_ISSUER: IDP,
      ATRIUM_SSO_CLIENT_ID: "atrium",
      ATRIUM_SSO_CLIENT_SECRET: "idp-secret",
      ATRIUM_SSO_CREATE_USERS: "true",
      ATRIUM_SSO_TRUST_EMAIL: "true",
    });
    // New account: the token has only the address; userinfo has the name.
    userinfo = { sub: "syno-1", name: "Dana Holm" };
    const b = new Browser(base);
    await signIn(b, { sub: "syno-1", email: "dana@example.com" });
    expect((await b.json("/api/session")).body.user).toMatchObject({
      email: "dana@example.com",
      name: "Dana Holm",
    });
    // Userinfo for someone else is not used.
    userinfo = { sub: "other", name: "Mallory" };
    const b2 = new Browser(base);
    await signIn(b2, { sub: "syno-2", email: "eve@example.com" });
    expect((await b2.json("/api/session")).body.user.name).toBe("eve@example.com");
    // That account, still named by its address, takes the name the provider sends next time …
    userinfo = null;
    const b3 = new Browser(base);
    await signIn(b3, { sub: "syno-2", email: "eve@example.com", given_name: "Eve", family_name: "Lund" });
    expect((await b3.json("/api/session")).body.user.name).toBe("Eve Lund");
    // … but a name it has is not replaced.
    const b4 = new Browser(base);
    await signIn(b4, { sub: "syno-2", email: "eve@example.com", name: "Someone Else" });
    expect((await b4.json("/api/session")).body.user.name).toBe("Eve Lund");
    await atrium.app.close();
  });
});
