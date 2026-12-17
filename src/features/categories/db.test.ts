import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  ancestors,
  buildTree,
  categoriesForProduct,
  categoriesForProducts,
  childrenOf,
  countProductsInCategory,
  createCategory,
  deleteCategory,
  descendantIds,
  flattenTree,
  getCategoriesByPublicIds,
  getCategory,
  getCategoryByPublicId,
  getCategoryBySlug,
  listCategories,
  productCounts,
  productsInCategory,
  productsInSharedCategories,
  relatedProducts,
  setProductCategories,
  updateCategory,
  type Category,
} from "./db";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO categories (id, name, slug, parent_id, public_id, members_only, robots_index)
        VALUES
          (1, 'Clothing', 'clothing', NULL, 'cat_aaaaaaaaaa', 0, 1),
          (2, 'Tops', 'tops', 1, 'cat_bbbbbbbbbb', 0, 1),
          (3, 'Tees', 'tees', 2, 'cat_cccccccccc', 0, 1),
          (4, 'Accessories', 'accessories', NULL, 'cat_dddddddddd', 0, 0),
          (5, 'Members', 'members', NULL, 'cat_eeeeeeeeee', 1, 1);
      INSERT INTO products (id, name, price_cents, active, stock, members_only, created_at)
        VALUES
          (10, 'Plain Tee', 1000, 1, 5, 0, '2026-01-01 10:00:00'),
          (11, 'Variant Tee', 1200, 1, 1, 0, '2026-01-02 10:00:00'),
          (12, 'Hidden Tee', 900, 0, 5, 0, '2026-01-03 10:00:00'),
          (13, 'Member Tee', 1500, 1, 2, 1, '2026-01-04 10:00:00'),
          (14, 'Cap', 800, 1, 3, 0, '2026-01-01 09:00:00'),
          (15, 'Member Cap', 900, 1, 3, 0, '2026-01-02 09:00:00');
      INSERT INTO product_variants (product_id, label, price_cents, stock, active)
        VALUES (11, 'Large', 1200, 4, 1);
      INSERT INTO product_categories (product_id, category_id)
        VALUES
          (10, 3), (11, 3), (12, 3), (13, 3), (14, 4), (15, 5), (15, 3);
      INSERT INTO category_slug_redirects (old_slug, category_id) VALUES ('old-tops', 2);
    `,
  });
}

describe("categories/db reads", () => {
  it("lists and looks up categories by id, slug, and public id", async () => {
    const fake = seeded();
    expect((await listCategories(fake.db)).map((c) => c.name)).toEqual([
      "Accessories",
      "Clothing",
      "Members",
      "Tees",
      "Tops",
    ]);
    expect((await getCategory(fake.db, 2))?.name).toBe("Tops");
    expect(await getCategory(fake.db, 999)).toBeNull();
    expect((await getCategoryBySlug(fake.db, "tees"))?.id).toBe(3);
    expect(await getCategoryBySlug(fake.db, "nope")).toBeNull();
    expect((await getCategoryByPublicId(fake.db, "cat_dddddddddd"))?.id).toBe(
      4,
    );
    expect(await getCategoryByPublicId(fake.db, "cat_missing000")).toBeNull();
    expect(
      (
        await getCategoriesByPublicIds(fake.db, [
          "cat_aaaaaaaaaa",
          "cat_dddddddddd",
        ])
      ).map((c) => c.id),
    ).toEqual([1, 4]);
    expect(await getCategoriesByPublicIds(fake.db, [])).toEqual([]);
    fake.close();
  });

  it("walks the category tree with recursive CTEs", async () => {
    const fake = seeded();
    expect((await descendantIds(fake.db, 1)).sort()).toEqual([1, 2, 3]);
    expect(await descendantIds(fake.db, 4)).toEqual([4]);
    expect(await descendantIds(fake.db, 999)).toEqual([]);

    const chain = await ancestors(fake.db, 3);
    expect(chain.map((c) => c.slug)).toEqual(["clothing", "tops", "tees"]);
    expect(
      chain.map((c) => (c as unknown as { depth?: number }).depth),
    ).toEqual([undefined, undefined, undefined]);
    expect(await ancestors(fake.db, 999)).toEqual([]);
    fake.close();
  });

  it("maps direct product counts and per-product categories", async () => {
    const fake = seeded();
    const counts = await productCounts(fake.db);
    expect(counts.get(3)).toBe(5);
    expect(counts.get(4)).toBe(1);
    expect(counts.get(999)).toBeUndefined();

    expect(
      (await categoriesForProduct(fake.db, 10)).map((c) => c.slug),
    ).toEqual(["tees"]);
    expect(await categoriesForProduct(fake.db, 999)).toEqual([]);

    const byProduct = await categoriesForProducts(fake.db, [
      10,
      14,
      10,
      999,
      1.5 as number,
    ]);
    expect(byProduct.get(10)?.map((c) => c.slug)).toEqual(["tees"]);
    expect(byProduct.get(14)?.map((c) => c.slug)).toEqual(["accessories"]);
    expect(byProduct.get(999)).toEqual([]);
    expect(byProduct.has(1)).toBe(false);
    expect((await categoriesForProducts(fake.db, [])).size).toBe(0);
    fake.close();
  });

  it("relatedProducts returns active peers sharing a category with stock applied", async () => {
    const fake = seeded();
    // Product 10 shares 'tees' with 11, 12(inactive), 13(member), 15(member cap).
    const products = await relatedProducts(fake.db, 10, 10);
    expect(products.map((p) => p.id).sort()).toEqual([11, 13, 15]);
    // Product 11 has variant stock 4 overriding product stock 1.
    const variantTee = products.find((p) => p.id === 11)!;
    expect(variantTee.stock).toBe(4);

    const publicOnly = await relatedProducts(fake.db, 10, 10, {
      publicOnly: true,
    });
    expect(publicOnly.map((p) => p.id).sort()).toEqual([11]);

    expect((await relatedProducts(fake.db, 10, 1)).length).toBe(1);
    expect(await relatedProducts(fake.db, 999)).toEqual([]);
    fake.close();
  });

  it("productsInSharedCategories handles empty inputs and exclusions", async () => {
    const fake = seeded();
    expect(await productsInSharedCategories(fake.db, [], 5)).toEqual([]);
    expect(await productsInSharedCategories(fake.db, [10], 0)).toEqual([]);

    const rows = await productsInSharedCategories(fake.db, [10, 14], 10);
    expect(rows.map((p) => p.id).sort()).toEqual([11, 13, 15]);
    const publicRows = await productsInSharedCategories(fake.db, [10, 14], 10, {
      publicOnly: true,
    });
    expect(publicRows.map((p) => p.id).sort()).toEqual([11]);
    expect((await productsInSharedCategories(fake.db, [10], 1)).length).toBe(1);
    fake.close();
  });

  it("productsInCategory includes descendants, distinct products, and visibility filters", async () => {
    const fake = seeded();
    const all = await productsInCategory(fake.db, 1, 10);
    expect(all.map((p) => p.id).sort()).toEqual([10, 11, 13, 15]);

    const publicOnly = await productsInCategory(
      fake.db,
      1,
      10,
      0,
      "created_at DESC",
      {
        publicOnly: true,
      },
    );
    expect(publicOnly.map((p) => p.id).sort()).toEqual([10, 11]);

    const paged = await productsInCategory(fake.db, 1, 1, 1);
    expect(paged).toHaveLength(1);
    expect(paged[0]!.stock).toBeDefined();
    expect(await productsInCategory(fake.db, 999, 10)).toEqual([]);

    expect(await countProductsInCategory(fake.db, 1)).toBe(4);
    expect(
      await countProductsInCategory(fake.db, 1, { publicOnly: true }),
    ).toBe(2);
    expect(await countProductsInCategory(fake.db, 999)).toBe(0);
    fake.close();
  });
});

describe("categories/db writes", () => {
  it("createCategory stores fields and generates a cat_ public id", async () => {
    const fake = createFakeD1();
    const id = await createCategory(fake.db, {
      name: "Hats",
      slug: "hats",
      parent_id: null,
      members_only: 1,
      robots_index: 0,
    });
    const row = await getCategory(fake.db, id);
    expect(row).toMatchObject({
      name: "Hats",
      slug: "hats",
      parent_id: null,
      members_only: 1,
      robots_index: 0,
    });
    expect(row?.public_id).toMatch(/^cat_[0-9abcdefghjkmnpqrstvwxyz]{10}$/);
    fake.close();
  });

  it("updateCategory updates every editable field", async () => {
    const fake = seeded();
    await updateCategory(fake.db, 2, {
      name: "Shirts",
      slug: "shirts",
      parent_id: null,
      members_only: 1,
      robots_index: 0,
    });
    expect(await getCategory(fake.db, 2)).toMatchObject({
      name: "Shirts",
      slug: "shirts",
      parent_id: null,
      members_only: 1,
      robots_index: 0,
    });
    fake.close();
  });

  it("deleteCategory reparents children, clears product links and redirects, then deletes", async () => {
    const fake = seeded();
    await deleteCategory(fake.db, 2);
    expect(await getCategory(fake.db, 2)).toBeNull();
    // Tees (3) moved up to Clothing (1).
    expect((await getCategory(fake.db, 3))?.parent_id).toBe(1);
    // Product links to deleted category are gone; other links survive.
    expect(
      await fake.db
        .prepare(
          "SELECT COUNT(*) AS n FROM product_categories WHERE category_id = 2",
        )
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    expect(
      await fake.db
        .prepare(
          "SELECT COUNT(*) AS n FROM category_slug_redirects WHERE category_id = 2",
        )
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    expect(
      await fake.db
        .prepare(
          "SELECT COUNT(*) AS n FROM product_categories WHERE category_id = 3",
        )
        .first<{ n: number }>(),
    ).toEqual({ n: 5 });
    // Missing id is a no-op.
    await deleteCategory(fake.db, 999);
    fake.close();
  });

  it("setProductCategories replaces links atomically", async () => {
    const fake = seeded();
    await setProductCategories(fake.db, 10, [1, 4, 4]);
    const rows = await fake.db
      .prepare(
        "SELECT category_id FROM product_categories WHERE product_id = 10 ORDER BY category_id",
      )
      .all<{ category_id: number }>();
    expect(rows.results.map((r) => r.category_id)).toEqual([1, 4]);

    await setProductCategories(fake.db, 10, []);
    expect(
      await fake.db
        .prepare(
          "SELECT COUNT(*) AS n FROM product_categories WHERE product_id = 10",
        )
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    fake.close();
  });
});

describe("categories/db fallbacks", () => {
  const emptyDb = () => {
    const stmt = {
      bind() {
        return stmt;
      },
      async all() {
        return {};
      },
      async first() {
        return null;
      },
    };
    return {
      prepare() {
        return stmt;
      },
    } as unknown as D1Database;
  };

  it("returns empty lists, maps, and zero counts when D1 omits results", async () => {
    const db = emptyDb();
    expect(await listCategories(db)).toEqual([]);
    expect(await getCategoriesByPublicIds(db, ["cat_0123456789"])).toEqual([]);
    expect(await descendantIds(db, 1)).toEqual([]);
    expect(await ancestors(db, 1)).toEqual([]);
    expect((await productCounts(db)).size).toBe(0);
    expect(await categoriesForProduct(db, 1)).toEqual([]);
    expect((await categoriesForProducts(db, [1])).get(1)).toEqual([]);
    expect(await relatedProducts(db, 1)).toEqual([]);
    expect(await productsInSharedCategories(db, [1], 4)).toEqual([]);
    expect(await productsInCategory(db, 1, 10)).toEqual([]);
    expect(await countProductsInCategory(db, 1)).toBe(0);
  });
});

describe("category tree helpers", () => {
  const cat = (
    id: number,
    name: string,
    parent_id: number | null,
  ): Category => ({
    id,
    name,
    slug: name.toLowerCase(),
    parent_id,
    public_id: `cat_${String(id).padStart(10, "a")}`,
    members_only: 0,
    robots_index: 1,
    created_at: "2026-01-01 00:00:00",
  });

  it("childrenOf filters direct children and sorts by name", () => {
    const cats = [
      cat(1, "Zed", null),
      cat(2, "Root A", null),
      cat(3, "Child B", 1),
      cat(4, "Child A", 1),
    ];
    expect(childrenOf(cats, null).map((c) => c.name)).toEqual([
      "Root A",
      "Zed",
    ]);
    expect(childrenOf(cats, 1).map((c) => c.name)).toEqual([
      "Child A",
      "Child B",
    ]);
    expect(childrenOf(cats, 999)).toEqual([]);
  });

  it("buildTree nests, sorts, assigns depths, and treats orphans as roots", () => {
    const roots = buildTree([
      cat(1, "Clothing", null),
      cat(3, "Tees", 2),
      cat(2, "Tops", 1),
      cat(4, "Orphan", 999),
      cat(5, "Hats", 1),
    ]);
    expect(roots.map((r) => r.name)).toEqual(["Clothing", "Orphan"]);
    expect(roots[0]!.depth).toBe(0);
    expect(roots[0]!.children.map((c) => c.name)).toEqual(["Hats", "Tops"]);
    expect(roots[0]!.children[1]!.depth).toBe(1);
    expect(roots[0]!.children[1]!.children.map((c) => c.name)).toEqual([
      "Tees",
    ]);
    expect(roots[0]!.children[1]!.children[0]!.depth).toBe(2);
  });

  it("flattenTree returns pre-order depth-tagged options", () => {
    const tree = buildTree([
      cat(1, "Clothing", null),
      cat(2, "Tops", 1),
      cat(3, "Tees", 2),
      cat(4, "Hats", 1),
    ]);
    expect(flattenTree(tree)).toEqual([
      {
        id: 1,
        public_id: "cat_aaaaaaaaa1",
        name: "Clothing",
        slug: "clothing",
        depth: 0,
      },
      {
        id: 4,
        public_id: "cat_aaaaaaaaa4",
        name: "Hats",
        slug: "hats",
        depth: 1,
      },
      {
        id: 2,
        public_id: "cat_aaaaaaaaa2",
        name: "Tops",
        slug: "tops",
        depth: 1,
      },
      {
        id: 3,
        public_id: "cat_aaaaaaaaa3",
        name: "Tees",
        slug: "tees",
        depth: 2,
      },
    ]);
  });
});
