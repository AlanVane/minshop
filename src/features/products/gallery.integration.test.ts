import { expect, it } from "vitest";
import { createMiniflare } from "../../../test/helpers/miniflare.ts";
import { deleteProductImageAndClearVariants } from "./db";

// The old delete path ran the gallery DELETE and the variant clear as two
// round trips: the DELETE committed first, so anything that interrupted the
// second call left variants pointing at an image that no longer existed. Both
// statements now travel in ONE batch, which D1 commits or rolls back together.
it("deletes a gallery image and clears variant references in one batch", async () => {
  const mf = createMiniflare();
  try {
    const db = await mf.getD1Database("DB");
    for (const sql of [
      "CREATE TABLE product_images (id INTEGER PRIMARY KEY, product_id INTEGER, image_key TEXT)",
      "CREATE TABLE product_variants (id INTEGER PRIMARY KEY, image_id INTEGER)",
      `INSERT INTO product_images (id, product_id, image_key) VALUES (7, 1, 'a'), (8, 1, 'b')`,
      "INSERT INTO product_variants (id, image_id) VALUES (1, 7), (2, 7), (3, 8)",
    ])
      await db.exec(sql);

    await deleteProductImageAndClearVariants(db, 7);

    const images = await db
      .prepare("SELECT id FROM product_images ORDER BY id")
      .all();
    expect(images.results).toEqual([{ id: 8 }]);
    // Both variants that referenced the deleted image lost the reference; the
    // one pointing at a different image is untouched.
    const variants = await db
      .prepare("SELECT id, image_id FROM product_variants ORDER BY id")
      .all();
    expect(variants.results).toEqual([
      { id: 1, image_id: null },
      { id: 2, image_id: null },
      { id: 3, image_id: 8 },
    ]);
  } finally {
    await mf.dispose();
  }
});

it("never issues the delete as a separate statement the clear could miss", async () => {
  // A db whose only write path is batch(): if the helper fell back to a
  // standalone run(), this stub would throw instead of clearing the reference.
  const batches: Array<Array<{ sql: string; params: unknown[] }>> = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => ({ sql, params }),
    }),
    batch: async (statements: Array<{ sql: string; params: unknown[] }>) => {
      batches.push(statements);
      return [];
    },
  };

  await deleteProductImageAndClearVariants(db as never, 42);

  expect(batches).toHaveLength(1);
  expect(batches[0].map(({ sql }) => sql)).toEqual([
    "DELETE FROM product_images WHERE id = ?",
    "UPDATE product_variants SET image_id = NULL WHERE image_id = ?",
  ]);
  expect(batches[0].map(({ params }) => params)).toEqual([[42], [42]]);
});
