import type { D1Database } from '@cloudflare/workers-types';

const DIACRITICS = /[̀-ͯ]/g;

/** Turn arbitrary text into a URL-safe slug. */
export function slugify(input: string): string {
  const base = input
    .normalize('NFKD')
    .replace(DIACRITICS, '')
    .toLowerCase()
    .replace(/['’`]/g, '') // drop apostrophes so "mom's" → "moms", not "mom-s"
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return base || 'product';
}

/** The current slug for an old slug, or undefined when no active product owns it. */
export async function redirectedProductSlug(
  db: D1Database,
  slug: string,
): Promise<string | undefined> {
  const row = await db
    .prepare(
      `SELECT p.slug FROM product_slug_redirects r
       JOIN products p ON p.id = r.product_id
       WHERE r.old_slug = ? AND p.active = 1 AND p.slug <> r.old_slug`,
    )
    .bind(slug)
    .first<{ slug: string }>();
  return row?.slug;
}

/**
 * Return a slug unique across products, appending -2, -3, … on collision.
 * Pass excludeId when updating so a product doesn't collide with itself.
 *
 * Old slugs are reserved too: a new product must not take a URL that still
 * redirects to another product. A product may reclaim its own old slug.
 */
export async function uniqueSlug(
  db: D1Database,
  base: string,
  excludeId?: number,
): Promise<string> {
  const slug = slugify(base);
  let candidate = slug;
  let n = 1;
  while (true) {
    const row = await db
      .prepare(
        `SELECT id FROM products WHERE slug = ?${excludeId ? ' AND id != ?' : ''} LIMIT 1`,
      )
      .bind(...(excludeId ? [candidate, excludeId] : [candidate]))
      .first<{ id: number }>();
    const redirect = row
      ? null
      : await db
          .prepare(
            'SELECT product_id FROM product_slug_redirects WHERE old_slug = ? AND (? IS NULL OR product_id <> ?)',
          )
          .bind(candidate, excludeId ?? null, excludeId ?? null)
          .first<{ product_id: number }>()
          .catch(() => null);
    if (!row && !redirect) return candidate;
    n += 1;
    candidate = `${slug}-${n}`;
  }
}
