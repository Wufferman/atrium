import { dirname, resolve } from "node:path";
import { SYSTEM_ID_PATTERN } from "@atrium/contract";
import { backupSettings, type BackupSettings } from "./backup.js";
import { trustProxy } from "./web.js";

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
  /** Proxies believed about who is calling (TRUST_PROXY); see trustProxy in web.ts. */
  trustProxy: boolean | string;
  /** Built web UI to serve, if any. */
  webDist?: string;
  /** Timeout for fetching a manifest. */
  fetchTimeoutMs: number;
  /** Sign-in through an upstream OpenID Connect provider (ATRIUM_SSO_*), if configured. */
  sso?: SsoConfig;
  /** MCP clients may register themselves and sign in with OAuth (ATRIUM_MCP_OAUTH, default true). */
  mcpOAuth: boolean;
  /** Days events and notifications are kept (ATRIUM_RETENTION_DAYS, default 90). 0 keeps them. Audit is kept. */
  retentionDays: number;
  /** Nightly copies of the SQLite database (ATRIUM_BACKUP_HOUR, ATRIUM_BACKUP_KEEP, ATRIUM_BACKUP_DIR). */
  backups: BackupSettings;
  /**
   * Connect tokens and client secrets given in advance (ATRIUM_CONNECT_TOKENS, ATRIUM_CLIENT_SECRETS: "id=value"
   * pairs), so a deployment can hand the same values to Atrium and each system. A system still needs approval.
   */
  preshared: { connectTokens: Record<string, string>; clientSecrets: Record<string, string> };
}

/** Parses "id=value,id=value" (commas, spaces or new lines between pairs), checking each id and value. */
function pairs(env: Record<string, string | undefined>, name: string, prefix: string) {
  const out: Record<string, string> = {};
  for (const item of (env[name] ?? "").split(/[\s,]+/).filter(Boolean)) {
    const i = item.indexOf("=");
    const [id, value] = [item.slice(0, i), item.slice(i + 1)];
    if (i < 1 || !SYSTEM_ID_PATTERN.test(id))
      throw new Error(
        `${name}: "${item.slice(0, 40)}" must be <system id>=<value>, such as fathom=${prefix}…`,
      );
    if (!value.startsWith(prefix) || !/^[A-Za-z0-9_-]{32,}$/.test(value.slice(prefix.length)))
      throw new Error(
        `${name}: the value for "${id}" must be ${prefix} and at least 32 random letters, digits, - or _ ` +
          `(for example ${prefix}$(openssl rand -hex 24))`,
      );
    if (id in out) throw new Error(`${name}: "${id}" is given twice`);
    out[id] = value;
  }
  return out;
}

export interface SsoConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The sign-in button's label: "Sign in with <name>". */
  name: string;
  /** Lower-case e-mail domains allowed to sign in; empty allows any. */
  allowedDomains: string[];
  createUsers: boolean;
  emailClaim: string;
  trustEmail: boolean;
  tokenAuth: "post" | "basic";
}

function loadSso(
  env: Record<string, string | undefined>,
  bool: (n: string, f: boolean) => boolean,
  allowHttp: boolean,
) {
  const issuer = env.ATRIUM_SSO_ISSUER?.trim();
  if (!issuer) return undefined;
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    throw new Error(`ATRIUM_SSO_ISSUER must be the provider's issuer URL, not "${issuer}"`);
  }
  const local =
    url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && (local || allowHttp)))
    throw new Error(`ATRIUM_SSO_ISSUER must use https (http only for localhost): "${issuer}"`);
  const clientId = env.ATRIUM_SSO_CLIENT_ID?.trim();
  const clientSecret = env.ATRIUM_SSO_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret)
    throw new Error(
      "ATRIUM_SSO_ISSUER is set, so ATRIUM_SSO_CLIENT_ID and ATRIUM_SSO_CLIENT_SECRET are needed too: register Atrium at the provider with the redirect URI <ATRIUM_PUBLIC_URL>/api/sso/callback",
    );
  const tokenAuth = (env.ATRIUM_SSO_TOKEN_AUTH ?? "post").toLowerCase();
  if (tokenAuth !== "post" && tokenAuth !== "basic")
    throw new Error(`ATRIUM_SSO_TOKEN_AUTH must be post or basic, not "${env.ATRIUM_SSO_TOKEN_AUTH}"`);
  const allowedDomains = (env.ATRIUM_SSO_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
  return {
    issuer: issuer.replace(/\/$/, ""),
    clientId,
    clientSecret,
    name: env.ATRIUM_SSO_NAME?.trim() || "your organisation",
    allowedDomains,
    createUsers: bool("ATRIUM_SSO_CREATE_USERS", false),
    emailClaim: env.ATRIUM_SSO_EMAIL_CLAIM?.trim() || "email",
    trustEmail: bool("ATRIUM_SSO_TRUST_EMAIL", false),
    tokenAuth,
  } satisfies SsoConfig;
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
  const retentionDays = Number(env.ATRIUM_RETENTION_DAYS ?? 90);
  if (!Number.isInteger(retentionDays) || retentionDays < 0) {
    throw new Error(
      "ATRIUM_RETENTION_DAYS must be a whole number of days (0 keeps events and notifications)",
    );
  }
  const allowHttp = bool("ATRIUM_ALLOW_HTTP", false);
  const database = env.ATRIUM_DATABASE ?? resolve(env.ATRIUM_DATA_DIR ?? "data", "atrium.db");
  return {
    publicUrl,
    port: Number(env.PORT ?? 4000),
    host: env.HOST ?? "127.0.0.1",
    database,
    allowHttp,
    refreshMinutes,
    cookieSecure: bool("COOKIE_SECURE", publicUrl.protocol === "https:"),
    trustProxy: trustProxy(env.TRUST_PROXY),
    webDist: env.ATRIUM_WEB_DIST,
    fetchTimeoutMs: 10_000,
    sso: loadSso(env, bool, allowHttp),
    mcpOAuth: bool("ATRIUM_MCP_OAUTH", true),
    retentionDays,
    backups: backupSettings(
      env,
      "ATRIUM_",
      /^postgres/.test(database) ? "backups" : resolve(dirname(database), "backups"),
    ),
    preshared: {
      connectTokens: pairs(env, "ATRIUM_CONNECT_TOKENS", "atr_con_"),
      clientSecrets: pairs(env, "ATRIUM_CLIENT_SECRETS", "atr_cs_"),
    },
  };
}
