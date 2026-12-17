import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  cancelShipment,
  createShipment,
  ensureSingleShipment,
  getShipment,
  getShipmentByPublicId,
  getSingleShipmentForOrder,
  listRemainingOrderItems,
  orderLabelEligibility,
  orderShipmentSummary,
  shipShipment,
  unshShipment,
} from "./db";

function orderDb() {
  return createFakeD1({
    seed: `
      INSERT INTO orders (id, public_id, amount_total_cents, status, delivery_method, fulfillment_status)
        VALUES
          (1, 'ord_aaaaaaaaaa', 5000, 'paid', 'shipping', 'unfulfilled'),
          (2, 'ord_bbbbbbbbbb', 5000, 'paid', 'pickup', 'unfulfilled'),
          (3, 'ord_cccccccccc', 5000, 'pending', 'shipping', 'unfulfilled'),
          (4, 'ord_dddddddddd', 5000, 'paid', 'shipping', 'fulfilled');
      INSERT INTO order_items (id, order_id, name, price_cents, quantity, requires_shipping)
        VALUES
          (101, 1, 'Tee', 1000, 3, 1), (102, 1, 'Cap', 800, 1, 1), (103, 1, 'Gift card', 500, 5, 0),
          (201, 2, 'Tee', 1000, 1, 1), (301, 3, 'Tee', 1000, 1, 1), (401, 4, 'Tee', 1000, 1, 1);
    `,
  });
}

describe("shipments/db reads", () => {
  it("looks up shipments by id/public id and order single-shipment rule", async () => {
    const fake = orderDb();
    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (10, 'shp_aaaaaaaaaa', 1, 'pending')",
      )
      .run();
    expect((await getShipment(fake.db, 10))?.public_id).toBe("shp_aaaaaaaaaa");
    expect(await getShipment(fake.db, 999)).toBeNull();
    expect((await getShipmentByPublicId(fake.db, "shp_aaaaaaaaaa"))?.id).toBe(
      10,
    );
    expect(await getShipmentByPublicId(fake.db, "shp_missing000")).toBeNull();
    expect((await getSingleShipmentForOrder(fake.db, 1))?.id).toBe(10);

    // A cancelled package does not count as active; two active packages → null.
    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (11, 'shp_bbbbbbbbbb', 1, 'cancelled')",
      )
      .run();
    expect((await getSingleShipmentForOrder(fake.db, 1))?.id).toBe(10);
    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (12, 'shp_cccccccccc', 1, 'pending')",
      )
      .run();
    expect(await getSingleShipmentForOrder(fake.db, 1)).toBeNull();
    expect(await getSingleShipmentForOrder(fake.db, 999)).toBeNull();
    fake.close();
  });

  it("computes remaining order items excluding cancelled shipments and digital lines", async () => {
    const fake = orderDb();
    await fake.db.exec(
      `INSERT INTO shipments (id, public_id, order_id, status)
         VALUES (10, 'shp_aaaaaaaaaa', 1, 'shipped'),
                (11, 'shp_bbbbbbbbbb', 1, 'pending'),
                (12, 'shp_cccccccccc', 1, 'cancelled');
       INSERT INTO shipment_items (shipment_id, order_item_id, quantity)
         VALUES (10, 101, 1), (11, 101, 1), (12, 101, 2), (10, 102, 1);`,
    );
    const remaining = await listRemainingOrderItems(fake.db, 1);
    expect(remaining).toEqual([
      {
        order_item_id: 101,
        name: "Tee",
        ordered_quantity: 3,
        allocated_quantity: 2, // cancelled qty 2 excluded
        remaining_quantity: 1,
      },
    ]);
    expect(await listRemainingOrderItems(fake.db, 999)).toEqual([]);
    fake.close();
  });

  it("orderLabelEligibility distinguishes multi_package, partially_packed, and ok", async () => {
    const fake = orderDb();
    // No active package yet, nothing packed → ok.
    expect(await orderLabelEligibility(fake.db, 1)).toBe("ok");

    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (10, 'shp_aaaaaaaaaa', 1, 'pending')",
      )
      .run();
    expect(await orderLabelEligibility(fake.db, 1)).toBe("partially_packed");

    // All shippable units packed across that one active package → ok.
    await fake.db
      .prepare(
        `INSERT INTO shipment_items (shipment_id, order_item_id, quantity) VALUES (10, 101, 3), (10, 102, 1);`,
      )
      .run();
    expect(await orderLabelEligibility(fake.db, 1)).toBe("ok");

    // A second active package makes it multi_package; a cancelled one does not.
    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (11, 'shp_bbbbbbbbbb', 1, 'cancelled')",
      )
      .run();
    expect(await orderLabelEligibility(fake.db, 1)).toBe("ok");
    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (12, 'shp_cccccccccc', 1, 'pending')",
      )
      .run();
    expect(await orderLabelEligibility(fake.db, 1)).toBe("multi_package");
    fake.close();
  });

  it("orderShipmentSummary aggregates counts and shipped/shippable units", async () => {
    const fake = orderDb();
    await fake.db.exec(
      `INSERT INTO shipments (id, public_id, order_id, status)
         VALUES (10, 'shp_aaaaaaaaaa', 1, 'shipped'),
                (11, 'shp_bbbbbbbbbb', 1, 'pending'),
                (12, 'shp_cccccccccc', 1, 'shipped');
       INSERT INTO shipment_items (shipment_id, order_item_id, quantity)
         VALUES (10, 101, 2), (11, 101, 1), (12, 102, 1);`,
    );
    expect(await orderShipmentSummary(fake.db, 1)).toEqual({
      shipment_count: 3,
      shipped_units: 3, // 2 + 1 from shipped shipments only
      shippable_units: 4, // 3 + 1 physical order items (digital excluded)
    });
    expect(await orderShipmentSummary(fake.db, 999)).toEqual({
      shipment_count: 0,
      shipped_units: 0,
      shippable_units: 0,
    });
    fake.close();
  });
});

