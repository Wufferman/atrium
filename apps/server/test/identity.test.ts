import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase, type Db } from "../src/db.js";
import { currentStep, totpCode } from "../src/totp.js";
import { answerConfirm, Browser, connect, freePort, setOwnPassword } from "./helpers.js";

let atrium: Atrium;
let db: Db;

/** A stand-in for the built web app, so the shell's HTML (and its frame-src) is served. */
function webDist() {
  const dir = mkdtempSync(join(tmpdir(), "atrium-web-"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>Atrium</title>");
  return dir;
}
let base: string;
let system: Server;
let systemUrl: string;
let admin: Browser;
let csrf: string;

beforeAll(async () => {
  system = createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/.well-known/atrium-confirm") {
      let raw = "";
      for await (const c of req) raw += c;
      const r = await answerConfirm(base, raw);
      res.writeHead(r.status, r.headers).end(r.body);
    } else if (req.url === "/.well-known/atrium.json") {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          atrium: 1,
          id: "wiki",
          name: "Wiki",
          version: "1",
          baseUrl: systemUrl,
          roles: ["editor", "reader"],
          auth: { oidc: { redirectUris: ["/callback"], roleClaim: "wiki_roles" } },
          ui: {
            nav: [
              { label: "Pages", path: "/" },
              { label: "Admin", path: "/admin", roles: ["editor"] },
            ],
          },
          health: "/health",
        }),
      );
    } else res.writeHead(404).end();
  });
  await new Promise<void>((r) => system.listen(0, "127.0.0.1", r));
  systemUrl = `http://127.0.0.1:${(system.address() as AddressInfo).port}`;

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  db = await openDatabase(":memory:");
  atrium = await buildApp({
    config: loadConfig({ ATRIUM_PUBLIC_URL: base, ATRIUM_REFRESH_MINUTES: "0", ATRIUM_WEB_DIST: webDist() }),
    db,
  });
  await atrium.app.listen({ port, host: "127.0.0.1" });

  admin = new Browser(base);
  await admin.json("/api/setup", {
    email: "admin@example.com",
    name: "Admin",
    password: "correct horse battery",
  });
  csrf = (await admin.json("/api/session")).body.csrf;
  await connect(async (path, body) => (await admin.json(path, body, csrf)).body, "wiki");
  const added = await admin.json("/api/admin/systems", { url: systemUrl }, csrf);
  await admin.json("/api/admin/systems/wiki/approve", { hash: added.body.system.currentHash }, csrf);
});

afterAll(async () => {
  await atrium.app.close();
  await new Promise<void>((r) => system.close(() => r()));
});

