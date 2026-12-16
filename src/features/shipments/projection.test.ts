import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import { orderProjectionStatement, ORDER_PROJECTION_SQL } from "./projection";

describe("shipments/projection", () => {
  it("orderProjectionStatement binds the order id and matches the shared SQL", async () => {
    const fake = createFakeD1();
    const stmt = orderProjectionStatement(fake.db, 42) as unknown as {
      sql: string;
      params: unknown[];
    };
    expect(stmt.sql).toBe(ORDER_PROJECTION_SQL);
    expect(stmt.params).toEqual([42]);
    fake.close();
  });

  it("projects unshipped orders as unfulfilled and shipped partials as partially_fulfilled", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, amount_total_cents) VALUES (1, 1000), (2, 1000), (3, 1000), (4, 1000);
        INSERT INTO order_items (id, order_id, name, price_cents, quantity, requires_shipping)
          VALUES (101, 1, 'A', 100, 2, 1), (102, 2, 'B', 100, 2, 1), (103, 4, 'D', 100, 1, 1);
        INSERT INTO shipments (id, public_id, order_id, status, carrier, tracking_number, label_url, shipped_at)
          VALUES
            (1, 'shp_aaaaaaaaaa', 2, 'shipped', 'ups', 'UP1', 'https://label/1', '2026-01-01 10:00:00'),
            (2, 'shp_bbbbbbbbbb', 4, 'shipped', 'dpd', 'DP2', 'https://label/2', '2026-01-02 10:00:00'),
            (3, 'shp_cccccccccc', 4, 'shipped', 'royal_mail', 'RM3', 'https://label/3', '2026-01-03 10:00:00');
        INSERT INTO shipment_items (shipment_id, order_item_id, quantity) VALUES
          (1, 102, 1),
          (2, 103, 1),
          (3, 103, 1);
      `,
    });

    // Order 1: has a shipment row? no -> projection WHERE EXISTS skips it.
    await orderProjectionStatement(fake.db, 1).run();
    const untouched = await fake.db
      .prepare(
        "SELECT fulfillment_status, tracking_number FROM orders WHERE id = 1",
      )
      .first<{ fulfillment_status: string; tracking_number: string | null }>();
    expect(untouched).toEqual({
      fulfillment_status: "unfulfilled",
      tracking_number: null,
    });

    // Order 2: 1 of 2 shipped units -> partially fulfilled; earliest shipped shipment projected.
    await orderProjectionStatement(fake.db, 2).run();
    const partial = await fake.db
      .prepare(
        "SELECT fulfillment_status, tracking_carrier, tracking_number, label_url, fulfilled_at FROM orders WHERE id = 2",
      )
      .first<Record<string, unknown>>();
    expect(partial).toMatchObject({
      fulfillment_status: "partially_fulfilled",
      tracking_carrier: "ups",
      tracking_number: "UP1",
      label_url: "https://label/1",
    });
    expect(partial?.fulfilled_at).toBeTruthy();

    // Order 3: shipment exists with no items but is shipped -> fulfilled (legacy rule).
    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (4, 'shp_dddddddddd', 3, 'shipped')",
      )
      .run();
    await orderProjectionStatement(fake.db, 3).run();
    expect(
      (
        await fake.db
          .prepare("SELECT fulfillment_status FROM orders WHERE id = 3")
          .first<{ fulfillment_status: string }>()
      )?.fulfillment_status,
    ).toBe("fulfilled");

    // Order 4: all shipped -> fulfilled; earliest shipped package wins the projection.
    await orderProjectionStatement(fake.db, 4).run();
    const fulfilled = await fake.db
      .prepare(
        "SELECT fulfillment_status, tracking_carrier, tracking_number FROM orders WHERE id = 4",
      )
      .first<Record<string, unknown>>();
    expect(fulfilled).toMatchObject({
      fulfillment_status: "fulfilled",
      tracking_carrier: "dpd",
      tracking_number: "DP2",
    });

    fake.close();
  });

  it("projects an unshipped shipment as unfulfilled and clears nothing improperly", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, amount_total_cents, fulfillment_status) VALUES (9, 1000, 'fulfilled');
        INSERT INTO order_items (order_id, name, price_cents, quantity, requires_shipping)
          VALUES (9, 'A', 100, 1, 1);
        INSERT INTO shipments (id, public_id, order_id, status)
          VALUES (5, 'shp_eeeeeeeeee', 9, 'pending');
      `,
    });
    await orderProjectionStatement(fake.db, 9).run();
    const row = await fake.db
      .prepare(
        "SELECT fulfillment_status, tracking_number FROM orders WHERE id = 9",
      )
      .first<{ fulfillment_status: string; tracking_number: string | null }>();
    expect(row).toEqual({
      fulfillment_status: "unfulfilled",
      tracking_number: null,
    });
    fake.close();
  });

  it("can project a shipment in the same batch as a shipment write", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, amount_total_cents) VALUES (7, 1000);
        INSERT INTO order_items (id, order_id, name, price_cents, quantity, requires_shipping)
          VALUES (70, 7, 'Tee', 100, 1, 1);
      `,
    });
    await fake.db.batch([
      fake.db.prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (6, 'shp_ffffffffff', 7, 'shipped')",
      ),
      fake.db.prepare(
        "INSERT INTO shipment_items (shipment_id, order_item_id, quantity) VALUES (6, 70, 1)",
      ),
      orderProjectionStatement(fake.db, 7),
    ]);
    expect(
      (
        await fake.db
          .prepare("SELECT fulfillment_status FROM orders WHERE id = 7")
          .first<{ fulfillment_status: string }>()
      )?.fulfillment_status,
    ).toBe("fulfilled");
    fake.close();
  });
});
