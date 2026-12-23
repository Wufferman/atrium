import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { Browser, freePort } from "./helpers.js";

let atrium: Atrium;
let base: string;
let person: Browser;
let csrf: string;
const redirectUri = "http://127.0.0.1:33418/callback";

beforeAll(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  atrium = await buildApp({
    config: loadConfig({ ATRIUM_PUBLIC_URL: base, ATRIUM_REFRESH_MINUTES: "0" }),
    db: await openDatabase(":memory:"),
  });
  await atrium.app.listen({ port, host: "127.0.0.1" });
  person = new Browser(base);
  await person.json("/api/setup", {
    email: "ada@example.com",
    name: "Ada",
    password: "correct horse battery",
  });
  csrf = (await person.json("/api/session")).body.csrf;
});
afterAll(() => atrium.app.close());

const form = (path: string, body: Record<string, string>) =>
  fetch(new URL(path, base), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
const body = (r: Response): Promise<any> => r.json();
const mcp = (token: string) =>
  fetch(new URL("/mcp", base), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

/** What an MCP client does: discover, register, send the person to authorize, and exchange the code. */
async function connect(answer: boolean) {
  const challenge = (await fetch(new URL("/mcp", base), { method: "POST" })).headers.get("www-authenticate")!;
  const prm = await body(await fetch(/resource_metadata="([^"]+)"/.exec(challenge)![1]!));
  expect(prm).toMatchObject({
    resource: `${base}/mcp`,
    authorization_servers: [`${base}/oidc`],
    scopes_supported: ["mcp"],
  });
  const as = await body(await fetch(new URL("/.well-known/oauth-authorization-server/oidc", base)));
  expect(as.registration_endpoint).toBe(`${base}/oidc/reg`);

  const reg = await fetch(as.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test AI",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "none",
      scope: "mcp", // as the MCP SDK sends it
    }),
  });
  expect(reg.status).toBe(201);
  const client = await body(reg);
  expect(client.client_id).toMatch(/^mcp_/);

  const verifier = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirectUri,
    scope: "mcp",
    state: "s1",
    resource: `${base}/mcp`,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  // The person lands on Atrium's consent page, a route of the web app.
  const toConsent = await person.go(`${as.authorization_endpoint}?${q}`);
  let loc = new URL(toConsent.headers.get("location")!, base);
  while (!loc.pathname.startsWith("/authorize/")) {
    const r = await person.go(loc.href);
    loc = new URL(r.headers.get("location")!, loc);
  }
  const uid = loc.pathname.split("/").pop()!;
  const details = await person.json(`/oidc-interaction/${uid}/details`);
  expect(details.body.client).toEqual({ name: "Test AI", uri: null, redirectHost: "127.0.0.1:33418" });
  const answered = await person.json(`/oidc-interaction/${uid}/consent`, { allow: answer }, csrf);
  expect(answered.status).toBe(200);
  const back = await person.follow(answered.body.redirect);
  return { client, verifier, back };
}

describe("OAuth for MCP clients", () => {
  it("connects after the person consents, and the token works at /mcp only", async () => {
    const { client, verifier, back } = await connect(true);
    expect(back.origin + back.pathname).toBe(redirectUri);
    const code = back.searchParams.get("code")!;
    const tok = await form("/oidc/token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: verifier,
      resource: `${base}/mcp`,
    });
    const tokens = await body(tok);
    expect(tok.status, JSON.stringify(tokens)).toBe(200);
    expect(tokens).toMatchObject({ token_type: "Bearer", scope: "mcp" });
    expect(tokens.refresh_token).toBeTruthy();

    const listed = await mcp(tokens.access_token);
    expect(listed.status).toBe(200);
    expect((await body(listed)).result.tools).toEqual(expect.any(Array));
    // Not a session cookie, not a token for anything else.
    expect(
      (
        await fetch(new URL("/api/session", base), {
          headers: { authorization: `Bearer ${tokens.access_token}` },
        }).then(body)
      ).user,
    ).toBeNull();

    // Refresh, then disconnect: both the refreshed access token and the refresh token stop working.
    const refreshed = await body(
      await form("/oidc/token", {
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }),
    );
    expect(refreshed.access_token).toBeTruthy();
    expect((await mcp(refreshed.access_token)).status).toBe(200);

    const apps = (await person.json("/api/account/apps")).body.apps;
    expect(apps).toEqual([expect.objectContaining({ name: "Test AI", host: "127.0.0.1:33418" })]);
    const del = await person.go(`/api/account/apps/${apps[0].id}`, {
      method: "DELETE",
      headers: { "x-csrf-token": csrf },
    });
    expect(del.status).toBe(200);
    expect((await mcp(refreshed.access_token)).status).toBe(401);
    const again = await form("/oidc/token", {
      grant_type: "refresh_token",
      refresh_token: refreshed.refresh_token,
      client_id: client.client_id,
    });
    expect(again.status).toBe(400);
  });

  it("sends the client back with access_denied when the person refuses", async () => {
    const { back } = await connect(false);
    expect(back.searchParams.get("error")).toBe("access_denied");
  });

  it("does not let a registered client sign in to anything but /mcp", async () => {
    const reg = await body(
      await fetch(new URL("/oidc/reg", base), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
      }),
    );
    const q = new URLSearchParams({
      response_type: "code",
      client_id: reg.client_id,
      redirect_uri: redirectUri,
      scope: "mcp",
      resource: "https://elsewhere.example.com/api",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
    });
    const r = await person.go(`/oidc/auth?${q}`);
    expect(new URL(r.headers.get("location")!).searchParams.get("error")).toBe("invalid_target");
  });
});
