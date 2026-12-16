import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { GET, sitemapEntries, sitemapLocs, xml } from "./sitemap.xml";
import { PUBLIC_CACHE_CONTROL } from "../features/cache/public";

const mocks = vi.hoisted(() => ({
  countProducts: vi.fn(),
  listProducts: vi.fn(),
  listCategories: vi.fn(),
  listPublishedPages: vi.fn(),
}));
vi.mock("../features/products/db", () => ({
  countProducts: mocks.countProducts,
  listProducts: mocks.listProducts,
}));
vi.mock("../features/categories/db", () => ({
  listCategories: mocks.listCategories,
}));
vi.mock("../features/pages/db", () => ({
  listPublishedPages: mocks.listPublishedPages,
}));

const testEnv = env as unknown as {
  DB: unknown;
  CANONICAL_ORIGIN?: string;
};

beforeEach(() => {
  vi.clearAllMocks();
  testEnv.DB = {};
  delete testEnv.CANONICAL_ORIGIN;
  mocks.countProducts.mockResolvedValue(0);
  mocks.listProducts.mockResolvedValue([]);
  mocks.listCategories.mockResolvedValue([]);
  mocks.listPublishedPages.mockResolvedValue([]);
});

const origin = "https://shop.example";
const data = {
  categories: [{ slug: "hats" }],
  products: [{ slug: "beanie" }],
  pages: [{ slug: "about" }],
};

describe("sitemapLocs", () => {
  it("lists the catalog at / when the home page is the catalog", () => {
    const locs = sitemapLocs(origin, null, data);
    expect(locs[0]).toBe(`${origin}/`);
    expect(locs).not.toContain(`${origin}/products`);
  });

  // With `/` taken over, it renders the chosen target and canonicals to it — so
  // listing `/` would be a non-canonical duplicate of a URL already in the
  // sitemap, and the real catalog would be absent altogether.
  it("lists the catalog at /products once the home page is overridden", () => {
    const locs = sitemapLocs(origin, "page:3", data);
    expect(locs[0]).toBe(`${origin}/products`);
    expect(locs).not.toContain(`${origin}/`);
  });

  it("covers every category, product, and published page", () => {
    const locs = sitemapLocs(origin, null, data);
    expect(locs).toContain(`${origin}/categories/hats`);
    expect(locs).toContain(`${origin}/products/beanie`);
    expect(locs).toContain(`${origin}/pages/about`);
    expect(locs).toHaveLength(4);
  });

  it("never emits a duplicate URL", () => {
    for (const home of [null, "page:3", "product:9"]) {
      const locs = sitemapLocs(origin, home, data);
      expect(new Set(locs).size).toBe(locs.length);
    }
  });

  it("omits categories that opt out of indexing", () => {
    const locs = sitemapLocs(origin, null, {
      categories: [{ slug: "hats" }, { slug: "hidden", robots_index: 0 }],
      products: [],
      pages: [],
    });
    expect(locs).toContain(`${origin}/categories/hats`);
    expect(locs).not.toContain(`${origin}/categories/hidden`);
  });
});

describe("sitemapEntries", () => {
  it("adds ISO lastmod values from row timestamps", () => {
    const entries = sitemapEntries(origin, null, {
      categories: [{ slug: "hats", created_at: "2026-12-01 10:00:00" }],
      products: [{ slug: "beanie", created_at: "2026-12-02T11:00:00" }],
      pages: [{ slug: "about", updated_at: "2026-12-03 12:00:00" }],
    });
    expect(
      entries.find((e) => e.loc.endsWith("/categories/hats"))?.lastmod,
    ).toBe("2026-12-01T10:00:00.000Z");
    expect(
      entries.find((e) => e.loc.endsWith("/products/beanie"))?.lastmod,
    ).toBe("2026-12-02T11:00:00.000Z");
    expect(entries.find((e) => e.loc.endsWith("/pages/about"))?.lastmod).toBe(
      "2026-12-03T12:00:00.000Z",
    );
  });

  it("omits lastmod when a row has no timestamp", () => {
    const entries = sitemapEntries(origin, null, {
      categories: [{ slug: "hats" }],
      products: [],
      pages: [],
    });
    expect(
      entries.find((e) => e.loc.endsWith("/categories/hats"))?.lastmod,
    ).toBeUndefined();
  });
});

describe("xml", () => {
  it("escapes XML special characters", () => {
    expect(xml(`a&b<c>d"e'f`)).toBe("a&amp;b&lt;c&gt;d&quot;e&apos;f");
  });
});

