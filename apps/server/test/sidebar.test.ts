import { beforeEach, describe, expect, it } from "vitest";
import { buildApp, type Atrium } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDatabase } from "../src/db.js";

let atrium: Atrium;
let cookie = "";
let csrf = "";
const call = async (method: "GET" | "PUT", url: string, body?: unknown, auth = true) => {
  const res = await atrium.app.inject({
    method,
    url,
    headers: auth ? { cookie, "x-csrf-token": csrf } : {},
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: res.statusCode, body: res.json() as Record<string, any> };
};

beforeEach(async () => {
  atrium = await buildApp({
    config: loadConfig({ ATRIUM_DATABASE: ":memory:", ATRIUM_REFRESH_MINUTES: "0" }),
    db: await openDatabase(":memory:"),
  });
  const setup = await atrium.app.inject({
    method: "POST",
    url: "/api/setup",
    payload: { email: "admin@example.com", name: "Admin", password: "correct horse battery" },
  });
  cookie = String(setup.headers["set-cookie"]).split(";")[0]!;
  csrf = (await call("GET", "/api/session")).body.csrf;
});

const folder = (id: string, items: unknown[] = []) => ({ type: "folder", id, name: id, open: true, items });

describe("sidebar layout", () => {
  it("is empty at first, and keeps what the person saves", async () => {
    expect((await call("GET", "/api/me/sidebar")).body).toEqual({ items: [], hidden: [] });
    const layout = {
      items: [
        folder("Security", [{ type: "system", id: "fathom" }, folder("Old")]),
        { ...folder("Ops"), icon: "mdi:rocket-launch" },
        { type: "system", id: "crm" },
      ],
      hidden: ["wiki"],
    };
    expect((await call("PUT", "/api/me/sidebar", layout)).status).toBe(200);
    expect((await call("GET", "/api/me/sidebar")).body).toEqual(layout);
    expect((await call("PUT", "/api/me/sidebar", { items: [], hidden: [] })).status).toBe(200);
    expect((await call("GET", "/api/me/sidebar")).body).toEqual({ items: [], hidden: [] });
  });

  it("refuses duplicates, deep nesting, nameless folders and strangers", async () => {
    const twice = {
      items: [{ type: "system", id: "a" }, folder("f", [{ type: "system", id: "a" }])],
      hidden: [],
    };
    expect((await call("PUT", "/api/me/sidebar", twice)).body.error).toMatch(
      /the system "a" is in the sidebar twice/,
    );
    const deep = {
      items: [folder("1", [folder("2", [folder("3", [folder("4", [folder("5")])])])])],
      hidden: [],
    };
    expect((await call("PUT", "/api/me/sidebar", deep)).body.error).toMatch(/at most 4 deep; move "5" up/);
    const nameless = { items: [{ ...folder("x"), name: " " }], hidden: [] };
    expect((await call("PUT", "/api/me/sidebar", nameless)).body.error).toMatch(
      /items\.0\.name: a folder needs a name/,
    );
    const badIcon = { items: [{ ...folder("x"), icon: "mdi:Rocket Launch" }], hidden: [] };
    expect((await call("PUT", "/api/me/sidebar", badIcon)).body.error).toMatch(
      /items\.0\.icon: an icon is a name/,
    );
    const badColor = { items: [{ ...folder("x"), color: "red" }], hidden: [] };
    expect((await call("PUT", "/api/me/sidebar", badColor)).body.error).toMatch(
      /items\.0\.color: a colour is #rrggbb/,
    );
    expect((await call("GET", "/api/me/sidebar", undefined, false)).status).toBe(401);
  });
});
