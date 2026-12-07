import type { D1Database } from '@cloudflare/workers-types';
import { getConfig } from '../../config';
import demoSql from '../../../seed-demo.sql?raw';

/**
 * Optional demo catalog (30 products across 6 categories), offered as a checkbox
 * in the first-run setup wizard. The SQL lives in ./seed-demo.sql (the same file
 * the CLI `db:seed` path uses) and is bundled here as a raw string so the Worker
 * can run it — every insert is `WHERE NOT EXISTS`, so it's safe to re-run.
 */

/** Split the static, comment-annotated seed file into executable statements. */
function statements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--')) // drop comment lines
    .join('\n')
    .split(';') // every ';' in seed-demo.sql is a statement terminator
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** True when there are no products yet — so seeding is a first-run-only offer. */
export async function catalogIsEmpty(db: D1Database): Promise<boolean> {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM products').first<{ n: number }>();
  return (row?.n ?? 0) === 0;
}

/**
 * Load the demo catalog into D1. Idempotent (guarded inserts); the inserts and
 * the store-currency stamp run in ONE batch. If the stamp fails the whole seed
 * rolls back, leaving the catalog empty for a retry instead of a USD catalog
 * that blocks the next attempt.
 */
export async function seedDemoCatalog(
  db: D1Database,
  currency = getConfig().currency,
): Promise<void> {
  const stmts = statements(demoSql);
  if (stmts.length === 0) return;
  await db.batch([
    ...stmts.map((s) => db.prepare(s)),
    db.prepare(`UPDATE products SET currency = ? WHERE currency = 'usd'`).bind(
      currency.toLowerCase(),
    ),
  ]);
}
