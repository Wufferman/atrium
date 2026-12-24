import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { SYSTEM_ID_PATTERN } from "@atrium/contract";
import { audit } from "./audit.js";
import { requireAdmin } from "./auth.js";
import type { Db } from "./db.js";

/**
 * An administrator's choice of icon for a system, over what the system declares: a Material Design Icon and a colour
 * for its tile. Kept in the settings table under "system-icon.<id>", so it survives the system's manifest changing.
 */
export interface IconChoice {
  icon?: string;
  color?: string;
}

const KEY = "system-icon.";
const choice = z.strictObject({
  icon: z
    .string()
    .regex(/^mdi:[a-z0-9]+(-[a-z0-9]+)*$/, "an icon is a Material Design Icon such as mdi:rocket-launch")
    .max(80)
    .optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i, "a colour is #rrggbb")
    .optional(),
});

export async function iconChoices(db: Db): Promise<Map<string, IconChoice>> {
  const rows = await db
    .selectFrom("settings")
    .select(["key", "value"])
    .where("key", "like", `${KEY}%`)
    .execute();
  return new Map(rows.map((r) => [r.key.slice(KEY.length), JSON.parse(r.value) as IconChoice]));
}

/** What Atrium shows for a system: the administrator's icon if set, otherwise the manifest's. */
export function shownIcon(manifestIcon: string | undefined, c: IconChoice | undefined) {
  return { icon: c?.icon ?? manifestIcon, iconColor: c?.color };
}

export function registerSystemIcons(app: FastifyInstance, db: Db) {
  // An empty body puts back what the system declares.
  app.put("/api/admin/systems/:id/icon", { preHandler: requireAdmin }, async (req) => {
    const { id } = z.object({ id: z.string().regex(SYSTEM_ID_PATTERN) }).parse(req.params);
    const c = choice.parse(req.body ?? {});
    const key = KEY + id;
    if (!c.icon && !c.color) await db.deleteFrom("settings").where("key", "=", key).execute();
    else {
      const value = JSON.stringify(c);
      await db
        .insertInto("settings")
        .values({ key, value })
        .onConflict((oc) => oc.column("key").doUpdateSet({ value }))
        .execute();
    }
    await audit(db, { actor: req.user!.email, action: "system.icon", target: id, details: c });
    return { ok: true, ...c };
  });
}
