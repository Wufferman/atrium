/**
 * Seeing a system as Atrium sees it, from Atrium's own pages instead of a terminal:
 *
 * - POST /api/admin/systems/:id/check runs the conformance check (`atrium check`) against a connected system, with
 *   this Atrium's origin, and adds what only Atrium knows (whether its signatures are quantum safe).
 * - POST /api/admin/probe reads an address an administrator is about to add as an external product: whether it may be
 *   framed by this Atrium, its title and its icon, so the form can fill itself in and choose "inside" or "new tab".
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { allowsFraming, checkSystem, framingPolicy, type CheckReport } from "@atrium/cli";
import {
  isLocalUrl,
  MANIFEST_DEFAULTS,
  SYSTEM_ID_PATTERN,
  type TokenSigningAlgorithm,
} from "@atrium/contract";
import { requireAdmin } from "./auth.js";
import type { Registry } from "./registry/service.js";
import { HttpError } from "./util.js";

export interface InspectOptions {
  atriumOrigin: string;
  allowHttp: boolean;
  fetch?: typeof fetch;
  signingAlgorithms: () => Promise<TokenSigningAlgorithm[]>;
}

const MAX_PAGE = 512 * 1024;

export function registerInspect(app: FastifyInstance, registry: Registry, opts: InspectOptions) {
  const f = opts.fetch ?? fetch;
  const limited = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } }, preHandler: requireAdmin };

  app.post("/api/admin/systems/:id/check", limited, async (req) => {
    const { id } = z.object({ id: z.string().regex(SYSTEM_ID_PATTERN) }).parse(req.params);
    const system = await registry.detail(id);
    if (system.registeredVia === "external")
      throw new HttpError(
        409,
        `"${id}" is an external product: it has no manifest to check. Use "Test the address".`,
      );
    const report: CheckReport = await checkSystem(system.baseUrl, {
      atriumOrigin: opts.atriumOrigin,
      allowHttp: opts.allowHttp,
      fetch: f,
      timeoutMs: 10_000,
    });
    // What only Atrium knows: how it signs what it sends this system.
    const wanted: TokenSigningAlgorithm[] = system.manifest.tokenSigning ?? MANIFEST_DEFAULTS.tokenSigning;
    const can = await opts.signingAlgorithms();
    const used = wanted.find((a) => can.includes(a));
    report.results.push(
      used === "ML-DSA-65"
        ? {
            id: "atrium.quantum-safe",
            title: "Tokens and events for it are signed with ML-DSA-65 (quantum safe)",
            status: wanted.includes("RS256") ? "warn" : "pass",
            ...(wanted.includes("RS256")
              ? {
                  detail: "It still accepts RS256 as well.",
                  fix: 'Once every place it runs can verify ML-DSA-65 (Node 24.7 or later; .NET 10 with OpenSSL 3.5), set "tokenSigning": ["ML-DSA-65"] to refuse RS256.',
                }
              : {}),
          }
        : {
            id: "atrium.quantum-safe",
            title: "Tokens and events for it are signed with RS256 (not quantum safe)",
            status: "warn",
            detail: wanted.includes("ML-DSA-65")
              ? "It asks for ML-DSA-65, but this Atrium cannot sign with it: Atrium runs on a Node without ML-DSA."
              : "Its manifest has no tokenSigning, so Atrium signs RS256.",
            fix: wanted.includes("ML-DSA-65")
              ? "Run Atrium on Node 24.7 or later (the Docker image does)."
              : 'Add "tokenSigning": ["ML-DSA-65"] to its manifest; it needs Node 24.7 or later, or .NET 10 with OpenSSL 3.5. See docs/QUANTUM-SAFETY.md.',
          },
    );
    report.summary = { pass: 0, warn: 0, fail: 0, skip: 0 };
    for (const r of report.results) report.summary[r.status]++;
    return report;
  });

  app.post("/api/admin/probe", limited, async (req) => {
    const { url: raw } = z.object({ url: z.string().min(1).max(2000) }).parse(req.body);
    let url: URL;
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
      throw new HttpError(400, "url: write a web address such as https://grafana.example.com.");
    }
    const allowed = (u: URL) =>
      u.protocol === "https:" || (u.protocol === "http:" && (isLocalUrl(u.href) || opts.allowHttp));
    if (!allowed(url))
      throw new HttpError(400, "url: use https (http only for this machine, or with ATRIUM_ALLOW_HTTP).");
    // Follow up to 3 redirects ourselves, so each hop is checked like the first.
    let res: Response | undefined;
    for (let hop = 0; hop < 4; hop++) {
      try {
        res = await f(url, {
          redirect: "manual",
          signal: AbortSignal.timeout(8_000),
          headers: { accept: "text/html,*/*;q=0.5" },
        });
      } catch (err) {
        const e = err as Error & { cause?: { code?: string } };
        return {
          url: url.href,
          reachable: false,
          error: `Atrium could not reach ${url.host}: ${e.name === "TimeoutError" ? "timed out" : (e.cause?.code ?? e.message)}. Check the address, and that Atrium's server can reach it.`,
        };
      }
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) break;
      const next = new URL(location, url);
      if (!allowed(next)) break;
      url = next;
    }
    const r = res!;
    const policy = framingPolicy(r.headers);
    const framable = allowsFraming(policy, opts.atriumOrigin, url.origin);
    const html = (r.headers.get("content-type") ?? "").includes("html") ? await readSome(r) : "";
    const title = decode(/<title[^>]*>([^<]{1,200})<\/title>/i.exec(html)?.[1]?.trim());
    const iconHref = iconOf(html);
    return {
      url: url.href,
      reachable: true,
      status: r.status,
      title: title || undefined,
      icon: iconHref ? new URL(iconHref, url).href : new URL("/favicon.ico", url).href,
      framing: {
        allowed: framable,
        reason: framable
          ? `It lets ${opts.atriumOrigin} show it in a frame.`
          : `It refuses to be shown inside other sites (${
              policy.frameAncestors.length
                ? `Content-Security-Policy frame-ancestors ${policy.frameAncestors.map((s) => s.join(" ")).join(", ")}`
                : `X-Frame-Options: ${policy.xFrameOptions}`
            }). Open it in a new tab, or allow ${opts.atriumOrigin} in the product's settings and test again.`,
      },
      signIn:
        r.status === 401 ||
        r.status === 403 ||
        /type=["']?password/i.test(html) ||
        /login|sign[ -]?in/i.test(url.pathname),
    };
  });
}

async function readSome(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  let text = "";
  const decoder = new TextDecoder();
  while (text.length < MAX_PAGE) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return text;
}

/** The best icon a page links to: an apple-touch-icon or a sized icon before a plain one. */
function iconOf(html: string): string | undefined {
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  const attr = (tag: string, name: string) =>
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")
      .exec(tag)
      ?.slice(1)
      .find(Boolean);
  const icons = links.filter((l) => /icon/i.test(attr(l, "rel") ?? "") && attr(l, "href"));
  const best =
    icons.find((l) => /apple-touch-icon/i.test(attr(l, "rel")!)) ??
    icons.find((l) => /svg/i.test(attr(l, "type") ?? attr(l, "href")!)) ??
    icons[0];
  return best ? attr(best, "href") : undefined;
}

function decode(s: string | undefined): string | undefined {
  return s
    ?.replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ");
}
