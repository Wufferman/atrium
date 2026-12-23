import type { Db } from "./db.js";
import { now } from "./util.js";

export interface AuditEntry {
  actor: string;
  action: string;
  target?: string;
  outcome?: "success" | "failure";
  details?: Record<string, unknown>;
}

export async function audit(db: Db, e: AuditEntry) {
  await db
    .insertInto("audit_events")
    .values({
      at: now(),
      actor: e.actor,
      action: e.action,
      target: e.target ?? null,
      outcome: e.outcome ?? "success",
      details: e.details ? JSON.stringify(e.details) : null,
    })
    .execute();
}

export async function recentAudit(db: Db, limit = 100) {
  const rows = await db.selectFrom("audit_events").selectAll().orderBy("id", "desc").limit(limit).execute();
  return rows.map((r) => ({ ...r, details: r.details ? (JSON.parse(r.details) as unknown) : null }));
}
