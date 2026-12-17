import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";

vi.mock("../digitalDelivery/rollout.ts", () => ({
  DIGITAL_DELIVERY_RELEASE: 1,
  lifecycleActive: () => false,
  entitlementWriterActive: () => false,
  attachmentActive: () => false,
}));

import {
  expireSelfRenderedReservation,
  getActiveReservationItems,
  markInventoryReservationTerminal,
  releaseExpiredReservations,
  reserveInventory,
} from "./reservations";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO products (id, name, price_cents, stock, active, public_id)
        VALUES (1, 'Tee', 1000, 5, 1, 'prod_aaaaaaaaaa');
      INSERT INTO product_variants (id, product_id, label, price_cents, stock, active, public_id)
        VALUES (10, 1, 'Large', 1200, 3, 1, 'var_aaaaaaaaaa');
    `,
  });
}

const item = (overrides: Record<string, unknown> = {}) => ({
  productId: 1,
  variantId: null,
  name: "Tee",
  priceCents: 100,
  quantity: 1,
  requiresShipping: true,
  ...overrides,
});

describe("release-1 reservation lifecycle (lifecycleActive=false)", () => {
  it("reserves without generating item public ids or claim rows", async () => {
    const fake = seeded();
    expect(
      await reserveInventory(
        fake.db,
        "res_r1",
        [item(), item({ variantId: 10, quantity: 1 })],
        600,
        "demo",
      ),
    ).toBe(true);
    expect(
      await fake.db
        .prepare("SELECT COUNT(*) AS n FROM order_item_ids")
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    const active = await getActiveReservationItems(fake.db, "res_r1");
    expect(active).toHaveLength(2);
    expect(active?.every((line) => line.publicId === undefined)).toBe(true);
    fake.close();
  });

  it("marks terminal holds as released without setting terminal_at", async () => {
    const fake = seeded();
    await reserveInventory(fake.db, "res_term_r1", [item()], 600, "demo");
    expect(
      await markInventoryReservationTerminal(fake.db, "res_term_r1", "failed"),
    ).toBe(true);
    expect(
      await fake.db
        .prepare(
          "SELECT status, terminal_at FROM checkout_reservations WHERE public_id = 'res_term_r1'",
        )
        .first(),
    ).toEqual({ status: "released", terminal_at: null });
    fake.close();
  });

  it("expires demo holds with the pre-lifecycle released status", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO products (id, name, price_cents, stock, active, public_id)
          VALUES (1, 'Tee', 1000, 8, 1, 'prod_aaaaaaaaaa');
        INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at)
          VALUES
            ('res_exp_sweep', '[{"productId":1,"name":"Tee","priceCents":100,"quantity":1}]', 'demo', 'active', datetime('now', '-1 hour')),
            ('res_exp_one', '[{"productId":1,"name":"Tee","priceCents":100,"quantity":2}]', 'lightning', 'active', datetime('now', '-1 hour'));
      `,
    });
    expect(await expireSelfRenderedReservation(fake.db, "res_exp_one")).toBe(
      true,
    );
    await releaseExpiredReservations(fake.db, 50);
    expect(
      await fake.db
        .prepare(
          "SELECT status, terminal_at FROM checkout_reservations WHERE public_id = 'res_exp_sweep'",
        )
        .first(),
    ).toEqual({ status: "released", terminal_at: null });
    expect(
      await fake.db
        .prepare(
          "SELECT status, terminal_at FROM checkout_reservations WHERE public_id = 'res_exp_one'",
        )
        .first(),
    ).toEqual({ status: "released", terminal_at: null });
    // Stock restored for both (8 + 1 + 2).
    expect(
      await fake.db.prepare("SELECT stock FROM products WHERE id = 1").first(),
    ).toEqual({ stock: 11 });
    fake.close();
  });
});
