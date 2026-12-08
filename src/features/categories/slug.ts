import type { D1Database } from '@cloudflare/workers-types';
import { slugify } from '../products/slug.ts';

/** The current slug for an old category slug, or undefined when no category owns it. */
export async function redirectedCategorySlug(
  db: D1Database,
  slug: string,
): Promise<string | undefined> {
  const row = await db
    .prepare(
      `SELECT c.slug FROM category_slug_redirects r
       JOIN categories c ON c.id = r.category_id
       WHERE r.old_slug = ? AND c.slug <> r.old_slug`,
    )
    .bind(slug)
    .first<{ slug: string }>();
  return row?.slug;
}

/**
 * Return a slug unique across categories, appending -2, -3, … on collision.
 * Pass excludeId when updating so a category doesn't collide with itself.
 *
 * Old slugs are reserved too: a new category must not take a URL that still
 * redirects to another category. A category may reclaim its own old slug.
 */
export async function uniqueCategorySlug(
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
        `SELECT id FROM categories WHERE slug = ?${excludeId ? ' AND id != ?' : ''} LIMIT 1`,
      )
      .bind(...(excludeId ? [candidate, excludeId] : [candidate]))
      .first<{ id: number }>();
    const redirect = row
      ? null
      : await db
          .prepare(
            'SELECT category_id FROM category_slug_redirects WHERE old_slug = ? AND (? IS NULL OR category_id <> ?)',
          )
          .bind(candidate, excludeId ?? null, excludeId ?? null)
          .first<{ category_id: number }>()
          .catch(() => null);
    if (!row && !redirect) return candidate;
    n += 1;
    candidate = `${slug}-${n}`;
  }
}
