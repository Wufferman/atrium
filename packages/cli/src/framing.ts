/**
 * Decides whether a page's response headers let a given origin show it in a frame, from
 * Content-Security-Policy `frame-ancestors` (which wins when present) and X-Frame-Options.
 */
export interface FramingPolicy {
  /** The frame-ancestors sources of each policy that sets the directive. Empty: no policy sets it. */
  frameAncestors: string[][];
  xFrameOptions?: string;
}

export function framingPolicy(headers: Headers): FramingPolicy {
  const csp = headers.get("content-security-policy");
  const frameAncestors: string[][] = [];
  // Several policies may be combined with commas; each one that sets frame-ancestors must allow the origin.
  for (const policy of csp ? csp.split(",") : []) {
    for (const directive of policy.split(";")) {
      const [name, ...sources] = directive.trim().split(/\s+/);
      if (name?.toLowerCase() === "frame-ancestors") frameAncestors.push(sources.filter(Boolean));
    }
  }
  const xfo = headers.get("x-frame-options")?.trim().toUpperCase() || undefined;
  return { frameAncestors, xFrameOptions: xfo };
}

/** True when `origin` may frame a page served from `pageOrigin`. */
export function allowsFraming(policy: FramingPolicy, origin: string, pageOrigin: string): boolean {
  if (policy.frameAncestors.length > 0) {
    return policy.frameAncestors.every((sources) =>
      sources.some((s) => sourceMatches(s, origin, pageOrigin)),
    );
  }
  if (policy.xFrameOptions === "DENY") return false;
  if (policy.xFrameOptions === "SAMEORIGIN") return origin === pageOrigin;
  return true;
}

/** True when the page may be framed by any site (no protection against clickjacking). */
export function allowsAnyone(policy: FramingPolicy): boolean {
  if (policy.frameAncestors.length > 0) {
    return policy.frameAncestors.every((sources) => sources.some((s) => s === "*" || /^https?:$/i.test(s)));
  }
  return !policy.xFrameOptions;
}

function sourceMatches(source: string, origin: string, pageOrigin: string): boolean {
  const s = source.toLowerCase();
  const o = new URL(origin);
  if (s === "'none'") return false;
  if (s === "'self'") return origin === pageOrigin;
  if (s === "*") return true;
  if (s === `${o.protocol}`) return true;
  // host-source: [scheme://]host[:port], host may start with *.
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*\.)?([^/:]+)(?::(\d+|\*))?\/?$/.exec(s);
  if (!m) return false;
  const [, scheme, wildcard, host, port] = m;
  if (scheme && `${scheme}:` !== o.protocol) return false;
  if (!scheme && o.protocol !== "https:" && o.protocol !== "http:") return false;
  const hostOk = wildcard ? o.hostname.endsWith(`.${host}`) : o.hostname === host;
  const defaultPort = o.protocol === "https:" ? "443" : "80";
  const portOk = port === "*" || (port ?? defaultPort) === (o.port || defaultPort);
  return hostOk && portOk;
}
