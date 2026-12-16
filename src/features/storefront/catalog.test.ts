import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { I18n } from "../../i18n/core";
import type { Product } from "../products/db";
import type { Category } from "../categories/db";

const mocks = vi.hoisted(() => ({
  countProducts: vi.fn(),
  listProducts: vi.fn(),
  listCategories: vi.fn(),
  childrenOf: vi.fn(),
  buildProductCard: vi.fn(
    (product: { id: number }, options: { priority: boolean }) => ({
      id: product.id,
      priority: options.priority,
    }),
  ),
  addCacheTags: vi.fn(),
  productCacheTags: vi.fn((ids: Array<string | null>) => [
    "products:" + ids.join(","),
  ]),
}));

vi.mock("../products/db", () => ({
  countProducts: mocks.countProducts,
  listProducts: mocks.listProducts,
}));
vi.mock("../categories/db", () => ({
  listCategories: mocks.listCategories,
  childrenOf: mocks.childrenOf,
}));
vi.mock("./productCard", () => ({ buildProductCard: mocks.buildProductCard }));
vi.mock("../cache/tags", () => ({
  addCacheTags: mocks.addCacheTags,
  productCacheTags: mocks.productCacheTags,
}));

import {
  buildPaginationModel,
  buildSortModel,
  loadCatalogPage,
} from "./catalog";

const i18n = {
  t: (key: string) => `<${key}>`,
} as unknown as I18n;

const db = {} as D1Database;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.countProducts.mockResolvedValue(0);
  mocks.listProducts.mockResolvedValue([]);
  mocks.listCategories.mockResolvedValue([]);
  mocks.childrenOf.mockReturnValue([]);
});

describe("buildSortModel", () => {
  it("marks the active sort and flips its direction on re-click", () => {
    const model = buildSortModel("/products", "newest", "desc", i18n);
    expect(model.options).toEqual([
      {
        label: "<catalog.sort.newest>",
        href: "/products?sort=newest&dir=asc",
        current: true,
        direction: "desc",
      },
      {
        label: "<catalog.sort.price>",
        href: "/products?sort=price&dir=asc",
        current: false,
        direction: null,
      },
      {
        label: "<catalog.sort.name>",
        href: "/products?sort=name&dir=asc",
        current: false,
        direction: null,
      },
    ]);
  });

  it("applies each inactive option's natural direction and keeps base path", () => {
    const model = buildSortModel("/", "price", "desc", i18n);
    expect(model.options[0]).toMatchObject({
      href: "/?sort=newest&dir=desc",
      current: false,
    });
    expect(model.options[1]).toMatchObject({
      href: "/?sort=price&dir=asc",
      current: true,
      direction: "desc",
    });
  });
});

describe("buildPaginationModel", () => {
  it("has no items and no links for a single page", () => {
    expect(buildPaginationModel("/products", 1, 1, "newest", "desc")).toEqual({
      page: 1,
      totalPages: 1,
      prevHref: null,
      nextHref: null,
      items: [],
    });
  });

  it("omits default sort/dir/page params from links", () => {
    const model = buildPaginationModel("/products", 2, 5, "newest", "desc");
    expect(model.prevHref).toBe("/products");
    expect(model.nextHref).toBe("/products?page=3");
  });

  it("keeps non-default sort/dir in links and builds a windowed page list", () => {
    const model = buildPaginationModel("/products", 5, 20, "price", "asc");
    expect(model.prevHref).toBe("/products?sort=price&dir=asc&page=4");
    expect(model.nextHref).toBe("/products?sort=price&dir=asc&page=6");
    expect(model.items).toEqual([
      {
        page: 1,
        href: "/products?sort=price&dir=asc",
        current: false,
      },
      { page: null, href: null, current: false },
      {
        page: 4,
        href: "/products?sort=price&dir=asc&page=4",
        current: false,
      },
      {
        page: 5,
        href: "/products?sort=price&dir=asc&page=5",
        current: true,
      },
      {
        page: 6,
        href: "/products?sort=price&dir=asc&page=6",
        current: false,
      },
      { page: null, href: null, current: false },
      {
        page: 20,
        href: "/products?sort=price&dir=asc&page=20",
        current: false,
      },
    ]);
  });

  it("handles the last page and avoids duplicate entries near the edges", () => {
    const last = buildPaginationModel("/", 20, 20, "newest", "desc");
    expect(last.nextHref).toBeNull();
    expect(last.prevHref).toBe("/?page=19");
    expect(last.items.map((i) => i.page)).toEqual([1, null, 19, 20]);

    const first = buildPaginationModel("/", 1, 5, "newest", "desc");
    expect(first.prevHref).toBeNull();
    expect(first.items.map((i) => i.page)).toEqual([1, 2, null, 5]);
  });
});

