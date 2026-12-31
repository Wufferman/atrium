import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** A tiny cookie jar, enough for following the sign-in redirects like a browser. */
export class Browser {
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

export async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** Signs a browser that is signed in to Atrium in to a system through OIDC, and returns its tokens. */
/** Replaces a new person's one-time password, as they must before anything else. Returns their own password. */
export async function setOwnPassword(browser: Browser, password: string) {
  const own = `my-own-${password}`;
  const token = (await browser.json("/api/session")).body.csrf;
  const r = await browser.go("/api/account/password", {
    method: "POST",
    headers: { "content-type": "application/json", "x-csrf-token": token },
    body: JSON.stringify({ current: password, password: own }),
  });
  if (r.status !== 200) throw new Error(`could not set a password: ${r.status} ${await r.text()}`);
  return own;
}

export async function oidcTokens(
  browser: Browser,
  base: string,
  clientId: string,
  secret: string,
  redirectUri: string,
) {
  const { createHash, randomBytes } = await import("node:crypto");
  const verifier = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile roles",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  const back = await browser.follow(`/oidc/auth?${q}`);
  const code = back.searchParams.get("code");
  if (!code) throw new Error(`no code: ${back.href}`);
  const res = await fetch(`${base}/oidc/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  return (await res.json()) as { access_token: string; id_token: string };
}

/** Connect tokens the test systems hold, by system id (what each system has in ATRIUM_CONNECT_TOKEN). */
export const connectTokens: Record<string, string> = {};

/** Answers Atrium's connect challenge the way a system using the SDK does. */
export async function answerConfirm(atriumUrl: string, body: string) {
  const { atriumSettings, confirmResponse } = await import("@atrium/sdk");
  let c: { system?: string } = {};
  try {
    c = JSON.parse(body);
  } catch {
    /* answered as invalid below */
  }
  const token = c.system ? connectTokens[c.system] : undefined;
  return confirmResponse(
    atriumSettings({ ATRIUM_URL: atriumUrl, ...(token ? { ATRIUM_CONNECT_TOKEN: token } : {}) }),
    { id: c.system ?? "" },
    c,
  );
}

/** Creates a connect token for a system through the admin API and gives it to the test system. */
export async function connect(admin: (path: string, body?: unknown) => Promise<any>, systemId: string) {
  const r = await admin("/api/admin/registration-tokens", { systemId });
  if (!r.token) throw new Error(`no token: ${JSON.stringify(r)}`);
  connectTokens[systemId] = r.token;
  return r as { id: string; token: string };
}
