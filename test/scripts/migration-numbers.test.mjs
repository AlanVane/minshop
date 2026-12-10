import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';

// .mjs for the same reason as the sibling script tests: tsconfig's `types` is
// pinned to the Cloudflare types, so node builtins have no declarations here.

const MIGRATIONS = new URL('../../migrations/', import.meta.url);

/**
 * Wrangler applies migrations in filename order and tracks them by name, so two
 * files sharing a numeric prefix do not fail — they just make "what schema does
 * 0033 mean" depend on which file you happen to read. A duplicate is therefore
 * invisible until it confuses a human or a fresh clone diverges from a migrated
 * database.
 *
 * 0033 is the one known pair, added concurrently and kept for stores that have
 * already applied one of them. New duplicates are rejected.
 */
const ALLOWED_DUPLICATES = new Set(['0033']);

describe('migration numbering', () => {
  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql'));

  it('has migrations to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('uses unique numeric prefixes (allowlisted 0033 pair excepted)', () => {
    const seen = new Map();
    for (const name of files.sort()) {
      const prefix = /^(\d+)_/.exec(name)?.[1];
      if (!prefix) {
        expect.fail(`${name} does not start with a numeric prefix`);
      }
      const existing = seen.get(prefix);
      if (existing && !ALLOWED_DUPLICATES.has(prefix)) {
        expect.fail(`duplicate migration number ${prefix}: ${existing} and ${name}`);
      }
      seen.set(prefix, existing ?? name);
    }
  });
});
