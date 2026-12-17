import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  aggregateStockTargets,
  expireSelfRenderedReservation,
  getActiveReservationItems,
  getReservationStatusSnapshot,
  getSettlementReservation,
  markInventoryReservationPaymentPending,
  markInventoryReservationTerminal,
  releaseExpiredReservations,
  releaseInventoryReservation,
  reserveInventory,
  type ReservationItem,
} from "./reservations";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO products (id, name, price_cents, stock, active, public_id)
        VALUES (1, 'Tee', 1000, 5, 1, 'prod_aaaaaaaaaa'), (2, 'Cap', 500, 1, 1, 'prod_bbbbbbbbbb'),
               (3, 'Draft', 500, 5, 0, 'prod_cccccccccc');
      INSERT INTO product_variants (id, product_id, label, price_cents, stock, active, public_id)
        VALUES (10, 1, 'Large', 1200, 3, 1, 'var_aaaaaaaaaa'),
               (11, 1, 'Off', 1200, 3, 0, 'var_bbbbbbbbbb');
    `,
  });
}

const item = (overrides: Partial<ReservationItem> = {}): ReservationItem => ({
  productId: 1,
  variantId: null,
  name: "Tee",
  priceCents: 1000,
  quantity: 1,
  requiresShipping: true,
  ...overrides,
});

const stock = async (fake: ReturnType<typeof createFakeD1>) => ({
  p1: (
    await fake.db
      .prepare("SELECT stock FROM products WHERE id = 1")
      .first<{ stock: number }>()
  )?.stock,
  p2: (
    await fake.db
      .prepare("SELECT stock FROM products WHERE id = 2")
      .first<{ stock: number }>()
  )?.stock,
  v10: (
    await fake.db
      .prepare("SELECT stock FROM product_variants WHERE id = 10")
      .first<{ stock: number }>()
  )?.stock,
});

const statusOf = async (fake: ReturnType<typeof createFakeD1>, id: string) =>
  fake.db
    .prepare(
      "SELECT status, terminal_at FROM checkout_reservations WHERE public_id = ?",
    )
    .bind(id)
    .first<{ status: string; terminal_at: string | null }>();

describe("aggregateStockTargets (existing)", () => {
  it("combines lines sharing the same product or variant target", () => {
    expect(
      aggregateStockTargets([
        item({ quantity: 1 }),
        item({ quantity: 2, variantId: 10 }),
        item({ quantity: 3 }),
      ]),
    ).toEqual([
      { productId: 1, variantId: null, quantity: 4 },
      { productId: 1, variantId: 10, quantity: 2 },
    ]);
  });
});

describe("reserveInventory", () => {
  it("rejects invalid input without touching stock", async () => {
    const fake = seeded();
    expect(await reserveInventory(fake.db, "res_x", [], 600, "demo")).toBe(
      false,
    );
    expect(await reserveInventory(fake.db, "res_x", [item()], 59, "demo")).toBe(
      false,
    );
    expect(
      await reserveInventory(fake.db, "res_x", [item()], 60.5, "demo"),
    ).toBe(false);
    expect(await stock(fake)).toEqual({ p1: 5, p2: 1, v10: 3 });
    fake.close();
  });

  it("claims product and variant stock, generates item public ids, and writes the reservation", async () => {
    const fake = seeded();
    const purger = vi.fn(async () => {});
    const claimed = await reserveInventory(
      fake.db,
      "res_1",
      [
        item({ quantity: 2 }),
        item({ variantId: 10, name: "Large", priceCents: 1200, quantity: 2 }),
      ],
      600,
      "lightning",
      purger,
    );
    expect(claimed).toBe(true);
    expect(await stock(fake)).toEqual({ p1: 3, p2: 1, v10: 1 });

    const row = await fake.db
      .prepare(
        "SELECT payment_method, status, expires_at FROM checkout_reservations WHERE public_id = 'res_1'",
      )
      .first<Record<string, unknown>>();
    expect(row).toMatchObject({
      payment_method: "lightning",
      status: "active",
    });

    const active = await getActiveReservationItems(fake.db, "res_1");
    expect(active).toHaveLength(2);
    for (const line of active!) expect(line.publicId).toMatch(/^itm_/);
    const claimCount = await fake.db
      .prepare(
        "SELECT COUNT(*) AS n FROM order_item_ids WHERE order_public_id = 'res_1'",
      )
      .first<{ n: number }>();
    expect(claimCount?.n).toBe(2);

    // Stock did not cross a display bucket (5→3, 3→1), so no purge was needed.
    expect(purger).not.toHaveBeenCalled();
    fake.close();
  });

  it("purges products whose visible stock bucket changed", async () => {
    const fake = seedTinyStock();
    const purger = vi.fn(async () => {});
    expect(
      await reserveInventory(
        fake.db,
        "res_2",
        [
          item({ productId: 2, quantity: 1 }),
          item({ variantId: 10, quantity: 1 }),
        ],
        600,
        "demo",
        purger,
      ),
    ).toBe(true);
    expect(await stock(fake)).toEqual({ p1: 5, p2: 0, v10: 0 });
    expect(purger).toHaveBeenCalledWith(["prod_aaaaaaaaaa", "prod_bbbbbbbbbb"]);
    fake.close();
  });

  it("fails atomically when any target is short, inactive, or missing", async () => {
    const fake = seeded();
    // Product 1 has 5, product 2 has only 1.
    expect(
      await reserveInventory(
        fake.db,
        "res_short",
        [
          item({ quantity: 1 }),
          item({ productId: 2, name: "Cap", quantity: 2 }),
        ],
        600,
        "demo",
      ),
    ).toBe(false);
    // Inactive product and inactive variant are seen as not purchasable.
    expect(
      await reserveInventory(
        fake.db,
        "res_inactive",
        [item({ productId: 3, name: "Draft", quantity: 1 })],
        600,
        "demo",
      ),
    ).toBe(false);
    expect(
      await reserveInventory(
        fake.db,
        "res_inactive_var",
        [item({ variantId: 11, quantity: 1 })],
        600,
        "demo",
      ),
    ).toBe(false);
    expect(await stock(fake)).toEqual({ p1: 5, p2: 1, v10: 3 });
    expect(await statusOf(fake, "res_short")).toBeNull();
    fake.close();
  });

  it("supports the pre-lifecycle release flag without writing item id claims", async () => {
    const fake = seeded();
    expect(
      await reserveInventory(
        fake.db,
        "res_r1",
        [item({ quantity: 2 })],
        600,
        "demo",
        undefined,
        1,
      ),
    ).toBe(true);
    expect(await stock(fake)).toEqual({ p1: 3, p2: 1, v10: 3 });
    expect(
      (
        await fake.db
          .prepare("SELECT COUNT(*) AS n FROM order_item_ids")
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
    const active = await getActiveReservationItems(fake.db, "res_r1");
    expect(active?.[0]?.publicId).toBeUndefined();
    fake.close();
  });

  it("regenerates item ids when a supplied item public id is already claimed", async () => {
    const fake = seeded();
    await fake.db
      .prepare(
        "INSERT INTO order_item_ids (public_id, order_public_id) VALUES ('itm_claimed000', 'res_old')",
      )
      .run();
    expect(
      await reserveInventory(
        fake.db,
        "res_retry",
        [item({ quantity: 1, publicId: "itm_claimed000" as string })],
        600,
        "demo",
      ),
    ).toBe(true);
    const active = await getActiveReservationItems(fake.db, "res_retry");
    expect(active?.[0]?.publicId).toMatch(/^itm_/);
    expect(active?.[0]?.publicId).not.toBe("itm_claimed000");
    fake.close();
  });
});

function seedTinyStock() {
  return createFakeD1({
    seed: `
      INSERT INTO products (id, name, price_cents, stock, active, public_id)
        VALUES (1, 'Tee', 1000, 5, 1, 'prod_aaaaaaaaaa'), (2, 'Cap', 500, 1, 1, 'prod_bbbbbbbbbb');
      INSERT INTO product_variants (id, product_id, label, price_cents, stock, active, public_id)
        VALUES (10, 1, 'Large', 1200, 1, 1, 'var_aaaaaaaaaa');
    `,
  });
}

describe("releaseInventoryReservation / markInventoryReservationTerminal", () => {
  it("restores product and variant stock exactly once and reports changes", async () => {
    const fake = seedTinyStock();
    await reserveInventory(
      fake.db,
      "res_a",
      [
        item({ productId: 2, quantity: 1 }),
        item({ variantId: 10, quantity: 1 }),
      ],
      600,
      "demo",
    );
    expect(await stock(fake)).toEqual({ p1: 5, p2: 0, v10: 0 });

    const purger = vi.fn(async () => {});
    await expect(
      releaseInventoryReservation(fake.db, "res_a", purger),
    ).resolves.toBe(true);
    expect(await stock(fake)).toEqual({ p1: 5, p2: 1, v10: 1 });
    const releasedStatus = await statusOf(fake, "res_a");
    expect(releasedStatus?.status).toBe("released");
    expect(purger).toHaveBeenCalledWith(["prod_aaaaaaaaaa", "prod_bbbbbbbbbb"]);

    // Second release is a no-op.
    purger.mockClear();
    await expect(
      releaseInventoryReservation(fake.db, "res_a", purger),
    ).resolves.toBe(false);
    expect(await stock(fake)).toEqual({ p1: 5, p2: 1, v10: 1 });
    expect(purger).not.toHaveBeenCalled();
    fake.close();
  });

  it("ignores missing, already-terminal, or corrupt reservations", async () => {
    const fake = seeded();
    await expect(
      releaseInventoryReservation(fake.db, "res_missing"),
    ).resolves.toBe(false);
    await fake.db
      .prepare(
        "INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at) VALUES ('res_bad', 'not json', 'demo', 'active', datetime('now'))",
      )
      .run();
    await expect(
      releaseInventoryReservation(fake.db, "res_bad"),
    ).rejects.toThrow(/invalid item snapshot/);
    fake.close();
  });

  it("markInventoryReservationTerminal records expired/failed and restores stock", async () => {
    const fake = seeded();
    await reserveInventory(
      fake.db,
      "res_term",
      [item({ quantity: 1 })],
      600,
      "demo",
    );
    expect(
      await markInventoryReservationTerminal(fake.db, "res_term", "expired"),
    ).toBe(true);
    const row = await fake.db
      .prepare(
        "SELECT status, terminal_at FROM checkout_reservations WHERE public_id = 'res_term'",
      )
      .first<{ status: string; terminal_at: string | null }>();
    expect(row?.status).toBe("expired");
    expect(row?.terminal_at).toBeTruthy();
    expect((await stock(fake)).p1).toBe(5);

    await reserveInventory(
      fake.db,
      "res_fail",
      [item({ quantity: 1 })],
      600,
      "demo",
    );
    expect(
      await markInventoryReservationTerminal(fake.db, "res_fail", "failed"),
    ).toBe(true);
    expect((await statusOf(fake, "res_fail"))?.status).toBe("failed");
    fake.close();
  });
});

describe("expiry sweeps and settlement reads", () => {
  it("releaseExpiredReservations releases expired demo rows and unreserved lightning rows", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO products (id, name, price_cents, stock, active, public_id)
          VALUES (1, 'Tee', 1000, 10, 1, 'prod_aaaaaaaaaa');
        INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at)
          VALUES
            ('res_demo', '[{"productId":1,"name":"Tee","priceCents":1000,"quantity":2}]', 'demo', 'active', datetime('now', '-1 hour')),
            ('res_ln_free', '[{"productId":1,"name":"Tee","priceCents":1000,"quantity":1}]', 'lightning', 'active', datetime('now', '-1 hour')),
            ('res_ln_protected', '[{"productId":1,"name":"Tee","priceCents":1000,"quantity":3}]', 'lightning', 'active', datetime('now', '-1 hour')),
            ('res_ln_old_pending', '[{"productId":1,"name":"Tee","priceCents":1000,"quantity":1}]', 'lightning', 'active', datetime('now', '-1 hour')),
            ('res_stripe', '[{"productId":1,"name":"Tee","priceCents":1000,"quantity":1}]', 'stripe', 'active', datetime('now', '-1 hour')),
            ('res_future', '[{"productId":1,"name":"Tee","priceCents":1000,"quantity":1}]', 'demo', 'active', datetime('now', '+1 hour'));
        INSERT INTO pending_payments (public_id, payment_hash, backend, amount_total_cents, currency, status, expires_at, reservation_id)
          VALUES
            ('pay_live', 'hash_live', 'phoenixd', 1000, 'GBP', 'pending', datetime('now', '+1 hour'), 'res_ln_protected'),
            ('pay_old', 'hash_old', 'phoenixd', 1000, 'GBP', 'pending', datetime('now', '-2 days'), 'res_ln_old_pending');
      `,
    });
    // Stock represents already-reserved stock: add the held quantities back.
    await fake.db.prepare("UPDATE products SET stock = 5 WHERE id = 1").run();

    await releaseExpiredReservations(fake.db, 50);
    // res_demo (+2), res_ln_free (+1), res_ln_old_pending (+1) released; protected/other/future untouched.
    expect((await stock(fake)).p1).toBe(9);
    for (const [id, expected] of [
      ["res_demo", "expired"],
      ["res_ln_free", "expired"],
      ["res_ln_protected", "active"],
      ["res_ln_old_pending", "expired"],
      ["res_stripe", "active"],
      ["res_future", "active"],
    ] as const) {
      expect((await statusOf(fake, id))?.status).toBe(expected);
    }
    fake.close();
  });

  it("expireSelfRenderedReservation only releases expired lightning/demo holds", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO products (id, name, price_cents, stock, active, public_id)
          VALUES (1, 'Tee', 1000, 4, 1, 'prod_aaaaaaaaaa');
        INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at)
          VALUES
            ('res_ok', '[{"productId":1,"name":"Tee","priceCents":1000,"quantity":2}]', 'demo', 'active', datetime('now', '-1 minute')),
            ('res_future', '[{"productId":1,"name":"Tee","priceCents":1000,"quantity":1}]', 'demo', 'active', datetime('now', '+1 hour')),
            ('res_stripe', '[{"productId":1,"name":"Tee","priceCents":1000,"quantity":1}]', 'stripe', 'active', datetime('now', '-1 hour'));
      `,
    });
    const purger = vi.fn(async () => {});
    await expect(
      expireSelfRenderedReservation(fake.db, "res_ok", purger),
    ).resolves.toBe(true);
    expect((await stock(fake)).p1).toBe(6);
    expect((await statusOf(fake, "res_ok"))?.status).toBe("expired");
    expect(purger).toHaveBeenCalledWith(["prod_aaaaaaaaaa"]);

    await expect(
      expireSelfRenderedReservation(fake.db, "res_future"),
    ).resolves.toBe(false);
    await expect(
      expireSelfRenderedReservation(fake.db, "res_stripe"),
    ).resolves.toBe(false);
    await expect(
      expireSelfRenderedReservation(fake.db, "missing"),
    ).resolves.toBe(false);
    fake.close();
  });

  it("reads active and settlement snapshots and validates stored item snapshots", async () => {
    const fake = seeded();
    await reserveInventory(
      fake.db,
      "res_live",
      [item({ quantity: 1 })],
      600,
      "demo",
    );
    expect(
      (await getActiveReservationItems(fake.db, "res_live"))?.[0],
    ).toMatchObject({
      productId: 1,
      quantity: 1,
    });
    expect(await getActiveReservationItems(fake.db, "missing")).toBeNull();

    await markInventoryReservationPaymentPending(fake.db, "res_live");
    expect((await statusOf(fake, "res_live"))?.status).toBe("payment_pending");
    expect(await getActiveReservationItems(fake.db, "res_live")).not.toBeNull();

    await markInventoryReservationPaymentPending(fake.db, "res_live"); // no-op
    await fake.db
      .prepare(
        "UPDATE checkout_reservations SET status = 'released' WHERE public_id = 'res_live'",
      )
      .run();
    expect(await getActiveReservationItems(fake.db, "res_live")).toBeNull();

    expect(await getSettlementReservation(fake.db, "res_live")).toBeNull(); // released
    await fake.db
      .prepare(
        "UPDATE checkout_reservations SET status = 'expired' WHERE public_id = 'res_live'",
      )
      .run();
    expect((await getSettlementReservation(fake.db, "res_live"))?.status).toBe(
      "expired",
    );
    expect(
      (await getReservationStatusSnapshot(fake.db, "res_live"))?.status,
    ).toBe("expired");
    expect(await getReservationStatusSnapshot(fake.db, "missing")).toBeNull();
    await fake.db
      .prepare(
        "UPDATE checkout_reservations SET items = 'bad' WHERE public_id = 'res_live'",
      )
      .run();
    expect(await getActiveReservationItems(fake.db, "res_live")).toBeNull();
    expect(await getSettlementReservation(fake.db, "res_live")).toBeNull();
    expect(await getReservationStatusSnapshot(fake.db, "res_live")).toBeNull();
    fake.close();
  });
});

describe("reservation snapshot validation (fake D1)", () => {
  const valid = () => ({
    productId: 1,
    variantId: null,
    publicId: null,
    fileKey: null,
    fileName: null,
    fileMime: null,
    fileSizeBytes: null,
    name: "Tee",
    priceCents: 100,
    quantity: 1,
  });

  it("rejects every malformed item shape across all snapshot readers", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at)
          VALUES ('res_x', '[]', 'demo', 'active', datetime('now', '+1 hour'));
      `,
    });
    const invalidShapes: unknown[] = [
      { not: "array" },
      [],
      [{ ...valid(), productId: 0 }],
      [{ ...valid(), productId: 1.5 }],
      [{ ...valid(), quantity: 0 }],
      [{ ...valid(), quantity: 1.5 }],
      [{ ...valid(), priceCents: -1 }],
      [{ ...valid(), priceCents: 1.5 }],
      [{ ...valid(), variantId: 0 }],
      [{ ...valid(), variantId: 1.5 }],
      [{ ...valid(), publicId: "bad-prefix" }],
      [{ ...valid(), publicId: 123 }],
      [{ ...valid(), fileKey: 123 }],
      [{ ...valid(), fileName: 123 }],
      [{ ...valid(), fileMime: 123 }],
      [{ ...valid(), fileSizeBytes: -1 }],
      [{ ...valid(), fileSizeBytes: 1.5 }],
      [{ ...valid(), name: 123 }],
    ];
    for (const shape of invalidShapes) {
      await fake.db
        .prepare("UPDATE checkout_reservations SET items = ? WHERE public_id = 'res_x'")
        .bind(JSON.stringify(shape))
        .run();
      expect(await getActiveReservationItems(fake.db, "res_x")).toBeNull();
      expect(await getSettlementReservation(fake.db, "res_x")).toBeNull();
      expect(await getReservationStatusSnapshot(fake.db, "res_x")).toBeNull();
    }
    fake.close();
  });

  it("accepts a fully populated valid reservation snapshot", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at)
          VALUES ('res_ok', '[]', 'demo', 'active', datetime('now', '+1 hour'));
      `,
    });
    const full = {
      ...valid(),
      variantId: 2,
      publicId: "itm_aaaaaaaaaa",
      fileKey: "digital/a.pdf",
      fileName: "a.pdf",
      fileMime: "application/pdf",
      fileSizeBytes: 10,
    };
    await fake.db
      .prepare("UPDATE checkout_reservations SET items = ? WHERE public_id = 'res_ok'")
      .bind(JSON.stringify([full]))
      .run();
    expect((await getActiveReservationItems(fake.db, "res_ok"))?.[0]).toEqual(full);
    expect((await getSettlementReservation(fake.db, "res_ok"))?.items[0]).toEqual(full);
    expect((await getReservationStatusSnapshot(fake.db, "res_ok"))?.items[0]).toEqual(full);
    fake.close();
  });

  it("returns false from release when the guarded batch reports no released row", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO products (id, name, price_cents, stock, active, public_id)
          VALUES (1, 'Tee', 1000, 5, 1, 'prod_aaaaaaaaaa');
        INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at)
          VALUES ('res_race', '[{"productId":1,"name":"Tee","priceCents":100,"quantity":1}]', 'demo', 'active', datetime('now', '+1 hour'));
      `,
    });
    const losingDb = {
      prepare: fake.db.prepare.bind(fake.db),
      batch: async () => [],
    } as unknown as D1Database;
    const purger = vi.fn(async () => {});
    await expect(releaseInventoryReservation(losingDb, "res_race", purger)).resolves.toBe(false);
    expect(purger).not.toHaveBeenCalled();
    fake.close();
  });

  it("throws when order-item claims keep colliding and rethrows non-collision batch failures", async () => {
    const fake = seeded();
    const spy = vi.spyOn(crypto, "getRandomValues").mockImplementation(((arr: Int8Array) => {
      arr.fill(0);
      return arr;
    }) as never);
    try {
      await expect(
        reserveInventory(
          fake.db,
          "res_dup_items",
          [item({ quantity: 1 }), item({ quantity: 1 })],
          600,
          "demo",
        ),
      ).rejects.toThrow(/order item identity collision retry exhausted/);
    } finally {
      spy.mockRestore();
    }

    const failingDb = {
      prepare: fake.db.prepare.bind(fake.db),
      batch: async () => {
        throw new Error("batch exploded");
      },
    } as unknown as D1Database;
    await expect(
      reserveInventory(failingDb, "res_batch_fail", [item({ quantity: 1 })], 600, "demo"),
    ).rejects.toThrow("batch exploded");
    fake.close();
  });
});

describe("reservation missing query results", () => {
  it("treats missing product public-id results as an empty purge list", async () => {
    const fake = seedTinyStock();
    await reserveInventory(
      fake.db,
      "res_purge_fallback",
      [item({ productId: 2, quantity: 1 })],
      600,
      "demo",
    );
    const db = {
      prepare(sql: string) {
        if (sql.includes("SELECT id, public_id FROM products WHERE id IN")) {
          const empty = {
            bind: () => empty,
            all: async () => ({}),
          };
          return empty;
        }
        return fake.db.prepare(sql);
      },
      batch: fake.db.batch.bind(fake.db),
    } as unknown as D1Database;
    const purger = vi.fn(async () => {});
    await expect(
      releaseInventoryReservation(db, "res_purge_fallback", purger),
    ).resolves.toBe(true);
    expect(purger).not.toHaveBeenCalled();
    fake.close();
  });

  it("treats missing expired-row results as an empty sweep", async () => {
    const stmt = {
      bind: () => stmt,
      all: async () => ({}),
    };
    const db = { prepare: () => stmt } as unknown as D1Database;
    await expect(releaseExpiredReservations(db, 10)).resolves.toBeUndefined();
  });
});
