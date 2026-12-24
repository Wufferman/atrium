import type { FastifyInstance } from "fastify";
import { effective, labelText, resolveUrl, type Manifest } from "@atrium/contract";
import { requireUser } from "./auth.js";
import type { Db } from "./db.js";
import type { Registry } from "./registry/service.js";
import { iconChoices, shownIcon, type IconChoice } from "./system-icons.js";
import { canUse, effectiveRoles, rolesOf } from "./users.js";

export interface ShellSystem {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  /** The tile colour an administrator chose for the icon. */
  iconColor?: string;
  baseUrl: string;
  embed: "iframe" | "link";
  roles: string[];
  pages: { label: string; path: string; url: string }[];
  settingsUrl?: string;
  /** Described by an administrator, not connected: it may refuse to be shown in a frame. */
  external?: true;
}

/** What one person sees of one system: only pages their roles allow. */
export function shellSystem(
  m: Manifest,
  assigned: string[] | undefined,
  isAdmin: boolean,
  choice?: IconChoice,
): ShellSystem {
  const roles = effectiveRoles(m, assigned);
  const pages = (m.ui?.nav ?? [])
    .filter((n) => !n.roles?.length || n.roles.some((r) => roles.includes(r)))
    .map((n) => ({ label: labelText(n.label), path: n.path, url: resolveUrl(m.baseUrl, n.path).href }));
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    ...shownIcon(m.icon, choice),
    baseUrl: m.baseUrl,
    embed: effective(m).embed,
    roles,
    pages,
    settingsUrl: isAdmin && m.ui?.settingsPath ? resolveUrl(m.baseUrl, m.ui.settingsPath).href : undefined,
  };
}

export function registerShell(app: FastifyInstance, db: Db, registry: Registry, issuer: string) {
  app.get("/api/shell", { preHandler: requireUser }, async (req) => {
    const assigned = await rolesOf(db, req.user!.id);
    const choices = await iconChoices(db);
    const systems = (await registry.activeManifests())
      .filter((m) => canUse(m, assigned[m.id]))
      .map((m) => shellSystem(m, assigned[m.id], req.user!.isAdmin, choices.get(m.id)));
    for (const s of systems) if (await registry.isExternal(s.id)) s.external = true;
    return { systems, issuer };
  });

  // Atrium's own pages may frame only active systems that show their pages in frames.
  app.addHook("onSend", async (_req, reply, payload) => {
    const type = String(reply.getHeader("content-type") ?? "");
    const csp = reply.getHeader("content-security-policy");
    if (!type.startsWith("text/html") || typeof csp !== "string") return payload;
    // Only systems with pages are ever framed.
    const framed = (await registry.activeManifests()).filter(
      (m) => effective(m).embed === "iframe" && !!m.ui?.nav?.length,
    );
    const origins = [...new Set(framed.map((m) => new URL(m.baseUrl).origin))];
    // A framed system that signs in through Atrium sends its frame to Atrium's sign-in pages (see oidc.ts).
    if (framed.some((m) => m.auth?.oidc)) origins.unshift("'self'");
    reply.header(
      "content-security-policy",
      `${csp};frame-src ${origins.length ? origins.join(" ") : "'none'"}`,
    );
    return payload;
  });
}
