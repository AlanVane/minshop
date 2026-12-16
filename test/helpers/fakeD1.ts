/**
 * In-memory SQLite-backed D1 double for unit tests.
 *
 * Real D1 is Cloudflare's SQLite; Node 26 ships SQLite (`node:sqlite`), so the
 * most faithful "fake D1" is a thin D1Database adapter over an in-memory
 * SQLite database with the real migrations applied. Guarded UPDATEs,
 * RETURNING, UNIQUE constraints, CASE expressions and `datetime('now')` then
 * behave exactly as they do in production without Miniflare.
 */
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { D1Database } from "@cloudflare/workers-types";

const MIGRATIONS_DIR = fileURLToPath(
  new URL("../../migrations", import.meta.url),
);
let cachedSchema: string | null = null;

/** All migrations concatenated, applied once per fresh database. Cached across
 *  test files (each file gets its own fresh in-memory database). */
export function schemaSql(): string {
  if (cachedSchema === null) {
    cachedSchema = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => readFileSync(join(MIGRATIONS_DIR, name), "utf8"))
      .join("\n;\n");
  }
  return cachedSchema;
}

type BindValue = string | number | null | Uint8Array;

interface StatementRecord {
  sql: string;
  params: BindValue[];
  bind(...args: unknown[]): StatementRecord;
  first<T = Record<string, unknown>>(col?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{
    results: T[];
    success: true;
    meta: { changes: number; last_row_id: number };
  }>;
  run(): Promise<{
    results: Record<string, unknown>[];
    success: true;
    meta: { changes: number; last_row_id: number };
  }>;
  raw<T = unknown[]>(): Promise<T[]>;
}

function normalize(value: unknown): BindValue {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value as BindValue;
}

export interface FakeD1 {
  db: D1Database;
  raw: DatabaseSync;
  close(): void;
}

export interface FakeD1Options {
  /** Start from an empty database (no migrations). Default: apply migrations. */
  empty?: boolean;
  /** Extra SQL run after migrations, e.g. seed rows. */
  seed?: string;
  /** Run a callback to seed via the D1 adapter after migrations. */
  seedDb?: (db: D1Database) => Promise<void> | void;
}

export function createFakeD1(options: FakeD1Options = {}): FakeD1 {
  const raw = new DatabaseSync(":memory:");
  if (!options.empty) raw.exec(schemaSql());
  if (options.seed) raw.exec(options.seed);

  const plain = <T>(row: unknown): T =>
    row == null ? (null as T) : ({ ...(row as object) } as T);

  function changes(): number {
    const row = raw.prepare("SELECT changes() AS c").get() as
      { c: number } | undefined;
    return Number(row?.c ?? 0);
  }

  function lastInsertRowId(): number {
    const row = raw.prepare("SELECT last_insert_rowid() AS id").get() as
      { id: number } | undefined;
    return Number(row?.id ?? 0);
  }

  function makeStatement(
    sql: string,
    params: BindValue[] = [],
  ): StatementRecord {
    const execute = <T>() =>
      raw
        .prepare(sql)
        .all(...params)
        .map((row) => plain<T>(row));

    return {
      sql,
      params,
      bind(...args: unknown[]) {
        return makeStatement(sql, args.map(normalize));
      },
      async first<T>(col?: string): Promise<T | null> {
        const rows = execute<Record<string, unknown>>();
        const row = rows[0] ?? null;
        if (row == null) return null;
        if (col != null) return (row[col] ?? null) as T;
        return row as T;
      },
      async all<T>() {
        const results = execute<T>();
        return {
          results,
          success: true,
          meta: { changes: changes(), last_row_id: lastInsertRowId() },
        };
      },
      async run() {
        const results = execute<Record<string, unknown>>();
        return {
          results,
          success: true,
          meta: { changes: changes(), last_row_id: lastInsertRowId() },
        };
      },
      async raw<T>() {
        return execute<T>();
      },
    };
  }

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(statements: StatementRecord[]) {
      raw.exec("BEGIN");
      try {
        const out: Array<{
          results: unknown[];
          success: true;
          meta: { changes: number; last_row_id: number };
        }> = [];
        for (const statement of statements) {
          out.push(await statement.run());
        }
        raw.exec("COMMIT");
        return out;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 0, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
    withSession() {
      return {
        prepare: (sql: string) => makeStatement(sql),
        batch: (statements: StatementRecord[]) => db.batch(statements),
        getBookmark: () => "",
        exec: (sql: string) => db.exec(sql),
      };
    },
  };

  return {
    db: db as unknown as D1Database,
    raw,
    close: () => raw.close(),
  };
}

/** Create the in-memory database and run an async seed callback before use. */
export async function createSeededFakeD1(
  options: FakeD1Options = {},
): Promise<FakeD1> {
  const fake = createFakeD1(options);
  if (options.seedDb) await options.seedDb(fake.db);
  return fake;
}
