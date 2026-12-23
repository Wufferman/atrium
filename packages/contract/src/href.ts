const VARIABLE = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g;

/** The `{name}` variables in an href template, in order of appearance. */
export function templateVariables(href: string): string[] {
  return [...href.matchAll(VARIABLE)].map((m) => m[1]!);
}

/**
 * Expands an href template against a base URL. Variables in the template are filled in (percent-encoded);
 * every other parameter is appended as a query parameter. Parameters that are `undefined` are left out.
 */
export function expandHref(
  baseUrl: string,
  href: string,
  params: Record<string, string | number | boolean | undefined> = {},
): URL {
  const used = new Set<string>();
  const path = href.replace(VARIABLE, (_m, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`Missing value for {${name}} in ${href}`);
    used.add(name);
    return encodeURIComponent(String(value));
  });
  const url = resolveUrl(baseUrl, path);
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || used.has(name)) continue;
    url.searchParams.set(name, String(value));
  }
  return url;
}

/**
 * Resolves a path against a base URL that may itself have a path (`https://host/archlens`): the path is
 * appended to the base path rather than replacing it.
 */
export function resolveUrl(baseUrl: string, path: string): URL {
  const base = new URL(baseUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  return new URL(`${base.origin}${basePath}${path.startsWith("/") ? path : `/${path}`}`);
}

/** The URL of a system's manifest, relative to its base URL. */
export const WELL_KNOWN_PATH = "/.well-known/atrium.json";

export function manifestUrlFor(baseUrl: string): URL {
  return resolveUrl(baseUrl, WELL_KNOWN_PATH);
}
