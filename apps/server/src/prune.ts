import { sql } from "kysely";
import type { Db } from "./db.js";

/**
 * Keeps the database from growing without end. Run daily.
 *
 * - Always: OIDC records (sessions, codes, tokens) that have expired. They are never read again.
 * - Older than `days` (0 keeps them): events whose deliveries are all settled (their deliveries go with them), and
 *   notifications (their per-person read state goes with them).
 *
 * Audit trails (Atrium's own and those pulled from systems) are kept: they are the record of who did what.
 */
export async function prune(db: Db, days: number, at = Date.now()) {
  const expired = await db
    .deleteFrom("oidc_store")
    .where("expires_at", "is not", null)
    .where("expires_at", "<", at)
    .executeTakeFirst();
  const counts = { oidc: Number(expired.numDeletedRows), events: 0, notifications: 0 };
  if (!days) return counts;
  const before = new Date(at - days * 86_400_000).toISOString();
  const events = await db
    .deleteFrom("events")
    .where("time", "<", before)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("deliveries")
            .select(sql`1`.as("one"))
            .whereRef("deliveries.event_id", "=", "events.id")
            .where("deliveries.status", "=", "pending"),
        ),
      ),
    )
    .executeTakeFirst();
  const notifications = await db
    .deleteFrom("notifications")
    .where("created_at", "<", before)
    .executeTakeFirst();
  counts.events = Number(events.numDeletedRows);
  counts.notifications = Number(notifications.numDeletedRows);
  return counts;
}
