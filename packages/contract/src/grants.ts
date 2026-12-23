import { labelText, roleIdOf, type Manifest } from "./manifest.js";
import { resolveUrl } from "./href.js";
import { effective } from "./validate.js";

/**
 * What a manifest asks Atrium for, as comparable items. An admin approves these; a re-read that changes any of them
 * waits for approval. Everything else (name, version, description, icon, docs, health) applies without approval.
 */
export type GrantCategory =
  | "pages"
  | "embedding"
  | "roles"
  | "provides"
  | "requires"
  | "emits"
  | "subscribes"
  | "eventsEndpoint"
  | "mcp"
  | "signIn";

export interface GrantItem {
  key: string;
  /** What a person reads. */
  text: string;
}

export const CATEGORY_LABELS: Record<GrantCategory, string> = {
  pages: "Pages in the navigation",
  embedding: "How pages are shown",
  roles: "Roles",
  provides: "Capabilities it provides",
  requires: "Capabilities it uses",
  emits: "Events it sends",
  subscribes: "Events it receives",
  eventsEndpoint: "Where events are delivered",
  mcp: "MCP server",
  signIn: "Sign-in redirect URIs",
};

export function grantsOf(m: Manifest): Record<GrantCategory, GrantItem[]> {
  const eff = effective(m);
  const nav = (m.ui?.nav ?? []).map((n) => ({
    key: n.path,
    text: `${labelText(n.label)} (${n.path})${n.roles?.length ? ` for ${n.roles.join(", ")}` : ""}`,
  }));
  if (m.ui?.settingsPath)
    nav.push({ key: `settings:${m.ui.settingsPath}`, text: `Settings page (${m.ui.settingsPath})` });
  const hasEvents = (m.events?.subscribes?.length ?? 0) > 0;
  return {
    pages: nav,
    embedding: nav.length
      ? [{ key: eff.embed, text: eff.embed === "iframe" ? "Inside Atrium (frame)" : "In a new tab" }]
      : [],
    roles: (m.roles ?? []).map((r) => ({ key: roleIdOf(r), text: roleIdOf(r) })),
    provides: (m.provides ?? []).map((p) => ({
      key: p.capability,
      text: `${p.capability} at ${p.href}${p.scope ? ` (scope ${p.scope})` : ""}`,
    })),
    requires: (m.requires ?? []).map((r) => ({
      key: r.capability,
      text: `${r.capability}${r.optional === false ? " (required)" : ""}`,
    })),
    emits: (m.events?.emits ?? []).map((e) => ({ key: e, text: e })),
    subscribes: (m.events?.subscribes ?? []).map((e) => ({ key: e, text: e })),
    eventsEndpoint: hasEvents ? [{ key: eff.eventsEndpoint, text: eff.eventsEndpoint }] : [],
    mcp: m.mcp ? [{ key: m.mcp.url, text: resolveUrl(m.baseUrl, m.mcp.url).href }] : [],
    signIn: (m.auth?.oidc?.redirectUris ?? []).map((u) => ({ key: u, text: resolveUrl(m.baseUrl, u).href })),
  };
}

export interface CategoryDiff {
  category: GrantCategory;
  label: string;
  added: GrantItem[];
  removed: GrantItem[];
  changed: { from: GrantItem; to: GrantItem }[];
  unchanged: GrantItem[];
}

/** Compares what `next` asks for with what `approved` was granted. With no approval, everything is added. */
export function diffGrants(approved: Manifest | null, next: Manifest): CategoryDiff[] {
  const before = approved ? grantsOf(approved) : null;
  const after = grantsOf(next);
  return (Object.keys(CATEGORY_LABELS) as GrantCategory[]).map((category) => {
    const old = new Map((before?.[category] ?? []).map((i) => [i.key, i]));
    const neu = new Map(after[category].map((i) => [i.key, i]));
    const d: CategoryDiff = {
      category,
      label: CATEGORY_LABELS[category],
      added: [],
      removed: [],
      changed: [],
      unchanged: [],
    };
    for (const [key, item] of neu) {
      const prev = old.get(key);
      if (!prev) d.added.push(item);
      else if (prev.text !== item.text) d.changed.push({ from: prev, to: item });
      else d.unchanged.push(item);
    }
    for (const [key, item] of old) if (!neu.has(key)) d.removed.push(item);
    return d;
  });
}

/** True when the difference needs an admin: anything added or changed. Removing a grant never needs approval. */
export function needsApproval(diff: CategoryDiff[]): boolean {
  return diff.some((d) => d.added.length > 0 || d.changed.length > 0);
}
