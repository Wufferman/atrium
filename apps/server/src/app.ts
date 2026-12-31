import { existsSync, readFileSync } from "node:fs";
import { registerSidebarRoutes } from "./sidebar.js";
import { registerSystemIcons } from "./system-icons.js";
import { writePreshared } from "./preshared.js";
import { join } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { ZodError } from "zod";
import { recentAudit } from "./audit.js";
import { registerAuth, requireAdmin } from "./auth.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { Registry } from "./registry/service.js";
import { registerRegistryRoutes } from "./registry/routes.js";
import { registerOidc } from "./oidc.js";
import { registerUserRoutes } from "./users.js";
import { registerShell } from "./shell.js";
import { registerBroker } from "./broker.js";
import { registerEvents } from "./events.js";
import { registerServices } from "./services.js";
import { registerLogos } from "./logos.js";
import { registerBranding } from "./branding.js";
import { registerMcp } from "./mcp.js";
import { registerSso } from "./sso.js";
import { registerAutomations } from "./automations.js";
import { HttpError } from "./util.js";
import { registerInspect } from "./inspect.js";
import { requireMlDsa } from "./signing.js";
import { createRequire } from "node:module";
import { copySqlite, nightlyBackups } from "./backup.js";
import { prune } from "./prune.js";
import { cacheAssets, cookies, rateLimits, securityHeaders, staticFiles } from "./web.js";

/** Atrium's version, as its package states it. */
const VERSION = (createRequire(import.meta.url)("../package.json") as { version: string }).version;

export interface AppOptions {
  config: Config;
  db: Db;
  fetch?: typeof fetch;
  logger?: boolean;
}

export interface Atrium {
  app: FastifyInstance;
  registry: Registry;
  /** Starts periodic work (manifest re-reads). Returns a function that stops it. */
  startBackground(): () => void;
  /** Delivers due events now (tests; the background does it every 30 seconds). */
  deliverEvents(): Promise<void>;
  /** Polls every system's health now (the background does it every minute). */
  checkHealth(): Promise<void>;
  /** Pulls systems' audit events now (the background does it every 5 minutes). */
  pullAudit(): Promise<void>;
}

