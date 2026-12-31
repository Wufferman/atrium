import { mkdtempSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import SQLite from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { backupSettings, copySqlite, nightlyBackups } from "../src/backup.js";

const folder = () => mkdtempSync(join(tmpdir(), "backup-"));

describe("nightly backups", () => {
  it("copies a database that is being written to, as it was at one moment", async () => {
    const dir = folder();
    const db = new SQLite(join(dir, "live.db"));
    db.pragma("journal_mode = WAL");
    db.exec("create table t (a integer primary key, b text)");
    const add = db.prepare("insert into t (b) values (?)");
    db.transaction(() => {
      for (let i = 0; i < 5000; i++) add.run("x".repeat(1000));
    })();
    const writing = setInterval(() => add.run("later"), 1);
    await copySqlite(join(dir, "live.db"), join(dir, "copy.db"));
    clearInterval(writing);
    db.close();
    const copy = new SQLite(join(dir, "copy.db"));
    expect(copy.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(copy.prepare("select count(*) as n from t").get()).toEqual({ n: 5000 });
  });

  it("makes one a night, catches up on a missed one, and keeps the newest", async () => {
    const dir = folder();
    let made = 0;
    const b = nightlyBackups({
      name: "app",
      extension: "db",
      dir,
      hour: 2,
      keep: 2,
      write: async (file) => {
        made++;
        writeFileSync(file, "data");
      },
      log: () => undefined,
    });
    writeFileSync(join(dir, "mine.db"), "not a backup");
    const at = async (when: string) => {
      const before = made;
      await b.check(new Date(when));
      const file = join(dir, `app-nightly-${when.slice(0, 10)}.db`);
      if (made > before) utimesSync(file, new Date(when), new Date(when));
      return made - before;
    };
    expect(await at("2026-03-01T15:00:00")).toBe(1); // none yet: made at once
    expect(await at("2026-03-01T23:00:00")).toBe(0);
    expect(await at("2026-03-02T01:30:00")).toBe(0);
    expect(await at("2026-03-02T02:10:00")).toBe(1);
    expect(await at("2026-03-02T02:40:00")).toBe(0);
    expect(await at("2026-03-05T09:00:00")).toBe(1); // it was off for some nights
    expect(readdirSync(dir).sort()).toEqual([
      "app-nightly-2026-03-02.db",
      "app-nightly-2026-03-05.db",
      "mine.db",
    ]);
    expect(statSync(join(dir, "app-nightly-2026-03-05.db")).mode & 0o777).toBe(0o600);
  });

  it("says why a backup failed, until one works", async () => {
    const dir = folder();
    let full = true;
    const b = nightlyBackups({
      name: "app",
      extension: "db",
      dir,
      hour: 2,
      keep: 2,
      write: async (file) => {
        if (full) throw new Error("no space left on device");
        writeFileSync(file, "data");
      },
      log: () => undefined,
    });
    await b.check();
    expect(b.failure()).toContain("no space left on device");
    full = false;
    await b.check();
    expect(b.failure()).toBeNull();
  });

  it("reads its settings", () => {
    expect(backupSettings({}, "X_", "/data/backups")).toEqual({ dir: "/data/backups", hour: 2, keep: 7 });
    expect(backupSettings({ X_BACKUP_HOUR: "off" }, "X_", "/b").hour).toBeNull();
    expect(() => backupSettings({ X_BACKUP_HOUR: "24" }, "X_", "/b")).toThrow(/X_BACKUP_HOUR/);
    expect(() => backupSettings({ X_BACKUP_KEEP: "0" }, "X_", "/b")).toThrow(/X_BACKUP_KEEP/);
  });
});
