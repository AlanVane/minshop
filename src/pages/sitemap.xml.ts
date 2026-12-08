import type { APIRoute } from 'astro';
import { PUBLIC_CACHE_CONTROL } from '../features/cache/public';
import { env } from 'cloudflare:workers';
import { listProducts, countProducts } from '../features/products/db';
import { listCategories } from '../features/categories/db';
import { listPublishedPages } from '../features/pages/db';
import { catalogPath } from '../features/settings/home';
import { publicOrigin } from '../features/http/origin';

export const prerender = false;

/** One URL in the sitemap, with an optional last-modified date. */
export interface SitemapEntry {
  loc: string;
  lastmod?: string;
}

/** SQLite UTC datetimes and bare ISO strings both become ISO 8601. */
function lastmod(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00.000Z`;
  const normalized = value.includes('T') ? value : value.replace(' ', 'T');
  const zoned = /[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`;
  const date = new Date(zoned);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Escape text for XML. Slugs are URL-safe, but the response is still XML. */
export function xml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Every URL the sitemap should list, in order.
 *
 * The catalog is included at whichever address it actually lives at. When the
 * home page has been pointed at a page or product, `/` renders that target and
 * canonicals to it — so listing `/` would put a non-canonical duplicate in the
 * sitemap (the target is already listed on its own URL), while the real catalog
 * at `/products` would be missing entirely.
 *
 * Pure and exported so the rule is testable without standing up a request.
 */
export function sitemapEntries(
  origin: string,
  homePage: string | null | undefined,
  data: {
    categories: { slug: string; created_at?: string; robots_index?: number }[];
    products: { slug: string; created_at?: string }[];
    pages: { slug: string; updated_at?: string }[];
  },
): SitemapEntry[] {
  const entries: SitemapEntry[] = [
    { loc: `${origin}${catalogPath(homePage)}` },
    ...data.categories
      .filter((c) => c.robots_index !== 0)
      .map((c) => ({
        loc: `${origin}/categories/${c.slug}`,
        lastmod: lastmod(c.created_at),
      })),
    ...data.products.map((p) => ({
      loc: `${origin}/products/${p.slug}`,
      lastmod: lastmod(p.created_at),
    })),
    // Published pages only — drafts must not be discoverable.
    ...data.pages.map((p) => ({
      loc: `${origin}/pages/${p.slug}`,
      lastmod: lastmod(p.updated_at),
    })),
  ];
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.loc)) return false;
    seen.add(entry.loc);
    return true;
  });
}

export function sitemapLocs(
  origin: string,
  homePage: string | null | undefined,
  data: {
    categories: { slug: string; created_at?: string; robots_index?: number }[];
    products: { slug: string; created_at?: string }[];
    pages: { slug: string; updated_at?: string }[];
  },
): string[] {
  return sitemapEntries(origin, homePage, data).map((entry) => entry.loc);
}

// Dynamic sitemap: storefront + every active product, category, and published page.
// Slugs are URL-safe, but every value still goes through XML escaping.
export const GET: APIRoute = async ({ url, locals }) => {
  const origin = publicOrigin(url.origin, env.CANONICAL_ORIGIN);
  const publicOnly = (locals.settings?.memberAccessMode ?? 'off') === 'selective';
  const total = await countProducts(env.DB, { publicOnly });
  const products = total > 0 ? await listProducts(env.DB, total, 0, 'created_at DESC', { publicOnly }) : [];
  const categories = (await listCategories(env.DB)).filter(
    (c) => !publicOnly || c.members_only !== 1,
  );
  const pages = await listPublishedPages(env.DB);

  const entries = sitemapEntries(origin, locals.settings?.homePage, {
    categories,
    products,
    pages,
  });

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
  .map(
    (entry) =>
      `  <url><loc>${xml(entry.loc)}</loc>${entry.lastmod ? `<lastmod>${xml(entry.lastmod)}</lastmod>` : ''}</url>`,
  )
  .join('\n')}
</urlset>
`;

  return new Response(body, {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': PUBLIC_CACHE_CONTROL,
    },
  });
};
