import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { migrations } from './migrations.js';

export type Db = Database.Database;

export function migrate(db: Db): void {
  const current = db.prepare<[], number>('PRAGMA user_version').pluck().get()!;
  if (current > migrations.length) {
    throw new Error(
      `Database schema version ${current} is newer than this build supports (${migrations.length})`,
    );
  }
  for (let version = current; version < migrations.length; version++) {
    db.transaction(() => {
      db.exec(migrations[version]!);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    }).immediate();
  }
}

/**
 * Makes db.prepare return one shared statement per SQL string.
 *
 * Besides saving work, this keeps statements from ever being garbage-collected.
 * When better-sqlite3 12 is compiled from source on recent Node 24 releases
 * (npm's fallback if the prebuilt binary cannot be downloaded), collecting a
 * statement can abort the whole process. For the same reason this file avoids
 * db.pragma(), which creates a throwaway statement. Only prepare constant SQL,
 * or the cache will grow without limit.
 */
function cacheStatements(db: Db): void {
  const prepare = db.prepare.bind(db);
  const cache = new Map<string, Database.Statement>();
  db.prepare = ((sql: string) => {
    let statement = cache.get(sql);
    if (!statement) {
      statement = prepare(sql);
      cache.set(sql, statement);
    }
    return statement;
  }) as Db['prepare'];
}

/** Opens (creating if needed) and migrates a database. Pass ':memory:' for tests. */
export function openDatabase(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  cacheStatements(db);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}