describe("ensureSingleShipment", () => {
  it("returns an existing single active shipment without creating another", async () => {
    const fake = orderDb();
    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (10, 'shp_aaaaaaaaaa', 1, 'pending')",
      )
      .run();
    expect((await ensureSingleShipment(fake.db, 1))?.id).toBe(10);
    expect(
      await fake.db.prepare("SELECT COUNT(*) AS n FROM shipments").first(),
    ).toEqual({ n: 1 });
    fake.close();
  });

  it("refuses when there are multiple active shipments", async () => {
    const fake = orderDb();
    await fake.db
      .prepare(
        `INSERT INTO shipments (id, public_id, order_id, status)
           VALUES (10, 'shp_aaaaaaaaaa', 1, 'pending'), (11, 'shp_bbbbbbbbbb', 1, 'pending')`,
      )
      .run();
    expect(await ensureSingleShipment(fake.db, 1)).toBeNull();
    fake.close();
  });

  it("creates one pending shipment copying every physical line and ignores cancelled packages", async () => {
    const fake = orderDb();
    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (10, 'shp_aaaaaaaaaa', 1, 'cancelled')",
      )
      .run();
    const created = await ensureSingleShipment(fake.db, 1);
    expect(created).toMatchObject({ order_id: 1, status: "pending" });
    expect(created?.public_id).toMatch(/^shp_/);
    const items = await fake.db
      .prepare(
        "SELECT order_item_id, quantity FROM shipment_items WHERE shipment_id = ? ORDER BY order_item_id",
      )
      .bind(created!.id)
      .all<{ order_item_id: number; quantity: number }>();
    expect(items.results).toEqual([
      { order_item_id: 101, quantity: 3 },
      { order_item_id: 102, quantity: 1 },
    ]);
    // A second call returns the same created shipment.
    expect((await ensureSingleShipment(fake.db, 1))?.id).toBe(created!.id);
    fake.close();
  });

  it("mirrors legacy fulfillment projections when creating a shipped package", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, status, delivery_method, fulfillment_status, tracking_carrier, tracking_number, label_url, fulfilled_at)
          VALUES (1, 'ord_aaaaaaaaaa', 5000, 'paid', 'shipping', 'fulfilled', 'ups', 'UP1', 'https://label/1', '2026-01-01 10:00:00');
        INSERT INTO order_items (id, order_id, name, price_cents, quantity, requires_shipping)
          VALUES (101, 1, 'Tee', 1000, 1, 1);
      `,
    });
    const created = await ensureSingleShipment(fake.db, 1);
    expect(created).toMatchObject({
      status: "shipped",
      carrier: "ups",
      tracking_number: "UP1",
      label_url: "https://label/1",
      shipped_at: "2026-01-01 10:00:00",
    });
    fake.close();
  });

  it("returns null for unpaid, pickup, fulfilled? and digital-only orders", async () => {
    const fake = orderDb();
    expect(await ensureSingleShipment(fake.db, 2)).toBeNull(); // pickup
    expect(await ensureSingleShipment(fake.db, 3)).toBeNull(); // pending payment
    expect(await ensureSingleShipment(fake.db, 999)).toBeNull();

    const digital = createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, status, delivery_method, fulfillment_status)
          VALUES (1, 'ord_aaaaaaaaaa', 500, 'paid', 'shipping', 'unfulfilled');
        INSERT INTO order_items (id, order_id, name, price_cents, quantity, requires_shipping)
          VALUES (101, 1, 'Ebook', 500, 1, 0);
      `,
    });
    expect(await ensureSingleShipment(digital.db, 1)).toBeNull();
    digital.close();
    fake.close();
  });
});

