import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";
import { Browser, freePort } from "./helpers.js";

let atrium: Atrium;
let base: string;
let admin: Browser;
let csrf: string;

beforeAll(async () => {
  const web = mkdtempSync(join(tmpdir(), "atrium-web-"));
  writeFileSync(
    join(web, "index.html"),
    `<!doctype html><html><head><link rel="icon" href="/favicon.svg" type="image/svg+xml" /><title>Atrium</title></head><body></body></html>`,
  );
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  atrium = await buildApp({
    config: loadConfig({
      ATRIUM_PUBLIC_URL: base,
      ATRIUM_REFRESH_MINUTES: "0",
      ATRIUM_ALLOW_HTTP: "1",
      ATRIUM_WEB_DIST: web,
    }),
    db: await openDatabase(":memory:"),
  });
  await atrium.app.listen({ port, host: "127.0.0.1" });
  admin = new Browser(base);
  await admin.json("/api/setup", {
    email: "admin@example.com",
    name: "Admin",
    password: "correct horse battery",
  });
  csrf = (await admin.json("/api/session")).body.csrf;
});
afterAll(() => atrium.app.close());

const put = (path: string, body: unknown) =>
  admin.go(path, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-csrf-token": csrf },
    body: JSON.stringify(body),
  });

describe("branding", () => {
  it("starts as Atrium, and anyone can read it (the sign-in page needs it)", async () => {
    const b = (await (await fetch(`${base}/api/branding`)).json()) as any;
    expect(b).toMatchObject({ name: "Atrium", accent: "#3b5bdb", logo: null });
  });

  it("lets an administrator set name, colours and logo, and puts them in the page", async () => {
    const saved = await put("/api/admin/branding", {
      name: "Acme <Portal>",
      accent: "#e8590c",
      sidebar: "#f8f9fa",
      loginMessage: "Use your Acme account.",
    });
    expect(saved.status).toBe(200);
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"/>`).toString("base64");
    const withLogo = (await (
      await put("/api/admin/branding/logo", { dataUrl: `data:image/svg+xml;base64,${svg}` })
    ).json()) as any;
    expect(withLogo.logo).toMatch(/^\/api\/branding\/logo\?v=[0-9a-f]{12}$/);

    const logo = await fetch(`${base}${withLogo.logo}`);
    expect(logo.headers.get("content-type")).toBe("image/svg+xml");
    expect(logo.headers.get("content-security-policy")).toContain("sandbox");
    // The URL changes with the logo, so browsers may keep it (the /api/ no-store default must not win).
    expect(logo.headers.get("cache-control")).toBe("public, max-age=86400");

    expect((await fetch(`${base}/assets/gone-1234.js`)).status).toBe(404);
    for (const path of ["/", "/admin/people"]) {
      const html = await (await fetch(`${base}${path}`)).text();
      expect(html).toContain("<title>Acme &lt;Portal&gt;</title>");
      expect(html).toContain(`<link rel="icon" href="${withLogo.logo}" />`);
    }
  });

  it("refuses bad values with the field named, and non-administrators", async () => {
    const bad = await put("/api/admin/branding", {
      name: "x",
      accent: "orange",
      sidebar: "#000000",
      loginMessage: "",
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error).toContain("accent");
    const html = await put("/api/admin/branding/logo", { dataUrl: "data:text/html;base64,PHNjcmlwdD4=" });
    expect(html.status).toBe(400);
    const anon = await fetch(`${base}/api/admin/branding`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(anon.status).toBe(401);
    // The web UI goes back to its sign-in page on this mark.
    expect(((await anon.json()) as any).details).toEqual({ signedOut: true });
  });
});
