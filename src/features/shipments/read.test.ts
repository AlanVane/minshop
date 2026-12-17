import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  listShipmentItems,
  listShipmentItemsForOrder,
  listShipments,
  listShippedShipments,
} from "./read";

function seeded() {
  const fake = createFakeD1({
    seed: `
      INSERT INTO orders (id, amount_total_cents) VALUES (1, 5000);
      INSERT INTO products (id, name, price_cents) VALUES (5, 'Tee', 2000);
      INSERT INTO order_items (id, order_id, name, price_cents, quantity, product_id)
        VALUES (10, 1, 'Tee', 2000, 1, 5), (11, 1, 'Cap', 1000, 2, NULL);
      INSERT INTO shipments (id, public_id, order_id, status, carrier, tracking_number, created_at, shipped_at)
        VALUES
          (1, 'shp_aaaaaaaaaa', 1, 'shipped', 'royal_mail', 'RM1', '2026-01-01 10:00:00', '2026-01-03 09:00:00'),
          (2, 'shp_bbbbbbbbbb', 1, 'pending', NULL, NULL, '2026-01-02 10:00:00', NULL),
          (3, 'shp_cccccccccc', 1, 'shipped', 'dpd', 'DPD2', '2026-01-04 10:00:00', '2026-01-02 09:00:00');
      INSERT INTO shipment_items (shipment_id, order_item_id, quantity)
        VALUES (1, 10, 1), (1, 11, 1), (3, 11, 1);
    `,
  });
  return fake;
}

describe("shipments/read", () => {
  it("listShipments returns all packages for an order in creation order", async () => {
    const { db } = seeded();
    const rows = await listShipments(db, 1);
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(await listShipments(db, 999)).toEqual([]);
  });

  it("listShippedShipments returns only shipped packages ordered by ship time", async () => {
    const { db } = seeded();
    const rows = await listShippedShipments(db, 1);
    // Shipment 3 shipped before shipment 1 despite being created later.
    expect(rows.map((r) => r.id)).toEqual([3, 1]);
    expect(await listShippedShipments(db, 999)).toEqual([]);
  });

  it("listShipmentItems joins order-item facts for one shipment", async () => {
    const { db } = seeded();
    const rows = await listShipmentItems(db, 1);
    expect(rows).toEqual([
      {
        shipment_id: 1,
        order_item_id: 10,
        quantity: 1,
        name: "Tee",
        ordered_quantity: 1,
        product_id: 5,
        price_cents: 2000,
      },
      {
        shipment_id: 1,
        order_item_id: 11,
        quantity: 1,
        name: "Cap",
        ordered_quantity: 2,
        product_id: null,
        price_cents: 1000,
      },
    ]);
    expect(await listShipmentItems(db, 999)).toEqual([]);
  });

  it("listShipmentItemsForOrder spans every shipment in the order", async () => {
    const { db } = seeded();
    const rows = await listShipmentItemsForOrder(db, 1);
    expect(
      rows.map((r) => [r.shipment_id, r.order_item_id, r.quantity]),
    ).toEqual([
      [1, 10, 1],
      [1, 11, 1],
      [3, 11, 1],
    ]);
    expect(await listShipmentItemsForOrder(db, 999)).toEqual([]);
  });

  it("returns empty lists when D1 omits the results field", async () => {
    const stmt = {
      bind() {
        return stmt;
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
    expect(await listShipments(db, 1)).toEqual([]);
    expect(await listShippedShipments(db, 1)).toEqual([]);
    expect(await listShipmentItems(db, 1)).toEqual([]);
    expect(await listShipmentItemsForOrder(db, 1)).toEqual([]);
  });
});
