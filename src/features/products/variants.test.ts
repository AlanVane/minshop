import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import type { I18n } from "../../i18n/core";
import {
  applyVariantForm,
  createExtra,
  createVariant,
  deleteExtra,
  deleteVariant,
  getActiveExtrasByIds,
  getActiveExtrasByPublicIds,
  getActiveVariantsByIds,
  getActiveVariantsByPublicIds,
  getExtra,
  getExtrasByIds,
  getExtrasByPublicIds,
  getVariant,
  listExtras,
  listVariants,
  setVariantLabel,
  updateExtra,
  updateVariant,
  validateVariantWeights,
} from "./variants";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO products (id, name, price_cents, active) VALUES (1, 'Tee', 1000, 1), (2, 'Cap', 500, 1);
      INSERT INTO product_images (id, product_id, image_key, position, public_id)
        VALUES (10, 1, 'media/a.png', 0, 'pimg_aaaaaaaaaa'), (11, 2, 'media/b.png', 0, 'pimg_bbbbbbbbbb');
      INSERT INTO product_variants
        (id, product_id, label, price_cents, stock, sku, position, active, public_id, image_id, weight_grams)
        VALUES
          (1, 1, 'Small', 1000, 5, 'S', 0, 1, 'var_aaaaaaaaaa', NULL, 100),
          (2, 1, 'Old', 1000, 2, 'O', 1, 0, 'var_bbbbbbbbbb', NULL, NULL),
          (3, 2, 'Foreign', 500, 1, NULL, 0, 1, 'var_cccccccccc', NULL, NULL);
      INSERT INTO product_extras (id, product_id, label, price_delta_cents, position, active, public_id)
        VALUES
          (1, 1, 'Gift', 200, 0, 1, 'xtra_aaaaaaaaaa'),
          (2, 1, 'Old extra', 50, 1, 0, 'xtra_bbbbbbbbbb'),
          (3, 2, 'Foreign extra', 100, 0, 1, 'xtra_cccccccccc');
    `,
  });
}

describe("variants/extras reads", () => {
  it("lists active rows by position and optionally includes inactive ones", async () => {
    const fake = seeded();
    expect((await listVariants(fake.db, 1)).map((v) => v.id)).toEqual([1]);
    expect((await listVariants(fake.db, 1, true)).map((v) => v.id)).toEqual([
      1, 2,
    ]);
    expect((await listExtras(fake.db, 1)).map((e) => e.id)).toEqual([1]);
    expect((await listExtras(fake.db, 1, true)).map((e) => e.id)).toEqual([
      1, 2,
    ]);
    expect(await listVariants(fake.db, 999)).toEqual([]);
    fake.close();
  });

  it("looks up single variants/extras by id", async () => {
    const fake = seeded();
    expect((await getVariant(fake.db, 1))?.label).toBe("Small");
    expect(await getVariant(fake.db, 999)).toBeNull();
    expect((await getExtra(fake.db, 1))?.label).toBe("Gift");
    expect(await getExtra(fake.db, 999)).toBeNull();
    fake.close();
  });

  it("resolves active rows for ids/public ids with deduplication and empty guards", async () => {
    const fake = seeded();
    expect(
      (await getActiveVariantsByIds(fake.db, [1, 1, 2, 999])).map((v) => v.id),
    ).toEqual([1]);
    expect(await getActiveVariantsByIds(fake.db, [])).toEqual([]);
    expect(
      (
        await getActiveVariantsByPublicIds(fake.db, [
          "var_aaaaaaaaaa",
          "var_bbbbbbbbbb",
          "var_aaaaaaaaaa",
        ])
      ).map((v) => v.id),
    ).toEqual([1]);
    expect(await getActiveVariantsByPublicIds(fake.db, [])).toEqual([]);

    expect(
      (await getActiveExtrasByIds(fake.db, [1, 2, 2])).map((e) => e.id),
    ).toEqual([1]);
    expect(await getActiveExtrasByIds(fake.db, [])).toEqual([]);
    expect(
      (
        await getActiveExtrasByPublicIds(fake.db, [
          "xtra_aaaaaaaaaa",
          "xtra_bbbbbbbbbb",
        ])
      ).map((e) => e.id),
    ).toEqual([1]);
    expect(await getActiveExtrasByPublicIds(fake.db, [])).toEqual([]);
    fake.close();
  });

  it("resolves extras scoped to a product by public ids or ids", async () => {
    const fake = seeded();
    expect(
      (
        await getExtrasByPublicIds(fake.db, 1, [
          "xtra_aaaaaaaaaa",
          "xtra_bbbbbbbbbb",
          "xtra_cccccccccc",
        ])
      ).map((e) => e.id),
    ).toEqual([1]);
    expect(await getExtrasByPublicIds(fake.db, 1, [])).toEqual([]);
    expect(
      (await getExtrasByIds(fake.db, 1, [1, 2, 3])).map((e) => e.id),
    ).toEqual([1]);
    expect(await getExtrasByIds(fake.db, 1, [])).toEqual([]);
    fake.close();
  });
});

describe("variants/extras writes", () => {
  it("sets the product variant group label, including null", async () => {
    const fake = seeded();
    await setVariantLabel(fake.db, 1, "Size");
    expect(
      await fake.db
        .prepare("SELECT variant_label FROM products WHERE id = 1")
        .first<{ variant_label: string | null }>(),
    ).toEqual({ variant_label: "Size" });
    await setVariantLabel(fake.db, 1, null);
    expect(
      await fake.db
        .prepare("SELECT variant_label FROM products WHERE id = 1")
        .first<{ variant_label: string | null }>(),
    ).toEqual({ variant_label: null });
    fake.close();
  });

  it("creates variants and extras with generated public ids and appended positions by default", async () => {
    const fake = seeded();
    await createVariant(fake.db, 1, {
      label: "Medium",
      price_cents: 1100,
      stock: 4,
      sku: null,
      weight_grams: 150,
    });
    const created = (await listVariants(fake.db, 1, true)).find(
      (v) => v.label === "Medium",
    )!;
    expect(created).toMatchObject({
      product_id: 1,
      price_cents: 1100,
      stock: 4,
      sku: null,
      position: 2,
      active: 1,
      weight_grams: 150,
      image_id: null,
    });
    expect(created.public_id).toMatch(/^var_[0-9abcdefghjkmnpqrstvwxyz]{10}$/);

    await createVariant(fake.db, 1, {
      label: "First",
      price_cents: 100,
      stock: 1,
      sku: "F",
      position: -1,
      image_id: 10,
    });
    expect(
      (await listVariants(fake.db, 1, true)).find((v) => v.label === "First"),
    ).toMatchObject({ position: -1, image_id: 10 });

    await createExtra(fake.db, 1, { label: "Wrap", price_delta_cents: 300 });
    const extra = (await listExtras(fake.db, 1, true)).find(
      (e) => e.label === "Wrap",
    )!;
    expect(extra).toMatchObject({
      position: 2,
      price_delta_cents: 300,
      active: 1,
    });
    expect(extra.public_id).toMatch(/^xtra_[0-9abcdefghjkmnpqrstvwxyz]{10}$/);

    await createExtra(fake.db, 1, {
      label: "Pinned",
      price_delta_cents: 1,
      position: 7,
    });
    expect(
      (await listExtras(fake.db, 1, true)).find((e) => e.label === "Pinned")
        ?.position,
    ).toBe(7);
    fake.close();
  });

  it("updates and deletes variants/extras, defaulting omitted nullable fields", async () => {
    const fake = seeded();
    await updateVariant(fake.db, 1, {
      label: "Renamed",
      price_cents: 999,
      stock: 3,
      sku: "R",
    });
    expect(await getVariant(fake.db, 1)).toMatchObject({
      label: "Renamed",
      price_cents: 999,
      stock: 3,
      sku: "R",
      image_id: null,
      weight_grams: null,
    });

    await updateExtra(fake.db, 1, { label: "Wrap", price_delta_cents: 400 });
    expect(await getExtra(fake.db, 1)).toMatchObject({
      label: "Wrap",
      price_delta_cents: 400,
    });

    await deleteVariant(fake.db, 1);
    expect(await getVariant(fake.db, 1)).toBeNull();
    await deleteExtra(fake.db, 1);
    expect(await getExtra(fake.db, 1)).toBeNull();
    fake.close();
  });
});

describe("applyVariantForm", () => {
  const i18n = {
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `<${key}:${params.n}:${params.unit}>` : `<${key}>`,
  } as unknown as I18n;

  function form(entries: Record<string, string | string[]>): FormData {
    const f = new FormData();
    for (const [key, value] of Object.entries(entries)) {
      for (const v of Array.isArray(value) ? value : [value]) f.append(key, v);
    }
    return f;
  }

  it("returns the validation error without writing when a weight is invalid", async () => {
    const fake = seeded();
    const result = await applyVariantForm(
      fake.db,
      1,
      form({
        variant_group_label: "Size",
        "v_id[]": ["1"],
        v_id: ["1"],
        v_label: ["Bad weight"],
        v_price: ["10"],
        v_stock: ["1"],
        v_sku: [""],
        v_image: [""],
        v_weight: ["-5"],
      }),
      "GBP",
      "g",
      i18n,
    );
    expect(result).toEqual({
      error: "<adminProducts.variants.weightNegative:1:g>",
    });
    expect(
      await fake.db
        .prepare("SELECT variant_label FROM products WHERE id = 1")
        .first<{ variant_label: string | null }>(),
    ).toEqual({ variant_label: null });
    fake.close();
  });

  it("applies removals, updates, creates, and scoped image/weight/price parsing", async () => {
    const fake = seeded();
    const result = await applyVariantForm(
      fake.db,
      1,
      form({
        variant_group_label: " Size ",
        // Row 1: update existing variant 1 with gallery image 10.
        v_id: ["1", "2", "3", "0", "0"],
        v_label: ["Small updated", "", "Hijack", "", "New variant"],
        v_price: ["12.50", "9", "9", "9", "7.25"],
        v_stock: ["7", "7", "7", "7", "4"],
        v_sku: [" SKU-1 ", "x", "x", "x", " "],
        v_image: ["10", "11", "11", "11", "11"],
        v_weight: ["250", "0", "0", "0", ""],
        // Row 2 has an existing id with blank label → ignored; row 3 belongs
        // to another product → ignored. Add a removal row too.
        v_remove: ["2", "2"], // duplicate removal ids are collapsed
        e_id: ["1", "2", "3", "0"],
        e_label: ["Gift wrap updated", "", "Hijack", "Hanging tag"],
        e_price: ["3.50", "1", "1", "2.25"],
        e_remove: ["2"],
      }),
      "GBP",
      "g",
      i18n,
    );
    expect(result).toEqual({});

    const product = await fake.db
      .prepare("SELECT variant_label FROM products WHERE id = 1")
      .first<{ variant_label: string | null }>();
    expect(product).toEqual({ variant_label: "Size" });

    const variants = await listVariants(fake.db, 1, true);
    expect(variants.find((v) => v.id === 1)).toMatchObject({
      label: "Small updated",
      price_cents: 1250,
      stock: 7,
      sku: "SKU-1",
      image_id: 10,
      weight_grams: 250,
    });
    // Variant 2 was removed before the update loop, even though also listed.
    expect(variants.some((v) => v.id === 2)).toBe(false);
    // Foreign product variant 3 untouched.
    expect((await getVariant(fake.db, 3))?.label).toBe("Foreign");
    // New variant created with owner's gallery image 11 rejected (belongs to product 2).
    const created = variants.find((v) => v.label === "New variant")!;
    expect(created).toMatchObject({
      product_id: 1,
      price_cents: 725,
      stock: 4,
      sku: null,
      image_id: null,
      weight_grams: null,
    });
    expect(created.public_id).toMatch(/^var_/);

    const extras = await listExtras(fake.db, 1, true);
    expect(extras.find((e) => e.id === 1)).toMatchObject({
      label: "Gift wrap updated",
      price_delta_cents: 350,
    });
    expect(extras.some((e) => e.id === 2)).toBe(false);
    expect((await getExtra(fake.db, 3))?.label).toBe("Foreign extra");
    expect(extras.find((e) => e.label === "Hanging tag")).toMatchObject({
      price_delta_cents: 225,
    });
    fake.close();
  });

  it("keeps an explicit zero weight and rejects malformed price/stock as zero", async () => {
    const fake = seeded();
    await applyVariantForm(
      fake.db,
      1,
      form({
        v_id: ["0"],
        v_label: ["Zero weight"],
        v_price: ["abc"],
        v_stock: ["-2"],
        v_sku: [""],
        v_image: [""],
        v_weight: ["0"],
      }),
      "GBP",
      "g",
    );
    const created = (await listVariants(fake.db, 1)).find(
      (v) => v.label === "Zero weight",
    )!;
    expect(created).toMatchObject({
      price_cents: 0,
      stock: 0,
      weight_grams: 0,
      sku: null,
      image_id: null,
    });
    fake.close();
  });
});

describe("validateVariantWeights", () => {
  it("validates each weight row using the supplied unit", () => {
    const form = new FormData();
    form.append("v_weight", "1000");
    form.append("v_weight", "bad");
    expect(validateVariantWeights(form, "kg")).toMatch(/number/i);
    expect(validateVariantWeights(new FormData(), "kg")).toBeNull();
  });
});

describe("variant/extras fallback branches", () => {
  function form(entries: Record<string, string | string[]>): FormData {
    const f = new FormData();
    for (const [key, value] of Object.entries(entries)) {
      for (const v of Array.isArray(value) ? value : [value]) f.append(key, v);
    }
    return f;
  }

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

  it("returns empty reads when D1 omits results and defaults positions to zero", async () => {
    const db = emptyDb();
    expect(await listVariants(db, 1)).toEqual([]);
    expect(await listExtras(db, 1)).toEqual([]);
    expect(await getActiveVariantsByIds(db, [1])).toEqual([]);
    expect(await getActiveVariantsByPublicIds(db, ["var_0123456789"])).toEqual(
      [],
    );
    expect(await getActiveExtrasByIds(db, [1])).toEqual([]);
    expect(await getActiveExtrasByPublicIds(db, ["xtra_0123456789"])).toEqual(
      [],
    );
    expect(await getExtrasByPublicIds(db, 1, ["xtra_0123456789"])).toEqual([]);
    expect(await getExtrasByIds(db, 1, [1])).toEqual([]);

    await expect(
      createVariant(db, 1, {
        label: "Default pos",
        price_cents: 100,
        stock: 1,
        sku: null,
      }),
    ).resolves.toBeUndefined();
    await expect(
      createExtra(db, 1, { label: "Extra", price_delta_cents: 50 }),
    ).resolves.toBeUndefined();
  });

  it("ignores foreign or missing removals and blank rows", async () => {
    const fake = seeded();
    await applyVariantForm(
      fake.db,
      1,
      form({
        v_remove: ["3", "999"],
        e_remove: ["3", "999"],
        v_id: ["1", "0", "0"],
        v_label: ["   ", "", "Minimal"],
        e_id: ["1", "0", "0"],
        e_label: ["   ", "", "Minimal extra"],
      }),
      "GBP",
      "g",
    );
    expect((await getVariant(fake.db, 1))?.label).toBe("Small");
    expect((await getExtra(fake.db, 1))?.label).toBe("Gift");
    expect(
      (await listVariants(fake.db, 1)).some((v) => v.label === "Minimal"),
    ).toBe(true);
    expect(await listExtras(fake.db, 1)).toMatchObject([
      { id: 1, label: "Gift" },
      { label: "Minimal extra", price_delta_cents: 0 },
    ]);
    fake.close();
  });
});