describe("createShipment", () => {
  it("packs validated allocations into a pending shipment and updates remaining units", async () => {
    const fake = orderDb();
    const created = await createShipment(fake.db, 1, [
      { orderItemId: 101, quantity: 1 },
      { orderItemId: 102, quantity: 1 },
    ]);
    expect(created).toMatchObject({ order_id: 1, status: "pending" });
    expect(
      (await listRemainingOrderItems(fake.db, 1)).map((r) => [
        r.order_item_id,
        r.remaining_quantity,
      ]),
    ).toEqual([[101, 2]]);

    const second = await createShipment(fake.db, 1, [
      { orderItemId: 101, quantity: 2 },
    ]);
    expect(second).not.toBeNull();
    expect(await listRemainingOrderItems(fake.db, 1)).toEqual([]);
    fake.close();
  });

  it("returns null for invalid allocations, non-physical items, or ineligible orders", async () => {
    const fake = orderDb();
    expect(await createShipment(fake.db, 1, [])).toBeNull();
    expect(
      await createShipment(fake.db, 1, [{ orderItemId: 101, quantity: 0 }]),
    ).toBeNull();
    expect(
      await createShipment(fake.db, 1, [{ orderItemId: 101, quantity: 4 }]),
    ).toBeNull();
    expect(
      await createShipment(fake.db, 1, [{ orderItemId: 999, quantity: 1 }]),
    ).toBeNull();
    // Digital item cannot be packed.
    expect(
      await createShipment(fake.db, 1, [{ orderItemId: 103, quantity: 1 }]),
    ).toBeNull();
    // Pickup / unpaid orders fail the INSERT eligibility guard.
    expect(
      await createShipment(fake.db, 2, [{ orderItemId: 201, quantity: 1 }]),
    ).toBeNull();
    expect(
      await createShipment(fake.db, 3, [{ orderItemId: 301, quantity: 1 }]),
    ).toBeNull();
    expect(
      await fake.db.prepare("SELECT COUNT(*) AS n FROM shipments").first(),
    ).toEqual({ n: 0 });
    fake.close();
  });
});

