/**
 * White label: an organisation shows Atrium under its own name, logo and colours. Stored in the settings table and
 * served without sign-in, because the sign-in page uses it too. Systems may read it to match the shell.
 */
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { audit } from "./audit.js";
import { requireAdmin } from "./auth.js";
import type { Db } from "./db.js";
import { HttpError } from "./util.js";

export const DEFAULT_BRANDING = {
  name: "Atrium",
  accent: "#3b5bdb",
  sidebar: "#141a2a",
  loginMessage: "",
};

const LOGO_MAX_BYTES = 256 * 1024;
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a colour such as #3b5bdb");

const brandingBody = z.strictObject({
  name: z.string().trim().min(1, "name must not be empty").max(40, "name must be at most 40 characters"),
  accent: hex,
  sidebar: hex,
  loginMessage: z.string().max(500, "loginMessage must be at most 500 characters"),
});
type Branding = z.infer<typeof brandingBody>;

const logoBody = z.strictObject({
  dataUrl: z
    .string()
    .regex(
      /^data:image\/(png|svg\+xml|jpeg|webp);base64,[A-Za-z0-9+/=]+$/,
      "must be a PNG, SVG, JPEG or WebP image",
    ),
});

async function read<T>(db: Db, key: string): Promise<T | null> {
  const row = await db.selectFrom("settings").select("value").where("key", "=", key).executeTakeFirst();
  return row ? (JSON.parse(row.value) as T) : null;
}
async function write(db: Db, key: string, value: unknown): Promise<void> {
  const v = JSON.stringify(value);
  await db
    .insertInto("settings")
    .values({ key, value: v })
    .onConflict((oc) => oc.column("key").doUpdateSet({ value: v }))
    .execute();
}

export async function brandingOf(db: Db) {
  const b = { ...DEFAULT_BRANDING, ...(await read<Partial<Branding>>(db, "branding")) };
  const logo = await read<{ type: string; data: string; hash: string }>(db, "branding.logo");
  return { ...b, logo: logo ? `/api/branding/logo?v=${logo.hash}` : null };
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function registerBranding(app: FastifyInstance, db: Db) {
  app.get("/api/branding", async () => brandingOf(db));

  app.get("/api/branding/logo", async (_req, reply) => {
    const logo = await read<{ type: string; data: string }>(db, "branding.logo");
    if (!logo)
      return reply
        .code(404)
        .send({ error: "No logo has been uploaded. An administrator can add one under Branding." });
    return reply
      .header("content-type", logo.type)
      .header("cache-control", "public, max-age=86400")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .send(Buffer.from(logo.data, "base64"));
  });

  app.put("/api/admin/branding", { preHandler: requireAdmin }, async (req) => {
    const b = brandingBody.parse(req.body);
    await write(db, "branding", b);
    await audit(db, { actor: req.user!.email, action: "branding.update", details: b });
    return brandingOf(db);
  });

  app.put("/api/admin/branding/logo", { preHandler: requireAdmin, bodyLimit: 512 * 1024 }, async (req) => {
    const { dataUrl } = logoBody.parse(req.body);
    const [head, data] = dataUrl.split(",") as [string, string];
    const type = head.slice(5, head.indexOf(";"));
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > LOGO_MAX_BYTES)
      throw new HttpError(
        400,
        `The logo is ${Math.round(bytes.length / 1024)} KB; it must be at most 256 KB.`,
      );
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
    await write(db, "branding.logo", { type, data, hash });
    await audit(db, {
      actor: req.user!.email,
      action: "branding.logo",
      details: { type, bytes: bytes.length },
    });
    return brandingOf(db);
  });

  app.delete("/api/admin/branding/logo", { preHandler: requireAdmin }, async (req) => {
    await db.deleteFrom("settings").where("key", "=", "branding.logo").execute();
    await audit(db, { actor: req.user!.email, action: "branding.logo.remove" });
    return brandingOf(db);
  });

  // Atrium's page itself: the browser tab shows the organisation's name and logo before any script runs.
  app.addHook("onSend", async (_req, reply, payload) => {
    if (!String(reply.getHeader("content-type") ?? "").startsWith("text/html") || typeof payload !== "string")
      return payload;
    if (!payload.includes("<title>Atrium</title>")) return payload;
    const b = await brandingOf(db);
    let html = payload.replace("<title>Atrium</title>", `<title>${escapeHtml(b.name)}</title>`);
    if (b.logo) html = html.replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${b.logo}" />`);
    return html;
  });
}
