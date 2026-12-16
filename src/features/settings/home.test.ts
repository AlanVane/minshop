import { describe, it, expect } from "vitest";
import {
  parseHomeTarget,
  serializeHomeTarget,
  DEFAULT_HOME,
  catalogPath,
  resolveHomePath,
  homeTargetIsValid,
} from "./home";

describe("parseHomeTarget", () => {
  it("defaults to the product list when unset", () => {
    expect(parseHomeTarget(null)).toEqual(DEFAULT_HOME);
    expect(parseHomeTarget(undefined)).toEqual(DEFAULT_HOME);
    expect(parseHomeTarget("")).toEqual(DEFAULT_HOME);
  });

  it("reads a page target", () => {
    expect(parseHomeTarget("page:7")).toEqual({ kind: "page", id: 7 });
  });

  it("reads a product target", () => {
    expect(parseHomeTarget("product:12")).toEqual({ kind: "product", id: 12 });
  });

  // Anything unparseable must land on the catalog rather than throwing: this
  // value decides what `/` renders, and an exception there takes the store down.
  it("falls back for an unknown kind", () => {
    expect(parseHomeTarget("category:3")).toEqual(DEFAULT_HOME);
  });

  it("falls back for a missing or non-numeric id", () => {
    expect(parseHomeTarget("page:")).toEqual(DEFAULT_HOME);
    expect(parseHomeTarget("page:abc")).toEqual(DEFAULT_HOME);
    expect(parseHomeTarget("page")).toEqual(DEFAULT_HOME);
  });

  it("falls back for ids that cannot be real rows", () => {
    expect(parseHomeTarget("page:0")).toEqual(DEFAULT_HOME);
    expect(parseHomeTarget("page:-4")).toEqual(DEFAULT_HOME);
    expect(parseHomeTarget("page:1.5")).toEqual(DEFAULT_HOME);
  });
});

describe("serializeHomeTarget", () => {
  it("stores the default as empty, so setSetting deletes the row", () => {
    expect(serializeHomeTarget({ kind: "products" })).toBe("");
  });

  it("round-trips a page and a product", () => {
    for (const target of [
      { kind: "page", id: 7 },
      { kind: "product", id: 12 },
    ] as const) {
      expect(parseHomeTarget(serializeHomeTarget(target))).toEqual(target);
    }
  });
});

describe("catalogPath", () => {
  it("is / while the home page is the catalog", () => {
    expect(catalogPath(null)).toBe("/");
    expect(catalogPath("")).toBe("/");
  });

  it("is /products once the home page has been taken over", () => {
    // Otherwise "back to shop" would send the shopper to the page or the single
    // product that replaced the catalog, not to the products.
    expect(catalogPath("page:1")).toBe("/products");
    expect(catalogPath("product:9")).toBe("/products");
  });
});

describe("resolveHomePath / homeTargetIsValid", () => {
  function fakeDb(rows: { pages?: string | null; products?: string | null }) {
    const queries: Array<{ sql: string; binds: unknown[] }> = [];
    const db = {
      prepare(sql: string) {
        const q = { sql, binds: [] as unknown[] };
        queries.push(q);
        return {
          bind(...args: unknown[]) {
            q.binds = args;
            return this;
          },
          async first() {
            if (sql.includes("FROM pages")) {
              return rows.pages ? { slug: rows.pages } : null;
            }
            if (sql.includes("FROM products")) {
              return rows.products ? { slug: rows.products } : null;
            }
            return null;
          },
        };
      },
    } as never;
    return { db, queries };
  }

  it("returns null for the catalog default or an invalid value without querying", async () => {
    const { db, queries } = fakeDb({});
    expect(await resolveHomePath(db, null)).toBeNull();
    expect(await resolveHomePath(db, "")).toBeNull();
    expect(await resolveHomePath(db, "bogus:1")).toBeNull();
    expect(queries).toEqual([]);
  });

  it("resolves a published page and an active product to their public URLs", async () => {
    const page = fakeDb({ pages: "about" });
    expect(await resolveHomePath(page.db, "page:7")).toBe("/pages/about");
    expect(page.queries[0]!.binds).toEqual([7]);
    expect(page.queries[0]!.sql).toContain("published = 1");

    const product = fakeDb({ products: "sample-tee" });
    expect(await resolveHomePath(product.db, "product:12")).toBe(
      "/products/sample-tee",
    );
    expect(product.queries[0]!.binds).toEqual([12]);
    expect(product.queries[0]!.sql).toContain("active = 1");
  });

  it("falls back to the catalog when the target is missing or hidden", async () => {
    const { db } = fakeDb({ pages: null, products: null });
    expect(await resolveHomePath(db, "page:7")).toBeNull();
    expect(await resolveHomePath(db, "product:12")).toBeNull();
  });

  it("validates submitted targets against the same visibility rules", async () => {
    const visible = fakeDb({ pages: "about", products: "tee" });
    expect(await homeTargetIsValid(visible.db, "")).toBe(true);
    expect(await homeTargetIsValid(visible.db, "page:1")).toBe(true);
    expect(await homeTargetIsValid(visible.db, "product:2")).toBe(true);

    const hidden = fakeDb({ pages: null, products: null });
    expect(await homeTargetIsValid(hidden.db, "page:1")).toBe(false);
    expect(await homeTargetIsValid(hidden.db, "product:2")).toBe(false);
    expect(await homeTargetIsValid(hidden.db, "nonsense")).toBe(false);
  });
});
