/**
 * A copy of the database every night, next to the data unless told otherwise, keeping the newest few. A backup is due
 * once the hour has passed and there is none since, so a server that was off at night makes it when it starts.
 */
import { chmod, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

export interface BackupSettings {
  dir: string;
  /** Hour of the day (server time); null: off. */
  hour: number | null;
  /** How many to keep. */
  keep: number;
}

export interface BackupOptions extends BackupSettings {
  /** Starts the file names: <name>-nightly-2026-12-31.db. Only files named so are ever removed. */
  name: string;
  extension: string;
  /** Write a complete backup to a file. */
  write: (file: string) => Promise<void>;
  log: (message: string) => void;
}

/** Reads the hour ("off" turns backups off) and how many to keep; `prefix` starts the variables' names. */
export function backupSettings(
  env: Record<string, string | undefined>,
  prefix: string,
  dir: string,
): BackupSettings {
  const h = (env[`${prefix}BACKUP_HOUR`] || "2").trim().toLowerCase();
  const hour = /^(off|false|no|none)$/.test(h) ? null : Number(h);
  if (hour !== null && !(Number.isInteger(hour) && hour >= 0 && hour <= 23))
    throw new Error(`${prefix}BACKUP_HOUR must be an hour from 0 to 23, or off`);
  const keep = Number(env[`${prefix}BACKUP_KEEP`] || 7);
  if (!Number.isInteger(keep) || keep < 1)
    throw new Error(`${prefix}BACKUP_KEEP must be a whole number of backups, 1 or more`);
  return { dir: env[`${prefix}BACKUP_DIR`] || dir, hour, keep };
}

/** Copies a SQLite file that is in use. The copy is of one moment, whatever is written meanwhile. */
export async function copySqlite(from: string, to: string) {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(from, { readonly: true, fileMustExist: true });
  try {
    // Without a transaction of its own to read in, the copy starts over at every write by the server.
    db.exec("BEGIN");
    db.prepare("SELECT count(*) FROM sqlite_master").get();
    await db.backup(to, { progress: () => 500 });
  } finally {
    db.close();
  }
}

export function nightlyBackups(o: BackupOptions) {
  const ours = new RegExp(`^${o.name}-nightly-[\\d-]+\\.${o.extension}$`);
  let failure: string | null = null;
  let running: Promise<string> | null = null;

  const list = async () =>
    (await readdir(o.dir).catch(() => [] as string[])).filter((f) => ours.test(f)).sort();

  /** When the latest backup should have been made. */
  const dueSince = (now: Date) => {
    const due = new Date(now);
    due.setHours(o.hour ?? 0, 0, 0, 0);
    if (due > now) due.setDate(due.getDate() - 1);
    return due;
  };

  /** Make a backup now. */
  const run = (now = new Date()) => {
    running ??= (async () => {
      await mkdir(o.dir, { recursive: true });
      const day = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
      const file = join(o.dir, `${o.name}-nightly-${day}.${o.extension}`);
      const unfinished = `${file}.part`;
      await rm(unfinished, { force: true });
      await o.write(unfinished);
      // It holds everything the database does: for the server's own user only.
      await chmod(unfinished, 0o600);
      await rename(unfinished, file);
      for (const old of (await list()).slice(0, -o.keep)) await rm(join(o.dir, old));
      o.log(`Backed up the database to ${file}`);
      return file;
    })().finally(() => (running = null));
    return running;
  };

  /** Make the backup if it is due. Never throws: a failure is logged, kept in `failure` and tried again. */
  const check = async (now = new Date()) => {
    if (o.hour === null) return;
    try {
      const last = (await list()).at(-1);
      const at = last ? (await stat(join(o.dir, last))).mtime : new Date(0);
      if (at < dueSince(now)) await run(now);
      failure = null;
    } catch (e) {
      failure = `The nightly backup to ${o.dir} failed: ${(e as Error).message}`;
      o.log(failure);
    }
  };

  return {
    run,
    check,
    /** Why the last backup failed; null when it worked. */
    failure: () => failure,
    /** Checks a minute after the start and then every half hour. Returns how to stop. */
    start() {
      const first = setTimeout(() => void check(), 60_000);
      const timer = setInterval(() => void check(), 30 * 60_000);
      first.unref();
      timer.unref();
      return () => {
        clearTimeout(first);
        clearInterval(timer);
      };
    },
  };
}
export type NightlyBackups = ReturnType<typeof nightlyBackups>;
