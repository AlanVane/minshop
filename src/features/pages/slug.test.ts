import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { pageSlugify, uniquePageSlug } from "./slug";

function fakeD1(pages: Array<{ id: number; slug: string }> = []) {
  const db = {
    prepare(sql: string) {
      let binds: unknown[] = [];
      return {
        bind(...args: unknown[]) {
          binds = args;
          return this;
        },
        async first() {
          if (!sql.startsWith("SELECT id FROM pages WHERE slug = ?"))
            return null;
          const candidate = binds[0] as string;
          const excludeId = sql.includes("AND id != ?")
            ? (binds[1] as number)
            : undefined;
          const page = pages.find(
            (p) => p.slug === candidate && p.id !== excludeId,
          );
          return page ? { id: page.id } : null;
        },
      };
    },
  } as unknown as D1Database;
  return db;
}

describe("pageSlugify", () => {
  it("slugifies normal titles", () => {
    expect(pageSlugify("About Us")).toBe("about-us");
    expect(pageSlugify("Café Menu")).toBe("cafe-menu");
  });

  it('falls back to "page" for empty or symbol-only input', () => {
    expect(pageSlugify("")).toBe("page");
    expect(pageSlugify("!!!")).toBe("page");
  });

  it("keeps the product slug when the title actually says product", () => {
    expect(pageSlugify("Product")).toBe("product");
    expect(pageSlugify("Our Product Guide")).toBe("our-product-guide");
  });
});

describe("uniquePageSlug", () => {
  it("returns the base slug when free", async () => {
    expect(await uniquePageSlug(fakeD1(), "About")).toBe("about");
  });

  it("uses the page fallback when base slugifies to empty", async () => {
    expect(await uniquePageSlug(fakeD1(), "***")).toBe("page");
  });

  it("appends -2, -3, … until free", async () => {
    const db = fakeD1([
      { id: 1, slug: "about" },
      { id: 2, slug: "about-2" },
    ]);
    expect(await uniquePageSlug(db, "About")).toBe("about-3");
  });

  it("does not collide with itself when excludeId is given", async () => {
    const db = fakeD1([{ id: 1, slug: "about" }]);
    expect(await uniquePageSlug(db, "About", 1)).toBe("about");
  });
});