async function signInTo(browser: Browser, clientId = "wiki") {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${systemUrl}/callback`,
    response_type: "code",
    scope: "openid email profile roles",
    state: "s1",
    nonce: "n1",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return { back: await browser.follow(`/oidc/auth?${q}`), verifier };
}

describe("users", () => {
  it("creates people with a one-time password and sets roles only from the approved manifest", async () => {
    const created = await admin.json(
      "/api/admin/users",
      { email: "Reader@Example.com", name: "Rita Reader" },
      csrf,
    );
    expect(created.status).toBe(201);
    expect(created.body.password).toMatch(/^.{16}$/);
    const bad = await admin.json(`/api/admin/users/${created.body.id}/roles/wiki`, undefined);
    expect(bad.status).toBe(404); // GET is not a route
    const put = await admin.go(`/api/admin/users/${created.body.id}/roles/wiki`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-csrf-token": csrf },
      body: JSON.stringify({ roles: ["owner"] }),
    });
    expect(put.status).toBe(400);
    expect(((await put.json()) as { error: string }).error).toBe('"wiki" has no approved role "owner".');
    const list = (await admin.json("/api/admin/users")).body.users;
    expect(list.find((u: any) => u.email === "reader@example.com")).toMatchObject({
      mustChangePassword: true,
      isAdmin: false,
    });
  });

  it("refuses to remove the last administrator", async () => {
    const me = (await admin.json("/api/session")).body.user;
    expect((await admin.json(`/api/admin/users/${me.id}/disable`, {}, csrf)).status).toBe(409);
  });
});

describe("two-step verification", () => {
  it("is required at sign-in once enabled, and a code works only once", async () => {
    const created = await admin.json("/api/admin/users", { email: "totp@example.com", name: "T" }, csrf);
    const person = new Browser(base);
    expect(
      (await person.json("/api/login", { email: "totp@example.com", password: created.body.password }))
        .status,
    ).toBe(200);
    const own = await setOwnPassword(person, created.body.password);
    const pc = (await person.json("/api/session")).body.csrf;
    const { body: start } = await person.json("/api/account/totp/start", {}, pc);
    expect(start.uri).toMatch(/^otpauth:\/\/totp\/Atrium%3Atotp%40example\.com\?secret=[A-Z2-7]{32}/);
    const code = totpCode(start.secret, currentStep());
    expect((await person.json("/api/account/totp/enable", { secret: start.secret, code }, pc)).status).toBe(
      200,
    );

    const again = new Browser(base);
    const noCode = await again.json("/api/login", {
      email: "totp@example.com",
      password: own,
    });
    expect(noCode).toMatchObject({ status: 401, body: { totpRequired: true } });
    const reused = await again.json("/api/login", {
      email: "totp@example.com",
      password: own,
      code,
    });
    expect(reused.status).toBe(401); // already used to enable
    const next = totpCode(start.secret, currentStep() + 1);
    expect(
      (
        await again.json("/api/login", {
          email: "totp@example.com",
          password: own,
          code: next,
        })
      ).status,
    ).toBe(200);
  });
});

describe("OpenID Connect", () => {
  it("publishes discovery", async () => {
    const d = (await admin.json("/oidc/.well-known/openid-configuration")).body;
    expect(d.issuer).toBe(`${base}/oidc`);
    expect(d.claims_supported).toEqual(expect.arrayContaining(["sub", "email", "name", "wiki_roles"]));
  });

  it("signs a person in to a system, with their roles in the system's role claim", async () => {
    const { body: creds } = await admin.json("/api/admin/systems/wiki/oidc/secret", {}, csrf);
    expect(creds.clientSecret).toMatch(/^atr_cs_/);

    const created = await admin.json(
      "/api/admin/users",
      { email: "ed@example.com", name: "Ed Editor" },
      csrf,
    );
    await admin.go(`/api/admin/users/${created.body.id}/roles/wiki`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-csrf-token": csrf },
      body: JSON.stringify({ roles: ["editor"] }),
    });
    const ed = new Browser(base);

    // Not signed in to Atrium yet: Atrium sends the person to its sign-in, then back into the flow.
    const first = await ed.go(
      `/oidc/auth?${new URLSearchParams({ client_id: "wiki", redirect_uri: `${systemUrl}/callback`, response_type: "code", scope: "openid" })}`,
    );
    const interaction = new URL(first.headers.get("location")!, base);
    const toLogin = await ed.go(interaction.href);
    expect(toLogin.headers.get("location")).toBe(`/?next=${encodeURIComponent(interaction.pathname)}`);

    await ed.json("/api/login", { email: "ed@example.com", password: created.body.password });
    await setOwnPassword(ed, created.body.password);
    const { back, verifier } = await signInTo(ed);
    expect(back.origin + back.pathname).toBe(`${systemUrl}/callback`);
    expect(back.searchParams.get("state")).toBe("s1");
    const code = back.searchParams.get("code")!;

    const token = await fetch(`${base}/oidc/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from(`wiki:${creds.clientSecret}`).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: `${systemUrl}/callback`,
        code_verifier: verifier,
      }),
    });
    expect(token.status).toBe(200);
    const tokens = (await token.json()) as { id_token: string; access_token: string };
    const claims = JSON.parse(Buffer.from(tokens.id_token.split(".")[1]!, "base64url").toString());
    expect(claims).toMatchObject({ iss: `${base}/oidc`, aud: "wiki", sub: created.body.id, nonce: "n1" });

    const me = await fetch(`${base}/oidc/me`, {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(await me.json()).toMatchObject({
      email: "ed@example.com",
      name: "Ed Editor",
      wiki_roles: ["editor"],
    });

    // The shell shows the system with the pages Ed's role allows.
    const shell = (await ed.json("/api/shell")).body.systems;
    expect(shell).toEqual([
      expect.objectContaining({
        id: "wiki",
        roles: ["editor"],
        pages: [expect.objectContaining({ label: "Pages" }), expect.objectContaining({ label: "Admin" })],
      }),
    ]);
  });

  it("refuses a person without a role in the system", async () => {
    const created = await admin.json(
      "/api/admin/users",
      { email: "nobody@example.com", name: "No Body" },
      csrf,
    );
    const nobody = new Browser(base);
    await nobody.json("/api/login", { email: "nobody@example.com", password: created.body.password });
    await setOwnPassword(nobody, created.body.password);
    const { back } = await signInTo(nobody);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("error_description")).toMatch(/no access to Wiki/);
    expect((await nobody.json("/api/shell")).body.systems).toEqual([]);
  });

  it("rejects a wrong client secret and an unknown redirect URI", async () => {
    const wrong = await fetch(`${base}/oidc/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from("wiki:nope").toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: "x",
        redirect_uri: `${systemUrl}/callback`,
      }),
    });
    expect(wrong.status).toBe(401);
    const res = await admin.go(
      `/oidc/auth?${new URLSearchParams({ client_id: "wiki", redirect_uri: "https://evil.example/cb", response_type: "code", scope: "openid" })}`,
    );
    expect(res.status).toBe(400);
  });

  it("lets Atrium frame only active systems", async () => {
    const res = await admin.go("/api/health");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });
});

describe("sign-in inside the shell", () => {
  it("lets active systems that sign in through Atrium frame its sign-in pages, and nothing else", async () => {
    const auth = await fetch(`${base}/oidc/auth?client_id=wiki`, { redirect: "manual" });
    expect(auth.headers.get("content-security-policy")).toContain(`frame-ancestors 'self' ${systemUrl}`);
    expect(auth.headers.get("x-frame-options")).toBeNull();
    const other = await fetch(`${base}/api/health`);
    expect(other.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    // The shell may frame the system and, for its sign-in, Atrium itself.
    const shell = await admin.go("/");
    expect(shell.headers.get("content-security-policy")).toContain(`frame-src 'self' ${systemUrl}`);
  });
});

describe("a one-time password", () => {
  const authorize = () =>
    `/oidc/auth?${new URLSearchParams({ client_id: "wiki", redirect_uri: `${systemUrl}/callback`, response_type: "code", scope: "openid" })}`;

  it("only lets the person choose their own, and then continues the sign-on it interrupted", async () => {
    const created = await admin.json("/api/admin/users", { email: "newt@example.com", name: "Newt" }, csrf);
    const oneTime = created.body.password;
    const person = new Browser(base);
    await person.json("/api/login", { email: "newt@example.com", password: oneTime });
    const { user, csrf: pc } = (await person.json("/api/session")).body;
    expect(user.mustChangePassword).toBe(true);
    expect((await person.json("/api/shell")).status).toBe(403);
    expect((await person.json("/api/account/mcp/tokens", { label: "x" }, pc)).status).toBe(403);
    expect((await person.json("/api/account/totp/start", {}, pc)).status).toBe(403);

    const start = await person.go(authorize());
    const interaction = new URL(start.headers.get("location")!, base);
    const next = `/?next=${encodeURIComponent(interaction.pathname)}`;
    expect((await person.go(interaction.href)).headers.get("location")).toBe(next);

    // Keeping the one-time password is not choosing one.
    const same = await person.json("/api/account/password", { current: oneTime, password: oneTime }, pc);
    expect(same.status).toBe(400);
    await setOwnPassword(person, oneTime);
    expect((await person.json("/api/shell")).status).toBe(200);
    expect((await person.go(interaction.href)).headers.get("location")).not.toBe(next);
  });

  it("also ends single sign-on when an administrator resets the password", async () => {
    const email = "reset@example.com";
    const created = await admin.json("/api/admin/users", { email, name: "Reese" }, csrf);
    await admin.go(`/api/admin/users/${created.body.id}/roles/wiki`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-csrf-token": csrf },
      body: JSON.stringify({ roles: ["editor"] }),
    });
    const person = new Browser(base);
    await person.json("/api/login", { email, password: created.body.password });
    await setOwnPassword(person, created.body.password);
    await signInTo(person);
    const held = () =>
      db
        .selectFrom("oidc_store")
        .select(["kind", "payload"])
        .where("kind", "in", ["Session", "Grant"])
        .execute()
        .then((rows) => rows.filter((r) => String(r.payload).includes(created.body.id)).length);
    expect(await held()).toBeGreaterThan(0);
    const reset = await admin.json(`/api/admin/users/${created.body.id}/reset-password`, {}, csrf);
    expect(reset.status).toBe(200);
    expect(await held()).toBe(0);
  });
});

describe("sign-in throttle", () => {
  it("stops a brute force against one account however the forwarded address changes", async () => {
    await admin.json("/api/admin/users", { email: "brute@example.com", name: "Bru" }, csrf);
    // A signed-out attacker (no CSRF needed before sign-in) guessing one account's password.
    const attacker = new Browser(base);
    const guess = (xff: string) =>
      attacker.go("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": xff },
        body: JSON.stringify({ email: "brute@example.com", password: "definitely-wrong" }),
      });
    // Ten wrong guesses from ten different claimed addresses are each answered 401; the eleventh is refused 429.
    for (let i = 0; i < 10; i++) expect((await guess(`172.16.0.${i}`)).status).toBe(401);
    expect((await guess("172.16.9.9")).status).toBe(429);
    // A different account is unaffected: its first guess still reaches the password check.
    const other = new Browser(base);
    const r = await other.go("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "172.16.9.9" },
      body: JSON.stringify({ email: "admin@example.com", password: "nope" }),
    });
    expect(r.status).toBe(401);
  });
});

describe("signing out", () => {
  it("ends the person's single sign-on sessions, so a system cannot be re-entered after logout", async () => {
    const created = await admin.json("/api/admin/users", { email: "leaver@example.com", name: "Lee" }, csrf);
    await admin.go(`/api/admin/users/${created.body.id}/roles/wiki`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-csrf-token": csrf },
      body: JSON.stringify({ roles: ["reader"] }),
    });
    const person = new Browser(base);
    await person.json("/api/login", { email: "leaver@example.com", password: created.body.password });
    await setOwnPassword(person, created.body.password);
    const pc = (await person.json("/api/session")).body.csrf;
    // Signed in to the system once: a code comes back.
    const authorize = () =>
      person.follow(
        `/oidc/auth?${new URLSearchParams({
          client_id: "wiki",
          redirect_uri: `${systemUrl}/callback`,
          response_type: "code",
          scope: "openid email profile roles",
          state: `s${Math.random()}`,
          nonce: `n${Math.random()}`,
        })}`,
      );
    const first = await authorize();
    expect(first.origin).toBe(systemUrl);
    expect(first.searchParams.get("code")).toBeTruthy();

    await person.json("/api/logout", {}, pc);
    expect((await person.json("/api/session")).body.user).toBeNull();

    // The single sign-on session is gone too: /oidc/auth now needs a fresh Atrium sign-in instead of
    // handing the same browser a code as the person who just left. Walk the redirects by hand, since the
    // flow stops at Atrium's sign-in page (a 200, not a redirect) rather than leaving for the system.
    let url = new URL(
      `/oidc/auth?${new URLSearchParams({
        client_id: "wiki",
        redirect_uri: `${systemUrl}/callback`,
        response_type: "code",
        scope: "openid email profile roles",
        state: "sx",
        nonce: "nx",
      })}`,
      base,
    );
    let landedAtSystem = false;
    let signInNext: string | null = null;
    for (let i = 0; i < 10; i++) {
      const res = await person.go(url.href);
      const loc = res.headers.get("location");
      if (!loc) {
        signInNext = url.searchParams.get("next");
        break;
      }
      url = new URL(loc, url);
      if (url.origin === systemUrl) {
        landedAtSystem = true;
        break;
      }
    }
    expect(landedAtSystem).toBe(false);
    expect(signInNext).toMatch(/^\/oidc-interaction\//);
  });
});
