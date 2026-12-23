import { resolve } from "node:path";

export interface Config {
  /** The URL people reach Atrium at. */
  publicUrl: URL;
  port: number;
  host: string;
  /** SQLite file, or ":memory:". */
  database: string;
  /** Allow plain http systems that are not on localhost (test setups only). */
  allowHttp: boolean;
  /** Minutes between re-reads of every manifest. 0 turns re-reading off. */
  refreshMinutes: number;
  /** Secure cookies (with the __Host- prefix). On when publicUrl is https. */
  cookieSecure: boolean;
  /** Built web UI to serve, if any. */
  webDist?: string;
  /** Timeout for fetching a manifest. */
  fetchTimeoutMs: number;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const publicUrl = new URL(env.ATRIUM_PUBLIC_URL ?? `http://localhost:${env.PORT ?? 4000}`);
  const bool = (name: string, fallback: boolean) => {
    const v = env[name];
    if (v === undefined || v === "") return fallback;
    if (v === "true" || v === "1") return true;
    if (v === "false" || v === "0") return false;
    throw new Error(`${name} must be true or false, not "${v}"`);
  };
  const refreshMinutes = Number(env.ATRIUM_REFRESH_MINUTES ?? 60);
  if (!Number.isFinite(refreshMinutes) || refreshMinutes < 0) {
    throw new Error("ATRIUM_REFRESH_MINUTES must be a number of minutes (0 turns re-reading off)");
  }
  return {
    publicUrl,
    port: Number(env.PORT ?? 4000),
    host: env.HOST ?? "127.0.0.1",
    database: env.ATRIUM_DATABASE ?? resolve(env.ATRIUM_DATA_DIR ?? "data", "atrium.db"),
    allowHttp: bool("ATRIUM_ALLOW_HTTP", false),
    refreshMinutes,
    cookieSecure: bool("COOKIE_SECURE", publicUrl.protocol === "https:"),
    webDist: env.ATRIUM_WEB_DIST,
    fetchTimeoutMs: 10_000,
  };
}
