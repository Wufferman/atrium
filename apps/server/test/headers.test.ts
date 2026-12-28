import { afterAll, expect, it } from "vitest";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";

let atrium: Atrium | undefined;
afterAll(async () => {
  await atrium?.app.close();
});

it("sends no HSTS, even on an https address: it would force HTTPS on every port of the host name", async () => {
  atrium = await buildApp({
    config: loadConfig({ ATRIUM_PUBLIC_URL: "https://atrium.example.com", ATRIUM_REFRESH_MINUTES: "0" }),
    db: await openDatabase(":memory:"),
  });
  const res = await atrium.app.inject({ url: "/api/health" });
  expect(res.statusCode).toBe(200);
  expect(res.headers["strict-transport-security"]).toBeUndefined();
  expect(res.headers["content-security-policy"]).toContain("upgrade-insecure-requests");
});
