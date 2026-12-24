import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireUser } from "./auth.js";
import type { Db } from "./db.js";
import { HttpError, now } from "./util.js";

/**
 * How a person arranges the systems in their sidebar: an order, folders (which may hold folders), and systems they
 * hide. It only arranges: which systems a person may use is still decided by their roles. A system that is in no
 * folder and not hidden (a new one, say) is shown after the rest.
 */
export type SidebarItem =
  | { type: "system"; id: string }
  | {
      type: "folder";
      id: string;
      name: string;
      open: boolean;
      /** An icon (Atrium's by name, or "mdi:<name>"), and a colour, so a folder is easy to tell apart (also collapsed). */
      icon?: string;
      color?: string;
      items: SidebarItem[];
    };

const MAX_DEPTH = 4;
const MAX_ITEMS = 1000;

const item: z.ZodType<SidebarItem> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("system"), id: z.string().min(1).max(64) }),
    z.object({
      type: z.literal("folder"),
      id: z.string().min(1).max(64),
      name: z
        .string()
        .trim()
        .min(1, "a folder needs a name")
        .max(60, "a folder name has at most 60 characters"),
      open: z.boolean(),
      icon: z
        .string()
        // Atrium's own icons by name, or Material Design Icons as "mdi:<name>" (pictogrammers.com/library/mdi).
        .regex(
          /^([a-z-]{1,24}|mdi:[a-z0-9]+(-[a-z0-9]+)*)$/,
          "an icon is a name such as shield, or mdi:rocket-launch",
        )
        .max(80)
        .optional(),
      color: z
        .string()
        .regex(/^#[0-9a-f]{6}$/i, "a colour is #rrggbb")
        .optional(),
      items: z.array(item),
    }),
  ]),
);
export const sidebarLayout = z.object({
  items: z.array(item),
  hidden: z.array(z.string().min(1).max(64)).max(MAX_ITEMS),
});
export type SidebarLayout = z.infer<typeof sidebarLayout>;

/** Throws if folders are nested too deep, there are too many items, or a system or folder appears twice. */
export function checkLayout(layout: SidebarLayout) {
  const seen = new Set<string>();
  let count = 0;
  const walk = (items: SidebarItem[], depth: number) => {
    for (const i of items) {
      if (++count > MAX_ITEMS) throw new HttpError(400, `The sidebar can hold at most ${MAX_ITEMS} items.`);
      const key = `${i.type}:${i.id}`;
      if (seen.has(key)) throw new HttpError(400, `items: the ${i.type} "${i.id}" is in the sidebar twice.`);
      seen.add(key);
      if (i.type === "folder") {
        if (depth >= MAX_DEPTH)
          throw new HttpError(
            400,
            `items: folders go at most ${MAX_DEPTH} deep; move "${i.name}" up a level.`,
          );
        walk(i.items, depth + 1);
      }
    }
  };
  walk(layout.items, 0);
}

const KEY = "sidebar";

export function registerSidebarRoutes(app: FastifyInstance, db: Db) {
  app.get("/api/me/sidebar", { preHandler: requireUser }, async (req) => {
    const row = await db
      .selectFrom("user_preferences")
      .select("value")
      .where("user_id", "=", req.user!.id)
      .where("key", "=", KEY)
      .executeTakeFirst();
    return row ? (JSON.parse(row.value) as SidebarLayout) : { items: [], hidden: [] };
  });

  app.put("/api/me/sidebar", { preHandler: requireUser }, async (req) => {
    const parsed = sidebarLayout.safeParse(req.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new HttpError(400, `${issue.path.join(".") || "body"}: ${issue.message}.`);
    }
    checkLayout(parsed.data);
    const value = JSON.stringify(parsed.data);
    if (value.length > 200_000) throw new HttpError(400, "The sidebar layout is too large.");
    await db
      .insertInto("user_preferences")
      .values({ user_id: req.user!.id, key: KEY, value, updated_at: now() })
      .onConflict((oc) => oc.columns(["user_id", "key"]).doUpdateSet({ value, updated_at: now() }))
      .execute();
    return parsed.data;
  });
}
