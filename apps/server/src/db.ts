import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import SQLite from "better-sqlite3";
import { Kysely, PostgresDialect, SqliteDialect, sql, type Generated } from "kysely";
import type pgTypes from "pg";

// PostgreSQL's bigint (counts, millisecond times) arrives as a string by default; these all fit in a JS number.
/** Loaded only for PostgreSQL: a SQLite install never pays for the driver's memory. */
let pgLoaded: typeof pgTypes | undefined;
async function loadPg(): Promise<typeof pgTypes> {
  if (!pgLoaded) {
    pgLoaded = (await import("pg")).default;
    pgLoaded.types.setTypeParser(20, (v) => Number(v));
  }
  return pgLoaded;
}
import { Migrator, type Migration } from "kysely/migration";

export type SystemStatus = "pending" | "active" | "disabled";

export interface Database {
  notifications: {
    id: string;
    system_id: string;
    title: string;
    body: string | null;
    severity: "info" | "low" | "medium" | "high" | "critical";
    link: string | null;
    dedupe_key: string | null;
    created_at: string;
  };
  notification_recipients: {
    notification_id: string;
    user_id: string;
    read_at: string | null;
  };
  system_audit: {
    system_id: string;
    id: string;
    at: string;
    action: string;
    actor: string | null;
    target: string | null;
    outcome: string;
    details: string | null;
  };
  automations: {
    id: string;
    name: string;
    enabled: number;
    definition: string;
    created_by: string;
    created_at: string;
    updated_at: string;
    last_run_at: string | null;
  };
  automation_runs: {
    id: string;
    automation_id: string;
    started_at: string;
    finished_at: string | null;
    status: "running" | "succeeded" | "stopped" | "failed";
    trigger: string;
    log: string;
  };
  /** People's accounts at the upstream identity provider (M10), linked to Atrium accounts. */
  user_identities: {
    issuer: string;
    subject: string;
    user_id: string;
    email: string;
    created_at: string;
    last_used_at: string | null;
  };
  personal_tokens: {
    id: string;
    user_id: string;
    label: string;
    token_hash: string;
    created_at: string;
    last_used_at: string | null;
    revoked_at: string | null;
  };
  settings: {
    key: string;
    value: string;
  };
  /** A person's own preferences, such as how their sidebar is arranged. One JSON value per key. */
  user_preferences: {
    user_id: string;
    key: string;
    value: string;
    updated_at: string;
  };
  audit_cursors: {
    system_id: string;
    cursor: string | null;
    pulled_at: string;
    last_error: string | null;
  };
  health_checks: {
    system_id: string;
    at: string;
    status: "ok" | "degraded" | "down";
    ms: number | null;
    detail: string | null;
  };
  events: {
    id: string;
    source: string;
    type: string;
    subject: string | null;
    time: string;
    data: string;
  };
  deliveries: {
    event_id: string;
    target: string;
    status: "pending" | "delivered" | "failed";
    attempts: number;
    next_attempt_at: string | null;
    last_status: number | null;
    last_error: string | null;
    delivered_at: string | null;
  };
  users: {
    id: string;
    email: string;
    name: string;
    password_hash: string | null;
    is_admin: number;
    created_at: string;
    disabled_at: string | null;
    totp_secret: string | null;
    totp_last_step: number | null;
    must_change_password: number;
  };
  role_assignments: {
    user_id: string;
    system_id: string;
    role: string;
  };
  oidc_clients: {
    system_id: string;
    /** Kept, not hashed: the OIDC provider compares it as given. Treat like a database password. */
    secret: string;
    created_at: string;
    created_by: string;
  };
  server_secrets: {
    name: string;
    value: string;
    created_at: string;
  };
  signing_keys: {
    kid: string;
    private_jwk: string;
    created_at: string;
  };
  oidc_store: {
    id: string;
    kind: string;
    payload: string;
    expires_at: number | null;
    uid: string | null;
    grant_id: string | null;
    user_code: string | null;
  };
  sessions: {
    id_hash: string;
    user_id: string;
    csrf: string;
    created_at: string;
    expires_at: string;
  };
  systems: {
    id: string;
    manifest_url: string;
    status: SystemStatus;
    /** The latest valid manifest read from the system (JSON). */
    current_manifest: string;
    current_hash: string;
    /** The manifest an admin approved (JSON), null until the first approval. */
    approved_manifest: string | null;
    approved_hash: string | null;
    approved_at: string | null;
    approved_by: string | null;
    last_checked_at: string;
    last_error: string | null;
    /** "external": written by an administrator for a product that cannot describe itself (M12). */
    registered_via: "admin" | "token" | "external";
    created_at: string;
  };
  registration_tokens: {
    id: string;
    label: string;
    token_hash: string;
    created_by: string;
    created_at: string;
    expires_at: string | null;
    revoked_at: string | null;
    system_id: string | null;
    last_used_at: string | null;
  };
  audit_events: {
    id: Generated<number>;
    at: string;
    actor: string;
    action: string;
    target: string | null;
    outcome: "success" | "failure";
    details: string | null;
  };
}