describe("lastmod and dedupe edge cases", () => {
  it("handles date-only, zoned, and invalid timestamps", () => {
    const entries = sitemapEntries(origin, null, {
      categories: [
        { slug: "date-only", created_at: "2026-12-01" },
        { slug: "offset", created_at: "2026-12-01T10:00:00+02:00" },
        { slug: "bad", created_at: "not-a-date" },
        { slug: "none" },
      ],
      products: [
        { slug: "utc", created_at: "2026-12-01T10:00:00Z" },
        { slug: "bare-z", created_at: "2026-12-01T10:00:00" },
      ],
      pages: [],
    });
    const bySlug = new Map(
      entries.map((e) => [e.loc.split("/").pop(), e.lastmod]),
    );
    expect(bySlug.get("date-only")).toBe("2026-12-01T00:00:00.000Z");
    expect(bySlug.get("offset")).toBe("2026-12-01T08:00:00.000Z");
    expect(bySlug.get("bad")).toBeUndefined();
    expect(bySlug.get("none")).toBeUndefined();
    expect(bySlug.get("utc")).toBe("2026-12-01T10:00:00.000Z");
    expect(bySlug.get("bare-z")).toBe("2026-12-01T10:00:00.000Z");
  });

  it("deduplicates repeated URLs keeping the first entry", () => {
    const entries = sitemapEntries(origin, null, {
      categories: [
        { slug: "hats", created_at: "2026-01-01 00:00:00" },
        { slug: "hats", created_at: "2026-02-02 00:00:00" },
      ],
      products: [],
      pages: [],
    });
    expect(entries.filter((e) => e.loc.endsWith("/categories/hats"))).toEqual([
      {
        loc: `${origin}/categories/hats`,
        lastmod: "2026-01-01T00:00:00.000Z",
      },
    ]);
  });
});

describe("GET /sitemap.xml", () => {
  const ctx = (settings: unknown = null, origin = "https://request.example") =>
    ({
      url: new URL(`${origin}/sitemap.xml`),
      locals: { settings },
    }) as never;

  it("renders catalog, categories, products, pages, and escapes XML", async () => {
    mocks.countProducts.mockResolvedValue(2);
    mocks.listProducts.mockResolvedValue([
      { slug: "tee", created_at: "2026-12-02 11:00:00" },
      { slug: "cap" },
    ]);
    mocks.listCategories.mockResolvedValue([
      { slug: "hats", created_at: "2026-12-01 10:00:00", members_only: 1 },
      { slug: "hidden", created_at: "2026-12-01 10:00:00", robots_index: 0 },
    ]);
    mocks.listPublishedPages.mockResolvedValue([
      { slug: "about", updated_at: "2026-12-03 12:00:00" },
    ]);

    const res = await GET(ctx());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(
      "application/xml; charset=utf-8",
    );
    expect(res.headers.get("cache-control")).toBe(PUBLIC_CACHE_CONTROL);
    const body = await res.text();
    expect(body).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(body).toContain("<loc>https://request.example/</loc>");
    expect(body).toContain(
      "<loc>https://request.example/categories/hats</loc><lastmod>2026-12-01T10:00:00.000Z</lastmod>",
    );
    expect(body).not.toContain("/categories/hidden");
    expect(body).toContain(
      "<loc>https://request.example/products/tee</loc><lastmod>2026-12-02T11:00:00.000Z</lastmod>",
    );
    expect(body).toContain(
      "<loc>https://request.example/products/cap</loc></url>",
    );
    expect(body).toContain("<loc>https://request.example/pages/about</loc>");

    expect(mocks.countProducts).toHaveBeenCalledWith(testEnv.DB, {
      publicOnly: false,
    });
    expect(mocks.listProducts).toHaveBeenCalledWith(
      testEnv.DB,
      2,
      0,
      "created_at DESC",
      {
        publicOnly: false,
      },
    );
  });

  it("skips listing products when the count is zero", async () => {
    mocks.countProducts.mockResolvedValue(0);
    const res = await GET(ctx());
    expect(mocks.listProducts).not.toHaveBeenCalled();
    expect(await res.text()).toContain("<loc>https://request.example/</loc>");
  });

  it("applies selective member access and the home-page override", async () => {
    mocks.countProducts.mockResolvedValue(1);
    mocks.listProducts.mockResolvedValue([{ slug: "tee" }]);
    mocks.listCategories.mockResolvedValue([
      { slug: "public", members_only: 0 },
      { slug: "private", members_only: 1 },
    ]);
    const res = await GET(
      ctx({ memberAccessMode: "selective", homePage: "page:1" }),
    );
    const body = await res.text();
    expect(mocks.countProducts).toHaveBeenCalledWith(testEnv.DB, {
      publicOnly: true,
    });
    expect(mocks.listProducts).toHaveBeenCalledWith(
      testEnv.DB,
      1,
      0,
      "created_at DESC",
      {
        publicOnly: true,
      },
    );
    expect(body).toContain("<loc>https://request.example/products</loc>");
    expect(body).not.toContain("<loc>https://request.example/</loc>");
    expect(body).toContain("/categories/public");
    expect(body).not.toContain("/categories/private");
  });

  it("uses CANONICAL_ORIGIN when configured and fails closed on invalid values", async () => {
    testEnv.CANONICAL_ORIGIN = "https://canon.example/";
    const body = await (await GET(ctx())).text();
    expect(body).toContain("<loc>https://canon.example/</loc>");
    expect(body).not.toContain("https://request.example");

    testEnv.CANONICAL_ORIGIN = "https://canon.example/path";
    await expect(GET(ctx())).rejects.toThrow(/without a path/);
  });
});
