import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { redirectedCategorySlug, uniqueCategorySlug } from "./slug";

type Cat = { id: number; slug: string };
type Redirect = { old_slug: string; category_id: number };

function fakeD1(
  categories: Cat[] = [],
  redirects: Redirect[] = [],
  options: { throwRedirectLookup?: boolean } = {},
) {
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
          if (sql.includes("FROM category_slug_redirects r")) {
            // redirectedCategorySlug: join to categories, current slug differs.
            const oldSlug = q.binds[0] as string;
            const redirect = redirects.find((r) => r.old_slug === oldSlug);
            if (!redirect) return null;
            const cat = categories.find((c) => c.id === redirect.category_id);
            return cat && cat.slug !== oldSlug ? { slug: cat.slug } : null;
          }
          if (sql.startsWith("SELECT id FROM categories WHERE slug = ?")) {
            const candidate = q.binds[0] as string;
            const excludeId = sql.includes("AND id != ?")
              ? (q.binds[1] as number)
              : undefined;
            const cat = categories.find(
              (c) => c.slug === candidate && c.id !== excludeId,
            );
            return cat ? { id: cat.id } : null;
          }
          if (
            sql.startsWith("SELECT category_id FROM category_slug_redirects")
          ) {
            if (options.throwRedirectLookup) throw new Error("D1_ERROR");
            const oldSlug = q.binds[0] as string;
            const excludeId = q.binds[1] as number | null;
            const redirect = redirects.find(
              (r) =>
                r.old_slug === oldSlug &&
                (excludeId == null || r.category_id !== excludeId),
            );
            return redirect ? { category_id: redirect.category_id } : null;
          }
          return null;
        },
      };
    },
  } as unknown as D1Database;
  return { db, queries };
}

describe("redirectedCategorySlug", () => {
  it("returns the current slug for an old slug", async () => {
    const { db } = fakeD1(
      [{ id: 5, slug: "new-hats" }],
      [{ old_slug: "old-hats", category_id: 5 }],
    );
    expect(await redirectedCategorySlug(db, "old-hats")).toBe("new-hats");
  });

  it("returns undefined when no redirect exists", async () => {
    const { db } = fakeD1([], []);
    expect(await redirectedCategorySlug(db, "missing")).toBeUndefined();
  });

  it("returns undefined when the category was deleted", async () => {
    const { db } = fakeD1([], [{ old_slug: "old", category_id: 9 }]);
    expect(await redirectedCategorySlug(db, "old")).toBeUndefined();
  });

  it("returns undefined when the category still owns that slug", async () => {
    const { db } = fakeD1(
      [{ id: 5, slug: "same" }],
      [{ old_slug: "same", category_id: 5 }],
    );
    expect(await redirectedCategorySlug(db, "same")).toBeUndefined();
  });
});

describe("uniqueCategorySlug", () => {
  it("slugifies the base and returns it when free", async () => {
    const { db } = fakeD1();
    expect(await uniqueCategorySlug(db, " My Hats! ")).toBe("my-hats");
  });

  it("appends -2, -3, … until a free slug is found", async () => {
    const { db } = fakeD1([
      { id: 1, slug: "hats" },
      { id: 2, slug: "hats-2" },
    ]);
    expect(await uniqueCategorySlug(db, "Hats")).toBe("hats-3");
  });

  it("does not collide with itself when excludeId is given", async () => {
    const { db } = fakeD1([{ id: 1, slug: "hats" }]);
    expect(await uniqueCategorySlug(db, "Hats", 1)).toBe("hats");
  });

  it("skips old slugs that still redirect to another category", async () => {
    const { db } = fakeD1(
      [{ id: 5, slug: "new-hats" }],
      [{ old_slug: "hats", category_id: 5 }],
    );
    expect(await uniqueCategorySlug(db, "hats")).toBe("hats-2");
  });

  it("lets a category reclaim its own old slug", async () => {
    const { db } = fakeD1(
      [{ id: 5, slug: "new-hats" }],
      [{ old_slug: "hats", category_id: 5 }],
    );
    expect(await uniqueCategorySlug(db, "hats", 5)).toBe("hats");
  });

  it("treats a missing redirect table as no reservation", async () => {
    const { db } = fakeD1([], [], { throwRedirectLookup: true });
    expect(await uniqueCategorySlug(db, "fresh")).toBe("fresh");
  });
});
