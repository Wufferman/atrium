import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { currentStep, totpCode } from "../src/totp.js";

/** A tiny cookie jar, enough for following the sign-in redirects like a browser. */
class Browser {
  cookies = new Map<string, string>();
  constructor(private base: string) {}
  async go(path: string, init: RequestInit = {}) {
    const res = await fetch(new URL(path, this.base), {
      ...init,
      redirect: "manual",
      headers: {
        ...(init.headers as Record<string, string>),
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      },
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const [k, ...v] = pair!.split("=");
      if (/expires=Thu, 01 Jan 1970/i.test(c) || v.join("=") === "") this.cookies.delete(k!);
      else this.cookies.set(k!, v.join("="));
    }
    return res;
  }
  async json(path: string, body?: unknown, csrf?: string) {
    const res = await this.go(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(csrf ? { "x-csrf-token": csrf } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }
  /** Follows redirects inside Atrium; stops at the first one that leaves it. */
  async follow(path: string): Promise<URL> {
    let url = new URL(path, this.base);
    for (let i = 0; i < 10; i++) {
      const res = await this.go(url.href);
      const loc = res.headers.get("location");
      if (!loc) throw new Error(`no redirect from ${url.href} (${res.status}): ${await res.text()}`);
      url = new URL(loc, url);
      if (url.origin !== new URL(this.base).origin) return url;
    }
    throw new Error("too many redirects");
  }
}

async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

let atrium: Atrium;
let base: string;
let system: Server;
let systemUrl: string;
let admin: Browser;
let csrf: string;

beforeAll(async () => {
  system = createServer((req, res) => {
    if (req.url === "/.well-known/atrium.json") {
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
  const db = await openDatabase(":memory:");
  atrium = await buildApp({
    config: loadConfig({ ATRIUM_PUBLIC_URL: base, ATRIUM_REFRESH_MINUTES: "0" }),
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
      password: created.body.password,
    });
    expect(noCode).toMatchObject({ status: 401, body: { totpRequired: true } });
    const reused = await again.json("/api/login", {
      email: "totp@example.com",
      password: created.body.password,
      code,
    });
    expect(reused.status).toBe(401); // already used to enable
    const next = totpCode(start.secret, currentStep() + 1);
    expect(
      (
        await again.json("/api/login", {
          email: "totp@example.com",
          password: created.body.password,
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
