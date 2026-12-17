import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  attachMediaToProduct,
  countMedia,
  createMediaRecord,
  deleteMediaRecord,
  findMediaByKeys,
  getMedia,
  getMediaByKey,
  getMediaByPublicId,
  listMedia,
  MEDIA_PAGE_SIZE,
  pageImageDimensions,
  pageMediaClaimStatements,
  replaceProductImageFromMedia,
  restoreMedia,
  setLogoFromMedia,
  syncPageMedia,
  trashMedia,
} from "./db";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO media (id, image_key, original_name, mime_type, size_bytes, width, height, public_id, trashed_at, created_at)
        VALUES
          (1, 'media/a.png', 'a.png', 'image/png', 100, 800, 600, 'med_aaaaaaaaaa', NULL, '2026-01-01 10:00:00'),
          (2, 'media/b.png', 'b.png', 'image/png', 200, NULL, NULL, 'med_bbbbbbbbbb', NULL, '2026-01-02 10:00:00'),
          (3, 'media/c.png', 'c.png', 'image/png', 300, 100, 100, 'med_cccccccccc', '2026-01-03 10:00:00', '2026-01-03 10:00:00');
      INSERT INTO products (id, name, price_cents, image_key) VALUES (1, 'Tee', 1000, 'media/b.png'), (2, 'Cap', 500, NULL);
      INSERT INTO product_images (id, product_id, image_key, position, public_id)
        VALUES (1, 2, 'media/a.png', 0, 'pimg_aaaaaaaaaa');
      INSERT INTO pages (id, title, slug) VALUES (1, 'About', 'about');
      INSERT INTO page_media (page_id, media_id) VALUES (1, 1);
      INSERT INTO settings (key, value) VALUES ('logo_image_key', 'media/a.png');
    `,
  });
}

describe("media/db reads", () => {
  it("looks up media by id, key, and public id", async () => {
    const fake = seeded();
    expect((await getMedia(fake.db, 1))?.image_key).toBe("media/a.png");
    expect(await getMedia(fake.db, 999)).toBeNull();
    expect((await getMediaByKey(fake.db, "media/b.png"))?.id).toBe(2);
    expect(await getMediaByKey(fake.db, "missing")).toBeNull();
    expect((await getMediaByPublicId(fake.db, "med_cccccccccc"))?.id).toBe(3);
    expect(await getMediaByPublicId(fake.db, "med_missing000")).toBeNull();
    fake.close();
  });

  it("lists and counts active vs trashed media newest first", async () => {
    const fake = seeded();
    expect(
      (await listMedia(fake.db, MEDIA_PAGE_SIZE, 0)).map((m) => m.id),
    ).toEqual([2, 1]);
    expect((await listMedia(fake.db, 1, 1)).map((m) => m.id)).toEqual([1]);
    expect(
      (await listMedia(fake.db, 10, 0, { trashed: true })).map((m) => m.id),
    ).toEqual([3]);
    await expect(countMedia(fake.db)).resolves.toBe(2);
    await expect(countMedia(fake.db, { trashed: true })).resolves.toBe(1);
    fake.close();
  });

  it("findMediaByKeys returns [] for no keys and resolves across chunks", async () => {
    const fake = seeded();
    expect(await findMediaByKeys(fake.db, [])).toEqual([]);
    expect(
      (await findMediaByKeys(fake.db, ["media/a.png", "media/c.png"]))
        .map((m) => m.id)
        .sort(),
    ).toEqual([1, 3]);
    const many = [
      "media/a.png",
      ...Array.from({ length: 95 }, (_, i) => `media/missing-${i}.png`),
    ];
    expect((await findMediaByKeys(fake.db, many)).map((m) => m.id)).toEqual([
      1,
    ]);
    fake.close();
  });

  it("pageImageDimensions returns only fully dimensioned media claimed by the page", async () => {
    const fake = seeded();
    await fake.db
      .prepare("INSERT INTO page_media (page_id, media_id) VALUES (1, 2)")
      .run();
    const dims = await pageImageDimensions(fake.db, 1);
    expect(dims.get("media/a.png")).toEqual({ width: 800, height: 600 });
    expect(dims.has("media/b.png")).toBe(false);
    expect((await pageImageDimensions(fake.db, 999)).size).toBe(0);
    fake.close();
  });
});

describe("media/db status changes", () => {
  it("trashMedia and restoreMedia are guarded and idempotent", async () => {
    const fake = seeded();
    await expect(trashMedia(fake.db, 1)).resolves.toBe(true);
    expect((await getMedia(fake.db, 1))?.trashed_at).toBeTruthy();
    await expect(trashMedia(fake.db, 1)).resolves.toBe(false);
    await expect(trashMedia(fake.db, 999)).resolves.toBe(false);

    await expect(restoreMedia(fake.db, 1)).resolves.toBe(true);
    expect((await getMedia(fake.db, 1))?.trashed_at).toBeNull();
    await expect(restoreMedia(fake.db, 1)).resolves.toBe(false);
    await expect(restoreMedia(fake.db, 999)).resolves.toBe(false);
    fake.close();
  });
});

describe("media/db writes", () => {
  it("createMediaRecord stores metadata with a generated public id and nullable dimensions", async () => {
    const fake = createFakeD1();
    const row = await createMediaRecord(fake.db, {
      image_key: "media/new.png",
      original_name: "new.png",
      mime_type: "image/png",
      size_bytes: 42,
    });
    expect(row.image_key).toBe("media/new.png");
    expect(row.width).toBeNull();
    expect(row.height).toBeNull();
    expect(row.public_id).toMatch(/^med_[0-9abcdefghjkmnpqrstvwxyz]{10}$/);
    const sized = await createMediaRecord(fake.db, {
      image_key: "media/sized.png",
      original_name: "sized.png",
      mime_type: null,
      size_bytes: null,
      width: 120,
      height: 80,
    });
    expect(sized).toMatchObject({ width: 120, height: 80, mime_type: null });
    fake.close();
  });

  it("deleteMediaRecord deletes only trashed, unreferenced media", async () => {
    const fake = seeded();
    // Media 1 is active and referenced; media 2 is active; media 3 is trashed & unreferenced.
    await expect(deleteMediaRecord(fake.db, 1)).resolves.toBeNull();
    await expect(deleteMediaRecord(fake.db, 2)).resolves.toBeNull();
    await expect(deleteMediaRecord(fake.db, 3)).resolves.toBe("media/c.png");
    expect(await getMedia(fake.db, 3)).toBeNull();
    await expect(deleteMediaRecord(fake.db, 3)).resolves.toBeNull();

    // Now trash media 1 while still referenced by product_images, page_media, and logo.
    await fake.db
      .prepare("UPDATE media SET trashed_at = datetime('now') WHERE id = 1")
      .run();
    await expect(deleteMediaRecord(fake.db, 1)).resolves.toBeNull();

    for (const sql of [
      "DELETE FROM product_images WHERE image_key = 'media/a.png'",
      "DELETE FROM page_media WHERE media_id = 1",
      "DELETE FROM settings WHERE key = 'logo_image_key'",
    ]) {
      await fake.db.prepare(sql).run();
    }
    await expect(deleteMediaRecord(fake.db, 1)).resolves.toBe("media/a.png");
    fake.close();
  });

  it("attachMediaToProduct appends with increasing position and refuses duplicates/missing media", async () => {
    const fake = seeded();
    const first = await attachMediaToProduct(fake.db, 1, 1);
    expect(first).toEqual({ ok: true, imageKey: "media/a.png" });
    const second = await attachMediaToProduct(fake.db, 1, 2);
    expect(second).toEqual({ ok: true, imageKey: "media/b.png" });

    const rows = await fake.db
      .prepare(
        "SELECT image_key, position FROM product_images WHERE product_id = 1 ORDER BY position",
      )
      .all<{ image_key: string; position: number }>();
    expect(rows.results).toEqual([
      { image_key: "media/a.png", position: 0 },
      { image_key: "media/b.png", position: 1 },
    ]);

    await expect(attachMediaToProduct(fake.db, 1, 1)).resolves.toEqual({
      ok: false,
      reason: "already_attached",
    });
    await expect(attachMediaToProduct(fake.db, 1, 999)).resolves.toEqual({
      ok: false,
      reason: "media_missing",
    });
    fake.close();
  });

  it("pageMediaClaimStatements deletes and re-claims in bounded chunks", async () => {
    const fake = seeded();
    const ids = Array.from({ length: 90 }, (_, i) => i + 1);
    const statements = pageMediaClaimStatements(fake.db, 1, ids);
    // 1 delete + ceil(90 / 89) inserts.
    expect(statements).toHaveLength(3);

    await syncPageMedia(fake.db, 1, [1, 2, 999]);
    const rows = await fake.db
      .prepare(
        "SELECT media_id FROM page_media WHERE page_id = 1 ORDER BY media_id",
      )
      .all<{ media_id: number }>();
    expect(rows.results).toEqual([{ media_id: 1 }, { media_id: 2 }]);

    await syncPageMedia(fake.db, 1, []);
    expect(
      await fake.db
        .prepare("SELECT COUNT(*) AS n FROM page_media WHERE page_id = 1")
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    fake.close();
  });

  it("replaceProductImageFromMedia updates only when the media exists", async () => {
    const fake = seeded();
    await expect(
      replaceProductImageFromMedia(fake.db, 2, "media/a.png", 2),
    ).resolves.toBe(true);
    expect(
      (
        await fake.db
          .prepare("SELECT image_key FROM product_images WHERE product_id = 2")
          .first<{ image_key: string }>()
      )?.image_key,
    ).toBe("media/b.png");

    await expect(
      replaceProductImageFromMedia(fake.db, 2, "media/b.png", 999),
    ).resolves.toBe(false);
    await expect(
      replaceProductImageFromMedia(fake.db, 2, "missing", 1),
    ).resolves.toBe(false);
    await expect(
      replaceProductImageFromMedia(fake.db, 999, "media/a.png", 1),
    ).resolves.toBe(false);
    fake.close();
  });

  it("falls back to empty results, zero counts, false writes, and null meta", async () => {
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
    const db = {
      prepare() {
        return stmt;
      },
    } as unknown as D1Database;

    expect(await listMedia(db, 10, 0)).toEqual([]);
    expect(await countMedia(db)).toBe(0);
    expect(await trashMedia(db, 1)).toBe(false);
    expect(await restoreMedia(db, 1)).toBe(false);
    expect(await findMediaByKeys(db, ["media/a.png"])).toEqual([]);
    await expect(
      createMediaRecord(db, {
        image_key: "media/a.png",
        original_name: "a.png",
        mime_type: null,
        size_bytes: null,
      }),
    ).rejects.toThrow("media insert returned no row");
    expect((await pageImageDimensions(db, 1)).size).toBe(0);
    expect(await replaceProductImageFromMedia(db, 1, "media/a.png", 1)).toBe(
      false,
    );
    expect(await setLogoFromMedia(db, "media/a.png")).toBe(false);
  });

  it("setLogoFromMedia writes the logo only when media exists and updates an existing logo", async () => {
    const fake = seeded();
    await expect(setLogoFromMedia(fake.db, "media/missing.png")).resolves.toBe(
      false,
    );
    expect(
      await fake.db
        .prepare("SELECT value FROM settings WHERE key = 'logo_image_key'")
        .first<{ value: string }>(),
    ).toEqual({ value: "media/a.png" });

    await expect(setLogoFromMedia(fake.db, "media/b.png")).resolves.toBe(true);
    expect(
      await fake.db
        .prepare("SELECT value FROM settings WHERE key = 'logo_image_key'")
        .first<{ value: string }>(),
    ).toEqual({ value: "media/b.png" });
    fake.close();
  });
});
