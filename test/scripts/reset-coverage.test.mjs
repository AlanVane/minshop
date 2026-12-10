import { describe, expect, it } from 'vitest';

// .mjs for the same reason as the sibling script tests: tsconfig's `types` is
// pinned to the Cloudflare types, so node builtins have no declarations here.
import { readdirSync, readFileSync } from 'node:fs';

/**
 * scripts/reset.sh clears a store by deleting from a hand-written table list.
 * The list used to miss every FK child of `orders`/`shipments` (refunds,
 * labels, shipment items, digital delivery), so a store with that data failed
 * the reset on a foreign-key violation — the documented teardown path did not
 * work. This is the static gate that keeps the list honest: it does NOT run
 * reset against a store.
 */

const MIGRATIONS = new URL('../../migrations/', import.meta.url);
const RESET_SH = new URL('../../scripts/reset.sh', import.meta.url);

const CREATE_TABLE_RE =
  /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?([A-Za-z0-9_]+)/gi;

/** Every app table, deduplicated. `*_new` is a migration rebuild scratch table. */
function migrationTables() {
  const tables = new Set();
  for (const name of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql'))) {
    const sql = readFileSync(new URL(name, MIGRATIONS), 'utf8');
    for (const match of sql.matchAll(CREATE_TABLE_RE)) {
      const table = match[1];
      // Rebuild scratch tables are renamed away; the FTS index is maintained by
      // triggers off `products`, so neither is a reset target.
      if (table.startsWith('_') || table.endsWith('_new') || table === 'products_fts') continue;
      tables.add(table);
    }
  }
  return [...tables].sort();
}

function resetTables() {
  const script = readFileSync(RESET_SH, 'utf8');
  const block = script.match(/RESET_SQL="\n([\s\S]*?)\n"/);
  if (!block) throw new Error('RESET_SQL block not found in scripts/reset.sh');
  return [...block[1].matchAll(/DELETE\s+FROM\s+([A-Za-z0-9_]+)\s*;/gi)].map(
    (m) => m[1],
  );
}

const TABLES = migrationTables();
const RESET = resetTables();
const index = (table) => RESET.indexOf(table);

describe('scripts/reset.sh table coverage', () => {
  it('parsed the schema and the reset SQL', () => {
    expect(TABLES.length).toBeGreaterThan(20);
    expect(RESET.length).toBeGreaterThan(20);
  });

  it('deletes from every app table', () => {
    const missing = TABLES.filter((table) => !RESET.includes(table));
    expect(missing, `scripts/reset.sh is missing: ${missing.join(', ')}`).toEqual([]);
  });

  it('names no table that the migrations do not define', () => {
    const unknown = RESET.filter((table) => !TABLES.includes(table));
    expect(unknown, `scripts/reset.sh deletes from: ${unknown.join(', ')}`).toEqual([]);
  });

  it('deletes each table once', () => {
    const duplicates = RESET.filter((table, i) => RESET.indexOf(table) !== i);
    expect(duplicates).toEqual([]);
  });
});

describe('scripts/reset.sh FK-safe ordering', () => {
  it.each([
    ['order_notifications', 'orders'],
    ['refunds', 'orders'],
    ['order_items', 'orders'],
    ['shipment_items', 'shipments'],
    ['shipping_labels', 'shipments'],
    ['shipping_label_attempts', 'shipments'],
    ['shipments', 'orders'],
    ['order_items', 'products'],
    ['product_images', 'products'],
    ['product_variants', 'products'],
    ['product_extras', 'products'],
    ['product_categories', 'products'],
    ['product_categories', 'categories'],
    ['page_media', 'pages'],
    ['page_media', 'media'],
    ['category_slug_redirects', 'categories'],
    ['product_slug_redirects', 'products'],
  ])('deletes %s before %s', (child, parent) => {
    expect(index(child)).toBeGreaterThan(-1);
    expect(index(parent)).toBeGreaterThan(-1);
    expect(index(child), `${child} must be deleted before ${parent}`).toBeLessThan(
      index(parent),
    );
  });

  it('deletes settings last', () => {
    expect(RESET.at(-1)).toBe('settings');
  });
});
