import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  countProductsMissingWeight,
  sampleProductsMissingWeight,
} from "./sellability";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO products (id, name, price_cents, active, requires_shipping, weight_grams)
        VALUES
          (1, 'No weight', 100, 1, 1, NULL),
          (2, 'Has weight', 100, 1, 1, 200),
          (3, 'Draft no weight', 100, 0, 1, NULL),
          (4, 'Digital no weight', 100, 1, 0, NULL),
          (5, 'Variant inherits product', 100, 1, 1, 300),
          (6, 'Variant missing both', 100, 1, 1, NULL),
          (7, 'Variant own weight', 100, 1, 1, NULL),
          (8, 'Inactive variant only', 100, 1, 1, NULL),
          (9, 'Zero is known', 100, 1, 1, 0);
      INSERT INTO product_variants (product_id, label, price_cents, active, weight_grams)
        VALUES
          (5, 'One', 100, 1, NULL),
          (6, 'Two', 100, 1, NULL),
          (7, 'Three', 100, 1, 250),
          (7, 'Draft', 100, 0, NULL),
          (8, 'Draft', 100, 0, NULL);
    `,
  });
}

describe("countProductsMissingWeight", () => {
  it("counts active shippable products with no purchasable weighted choice", async () => {
    const fake = seeded();
    // Products 1, 6 and 8: no active variant and no product weight, or an
    // active variant with neither its own nor product weight.
    await expect(countProductsMissingWeight(fake.db)).resolves.toBe(3);
    fake.close();
  });

  it("returns 0 when no product is missing a weight", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO products (name, price_cents, weight_grams) VALUES ('Tee', 100, 100);
      `,
    });
    await expect(countProductsMissingWeight(fake.db)).resolves.toBe(0);
    fake.close();
  });

  it("falls back when D1 returns no row or results", async () => {
    const stmt = {
      bind() {
        return stmt;
      },
      async first() {
        return null;
      },
      async all() {
        return {};
      },
    };
    const db = {
      prepare() {
        return stmt;
      },
    } as unknown as D1Database;
    await expect(countProductsMissingWeight(db)).resolves.toBe(0);
    await expect(sampleProductsMissingWeight(db)).resolves.toEqual([]);
  });
});

describe("sampleProductsMissingWeight", () => {
  it("returns the missing product names alphabetically with a default limit of 5", async () => {
    const fake = seeded();
    const names = await sampleProductsMissingWeight(fake.db);
    expect(names).toEqual([
      "Inactive variant only",
      "No weight",
      "Variant missing both",
    ]);
    fake.close();
  });

  it("respects a custom limit", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO products (name, price_cents, requires_shipping, weight_grams) VALUES
          ('Charlie', 100, 1, NULL),
          ('Alpha', 100, 1, NULL),
          ('Bravo', 100, 1, NULL);
      `,
    });
    expect(await sampleProductsMissingWeight(fake.db, 2)).toEqual([
      "Alpha",
      "Bravo",
    ]);
    expect(await sampleProductsMissingWeight(fake.db, 0)).toEqual([]);
    fake.close();
  });
});
