import { describe, it, expect } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { slugify, redirectedProductSlug, uniqueSlug } from "./slug";

type Prod = { id: number; slug: string; active?: number };
type Redirect = { old_slug: string; product_id: number };

function fakeD1(
  products: Prod[] = [],
  redirects: Redirect[] = [],
  options: { throwRedirectLookup?: boolean } = {},
) {
  const db = {
    prepare(sql: string) {
      let binds: unknown[] = [];
      return {
        bind(...args: unknown[]) {
          binds = args;
          return this;
        },
        async first() {
          if (sql.includes("FROM product_slug_redirects r")) {
            const oldSlug = binds[0] as string;
            const redirect = redirects.find((r) => r.old_slug === oldSlug);
            if (!redirect) return null;
            const prod = products.find((p) => p.id === redirect.product_id);
            return prod && prod.active !== 0 && prod.slug !== oldSlug
              ? { slug: prod.slug }
              : null;
          }
          if (sql.startsWith("SELECT id FROM products WHERE slug = ?")) {
            const candidate = binds[0] as string;
            const excludeId = sql.includes("AND id != ?")
              ? (binds[1] as number)
              : undefined;
            const prod = products.find(
              (p) => p.slug === candidate && p.id !== excludeId,
            );
            return prod ? { id: prod.id } : null;
          }
          if (sql.startsWith("SELECT product_id FROM product_slug_redirects")) {
            if (options.throwRedirectLookup) throw new Error("D1_ERROR");
            const oldSlug = binds[0] as string;
            const excludeId = binds[1] as number | null;
            const redirect = redirects.find(
              (r) =>
                r.old_slug === oldSlug &&
                (excludeId == null || r.product_id !== excludeId),
            );
            return redirect ? { product_id: redirect.product_id } : null;
          }
          return null;
        },
      };
    },
  } as unknown as D1Database;
  return db;
}

describe("slugify", () => {
  it("lowercases and dashes spaces", () => {
    expect(slugify("Sample Tee")).toBe("sample-tee");
  });

  it("strips punctuation and apostrophes", () => {
    expect(slugify("Mom's Best Mug!")).toBe("moms-best-mug");
  });

  it("collapses repeats and trims leading/trailing dashes", () => {
    expect(slugify("  Hello---World  ")).toBe("hello-world");
  });

  it("strips diacritics", () => {
    expect(slugify("Café Crème")).toBe("cafe-creme");
  });

  it('falls back to "product" for empty or symbol-only input', () => {
    expect(slugify("!!!")).toBe("product");
    expect(slugify("")).toBe("product");
  });

  it("caps length at 80 characters", () => {
    expect(slugify("a".repeat(200))).toHaveLength(80);
  });
});

describe("redirectedProductSlug", () => {
  it("returns the current slug of an active product", async () => {
    const db = fakeD1(
      [{ id: 5, slug: "new-tee", active: 1 }],
      [{ old_slug: "old-tee", product_id: 5 }],
    );
    expect(await redirectedProductSlug(db, "old-tee")).toBe("new-tee");
  });

  it("returns undefined for inactive or missing products and stale redirects", async () => {
    const inactive = fakeD1(
      [{ id: 5, slug: "new-tee", active: 0 }],
      [{ old_slug: "old-tee", product_id: 5 }],
    );
    expect(await redirectedProductSlug(inactive, "old-tee")).toBeUndefined();

    expect(
      await redirectedProductSlug(fakeD1([], []), "old-tee"),
    ).toBeUndefined();

    const sameSlug = fakeD1(
      [{ id: 5, slug: "same", active: 1 }],
      [{ old_slug: "same", product_id: 5 }],
    );
    expect(await redirectedProductSlug(sameSlug, "same")).toBeUndefined();
  });
});

describe("uniqueSlug", () => {
  it("returns the slugified base when free", async () => {
    expect(await uniqueSlug(fakeD1(), " Sample Tee ")).toBe("sample-tee");
  });

  it("appends -2, -3, … past taken slugs", async () => {
    const db = fakeD1([
      { id: 1, slug: "tee" },
      { id: 2, slug: "tee-2" },
    ]);
    expect(await uniqueSlug(db, "Tee")).toBe("tee-3");
  });

  it("does not collide with itself when excludeId is given", async () => {
    const db = fakeD1([{ id: 1, slug: "tee" }]);
    expect(await uniqueSlug(db, "Tee", 1)).toBe("tee");
  });

  it("skips old slugs that still redirect to another product", async () => {
    const db = fakeD1(
      [{ id: 5, slug: "new-tee" }],
      [{ old_slug: "tee", product_id: 5 }],
    );
    expect(await uniqueSlug(db, "tee")).toBe("tee-2");
  });

  it("lets a product reclaim its own old slug", async () => {
    const db = fakeD1(
      [{ id: 5, slug: "new-tee" }],
      [{ old_slug: "tee", product_id: 5 }],
    );
    expect(await uniqueSlug(db, "tee", 5)).toBe("tee");
  });

  it("treats a missing redirect table as no reservation", async () => {
    const db = fakeD1([], [], { throwRedirectLookup: true });
    expect(await uniqueSlug(db, "fresh")).toBe("fresh");
  });
});
