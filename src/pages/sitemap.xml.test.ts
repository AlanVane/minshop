import { describe, it, expect } from 'vitest';
import { sitemapEntries, sitemapLocs, xml } from './sitemap.xml';

const origin = 'https://shop.example';
const data = {
  categories: [{ slug: 'hats' }],
  products: [{ slug: 'beanie' }],
  pages: [{ slug: 'about' }],
};

describe('sitemapLocs', () => {
  it('lists the catalog at / when the home page is the catalog', () => {
    const locs = sitemapLocs(origin, null, data);
    expect(locs[0]).toBe(`${origin}/`);
    expect(locs).not.toContain(`${origin}/products`);
  });

  // With `/` taken over, it renders the chosen target and canonicals to it — so
  // listing `/` would be a non-canonical duplicate of a URL already in the
  // sitemap, and the real catalog would be absent altogether.
  it('lists the catalog at /products once the home page is overridden', () => {
    const locs = sitemapLocs(origin, 'page:3', data);
    expect(locs[0]).toBe(`${origin}/products`);
    expect(locs).not.toContain(`${origin}/`);
  });

  it('covers every category, product, and published page', () => {
    const locs = sitemapLocs(origin, null, data);
    expect(locs).toContain(`${origin}/categories/hats`);
    expect(locs).toContain(`${origin}/products/beanie`);
    expect(locs).toContain(`${origin}/pages/about`);
    expect(locs).toHaveLength(4);
  });

  it('never emits a duplicate URL', () => {
    for (const home of [null, 'page:3', 'product:9']) {
      const locs = sitemapLocs(origin, home, data);
      expect(new Set(locs).size).toBe(locs.length);
    }
  });

  it('omits categories that opt out of indexing', () => {
    const locs = sitemapLocs(origin, null, {
      categories: [{ slug: 'hats' }, { slug: 'hidden', robots_index: 0 }],
      products: [],
      pages: [],
    });
    expect(locs).toContain(`${origin}/categories/hats`);
    expect(locs).not.toContain(`${origin}/categories/hidden`);
  });
});

describe('sitemapEntries', () => {
  it('adds ISO lastmod values from row timestamps', () => {
    const entries = sitemapEntries(origin, null, {
      categories: [{ slug: 'hats', created_at: '2026-12-01 10:00:00' }],
      products: [{ slug: 'beanie', created_at: '2026-12-02T11:00:00' }],
      pages: [{ slug: 'about', updated_at: '2026-12-03 12:00:00' }],
    });
    expect(entries.find((e) => e.loc.endsWith('/categories/hats'))?.lastmod).toBe(
      '2026-12-01T10:00:00.000Z',
    );
    expect(entries.find((e) => e.loc.endsWith('/products/beanie'))?.lastmod).toBe(
      '2026-12-02T11:00:00.000Z',
    );
    expect(entries.find((e) => e.loc.endsWith('/pages/about'))?.lastmod).toBe(
      '2026-12-03T12:00:00.000Z',
    );
  });

  it('omits lastmod when a row has no timestamp', () => {
    const entries = sitemapEntries(origin, null, {
      categories: [{ slug: 'hats' }],
      products: [],
      pages: [],
    });
    expect(entries.find((e) => e.loc.endsWith('/categories/hats'))?.lastmod).toBeUndefined();
  });
});

describe('xml', () => {
  it('escapes XML special characters', () => {
    expect(xml(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&apos;f');
  });
});
