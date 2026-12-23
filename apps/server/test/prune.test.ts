import { describe, expect, it } from "vitest";
import { openDatabase } from "../src/db.js";
import { prune } from "../src/prune.js";

const DAY = 86_400_000;
const at = Date.parse("2026-06-01T00:00:00Z");
const ago = (days: number) => new Date(at - days * DAY).toISOString();

describe("prune", () => {
  it("removes expired OIDC records, and old settled events and notifications", async () => {
    const db = await openDatabase(":memory:");
    await db
      .insertInto("users")
      .values({
        id: "u1",
        email: "a@example.com",
        name: "A",
        is_admin: 0,
        must_change_password: 0,
        created_at: ago(400),
      })
      .execute();
    await db
      .insertInto("oidc_store")
      .values([
        { id: "gone", kind: "Session", payload: "{}", expires_at: at - 1 },
        { id: "live", kind: "Session", payload: "{}", expires_at: at + 1000 },
        { id: "forever", kind: "Grant", payload: "{}", expires_at: null },
      ])
      .execute();
    const event = (id: string, days: number) => ({
      id,
      source: "s",
      type: "t",
      subject: null,
      time: ago(days),
      data: "{}",
    });
    await db
      .insertInto("events")
      .values([event("old-done", 100), event("old-pending", 100), event("new", 1)])
      .execute();
    await db
      .insertInto("deliveries")
      .values([
        { event_id: "old-done", target: "x", status: "delivered", attempts: 1 },
        { event_id: "old-pending", target: "x", status: "pending", attempts: 3 },
      ])
      .execute();
    const note = (id: string, days: number) => ({
      id,
      system_id: "s",
      title: id,
      body: null,
      severity: "info" as const,
      link: null,
      dedupe_key: null,
      created_at: ago(days),
    });
    await db
      .insertInto("notifications")
      .values([note("old", 100), note("new", 1)])
      .execute();
    await db
      .insertInto("notification_recipients")
      .values([
        { notification_id: "old", user_id: "u1", read_at: null },
        { notification_id: "new", user_id: "u1", read_at: null },
      ])
      .execute();

    expect(await prune(db, 90, at)).toEqual({ oidc: 1, events: 1, notifications: 1 });

    const ids = async (table: "oidc_store" | "events" | "notifications") =>
      (await db.selectFrom(table).select("id").execute()).map((r) => r.id).sort();
    expect(await ids("oidc_store")).toEqual(["forever", "live"]);
    // An event with a delivery still to try stays until it is settled.
    expect(await ids("events")).toEqual(["new", "old-pending"]);
    expect(await ids("notifications")).toEqual(["new"]);
    // What hung off the removed rows went with them.
    expect((await db.selectFrom("deliveries").select("event_id").execute()).map((d) => d.event_id)).toEqual([
      "old-pending",
    ]);
    expect(await db.selectFrom("notification_recipients").select("notification_id").execute()).toEqual([
      { notification_id: "new" },
    ]);

    // 0 keeps events and notifications.
    expect(await prune(db, 0, at + 1000 * DAY)).toEqual({ oidc: 1, events: 0, notifications: 0 });
  });
});