export type Db = Kysely<Database>;

/** The schema, step by step. Written with Kysely's builder so it runs on SQLite and PostgreSQL alike. */
const migrationsFor = (postgres: boolean): Record<string, Migration> => ({
  "001-initial": {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable("users")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("email", "text", (c) => c.notNull().unique())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("password_hash", "text")
        .addColumn("is_admin", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("disabled_at", "text")
        .execute();
      await db.schema
        .createTable("sessions")
        .addColumn("id_hash", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("csrf", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("expires_at", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("systems")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("manifest_url", "text", (c) => c.notNull())
        .addColumn("status", "text", (c) => c.notNull())
        .addColumn("current_manifest", "text", (c) => c.notNull())
        .addColumn("current_hash", "text", (c) => c.notNull())
        .addColumn("approved_manifest", "text")
        .addColumn("approved_hash", "text")
        .addColumn("approved_at", "text")
        .addColumn("approved_by", "text")
        .addColumn("last_checked_at", "text", (c) => c.notNull())
        .addColumn("last_error", "text")
        .addColumn("registered_via", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("registration_tokens")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("label", "text", (c) => c.notNull())
        .addColumn("token_hash", "text", (c) => c.notNull().unique())
        .addColumn("created_by", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("expires_at", "text")
        .addColumn("revoked_at", "text")
        .addColumn("system_id", "text")
        .addColumn("last_used_at", "text")
        .execute();
      await db.schema
        .createTable("audit_events")
        .addColumn("id", postgres ? "serial" : "integer", (c) =>
          postgres ? c.primaryKey() : c.primaryKey().autoIncrement(),
        )
        .addColumn("at", "text", (c) => c.notNull())
        .addColumn("actor", "text", (c) => c.notNull())
        .addColumn("action", "text", (c) => c.notNull())
        .addColumn("target", "text")
        .addColumn("outcome", "text", (c) => c.notNull())
        .addColumn("details", "text")
        .execute();
      await db.schema.createIndex("audit_events_at").on("audit_events").column("at").execute();
    },
  },
  "002-identity": {
    async up(db: Kysely<unknown>) {
      await db.schema.alterTable("users").addColumn("totp_secret", "text").execute();
      await db.schema.alterTable("users").addColumn("totp_last_step", "integer").execute();
      await db.schema
        .alterTable("users")
        .addColumn("must_change_password", "integer", (c) => c.notNull().defaultTo(0))
        .execute();
      await db.schema
        .createTable("role_assignments")
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("system_id", "text", (c) => c.notNull())
        .addColumn("role", "text", (c) => c.notNull())
        .addPrimaryKeyConstraint("role_assignments_pk", ["user_id", "system_id", "role"])
        .execute();
      await db.schema
        .createTable("oidc_clients")
        .addColumn("system_id", "text", (c) => c.primaryKey())
        .addColumn("secret", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("created_by", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("server_secrets")
        .addColumn("name", "text", (c) => c.primaryKey())
        .addColumn("value", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("signing_keys")
        .addColumn("kid", "text", (c) => c.primaryKey())
        .addColumn("private_jwk", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createTable("oidc_store")
        .addColumn("id", "text", (c) => c.notNull())
        .addColumn("kind", "text", (c) => c.notNull())
        .addColumn("payload", "text", (c) => c.notNull())
        // Milliseconds since 1970: more than PostgreSQL's 32-bit integer holds.
        .addColumn("expires_at", postgres ? "bigint" : "integer")
        .addColumn("uid", "text")
        .addColumn("grant_id", "text")
        .addColumn("user_code", "text")
        .addPrimaryKeyConstraint("oidc_store_pk", ["kind", "id"])
        .execute();
      await db.schema.createIndex("oidc_store_uid").on("oidc_store").columns(["kind", "uid"]).execute();
      await db.schema.createIndex("oidc_store_grant").on("oidc_store").column("grant_id").execute();
    },
  },
  "003-events": {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable("events")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("source", "text", (c) => c.notNull())
        .addColumn("type", "text", (c) => c.notNull())
        .addColumn("subject", "text")
        .addColumn("time", "text", (c) => c.notNull())
        .addColumn("data", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("events_time").on("events").column("time").execute();
      await db.schema
        .createTable("deliveries")
        .addColumn("event_id", "text", (c) => c.notNull().references("events.id").onDelete("cascade"))
        .addColumn("target", "text", (c) => c.notNull())
        .addColumn("status", "text", (c) => c.notNull())
        .addColumn("attempts", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("next_attempt_at", "text")
        .addColumn("last_status", "integer")
        .addColumn("last_error", "text")
        .addColumn("delivered_at", "text")
        .addPrimaryKeyConstraint("deliveries_pk", ["event_id", "target"])
        .execute();
      await db.schema
        .createIndex("deliveries_due")
        .on("deliveries")
        .columns(["status", "next_attempt_at"])
        .execute();
    },
  },
  "004-services": {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable("notifications")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("system_id", "text", (c) => c.notNull())
        .addColumn("title", "text", (c) => c.notNull())
        .addColumn("body", "text")
        .addColumn("severity", "text", (c) => c.notNull())
        .addColumn("link", "text")
        .addColumn("dedupe_key", "text")
        .addColumn("created_at", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createIndex("notifications_dedupe")
        .on("notifications")
        .columns(["system_id", "dedupe_key", "created_at"])
        .execute();
      await db.schema
        .createTable("notification_recipients")
        .addColumn("notification_id", "text", (c) =>
          c.notNull().references("notifications.id").onDelete("cascade"),
        )
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("read_at", "text")
        .addPrimaryKeyConstraint("notification_recipients_pk", ["notification_id", "user_id"])
        .execute();
      await db.schema
        .createIndex("notification_recipients_user")
        .on("notification_recipients")
        .columns(["user_id", "read_at"])
        .execute();
      await db.schema
        .createTable("system_audit")
        .addColumn("system_id", "text", (c) => c.notNull())
        .addColumn("id", "text", (c) => c.notNull())
        .addColumn("at", "text", (c) => c.notNull())
        .addColumn("action", "text", (c) => c.notNull())
        .addColumn("actor", "text")
        .addColumn("target", "text")
        .addColumn("outcome", "text", (c) => c.notNull())
        .addColumn("details", "text")
        .addPrimaryKeyConstraint("system_audit_pk", ["system_id", "id"])
        .execute();
      await db.schema.createIndex("system_audit_at").on("system_audit").column("at").execute();
      await db.schema
        .createTable("audit_cursors")
        .addColumn("system_id", "text", (c) => c.primaryKey())
        .addColumn("cursor", "text")
        .addColumn("pulled_at", "text", (c) => c.notNull())
        .addColumn("last_error", "text")
        .execute();
      await db.schema
        .createTable("health_checks")
        .addColumn("system_id", "text", (c) => c.notNull())
        .addColumn("at", "text", (c) => c.notNull())
        .addColumn("status", "text", (c) => c.notNull())
        .addColumn("ms", "integer")
        .addColumn("detail", "text")
        .execute();
      await db.schema
        .createIndex("health_checks_system_at")
        .on("health_checks")
        .columns(["system_id", "at"])
        .execute();
    },
  },
  "005-settings": {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable("settings")
        .addColumn("key", "text", (c) => c.primaryKey())
        .addColumn("value", "text", (c) => c.notNull())
        .execute();
    },
  },
  "006-personal-tokens": {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable("personal_tokens")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("label", "text", (c) => c.notNull())
        .addColumn("token_hash", "text", (c) => c.notNull().unique())
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("last_used_at", "text")
        .addColumn("revoked_at", "text")
        .execute();
    },
  },
  "007-automations": {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable("automations")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("name", "text", (c) => c.notNull())
        .addColumn("enabled", "integer", (c) => c.notNull())
        .addColumn("definition", "text", (c) => c.notNull())
        .addColumn("created_by", "text", (c) => c.notNull().references("users.id"))
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("updated_at", "text", (c) => c.notNull())
        .addColumn("last_run_at", "text")
        .execute();
      await db.schema
        .createTable("automation_runs")
        .addColumn("id", "text", (c) => c.primaryKey())
        .addColumn("automation_id", "text", (c) =>
          c.notNull().references("automations.id").onDelete("cascade"),
        )
        .addColumn("started_at", "text", (c) => c.notNull())
        .addColumn("finished_at", "text")
        .addColumn("status", "text", (c) => c.notNull())
        .addColumn("trigger", "text", (c) => c.notNull())
        .addColumn("log", "text", (c) => c.notNull())
        .execute();
      await db.schema
        .createIndex("automation_runs_by")
        .on("automation_runs")
        .columns(["automation_id", "started_at"])
        .execute();
    },
  },
  "008-user-identities": {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable("user_identities")
        .addColumn("issuer", "text", (c) => c.notNull())
        .addColumn("subject", "text", (c) => c.notNull())
        .addColumn("user_id", "text", (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("email", "text", (c) => c.notNull())
        .addColumn("created_at", "text", (c) => c.notNull())
        .addColumn("last_used_at", "text")
        .addPrimaryKeyConstraint("user_identities_pk", ["issuer", "subject"])
        .execute();
    },
  },
  "009-indexes": {
    async up(db: Kysely<unknown>) {
      // Who in a system has a role (notification audiences, automations): the key starts with the person instead.
      await db.schema
        .createIndex("role_assignments_system")
        .on("role_assignments")
        .columns(["system_id", "role"])
        .execute();
      // Newest first, and the daily pruning by age.
      await db.schema.createIndex("notifications_created").on("notifications").column("created_at").execute();
      // Clearing expired OIDC records.
      await db.schema.createIndex("oidc_store_expires").on("oidc_store").column("expires_at").execute();
    },
  },
  "010-user-preferences": {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable("user_preferences")
        .addColumn("user_id", "text", (c) => c.notNull())
        .addColumn("key", "text", (c) => c.notNull())
        .addColumn("value", "text", (c) => c.notNull())
        .addColumn("updated_at", "text", (c) => c.notNull())
        .addPrimaryKeyConstraint("user_preferences_pk", ["user_id", "key"])
        .execute();
    },
  },
});

export const isPostgres = (target: string) => /^postgres(ql)?:\/\//.test(target);

/**
 * Opens the database and brings its schema up to date. `target` is a SQLite file, ":memory:", or a PostgreSQL URL
 * (postgres://user:password@host:5432/atrium).
 */
export async function openDatabase(target: string): Promise<Db> {
  // Tests run on SQLite in memory, or each on a fresh PostgreSQL schema when ATRIUM_TEST_POSTGRES is set.
  const testPg = target === ":memory:" ? process.env.ATRIUM_TEST_POSTGRES : undefined;
  let db: Kysely<Database>;
  let schema: string | undefined;
  if (isPostgres(target) || testPg) {
    const pg = await loadPg();
    let options: string | undefined;
    if (testPg) {
      schema = `t_${Math.random().toString(36).slice(2, 10)}`;
      const admin = new pg.Client({ connectionString: testPg });
      await admin.connect();
      await admin.query(`create schema ${schema}`);
      await admin.end();
      options = `-c search_path=${schema}`;
    }
    const pool = new pg.Pool({ connectionString: testPg ?? target, max: 10, options });
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  } else {
    if (target !== ":memory:") mkdirSync(dirname(target), { recursive: true });
    const sqlite = new SQLite(target);
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");
    // Safe with WAL and much faster for writes; wait for a lock rather than fail at once.
    sqlite.pragma("synchronous = NORMAL");
    sqlite.pragma("busy_timeout = 5000");
    db = new Kysely<Database>({ dialect: new SqliteDialect({ database: sqlite }) });
  }
  const migrator = new Migrator({
    db,
    // Kysely looks for its own tables in every schema; name ours so parallel test schemas do not mix.
    ...(schema ? { migrationTableSchema: schema } : {}),
    provider: { getMigrations: async () => migrationsFor(isPostgres(target) || !!testPg) },
  });
  const { error } = await migrator.migrateToLatest();
  if (error) throw error;
  await sql`select 1`.execute(db);
  return db;
}