export async function buildApp({ config, db, fetch, logger = false }: AppOptions): Promise<Atrium> {
  await requireMlDsa();
  const app = Fastify({
    logger,
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
  });
  await writePreshared(db, config.preshared, (msg) => app.log.info(msg));
  const registry = new Registry(
    db,
    { allowHttp: config.allowHttp, timeoutMs: config.fetchTimeoutMs, fetch },
    config.publicUrl.href,
  );

  cookies(app);
  rateLimits(app);
  securityHeaders(app, {
    csp: {
      "default-src": ["'self'"],
      "script-src": ["'self'"],
      "script-src-attr": ["'none'"],
      "style-src": ["'self'"],
      "img-src": ["'self'", "data:"],
      "font-src": ["'self'", "https:", "data:"],
      "connect-src": ["'self'"],
      "frame-ancestors": ["'none'"],
      "form-action": ["'self'"],
      "object-src": ["'none'"],
      "base-uri": ["'none'"],
      ...(config.publicUrl.protocol === "https:" ? { "upgrade-insecure-requests": [] } : {}),
    },
    frame: "SAMEORIGIN",
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
      });
    }
    if (err instanceof HttpError)
      return reply.code(err.statusCode).send({ error: err.message, details: err.details });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: "Something went wrong in Atrium. The details are in its log." });
  });

  app.addHook("onSend", async (req, reply) => {
    // Answers that set their own caching (logos, whose URLs change with them) keep it.
    if (req.url.startsWith("/api/") && !reply.hasHeader("cache-control"))
      reply.header("cache-control", "no-store");
  });

  app.get("/api/health", async () => ({ status: "ok", version: VERSION }));

  // registerAuth runs before the OIDC provider is built, so logout reaches it through this holder, filled below.
  const ssoHook = { endSso: async (_userId: string) => {} };
  const auth = registerAuth(app, db, config, ssoHook);
  registerSso(app, db, config, { startSession: auth.startSession, fetch });
  registerRegistryRoutes(app, db, registry);
  registerUserRoutes(app, db, registry, ssoHook);
  registerSidebarRoutes(app, db);
  registerSystemIcons(app, db);
  const oidc = await registerOidc(app, db, registry, config);
  ssoHook.endSso = oidc.endSso;
  registerShell(app, db, registry, oidc.issuer);
  const broker = registerBroker(app, db, registry, oidc.issuer, oidc.provider);
  // Automations are registered below, after the MCP gateway they use; events reach them through this.
  const late: { automations?: ReturnType<typeof registerAutomations> } = {};
  const events = registerEvents(app, db, registry, {
    issuer: oidc.issuer,
    publicUrl: config.publicUrl.href,
    caller: broker.caller,
    signingKey: broker.signingKey,
    requireAdmin,
    fetch,
    onEvent: (e) => late.automations?.onEvent(e),
  });
  registerInspect(app, registry, {
    atriumOrigin: config.publicUrl.origin,
    allowHttp: config.allowHttp,
    fetch,
  });
  registerLogos(app, registry, fetch);
  registerBranding(app, db);
  const mcp = registerMcp(app, db, registry, {
    sign: broker.sign,
    fetch,
    publicUrl: config.publicUrl.href.replace(/\/$/, ""),
    oauth: config.mcpOAuth ? { issuer: oidc.issuer, verify: oidc.verifyMcpToken } : undefined,
  });
  const automations = (late.automations = registerAutomations(app, db, registry, {
    sign: broker.sign,
    providersOf: broker.providersOf,
    callTool: mcp.callTool,
    listTools: mcp.listTools,
    fetch,
  }));
  const services = registerServices(app, db, registry, {
    sign: broker.sign,
    providersOf: broker.providersOf,
    caller: broker.caller,
    fetch,
    backupFailure: () => backups?.failure() ?? null,
  });
  app.get("/api/admin/systems/:id/uses", { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string };
    const m = await registry.activeManifest(id);
    return { uses: m ? await broker.resolution(m) : [] };
  });

  app.get("/api/admin/audit", { preHandler: requireAdmin }, async () => ({ events: await recentAudit(db) }));

  if (config.webDist && existsSync(join(config.webDist, "index.html"))) {
    // index.html is sent as text, so the branding hook can put the organisation's name and logo in it.
    const indexHtml = readFileSync(join(config.webDist, "index.html"), "utf8");
    staticFiles(app, config.webDist, cacheAssets);
    const page = (_req: unknown, reply: FastifyReply) =>
      reply.type("text/html; charset=utf-8").send(indexHtml);
    app.get("/", page);
    app.setNotFoundHandler((req, reply) => {
      // A missing file under assets/ (from an older or newer build) is a 404, never the app's page: a browser cannot
      // run HTML as a script, and a cache must not keep it.
      if (req.method !== "GET" || req.url.startsWith("/api/") || req.url.startsWith("/assets/"))
        return reply.code(404).send({ error: "Not found." });
      return page(req, reply);
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "Not found." }));
  }

  // Every night a copy of the SQLite file; a PostgreSQL server has backups of its own (pg_dump).
  const isFile = config.database !== ":memory:" && !/^postgres(ql)?:/.test(config.database);
  const backups = isFile
    ? nightlyBackups({
        ...config.backups,
        name: "atrium",
        extension: "db",
        write: (file) => copySqlite(config.database, file),
        log: (m) => app.log.info(m),
      })
    : null;
  const pruneNow = () =>
    prune(db, config.retentionDays)
      .then((n) => {
        if (n.oidc || n.events || n.notifications) app.log.info({ removed: n }, "pruned old records");
      })
      .catch((err: unknown) => app.log.error({ err }, "pruning old records failed"));

  return {
    app,
    registry,
    deliverEvents: () => events.deliverDue(),
    checkHealth: () => services.checkHealth(),
    pullAudit: () => services.pullAudit(),
    startBackground() {
      // A job that is still running when its next turn comes is not started twice (a slow system could otherwise
      // have its audit pulled twice, or an automation found due twice).
      const single = (job: () => Promise<unknown>) => {
        let running: Promise<unknown> | undefined;
        return () =>
          void (running ??= job()
            .catch((err: unknown) => app.log.error({ err }, "a background job failed"))
            .finally(() => (running = undefined)));
      };
      const health = single(() => services.checkHealth());
      const pull = single(() => services.pullAudit());
      const due = single(() => automations.runDue());
      const tidy = single(pruneNow);
      const refresh = single(() => registry.refreshAll());
      const timers = [
        setInterval(() => void events.deliverDue(), 30_000),
        setInterval(health, 60_000),
        setInterval(pull, 5 * 60_000),
        setInterval(due, 60_000),
        setInterval(tidy, 24 * 60 * 60_000),
      ];
      if (config.refreshMinutes) timers.push(setInterval(refresh, config.refreshMinutes * 60_000));
      for (const t of timers) t.unref();
      void events.deliverDue();
      health();
      pull();
      tidy();
      const stopBackups = backups?.start();
      return () => {
        timers.forEach(clearInterval);
        stopBackups?.();
      };
    },
  };
}
