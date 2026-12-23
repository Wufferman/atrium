/**
 * Each system's logo, so people recognise systems at a glance: the manifest's `icon` when it is a path or URL,
 * otherwise the icon the system's start page links to, otherwise its favicon.ico.
 *
 * Atrium fetches the logo itself and serves it from its own origin, so pages need no image sources from other sites.
 * It fetches only from the system's own origin: a manifest cannot make Atrium fetch from anywhere else.
 */
import type { FastifyInstance } from "fastify";
import { resolveUrl, type Manifest } from "@atrium/contract";
import { requireUser } from "./auth.js";
import type { Registry } from "./registry/service.js";

const MAX_BYTES = 256 * 1024;
const TTL_MS = 6 * 3600_000;
const TIMEOUT_MS = 5000;
const IMAGE_TYPES = new Set([
  "image/png",
  "image/svg+xml",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

interface Logo {
  type: string;
  body: Buffer;
}

/** GET a URL on `origin`, following at most 3 redirects that stay on it. */
async function get(url: URL, origin: string, f: typeof fetch, accept: string): Promise<Response | null> {
  for (let hop = 0; hop < 4; hop++) {
    if (url.origin !== origin) return null;
    const res = await f(url, {
      headers: { accept },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const to = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && to) {
      await res.body?.cancel();
      url = new URL(to, url);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return res;
  }
  return null;
}

async function readCapped(res: Response, max: number): Promise<Buffer | null> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > max) {
    await res.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function image(url: URL, origin: string, f: typeof fetch): Promise<Logo | null> {
  const res = await get(url, origin, f, "image/*");
  if (!res) return null;
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!IMAGE_TYPES.has(type)) {
    await res.body?.cancel();
    return null;
  }
  const body = await readCapped(res, MAX_BYTES);
  return body?.length ? { type, body } : null;
}

/** The icons a page links to, best first: SVG, then apple-touch-icon (large), then any other. */
export function linkedIcons(html: string, page: URL): URL[] {
  const found: { url: URL; score: number }[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (name: string) =>
      tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    const rel = attr("rel");
    const href = attr("href");
    const relValue = (rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? "").toLowerCase();
    const hrefValue = href?.[1] ?? href?.[2] ?? href?.[3];
    if (!hrefValue || !relValue.split(/\s+/).some((r) => r === "icon" || r === "apple-touch-icon")) continue;
    try {
      const url = new URL(hrefValue.replace(/&amp;/g, "&"), page);
      const svg = /\.svg(\?|$)/i.test(url.pathname) || /image\/svg/i.test(tag);
      found.push({ url, score: svg ? 2 : relValue.includes("apple-touch-icon") ? 1 : 0 });
    } catch {
      // not a URL; skip it
    }
  }
  return found.sort((a, b) => b.score - a.score).map((x) => x.url);
}

export async function findLogo(m: Manifest, f: typeof fetch = fetch): Promise<Logo | null> {
  const base = new URL(m.baseUrl);
  const origin = base.origin;
  const tried = new Set<string>();
  const attempt = async (url: URL) => {
    if (url.origin !== origin || tried.has(url.href)) return null;
    tried.add(url.href);
    return image(url, origin, f).catch(() => null);
  };

  // A declared icon: a path under the base URL, or an https URL on the system's own origin. An icon name is not a logo.
  if (m.icon && (m.icon.startsWith("/") || m.icon.startsWith("https://"))) {
    const declared = await attempt(m.icon.startsWith("/") ? resolveUrl(m.baseUrl, m.icon) : new URL(m.icon));
    if (declared) return declared;
  }
  // The icons the start page links to.
  const start = resolveUrl(m.baseUrl, m.ui?.nav?.[0]?.path ?? "/");
  try {
    const res = await get(start, origin, f, "text/html");
    if (res && (res.headers.get("content-type") ?? "").includes("text/html")) {
      const html = await readCapped(res, MAX_BYTES);
      for (const url of html ? linkedIcons(html.toString("utf8"), start) : []) {
        const linked = await attempt(url);
        if (linked) return linked;
      }
    } else await res?.body?.cancel();
  } catch {
    // no start page; try favicon.ico
  }
  return (
    (await attempt(resolveUrl(m.baseUrl, "/favicon.ico"))) ?? (await attempt(new URL("/favicon.ico", origin)))
  );
}

export function registerLogos(app: FastifyInstance, registry: Registry, f: typeof fetch = fetch) {
  /** Cached per system and manifest, including "has no logo", so a system without one is not asked on every view. */
  const cache = new Map<string, { key: string; at: number; logo: Promise<Logo | null> }>();

  app.get<{ Params: { id: string } }>(
    "/api/systems/:id/logo",
    { preHandler: requireUser },
    async (req, reply) => {
      const m = (await registry.activeManifests()).find((x) => x.id === req.params.id);
      if (!m) return reply.code(404).send({ error: `There is no active system "${req.params.id}".` });
      const key = `${m.baseUrl}\n${m.icon ?? ""}\n${m.ui?.nav?.[0]?.path ?? ""}`;
      let hit = cache.get(m.id);
      if (!hit || hit.key !== key || Date.now() - hit.at > TTL_MS) {
        hit = { key, at: Date.now(), logo: findLogo(m, f).catch(() => null) };
        cache.set(m.id, hit);
      }
      const logo = await hit.logo;
      reply.header("cache-control", "private, max-age=3600");
      if (!logo)
        return reply
          .code(404)
          .send({ error: `${m.name} has no logo: no icon in its manifest, and no favicon.` });
      return (
        reply
          .header("content-type", logo.type)
          .header("x-content-type-options", "nosniff")
          // An SVG opened directly must not run scripts or load anything.
          .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
          .send(logo.body)
      );
    },
  );
}
