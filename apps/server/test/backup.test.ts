import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { backupSettings, copySqlite, nightlyBackups, pieceEnd } from "../src/backup.js";

const folder = () => mkdtempSync(join(tmpdir(), "backup-"));

describe("nightly backups", () => {
  it("copies a database that is being written to, as it was at one moment", async () => {
    const dir = folder();
    const db = new DatabaseSync(join(dir, "live.db"));
    db.exec("pragma journal_mode = WAL");
    db.exec("create table t (a integer primary key, b text)");
    const add = db.prepare("insert into t (b) values (?)");
    db.exec("begin");
    for (let i = 0; i < 5000; i++) add.run("x".repeat(1000));
    db.exec("commit");
    const writing = setInterval(() => add.run("later"), 1);
    await copySqlite(join(dir, "live.db"), join(dir, "copy.db"));
    clearInterval(writing);
    db.close();
    const copy = new DatabaseSync(join(dir, "copy.db"));
    expect(copy.prepare("pragma integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
    // What was written after it started is not in it; a row or two may come in while it opens the file.
    const { n } = copy.prepare("select count(*) as n from t").get() as { n: number };
    expect(n).toBeGreaterThanOrEqual(5000);
    expect(n).toBeLessThan(5000 + 20);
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
      const file = join(dir, `app-nightly-${when.slice(0, 10)}.db.list`);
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
      "app-nightly-2026-03-02.db.list",
      "app-nightly-2026-03-05.db.list",
      "app-pieces",
      "mine.db",
    ]);
    expect(statSync(join(dir, "app-nightly-2026-03-05.db.list")).mode & 0o777).toBe(0o600);
  });

  it("stores only what changed, and restores every night on its own with the shell", async () => {
    const dir = folder();
    const live = join(dir, "live.db");
    const db = new DatabaseSync(live);
    db.exec("create table t (a integer primary key, b text)");
    const add = db.prepare("insert into t (b) values (?)");
    const rows = (from: number, n: number) => {
      db.exec("begin");
      for (let i = from; i < from + n; i++)
        add.run(createHash("sha512").update(`${i}`).digest("hex").repeat(4));
      db.exec("commit");
    };
    rows(0, 20_000);
    const backups = join(dir, "backups");
    const log: string[] = [];
    const b = nightlyBackups({
      name: "app",
      extension: "db",
      dir: backups,
      hour: 2,
      keep: 2,
      write: (to) => copySqlite(live, to),
      log: (m) => log.push(m),
    });
    const pieces = () => readdirSync(join(backups, "app-pieces"));
    const stored = () => pieces().reduce((n, f) => n + statSync(join(backups, "app-pieces", f)).size, 0);
    const restore = (day: string) => {
      execSync(`xargs cat < app-nightly-${day}.db.list | gunzip > ${dir}/${day}.db`, {
        cwd: backups,
        shell: "/bin/sh",
      });
      const copy = new DatabaseSync(join(dir, `${day}.db`));
      expect(copy.prepare("pragma integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
      return (copy.prepare("select count(*) as n from t").get() as { n: number }).n;
    };
    await b.run(new Date("2026-03-01T03:00:00"));
    const first = stored();
    const lists = readFileSync(join(backups, "app-nightly-2026-03-01.db.list"), "utf8");
    rows(20_000, 20);
    db.exec("update t set b = 'changed' where a = 7");
    await b.run(new Date("2026-03-02T03:00:00"));
    expect(stored() - first).toBeLessThan(first / 10);
    expect([restore("2026-03-01"), restore("2026-03-02")]).toEqual([20_000, 20_020]);

    // A piece that got damaged on the disk is written again by the next backup.
    const shared = join(backups, lists.split("\n")[40]!);
    writeFileSync(shared, "damaged");
    // Pieces only the oldest night used go with it, once they are a day old.
    for (const f of pieces()) utimesSync(join(backups, "app-pieces", f), new Date(0), new Date(0));
    await b.run(new Date("2026-03-03T03:00:00"));
    expect([restore("2026-03-02"), restore("2026-03-03")]).toEqual([20_020, 20_020]);
    const used = new Set(readFileSync(join(backups, "app-nightly-2026-03-03.db.list"), "utf8").split("\n"));
    expect(pieces().every((f) => used.has(`app-pieces/${f}`))).toBe(true);
    db.close();
  });

  it("keeps the pieces of a text apart from what was inserted before them", () => {
    const text = (n: number) => createHash("sha256").update(`${n}`).digest("hex");
    const lines = Array.from({ length: 30_000 }, (_, i) => text(i));
    const cut = (all: string[]) => {
      let rest = Buffer.from(all.join("\n"));
      const out: string[] = [];
      for (let end = pieceEnd(rest); end; end = pieceEnd(rest)) {
        out.push(createHash("sha256").update(rest.subarray(0, end)).digest("hex"));
        rest = rest.subarray(end);
      }
      return out;
    };
    const before = new Set(cut(lines));
    const after = cut([...lines.slice(0, 100), "a new line", ...lines.slice(100)]);
    expect(before.size).toBeGreaterThan(10);
    expect(after.filter((p) => !before.has(p)).length).toBeLessThanOrEqual(2);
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