describe("loadCatalogPage", () => {
  const product = (id: number, publicId: string) =>
    ({ id, public_id: publicId, name: `P${id}` }) as Product;
  const category = (id: number, slug: string, membersOnly = 0) =>
    ({ id, name: slug, slug, members_only: membersOnly }) as Category;

  async function load(
    options: Partial<Parameters<typeof loadCatalogPage>[1]> = {},
  ) {
    const headers = new Headers();
    const model = await loadCatalogPage(db, {
      base: "/products",
      searchParams: new URLSearchParams("sort=price&dir=asc&page=2"),
      responseHeaders: headers,
      imageBaseUrl: "https://img.test",
      delivery: "cloudflare",
      currency: "GBP",
      eyebrow: "Shop",
      heading: "All products",
      i18n,
      ...options,
    });
    return { model, headers };
  }

  it("loads the requested page, tags cache, and builds cards with first-card priority", async () => {
    mocks.countProducts.mockResolvedValue(60); // 3 pages of 24
    mocks.listProducts.mockResolvedValue([
      product(1, "prod_aaaaaaaaaa"),
      product(2, "prod_bbbbbbbbbb"),
    ]);
    mocks.listCategories.mockResolvedValue([category(1, "hats")]);
    mocks.childrenOf.mockReturnValue([
      category(1, "hats"),
      category(2, "secret", 1),
    ]);

    const { model } = await load();

    expect(mocks.countProducts).toHaveBeenCalledWith(db, { publicOnly: false });
    expect(mocks.listProducts).toHaveBeenCalledWith(
      db,
      24,
      24,
      "price_cents ASC, id ASC",
      { publicOnly: false },
    );
    expect(mocks.addCacheTags).toHaveBeenCalledWith(expect.any(Headers), [
      "products:prod_aaaaaaaaaa,prod_bbbbbbbbbb",
    ]);
    expect(model.eyebrow).toBe("Shop");
    expect(model.heading).toBe("All products");
    expect(model.categories).toEqual([
      { text: "hats", href: "/categories/hats" },
      { text: "secret", href: "/categories/secret" },
    ]);
    expect(model.products).toEqual([
      { id: 1, priority: true },
      { id: 2, priority: false },
    ]);
    expect(model.sort.options[1]).toMatchObject({
      current: true,
      direction: "asc",
    });
    expect(model.pagination).toMatchObject({ page: 2, totalPages: 3 });
  });

  it("filters members-only categories and passes publicOnly to queries", async () => {
    mocks.childrenOf.mockReturnValue([
      category(1, "hats"),
      category(2, "secret", 1),
    ]);

    const { model } = await load({
      publicOnly: true,
      searchParams: new URLSearchParams(),
    });

    expect(mocks.countProducts).toHaveBeenCalledWith(db, { publicOnly: true });
    expect(mocks.listProducts).toHaveBeenCalledWith(
      db,
      24,
      0,
      "created_at DESC, id DESC",
      { publicOnly: true },
    );
    expect(model.categories).toEqual([
      { text: "hats", href: "/categories/hats" },
    ]);
  });
});
