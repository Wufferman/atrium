/** SQLite as Node has it built in, for Kysely's SqliteDialect. */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SqliteDatabase } from "kysely";

/** Opens (or makes) a database file; ":memory:" for one that is gone when closed. */
export function openSqlite(file: string): SqliteDatabase {
  // Another process may be writing (a backup, a command line tool): wait for it rather than fail at once.
  const db = new DatabaseSync(file, { timeout: 5000 });
  // Written changes go to a log first, so reads do not wait for writes. NORMAL is safe with that and much faster.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON");
  // 16 MB of the file in memory at most (SQLite's own default is 2).
  db.exec("PRAGMA cache_size = -16000");
  return {
    close: () => db.close(),
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        reader: statement.columns().length > 0,
        all: (params) => statement.all(...(params as SQLInputValue[])),
        run: (params) => statement.run(...(params as SQLInputValue[])),
        iterate: (params) => statement.iterate(...(params as SQLInputValue[])),
      };
    },
  };
}
