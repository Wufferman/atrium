/**
 * A backup of the database every night, next to the data unless told otherwise, keeping the newest few. A backup is due
 * once the hour has passed and there is none since, so a server that was off at night makes it when it starts.
 *
 * Only what changed takes space. A backup is cut into pieces of about 64 kB; a piece is stored once, compressed, under
 * the hash of its content, and a backup is the list of its pieces. Every backup stands on its own (there is no chain of
 * changes to replay), and needs nothing but a shell to restore:
 *
 *     cd backups && xargs cat < app-nightly-2026-12-31.db.list | gunzip > restored.db
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

export interface BackupSettings {
  dir: string;
  /** Hour of the day (server time); null: off. */
  hour: number | null;
  /** How many to keep. */
  keep: number;
}

export interface BackupOptions extends BackupSettings {
  /** Starts the names: <name>-nightly-2026-12-31.db.list and <name>-pieces/. Nothing else is ever removed. */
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

const MIN_PIECE = 16 * 1024;
const MAX_PIECE = 256 * 1024;
/** A fixed random number per byte value: changing them would store everything anew once. */
const GEAR = Uint32Array.from({ length: 256 }, (_, i) =>
  createHash("sha256").update(`${i}`).digest().readUInt32BE(),
);

/**
 * Where the piece at the start of `data` ends. The content of the last 32 bytes decides, not the position, so
 * something inserted changes the pieces around it and not everything after it. 0: more data is needed to tell.
 */
export function pieceEnd(data: Uint8Array): number {
  const end = Math.min(data.length, MAX_PIECE);
  let h = 0;
  for (let i = MIN_PIECE - 32; i < end; i++) {
    h = ((h << 1) + GEAR[data[i]!]!) | 0;
    if (i >= MIN_PIECE && h >>> 16 === 0) return i + 1;
  }
  return end === MAX_PIECE ? end : 0;
}

async function* piecesOf(file: string): AsyncGenerator<Buffer> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const part of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
    rest = Buffer.concat([rest, part as Buffer]);
    for (let end = pieceEnd(rest); end; end = pieceEnd(rest)) {
      yield rest.subarray(0, end);
      rest = rest.subarray(end);
    }
  }
  if (rest.length) yield rest;
}

/** Stores a piece unless it is there, intact. Returns the bytes it took. */
async function storePiece(file: string, piece: Buffer): Promise<number> {
  try {
    // Many backups may share it, so it is read back: a damaged one is written again.
    if (piece.equals(await promisify(gunzip)(await readFile(file)))) {
      const now = new Date();
      await utimes(file, now, now);
      return 0;
    }
  } catch {
    /* not there yet, or unreadable */
  }
  const packed = await promisify(gzip)(piece);
  await writeFile(`${file}.part`, packed, { mode: 0o600 });
  await rename(`${file}.part`, file);
  return packed.length;
}

/** Turns a complete backup file into a list of pieces next to it (<file>.list), and removes the file. */
export async function storeChanges(dir: string, name: string, from: string, as: string) {
  await mkdir(join(dir, `${name}-pieces`), { recursive: true, mode: 0o700 });
  const pieces: string[] = [];
  let size = 0;
  let added = 0;
  for await (const piece of piecesOf(from)) {
    const path = `${name}-pieces/${createHash("sha256").update(piece).digest("hex")}.gz`;
    added += await storePiece(join(dir, path), piece);
    size += piece.length;
    pieces.push(path);
  }
  const list = join(dir, `${as}.list`);
  await writeFile(`${list}.part`, pieces.join("\n") + "\n", { mode: 0o600 });
  await rename(`${list}.part`, list);
  await rm(from);
  return { list, size, added };
}

/** Removes the pieces that no list of this name uses any more. */
async function removeUnused(dir: string, name: string) {
  const used = new Set<string>();
  for (const f of await readdir(dir))
    if (f.startsWith(`${name}-`) && f.endsWith(".list"))
      for (const path of (await readFile(join(dir, f), "utf8")).split("\n")) used.add(path);
  for (const f of await readdir(join(dir, `${name}-pieces`))) {
    if (used.has(`${name}-pieces/${f}`)) continue;
    const file = join(dir, `${name}-pieces`, f);
    // A recent one may belong to a backup that another server is making right now.
    if ((await stat(file)).mtimeMs < Date.now() - 24 * 3_600_000) await rm(file);
  }
}

const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

export function nightlyBackups(o: BackupOptions) {
  const ours = new RegExp(`^${o.name}-nightly-[\\d-]+\\.${o.extension}\\.list$`);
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

  /** Makes a backup named <name>-<label>, whatever the hour. Only nightly ones are removed when there are too many. */
  const save = async (label: string) => {
    const as = `${o.name}-${label}.${o.extension}`;
    const whole = join(o.dir, `${as}.part`);
    await mkdir(o.dir, { recursive: true });
    try {
      // It holds everything the database does: for the server's own user only.
      await writeFile(whole, "", { mode: 0o600 });
      await o.write(whole);
      const { list: file, size, added } = await storeChanges(o.dir, o.name, whole, as);
      o.log(`Backed up the database to ${file}: ${megabytes(size)}, of which ${megabytes(added)} is new`);
      return file;
    } finally {
      await rm(whole, { force: true });
    }
  };

  /** Make the nightly backup now. */
  const run = (now = new Date()) => {
    running ??= (async () => {
      const day = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
      const file = await save(`nightly-${day}`);
      for (const old of (await list()).slice(0, -o.keep)) await rm(join(o.dir, old));
      await removeUnused(o.dir, o.name);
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
    save,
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