describe("shipment state transitions", () => {
  function shippingDb() {
    return createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, status, delivery_method, fulfillment_status)
          VALUES (1, 'ord_aaaaaaaaaa', 5000, 'paid', 'shipping', 'unfulfilled'),
                 (2, 'ord_bbbbbbbbbb', 5000, 'paid', 'shipping', 'unfulfilled');
        INSERT INTO order_items (id, order_id, name, price_cents, quantity, requires_shipping)
          VALUES (101, 1, 'Tee', 1000, 2, 1), (201, 2, 'Tee', 1000, 2, 1);
        INSERT INTO shipments (id, public_id, order_id, status)
          VALUES (10, 'shp_aaaaaaaaaa', 1, 'pending'), (20, 'shp_bbbbbbbbbb', 2, 'pending');
        INSERT INTO shipment_items (shipment_id, order_item_id, quantity)
          VALUES (10, 101, 2), (20, 201, 1);
      `,
    });
  }

  it("shipShipment dispatches a pending package, projects fulfillment, and queues notification", async () => {
    const fake = shippingDb();
    const shipped = await shipShipment(fake.db, 10, 1, "royal_mail", "RM123");
    expect(shipped).toBe(true);
    expect(
      await fake.db
        .prepare(
          "SELECT status, carrier, tracking_number, shipped_at FROM shipments WHERE id = 10",
        )
        .first(),
    ).toMatchObject({
      status: "shipped",
      carrier: "royal_mail",
      tracking_number: "RM123",
    });
    expect(
      await fake.db
        .prepare("SELECT fulfillment_status FROM orders WHERE id = 1")
        .first(),
    ).toEqual({ fulfillment_status: "fulfilled" });
    expect(
      await fake.db
        .prepare(
          "SELECT order_id, kind, state FROM order_notifications WHERE order_id = 1",
        )
        .first(),
    ).toEqual({
      order_id: 1,
      kind: "order-shipped:shp_aaaaaaaaaa",
      state: "pending",
    });

    // Duplicate dispatch is refused and does not revive a sent notification.
    await fake.db
      .prepare(
        "UPDATE order_notifications SET state = 'sent' WHERE order_id = 1",
      )
      .run();
    expect(await shipShipment(fake.db, 10, 1, "royal_mail", "RM123")).toBe(
      false,
    );
    expect(
      await fake.db
        .prepare("SELECT state FROM order_notifications WHERE order_id = 1")
        .first(),
    ).toEqual({ state: "sent" });
    fake.close();
  });

  it("shipShipment revives skipped/sent notifications on a real re-dispatch but leaves dead alone", async () => {
    const fake = shippingDb();
    await fake.db
      .prepare(
        "INSERT INTO order_notifications (order_id, kind, state) VALUES (1, 'order-shipped:shp_aaaaaaaaaa', 'sent')",
      )
      .run();
    await shipShipment(fake.db, 10, 1, "ups", "UP1");
    expect(
      await fake.db
        .prepare(
          "SELECT state, attempts FROM order_notifications WHERE order_id = 1",
        )
        .first(),
    ).toMatchObject({ state: "pending", attempts: 0 });

    // Dead stays dead.
    await unshShipment(fake.db, 10, 1);
    await fake.db
      .prepare(
        "UPDATE order_notifications SET state = 'dead' WHERE order_id = 1",
      )
      .run();
    await shipShipment(fake.db, 10, 1, "ups", "UP2");
    expect(
      await fake.db
        .prepare("SELECT state FROM order_notifications WHERE order_id = 1")
        .first(),
    ).toEqual({ state: "dead" });
    fake.close();
  });

  it("shipShipment refuses while a label purchase is in flight, and projects partial fulfillment", async () => {
    const fake = shippingDb();
    await fake.db
      .prepare(
        "INSERT INTO shipping_labels (shipment_id, status, provider_shipment_id) VALUES (10, 'purchasing', 'q1')",
      )
      .run();
    expect(await shipShipment(fake.db, 10, 1, "ups", "UP1")).toBe(false);
    expect(
      await fake.db
        .prepare("SELECT status FROM shipments WHERE id = 10")
        .first(),
    ).toEqual({ status: "pending" });

    // Order 2 has 2 units but its shipment only packs 1 → partially_fulfilled.
    expect(await shipShipment(fake.db, 20, 2, "dhl", "DHL1")).toBe(true);
    expect(
      await fake.db
        .prepare("SELECT fulfillment_status FROM orders WHERE id = 2")
        .first(),
    ).toEqual({ fulfillment_status: "partially_fulfilled" });
    fake.close();
  });

  it("unshShipment returns only shipped rows to pending and clears shipment fields", async () => {
    const fake = shippingDb();
    await shipShipment(fake.db, 10, 1, "ups", "UP1");
    expect(await unshShipment(fake.db, 10, 1)).toBe(true);
    expect(
      await fake.db
        .prepare(
          "SELECT status, carrier, tracking_number, shipped_at FROM shipments WHERE id = 10",
        )
        .first(),
    ).toEqual({
      status: "pending",
      carrier: null,
      tracking_number: null,
      shipped_at: null,
    });
    expect(
      await fake.db
        .prepare(
          "SELECT fulfillment_status, tracking_number FROM orders WHERE id = 1",
        )
        .first(),
    ).toEqual({ fulfillment_status: "unfulfilled", tracking_number: null });
    expect(await unshShipment(fake.db, 10, 1)).toBe(false);
    expect(await unshShipment(fake.db, 999, 1)).toBe(false);
    fake.close();
  });

  it("cancelShipment cancels pending packages, deletes quoted/failed labels, and refuses money-backed labels", async () => {
    const fake = shippingDb();
    // Missing / wrong order / non-pending.
    expect(await cancelShipment(fake.db, 999, 1)).toBe("not_pending");
    expect(await cancelShipment(fake.db, 10, 2)).toBe("not_pending");
    await fake.db
      .prepare("UPDATE shipments SET status = 'shipped' WHERE id = 20")
      .run();
    expect(await cancelShipment(fake.db, 20, 2)).toBe("not_pending");
    await fake.db
      .prepare("UPDATE shipments SET status = 'pending' WHERE id = 20")
      .run();

    for (const status of ["purchased", "purchasing", "uncertain"] as const) {
      await fake.db
        .prepare(
          "INSERT INTO shipping_labels (shipment_id, status, provider_shipment_id) VALUES (10, ?, 'q') ON CONFLICT(shipment_id) DO UPDATE SET status = excluded.status",
        )
        .bind(status)
        .run();
      expect(await cancelShipment(fake.db, 10, 1)).toBe("label_attached");
      expect(
        await fake.db
          .prepare("SELECT status FROM shipments WHERE id = 10")
          .first(),
      ).toEqual({ status: "pending" });
    }

    // Quoted/failed labels carry no money → deleted with the package.
    for (const status of ["quoted", "failed"] as const) {
      await fake.db
        .prepare("UPDATE shipping_labels SET status = ? WHERE shipment_id = 10")
        .bind(status)
        .run();
      await fake.db
        .prepare("UPDATE shipments SET status = 'pending' WHERE id = 10")
        .run();
      expect(await cancelShipment(fake.db, 10, 1)).toBe("cancelled");
      expect(
        await fake.db
          .prepare("SELECT status FROM shipments WHERE id = 10")
          .first(),
      ).toEqual({ status: "cancelled" });
      expect(
        await fake.db
          .prepare(
            "SELECT COUNT(*) AS n FROM shipping_labels WHERE shipment_id = 10",
          )
          .first(),
      ).toEqual({ n: 0 });
      expect(
        await fake.db
          .prepare("SELECT fulfillment_status FROM orders WHERE id = 1")
          .first(),
      ).toEqual({ fulfillment_status: "unfulfilled" });
    }

    // Cancelled package units are packable again.
    expect(
      await createShipment(fake.db, 1, [{ orderItemId: 101, quantity: 2 }]),
    ).not.toBeNull();
    fake.close();
  });
});

describe("shipments/db fallback branches", () => {
  it("returns empty/default values when reads have no result rows", async () => {
    const stmt = {
      bind: () => stmt,
      all: async () => ({}),
      first: async () => null,
    };
    const db = { prepare: () => stmt } as unknown as D1Database;
    expect(await listRemainingOrderItems(db, 1)).toEqual([]);
    expect(await orderShipmentSummary(db, 1)).toEqual({
      shipment_count: 0,
      shipped_units: 0,
      shippable_units: 0,
    });
  });

  it("treats empty batch results as no state transition", async () => {
    const fake = orderDb();
    const losingDb = {
      prepare: fake.db.prepare.bind(fake.db),
      batch: async () => [],
    } as unknown as D1Database;
    expect(await ensureSingleShipment(losingDb, 1)).toBeNull();
    expect(await shipShipment(losingDb, 10, 1, "ups", "UP1")).toBe(false);
    expect(await unshShipment(losingDb, 10, 1)).toBe(false);

    await fake.db
      .prepare(
        "INSERT INTO shipments (id, public_id, order_id, status) VALUES (10, 'shp_aaaaaaaaaa', 1, 'pending')",
      )
      .run();
    expect(await cancelShipment(losingDb, 10, 1)).toBe("not_pending");
    fake.close();
  });
});
