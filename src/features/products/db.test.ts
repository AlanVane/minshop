import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  addProductImage,
  countAllProducts,
  countProducts,
  createProduct,
  deleteProduct,
  deleteProductImageAndClearVariants,
  getProduct,
  getProductByPublicId,
  getProductBySlug,
  getProductImage,
  getProductsByIds,
  getProductsByPublicIds,
  listAllProducts,
  listProductImages,
  listProducts,
  listProductsAfterId,
  lowStockProducts,
  makeImagePrimary,
  moveProductImage,
  parseRelatedIds,
  productUpdateStatement,
  reorderProductImages,
  replaceProductImageKey,
  setPrimaryImage,
  setProductFile,
  setProductImageAlt,
  setRelatedIds,
  syncPrimaryImage,
  updateProduct,
  type ProductInput,
} from "./db";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO categories (id, name, slug, members_only) VALUES (1, 'Members', 'members', 1), (2, 'Public', 'public', 0);
      INSERT INTO products (id, public_id, name, slug, price_cents, stock, active, members_only, created_at, updated_at)
        VALUES
          (1, 'prod_aaaaaaaaaa', 'Alpha Tee', 'alpha-tee', 1000, 5, 1, 0, '2026-01-01 10:00:00', '2026-01-01 10:00:00.000'),
          (2, 'prod_bbbbbbbbbb', 'Beta Cap', 'beta-cap', 800, 1, 1, 0, '2026-01-03 10:00:00', '2026-01-03 10:00:00.000'),
          (3, 'prod_cccccccccc', 'Hidden', 'hidden', 900, 2, 1, 1, '2026-01-02 10:00:00', '2026-01-02 10:00:00.000'),
          (4, 'prod_dddddddddd', 'Draft', 'draft', 700, 4, 0, 0, '2026-01-04 10:00:00', '2026-01-04 10:00:00.000'),
          (5, 'prod_eeeeeeeeee', 'Member Cat Item', 'member-cat', 600, 3, 1, 0, '2026-01-05 10:00:00', '2026-01-05 10:00:00.000');
      INSERT INTO product_categories (product_id, category_id) VALUES (1, 2), (3, 2), (5, 1);
      INSERT INTO product_variants (id, product_id, label, price_cents, stock, active, public_id)
        VALUES (10, 2, 'Large', 800, 7, 1, 'var_aaaaaaaaaa'), (11, 2, 'Old', 800, 50, 0, 'var_bbbbbbbbbb');
      INSERT INTO orders (id, public_id, amount_total_cents, status)
        VALUES (1, 'ord_paid', 1000, 'paid'), (2, 'ord_refunded', 1000, 'refunded'), (3, 'ord_pending', 1000, 'pending');
      INSERT INTO order_items (order_id, product_id, name, price_cents, quantity)
        VALUES (1, 1, 'Alpha Tee', 1000, 2), (1, 2, 'Beta Cap', 800, 1), (2, 1, 'Alpha Tee', 1000, 5), (3, 1, 'Alpha Tee', 1000, 9);
      INSERT INTO product_images (id, product_id, image_key, position, alt, public_id)
        VALUES (1, 1, 'media/a.png', 0, NULL, 'pimg_aaaaaaaaaa'), (2, 1, 'media/b.png', 1, 'second', 'pimg_bbbbbbbbbb'),
               (3, 2, 'media/c.png', 0, NULL, 'pimg_cccccccccc');
      INSERT INTO product_variants (id, product_id, label, price_cents, stock, active, public_id, image_id)
        VALUES (12, 1, 'Img variant', 1000, 1, 1, 'var_cccccccccc', 1);
    `,
  });
}

const input = (overrides: Partial<ProductInput> = {}): ProductInput => ({
  name: "New Product",
  slug: "new-product",
  description: "A thing",
  price_cents: 1500,
  stock: 4,
  active: 1,
  weight_grams: 250,
  requires_shipping: 1,
  hs_code: null,
  country_of_origin: null,
  customs_description: null,
  members_only: 0,
  image_key: "media/new.png",
  ...overrides,
});

describe("product listing and counts", () => {
  it("listProducts pages active products with variant-aware stock and visibility", async () => {
    const fake = seeded();
    const all = await listProducts(fake.db, 10);
    expect(all.map((p) => p.id)).toEqual([5, 2, 3, 1]); // created_at DESC
    expect(all.find((p) => p.id === 2)?.stock).toBe(7); // active variant sum overrides base
    expect(
      (await listProducts(fake.db, 2, 1, "name ASC")).map((p) => p.name),
    ).toEqual(["Beta Cap", "Hidden"]);

    const publicOnly = await listProducts(fake.db, 10, 0, "created_at DESC", {
      publicOnly: true,
    });
    expect(publicOnly.map((p) => p.id).sort()).toEqual([1, 2]);
    fake.close();
  });

  it("countProducts respects active and publicOnly filters", async () => {
    const fake = seeded();
    await expect(countProducts(fake.db)).resolves.toBe(4);
    await expect(countProducts(fake.db, { publicOnly: true })).resolves.toBe(2);
    fake.close();
  });

  it("listAllProducts includes inactive rows, computes paid sales, and applies filters", async () => {
    const fake = seeded();
    const rows = await listAllProducts(fake.db, 10, 0, "id ASC");
    expect(rows.map((p) => p.id)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.find((p) => p.id === 1)?.sold).toBe(2); // paid only, not refunded/pending
    expect(rows.find((p) => p.id === 4)?.sold).toBe(0);

    const filtered = await listAllProducts(fake.db, 10, 0, "id ASC", {
      where: "WHERE p.active = ?",
      params: ["0"],
    });
    expect(filtered.map((p) => p.id)).toEqual([4]);
    await expect(
      countAllProducts(fake.db, { where: "WHERE p.active = ?", params: ["0"] }),
    ).resolves.toBe(1);
    await expect(countAllProducts(fake.db)).resolves.toBe(5);
    fake.close();
  });

  it("listProductsAfterId walks by id keyset", async () => {
    const fake = seeded();
    const first = await listProductsAfterId(fake.db, 0, 2);
    expect(first.map((p) => p.id)).toEqual([1, 2]);
    const next = await listProductsAfterId(fake.db, 2, 10);
    expect(next.map((p) => p.id)).toEqual([3, 4, 5]);
    fake.close();
  });

  it("getProductsByIds preserves requested order, filters ids, and honors flags", async () => {
    const fake = seeded();
    expect(await getProductsByIds(fake.db, [])).toEqual([]);
    const rows = await getProductsByIds(fake.db, [2, 999, 1, 2, 0, -1, 1.5]);
    expect(rows.map((p) => p.id)).toEqual([2, 1]);
    expect(rows[0]!.stock).toBe(7); // available_stock mapped onto stock

    expect((await getProductsByIds(fake.db, [4])).length).toBe(0); // activeOnly default
    expect(
      (await getProductsByIds(fake.db, [4], { activeOnly: false })).map(
        (p) => p.id,
      ),
    ).toEqual([4]);
    expect(
      (
        await getProductsByIds(fake.db, [1, 3, 4, 5], {
          activeOnly: false,
          publicOnly: true,
        })
      ).map((p) => p.id),
    ).toEqual([1, 4]);
    fake.close();
  });

  it("getProductsByPublicIds returns only active products", async () => {
    const fake = seeded();
    expect(await getProductsByPublicIds(fake.db, [])).toEqual([]);
    const rows = await getProductsByPublicIds(fake.db, [
      "prod_aaaaaaaaaa",
      "prod_dddddddddd",
      "prod_missing000",
    ]);
    expect(rows.map((p) => p.id)).toEqual([1]);
    fake.close();
  });

  it("getProduct, public-id, and slug lookups", async () => {
    const fake = seeded();
    expect((await getProduct(fake.db, 1))?.name).toBe("Alpha Tee");
    expect(await getProduct(fake.db, 999)).toBeNull();
    expect((await getProductByPublicId(fake.db, "prod_bbbbbbbbbb"))?.id).toBe(
      2,
    );
    expect(await getProductByPublicId(fake.db, "prod_missing000")).toBeNull();
    expect((await getProductBySlug(fake.db, "beta-cap"))?.id).toBe(2);
    expect(await getProductBySlug(fake.db, "none")).toBeNull();
    fake.close();
  });

  it("lowStockProducts lists active products at/below threshold sorted by available stock then name", async () => {
    const fake = seeded();
    const low = await lowStockProducts(fake.db, 5);
    // Product 1's active variant stock (1) overrides its base stock (5).
    expect(low.map((p) => p.id)).toEqual([1, 3, 5]);
    expect(low.map((p) => p.stock)).toEqual([1, 2, 3]);
    expect((await lowStockProducts(fake.db, 5, 2)).map((p) => p.id)).toEqual([
      1, 3,
    ]);
    expect(await lowStockProducts(fake.db, 0)).toEqual([]);
    fake.close();
  });
});

describe("related ids", () => {
  it("parseRelatedIds handles null, invalid JSON, non-arrays, and filtering", () => {
    expect(parseRelatedIds(null)).toBeNull();
    expect(parseRelatedIds("not json")).toBeNull();
    expect(parseRelatedIds("{}")).toBeNull();
    expect(parseRelatedIds("[]")).toEqual([]);
    expect(parseRelatedIds('[1,"x",0,-2,3.5,4]')).toEqual([1, 4]);
  });

  it("setRelatedIds writes a JSON id list", async () => {
    const fake = seeded();
    await setRelatedIds(fake.db, 1, [2, 3]);
    expect((await getProduct(fake.db, 1))?.related_ids).toBe("[2,3]");
    fake.close();
  });
});

describe("product image gallery", () => {
  it("listProductImages is ordered and addProductImage appends with generated id", async () => {
    const fake = seeded();
    expect((await listProductImages(fake.db, 1)).map((i) => i.id)).toEqual([
      1, 2,
    ]);
    await addProductImage(fake.db, 1, "media/new.png");
    const images = await listProductImages(fake.db, 1);
    expect(images.map((i) => i.position)).toEqual([0, 1, 2]);
    expect(images[2]).toMatchObject({
      image_key: "media/new.png",
      position: 2,
    });
    expect(images[2]!.public_id).toMatch(/^pimg_/);
    fake.close();
  });

  it("deleteProductImageAndClearVariants deletes the row and detaches variants atomically", async () => {
    const fake = seeded();
    await deleteProductImageAndClearVariants(fake.db, 1);
    expect(await getProductImage(fake.db, 1)).toBeNull();
    expect(
      await fake.db
        .prepare("SELECT image_id FROM product_variants WHERE id = 12")
        .first(),
    ).toEqual({ image_id: null });
    fake.close();
  });

  it("replaceProductImageKey, setProductImageAlt, and setPrimaryImage update matching rows", async () => {
    const fake = seeded();
    await replaceProductImageKey(fake.db, 1, "media/a.png", "media/a2.png");
    expect((await getProductImage(fake.db, 1))?.image_key).toBe("media/a2.png");
    await replaceProductImageKey(fake.db, 2, "media/a2.png", "media/other.png");
    expect((await getProductImage(fake.db, 1))?.image_key).toBe("media/a2.png");

    await setProductImageAlt(fake.db, 1, "  Hero shot  ");
    expect((await getProductImage(fake.db, 1))?.alt).toBe("Hero shot");
    await setProductImageAlt(fake.db, 1, "   ");
    expect((await getProductImage(fake.db, 1))?.alt).toBeNull();

    await setPrimaryImage(fake.db, 1, null);
    expect((await getProduct(fake.db, 1))?.image_key).toBeNull();
    await setPrimaryImage(fake.db, 1, "media/b.png");
    expect((await getProduct(fake.db, 1))?.image_key).toBe("media/b.png");
    fake.close();
  });

  it("moveProductImage swaps positions with neighbor and no-ops at edges/missing", async () => {
    const fake = seeded();
    await moveProductImage(fake.db, 2, "up");
    expect((await listProductImages(fake.db, 1)).map((i) => i.id)).toEqual([
      2, 1,
    ]);
    await moveProductImage(fake.db, 2, "up"); // already top
    expect((await listProductImages(fake.db, 1)).map((i) => i.id)).toEqual([
      2, 1,
    ]);
    await moveProductImage(fake.db, 1, "up");
    expect((await listProductImages(fake.db, 1)).map((i) => i.id)).toEqual([
      1, 2,
    ]);
    await moveProductImage(fake.db, 1, "down"); // moves back below 2
    expect((await listProductImages(fake.db, 1)).map((i) => i.id)).toEqual([
      2, 1,
    ]);
    await moveProductImage(fake.db, 999, "up");
    fake.close();
  });

  it("reorderProductImages filters foreign/missing ids and positions in order", async () => {
    const fake = seeded();
    await reorderProductImages(fake.db, 1, [3, 2, 999, 1]);
    const images = await listProductImages(fake.db, 1);
    expect(images.map((i) => i.id)).toEqual([2, 1]);
    expect(images.map((i) => i.position)).toEqual([0, 1]);

    // No valid ids → no-op.
    await reorderProductImages(fake.db, 1, [3, 999, 3]);
    expect((await listProductImages(fake.db, 1)).map((i) => i.id)).toEqual([
      2, 1,
    ]);
    fake.close();
  });

  it("syncPrimaryImage and makeImagePrimary keep the product thumbnail aligned with gallery order", async () => {
    const fake = seeded();
    await setPrimaryImage(fake.db, 1, "stale.png");
    await makeImagePrimary(fake.db, 1, 2);
    const images = await listProductImages(fake.db, 1);
    expect(images.map((i) => i.id)).toEqual([2, 1]);
    expect((await getProduct(fake.db, 1))?.image_key).toBe("media/b.png");

    // makeImagePrimary with an image not in the gallery just runs sync.
    await makeImagePrimary(fake.db, 1, 999);
    expect((await getProduct(fake.db, 1))?.image_key).toBe("media/b.png");
    await syncPrimaryImage(fake.db, 3); // no images
    expect((await getProduct(fake.db, 3))?.image_key).toBeNull();
    fake.close();
  });
});

describe("product fallback branches", () => {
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
      async run() {
        return {};
      },
    };
    return { prepare: () => stmt } as unknown as D1Database;
  };

  it("returns empty results and zero counts when D1 omits them", async () => {
    const db = emptyDb();
    expect(await listProducts(db, 10)).toEqual([]);
    expect(await countProducts(db)).toBe(0);
    expect(await listAllProducts(db, 10, 0)).toEqual([]);
    expect(await countAllProducts(db)).toBe(0);
    expect(await listProductsAfterId(db, 0, 10)).toEqual([]);
    expect(await getProductsByIds(db, [1])).toEqual([]);
    expect(await getProductsByPublicIds(db, ["prod_0123456789"])).toEqual([]);
    expect(await lowStockProducts(db, 5)).toEqual([]);
    expect(await listProductImages(db, 1)).toEqual([]);
    await expect(
      addProductImage(db, 1, "media/new.png"),
    ).resolves.toBeUndefined();
    await expect(updateProduct(db, 1, { name: "Updated" })).resolves.toBe(
      false,
    );
  });
});

describe("product writes", () => {
  it("createProduct persists every scalar field with generated public id and updated_at", async () => {
    const fake = createFakeD1();
    const id = await createProduct(fake.db, input());
    const row = await getProduct(fake.db, id);
    expect(row).toMatchObject({
      name: "New Product",
      slug: "new-product",
      description: "A thing",
      price_cents: 1500,
      image_key: "media/new.png",
      stock: 4,
      active: 1,
      weight_grams: 250,
      requires_shipping: 1,
      members_only: 0,
    });
    expect(row?.public_id).toMatch(/^prod_/);
    expect(row?.updated_at).toBeTruthy();
    fake.close();
  });

  it("productUpdateStatement builds partial updates and optional optimistic guard", () => {
    expect(productUpdateStatement(1, {})).toBeNull();
    expect(productUpdateStatement(1, { name: "X", stock: 3 })).toMatchObject({
      params: ["X", 3, 1],
    });
    const stmt = productUpdateStatement(5, { name: "X" }, null);
    expect(stmt!.sql).toContain("AND updated_at IS ?");
    expect(stmt!.params).toEqual(["X", 5, null]);
    const guarded = productUpdateStatement(
      5,
      { active: 0 },
      "2026-01-01 10:00:00.000",
    );
    expect(guarded!.sql).toContain("active = ?");
    expect(guarded!.params).toEqual([0, 5, "2026-01-01 10:00:00.000"]);
    expect(productUpdateStatement(5, { description: null })!.params).toEqual([
      null,
      5,
    ]);
  });

  it("updateProduct applies partial patches and enforces expectedUpdatedAt", async () => {
    const fake = seeded();
    expect(await updateProduct(fake.db, 1, {})).toBe(false);
    expect(await updateProduct(fake.db, 1, { name: "Renamed" })).toBe(true);
    expect(await getProduct(fake.db, 1)).toMatchObject({
      name: "Renamed",
      stock: 5,
    });

    // Concurrency guard: stale version fails, current version succeeds.
    const current = (await getProduct(fake.db, 1))!.updated_at!;
    expect(await updateProduct(fake.db, 1, { stock: 9 }, "stale")).toBe(false);
    expect((await getProduct(fake.db, 1))?.stock).toBe(5);
    expect(await updateProduct(fake.db, 1, { stock: 9 }, current)).toBe(true);
    expect((await getProduct(fake.db, 1))?.stock).toBe(9);
    fake.close();
  });

  it("setProductFile sets and clears deliverable fields", async () => {
    const fake = seeded();
    await setProductFile(fake.db, 1, {
      key: "digital/zine.pdf",
      name: "zine.pdf",
      mime: "application/pdf",
      size: 1234,
    });
    expect(await getProduct(fake.db, 1)).toMatchObject({
      file_key: "digital/zine.pdf",
      file_name: "zine.pdf",
      file_mime: "application/pdf",
      file_size_bytes: 1234,
    });
    await setProductFile(fake.db, 1, null);
    expect(await getProduct(fake.db, 1)).toMatchObject({
      file_key: null,
      file_name: null,
      file_mime: null,
      file_size_bytes: null,
    });
    fake.close();
  });

  it("deleteProduct removes associations, images, slug redirects, and the row", async () => {
    const fake = seeded();
    await fake.db
      .prepare(
        "INSERT INTO products (id, public_id, name, slug, price_cents) VALUES (9, 'prod_ffffffffff', 'Disposable', 'disposable', 100)",
      )
      .run();
    await fake.db
      .prepare(
        "INSERT INTO product_categories (product_id, category_id) VALUES (9, 2)",
      )
      .run();
    await fake.db
      .prepare(
        "INSERT INTO product_images (id, product_id, image_key, position, public_id) VALUES (9, 9, 'media/z.png', 0, 'pimg_dddddddddd')",
      )
      .run();
    await fake.db
      .prepare(
        "INSERT INTO product_slug_redirects (old_slug, product_id) VALUES ('old-disposable', 9)",
      )
      .run();
    await deleteProduct(fake.db, 9);
    expect(await getProduct(fake.db, 9)).toBeNull();
    for (const table of [
      "product_categories",
      "product_images",
      "product_slug_redirects",
    ]) {
      const row = await fake.db
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE product_id = 9`)
        .first<{ n: number }>();
      expect(row?.n).toBe(0);
    }
    expect(await getProduct(fake.db, 2)).not.toBeNull();
    fake.close();
  });
});
