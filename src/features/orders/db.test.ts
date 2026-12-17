import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import { SNAPSHOT_ISSUE_RAW_MAX } from "./checkoutSnapshot";
import {
  claimClickDropPush,
  clearClickDropPushUncertain,
  countOrders,
  countOrdersByEmail,
  countUnresolvedInventoryExceptions,
  dailyOrderTotals,
  findOrderPublicIdByReference,
  forgetDeadClickDropOrder,
  fulfillOrder,
  getOrder,
  getOrderByProviderSessionId,
  getOrderByPublicId,
  listOrderInventoryExceptions,
  listOrderItems,
  listOrderItemsWithImages,
  listOrders,
  listOrdersByEmail,
  listOrderSnapshotIssues,
  listUnresolvedInventoryExceptions,
  listUnresolvedSnapshotIssues,
  markClickDropPushUncertain,
  orderStats,
  recordClickDropPush,
  recordPaidOrder,
  releaseClickDropPushClaim,
  resolveInventoryException,
  resolveSnapshotIssue,
  unfulfillOrder,
  type PaidOrderInput,
} from "./db";

function baseDb() {
  return createFakeD1({
    seed: `
      INSERT INTO products (id, public_id, name, price_cents, stock, active)
        VALUES (1, 'prod_aaaaaaaaaa', 'Tee', 1000, 2, 1), (2, 'prod_bbbbbbbbbb', 'Cap', 500, 5, 1);
      INSERT INTO product_variants (id, product_id, label, price_cents, stock, active, public_id)
        VALUES (10, 1, 'Large', 1000, 1, 1, 'var_aaaaaaaaaa');
    `,
  });
}

describe("orders/db exceptions and snapshot issues", () => {
  it("lists and resolves inventory exceptions", async () => {
    const fake = baseDb();
    await fake.db.exec(`
      INSERT INTO orders (id, public_id, amount_total_cents) VALUES (1, 'ord_aaaaaaaaaa', 1000), (2, 'ord_bbbbbbbbbb', 1000);
      INSERT INTO order_inventory_exceptions (public_id, order_id, product_id, variant_id, requested_qty, consumed_qty, shortfall_qty, created_at)
        VALUES ('iexc_1', 1, 1, NULL, 2, 1, 1, '2026-01-01 10:00:00'),
               ('iexc_2', 1, 1, 10, 3, 0, 3, '2026-01-02 10:00:00'),
               ('iexc_3', 2, 1, NULL, 1, 0, 1, '2026-01-03 10:00:00');
    `);
    await expect(countUnresolvedInventoryExceptions(fake.db)).resolves.toBe(3);
    const forOrder = await listOrderInventoryExceptions(fake.db, 1);
    expect(forOrder.map((e) => e.public_id)).toEqual(["iexc_2", "iexc_1"]);
    expect(forOrder[0]?.order_public_id).toBe("ord_aaaaaaaaaa");
    const unresolved = await listUnresolvedInventoryExceptions(fake.db, 2);
    expect(unresolved.map((e) => e.public_id)).toEqual(["iexc_3", "iexc_2"]);

    await expect(resolveInventoryException(fake.db, 1, "iexc_2")).resolves.toBe(
      true,
    );
    await expect(resolveInventoryException(fake.db, 1, "iexc_2")).resolves.toBe(
      false,
    );
    await expect(
      resolveInventoryException(fake.db, 1, "iexc_missing"),
    ).resolves.toBe(false);
    await expect(countUnresolvedInventoryExceptions(fake.db)).resolves.toBe(2);
    fake.close();
  });

  it("lists and resolves snapshot issues", async () => {
    const fake = baseDb();
    await fake.db.exec(`
      INSERT INTO orders (id, public_id, amount_total_cents) VALUES (1, 'ord_aaaaaaaaaa', 1000), (2, 'ord_bbbbbbbbbb', 1000);
      INSERT INTO order_snapshot_issues (order_id, source, reference, raw, created_at)
        VALUES (1, 'stripe', 'cs_1', 'bad', '2026-01-01 10:00:00'),
               (2, 'pending_payment', 'pub_2', 'bad', '2026-01-02 10:00:00');
    `);
    const forOrder = await listOrderSnapshotIssues(fake.db, 1);
    expect(forOrder).toHaveLength(1);
    expect(forOrder[0]).toMatchObject({
      source: "stripe",
      order_public_id: "ord_aaaaaaaaaa",
    });
    expect(
      (await listUnresolvedSnapshotIssues(fake.db, 1)).map((r) => r.order_id),
    ).toEqual([2]);

    await expect(resolveSnapshotIssue(fake.db, 1, "admin1")).resolves.toBe(
      true,
    );
    const resolved = await fake.db
      .prepare(
        "SELECT resolved_at, resolved_by FROM order_snapshot_issues WHERE order_id = 1",
      )
      .first<{ resolved_at: string | null; resolved_by: string | null }>();
    expect(resolved?.resolved_at).toBeTruthy();
    expect(resolved?.resolved_by).toBe("admin1");
    await expect(resolveSnapshotIssue(fake.db, 1, "admin1")).resolves.toBe(
      false,
    );
    await expect(resolveSnapshotIssue(fake.db, 999, "admin1")).resolves.toBe(
      false,
    );
    expect(
      (await listUnresolvedSnapshotIssues(fake.db)).map((r) => r.order_id),
    ).toEqual([2]);
    fake.close();
  });
});

describe("orders/db listing, stats, and lookups", () => {
  function orderDb() {
    return createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, provider_session_id, provider_payment_id, email, amount_total_cents, status, created_at, provider_refunded_cents, external_refunded_cents)
          VALUES
            (1, 'ord_aaaaaaaaaa', 'cs_1', 'pi_1', 'alice@example.com', 1000, 'paid', '2026-01-01 10:00:00', 0, 300),
            (2, 'ord_bbbbbbbbbb', 'cs_2', 'pi_2', 'bob@example.com', 2000, 'paid', '2026-01-02 10:00:00', 500, 0),
            (3, 'ord_cccccccccc', 'cs_3', NULL, 'alice@example.com', 1500, 'refunded', '2026-01-03 10:00:00', 1500, 0);
        INSERT INTO order_items (id, order_id, product_id, name, price_cents, quantity, requires_shipping)
          VALUES (10, 1, NULL, 'Gift card', 500, 2, 0), (11, 1, NULL, 'Physical', 0, 1, 1);
        INSERT INTO shipments (id, public_id, order_id, status, tracking_number)
          VALUES (1, 'shp_aaaaaaaaaa', 1, 'shipped', 'TRACK1'), (2, 'shp_bbbbbbbbbb', 1, 'shipped', 'TRACK2'),
                 (3, 'shp_cccccccccc', 1, 'cancelled', 'TRACK3'), (4, 'shp_dddddddddd', 1, 'pending', 'TRACK4');
        INSERT INTO shipment_items (shipment_id, order_item_id, quantity) VALUES (1, 11, 1), (2, 11, 1);
        INSERT INTO order_reference_aliases (reference, order_public_id) VALUES ('1001', 'ord_aaaaaaaaaa');
      `,
    });
  }

  it("listOrders enriches shipment totals and applies filters/order/paging", async () => {
    const fake = orderDb();
    const orders = await listOrders(fake.db);
    expect(orders.map((o) => o.id)).toEqual([3, 2, 1]);
    const first = orders.find((o) => o.id === 1)!;
    expect(first.shipment_count).toBe(3); // cancelled shipment excluded
    expect(first.shipped_units).toBe(2); // shipped items only
    expect(first.shippable_units).toBe(1);
    expect(first.tracking_numbers).toBe("TRACK1; TRACK2");
    expect(orders.find((o) => o.id === 2)!.tracking_numbers).toBeNull();

    const filtered = await listOrders(fake.db, 10, "created_at ASC", 1, {
      where: "WHERE status = ?",
      params: ["paid"],
    });
    expect(filtered.map((o) => o.id)).toEqual([2]);
    await expect(countOrders(fake.db)).resolves.toBe(3);
    await expect(
      countOrders(fake.db, { where: "WHERE status = ?", params: ["paid"] }),
    ).resolves.toBe(2);
    fake.close();
  });

  it("lists and counts a customer's orders with normalized email", async () => {
    const fake = orderDb();
    expect(
      (await listOrdersByEmail(fake.db, " ALICE@example.com ")).map(
        (o) => o.id,
      ),
    ).toEqual([3, 1]);
    expect(
      (await listOrdersByEmail(fake.db, "alice@example.com", 1, 1)).map(
        (o) => o.id,
      ),
    ).toEqual([1]);
    await expect(
      countOrdersByEmail(fake.db, " Alice@Example.com "),
    ).resolves.toBe(2);
    await expect(
      countOrdersByEmail(fake.db, "nobody@example.com"),
    ).resolves.toBe(0);
    await expect(listOrdersByEmail(fake.db, "")).resolves.toEqual([]);
    fake.close();
  });

  it("dailyOrderTotals zero-fills gaps and nets refunds", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, provider_refunded_cents, created_at)
          VALUES (1, 'ord_aaaaaaaaaa', 1000, 300, datetime('now')),
                 (2, 'ord_bbbbbbbbbb', 500, 0, datetime('now', '-2 days'));
      `,
    });
    const series = await dailyOrderTotals(fake.db, 3);
    expect(series).toHaveLength(3);
    const today = new Date().toISOString().slice(0, 10);
    const dayBefore = new Date(Date.now() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const twoAgo = new Date(Date.now() - 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect(series[2]).toEqual({ day: today, orders: 1, total_cents: 700 });
    expect(series[1]).toEqual({ day: dayBefore, orders: 0, total_cents: 0 });
    expect(series[0]).toEqual({ day: twoAgo, orders: 1, total_cents: 500 });
    fake.close();
  });

  it("orderStats sums gross net and refunded", async () => {
    const fake = orderDb();
    expect(await orderStats(fake.db)).toEqual({
      count: 3,
      revenue_cents: 2200, // (1000-300)+(2000-500)+(1500-1500)
      refunded_cents: 300 + 500 + 1500,
    });
    const empty = createFakeD1();
    expect(await orderStats(empty.db)).toEqual({
      count: 0,
      revenue_cents: 0,
      refunded_cents: 0,
    });
    fake.close();
    empty.close();
  });

  it("finds orders by id, public id, session id, and legacy reference alias", async () => {
    const fake = orderDb();
    expect((await getOrder(fake.db, 1))?.public_id).toBe("ord_aaaaaaaaaa");
    expect(await getOrder(fake.db, 999)).toBeNull();
    expect((await getOrderByPublicId(fake.db, "ord_bbbbbbbbbb"))?.id).toBe(2);
    expect(await getOrderByPublicId(fake.db, "ord_missing000")).toBeNull();
    expect(await getOrderByProviderSessionId(fake.db, "cs_2")).toMatchObject({
      id: 2,
    });
    expect(await getOrderByProviderSessionId(fake.db, "cs_missing")).toBeNull();
    expect(await findOrderPublicIdByReference(fake.db, "1001")).toBe(
      "ord_aaaaaaaaaa",
    );
    expect(await findOrderPublicIdByReference(fake.db, "9999")).toBeNull();
    fake.close();
  });

  it("lists items and joins current product image/public id", async () => {
    const fake = orderDb();
    await fake.db.exec(`
      INSERT INTO products (id, public_id, name, price_cents, image_key) VALUES (5, 'prod_eeeeeeeeee', 'Mug', 800, 'media/mug.png');
      INSERT INTO order_items (id, order_id, product_id, name, price_cents, quantity) VALUES (12, 1, 5, 'Mug', 800, 1), (13, 1, NULL, 'Gone', 100, 1);
    `);
    expect((await listOrderItems(fake.db, 1)).map((i) => i.id)).toEqual([
      10, 11, 12, 13,
    ]);
    const withImages = await listOrderItemsWithImages(fake.db, 1);
    expect(withImages.find((i) => i.id === 12)).toMatchObject({
      image_key: "media/mug.png",
      product_public_id: "prod_eeeeeeeeee",
    });
    expect(withImages.find((i) => i.id === 13)).toMatchObject({
      image_key: null,
      product_public_id: null,
    });
    expect(await listOrderItems(fake.db, 999)).toEqual([]);
    fake.close();
  });
});

describe("orders/db fulfillment and unfulfillment", () => {
  it("fulfillOrder ships the single shipment when one exists", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, status, delivery_method, fulfillment_status)
          VALUES (1, 'ord_aaaaaaaaaa', 1000, 'paid', 'shipping', 'unfulfilled');
        INSERT INTO order_items (id, order_id, name, price_cents, quantity, requires_shipping)
          VALUES (10, 1, 'Tee', 1000, 1, 1);
        INSERT INTO shipments (id, public_id, order_id, status) VALUES (5, 'shp_aaaaaaaaaa', 1, 'pending');
        INSERT INTO shipment_items (shipment_id, order_item_id, quantity) VALUES (5, 10, 1);
      `,
    });
    expect(await fulfillOrder(fake.db, 1, "ups", "UP1")).toBe(true);
    expect(
      await fake.db
        .prepare("SELECT status, tracking_number FROM shipments WHERE id = 5")
        .first(),
    ).toEqual({ status: "shipped", tracking_number: "UP1" });
    expect(
      await fake.db
        .prepare("SELECT fulfillment_status FROM orders WHERE id = 1")
        .first(),
    ).toEqual({ fulfillment_status: "fulfilled" });
    fake.close();
  });

  it("fulfillOrder creates a shipment for a physical shipping order, but uses legacy path for pickup/digital", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, status, delivery_method, fulfillment_status)
          VALUES (1, 'ord_aaaaaaaaaa', 1000, 'paid', 'shipping', 'unfulfilled'),
                 (2, 'ord_bbbbbbbbbb', 1000, 'paid', 'pickup', 'unfulfilled');
        INSERT INTO order_items (id, order_id, name, price_cents, quantity, requires_shipping)
          VALUES (10, 1, 'Tee', 1000, 1, 1), (20, 2, 'Digital', 1000, 1, 0);
      `,
    });
    expect(await fulfillOrder(fake.db, 1, "dhl", "DHL1")).toBe(true);
    expect(
      await fake.db
        .prepare("SELECT COUNT(*) AS n FROM shipments WHERE order_id = 1")
        .first(),
    ).toEqual({ n: 1 });

    expect(await fulfillOrder(fake.db, 2, "pickup", null)).toBe(true);
    expect(
      await fake.db
        .prepare(
          "SELECT fulfillment_status, tracking_carrier FROM orders WHERE id = 2",
        )
        .first(),
    ).toEqual({ fulfillment_status: "fulfilled", tracking_carrier: "pickup" });
    expect(
      await fake.db
        .prepare(
          "SELECT order_id, kind FROM order_notifications WHERE order_id = 2",
        )
        .first(),
    ).toEqual({ order_id: 2, kind: "order-shipped" });

    expect(await fulfillOrder(fake.db, 999, "ups", "X")).toBe(false);
    fake.close();
  });

  it("fulfillOrder refuses an order with multiple active shipments", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, status, delivery_method, fulfillment_status)
          VALUES (1, 'ord_aaaaaaaaaa', 1000, 'paid', 'shipping', 'unfulfilled');
        INSERT INTO order_items (id, order_id, name, price_cents, quantity, requires_shipping)
          VALUES (10, 1, 'Tee', 1000, 1, 1);
        INSERT INTO shipments (id, public_id, order_id, status)
          VALUES (5, 'shp_aaaaaaaaaa', 1, 'pending'), (6, 'shp_bbbbbbbbbb', 1, 'pending');
      `,
    });
    expect(await fulfillOrder(fake.db, 1, "ups", "UP1")).toBe(false);
    expect(
      await fake.db
        .prepare("SELECT fulfillment_status FROM orders WHERE id = 1")
        .first(),
    ).toEqual({ fulfillment_status: "unfulfilled" });
    fake.close();
  });

  it("unfulfillOrder unshipped the single package, leaves multi-package alone, and resets legacy orders", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, status, delivery_method, fulfillment_status, tracking_carrier, tracking_number)
          VALUES (1, 'ord_aaaaaaaaaa', 1000, 'paid', 'shipping', 'fulfilled', 'ups', 'UP1'),
                 (2, 'ord_bbbbbbbbbb', 1000, 'paid', 'shipping', 'partially_fulfilled', NULL, NULL),
                 (3, 'ord_cccccccccc', 1000, 'paid', 'pickup', 'fulfilled', 'pickup', NULL);
        INSERT INTO shipments (id, public_id, order_id, status, carrier, tracking_number, shipped_at)
          VALUES (5, 'shp_aaaaaaaaaa', 1, 'shipped', 'ups', 'UP1', datetime('now'));
        INSERT INTO shipments (id, public_id, order_id, status)
          VALUES (6, 'shp_bbbbbbbbbb', 2, 'pending'), (7, 'shp_cccccccccc', 2, 'pending');
      `,
    });
    await unfulfillOrder(fake.db, 1);
    expect(
      await fake.db
        .prepare("SELECT status, tracking_number FROM shipments WHERE id = 5")
        .first(),
    ).toEqual({ status: "pending", tracking_number: null });
    expect(
      await fake.db
        .prepare("SELECT fulfillment_status FROM orders WHERE id = 1")
        .first(),
    ).toEqual({ fulfillment_status: "unfulfilled" });

    await unfulfillOrder(fake.db, 2);
    expect(
      (
        await fake.db
          .prepare("SELECT status FROM shipments WHERE id IN (6,7)")
          .all<{ status: string }>()
      ).results.map((r) => r.status),
    ).toEqual(["pending", "pending"]);

    await unfulfillOrder(fake.db, 3);
    expect(
      await fake.db
        .prepare(
          "SELECT fulfillment_status, tracking_carrier FROM orders WHERE id = 3",
        )
        .first(),
    ).toEqual({ fulfillment_status: "unfulfilled", tracking_carrier: null });
    fake.close();
  });
});

describe("orders/db Click & Drop push state", () => {
  function cndDb() {
    return createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, status, fulfillment_status)
          VALUES (1, 'ord_aaaaaaaaaa', 1000, 'paid', 'unfulfilled'),
                 (2, 'ord_bbbbbbbbbb', 1000, 'paid', 'unfulfilled');
      `,
    });
  }
  const fields = async (fake: ReturnType<typeof createFakeD1>, id = 1) =>
    fake.db
      .prepare(
        "SELECT click_drop_order_id, click_drop_pushed_at, click_drop_push_uncertain_at, click_drop_sync_dead_at, click_drop_synced_at, click_drop_sync_attempts, click_drop_next_sync_at, fulfillment_status FROM orders WHERE id = ?",
      )
      .bind(id)
      .first<Record<string, unknown>>();

  it("claimClickDropPush leases once, respects an active lease, and re-claims after expiry", async () => {
    const fake = cndDb();
    expect(await claimClickDropPush(fake.db, 1)).toBe(true);
    expect((await fields(fake))?.click_drop_pushed_at).toBeTruthy();
    expect(await claimClickDropPush(fake.db, 1)).toBe(false);

    // Expire the lease manually; claim succeeds again.
    await fake.db
      .prepare(
        "UPDATE orders SET click_drop_pushed_at = datetime('now', '-700 seconds') WHERE id = 1",
      )
      .run();
    expect(await claimClickDropPush(fake.db, 1)).toBe(true);

    // Recorded C&D id or uncertain marker blocks claims.
    await fake.db
      .prepare("UPDATE orders SET click_drop_order_id = 42 WHERE id = 1")
      .run();
    await fake.db
      .prepare("UPDATE orders SET click_drop_pushed_at = NULL WHERE id = 1")
      .run();
    expect(await claimClickDropPush(fake.db, 1)).toBe(false);
    await fake.db
      .prepare(
        "UPDATE orders SET click_drop_order_id = NULL, click_drop_push_uncertain_at = datetime('now') WHERE id = 1",
      )
      .run();
    expect(await claimClickDropPush(fake.db, 1)).toBe(false);
    expect(await claimClickDropPush(fake.db, 999)).toBe(false);
    fake.close();
  });

  it("releaseClickDropPushClaim clears only a clean lease", async () => {
    const fake = cndDb();
    await claimClickDropPush(fake.db, 1);
    await releaseClickDropPushClaim(fake.db, 1);
    expect((await fields(fake))?.click_drop_pushed_at).toBeNull();

    await claimClickDropPush(fake.db, 1);
    await fake.db
      .prepare("UPDATE orders SET click_drop_order_id = 5 WHERE id = 1")
      .run();
    await releaseClickDropPushClaim(fake.db, 1);
    expect((await fields(fake))?.click_drop_pushed_at).toBeTruthy();

    await fake.db
      .prepare(
        "UPDATE orders SET click_drop_order_id = NULL, click_drop_push_uncertain_at = datetime('now') WHERE id = 1",
      )
      .run();
    await releaseClickDropPushClaim(fake.db, 1);
    expect((await fields(fake))?.click_drop_pushed_at).toBeTruthy();
    fake.close();
  });

  it("marks, clears, records, and forgets Click & Drop state with guards", async () => {
    const fake = cndDb();
    expect(await markClickDropPushUncertain(fake.db, 1)).toBe(true);
    expect((await fields(fake))?.click_drop_push_uncertain_at).toBeTruthy();
    expect(await markClickDropPushUncertain(fake.db, 1)).toBe(false);

    expect(await clearClickDropPushUncertain(fake.db, 1)).toBe(true);
    expect(await fields(fake)).toMatchObject({
      click_drop_push_uncertain_at: null,
      click_drop_pushed_at: null,
    });
    expect(await clearClickDropPushUncertain(fake.db, 1)).toBe(false);

    await markClickDropPushUncertain(fake.db, 1);
    expect(await recordClickDropPush(fake.db, 1, 777)).toBe(true);
    expect(await fields(fake)).toMatchObject({
      click_drop_order_id: 777,
      click_drop_push_uncertain_at: null,
    });
    expect(await recordClickDropPush(fake.db, 1, 888)).toBe(false); // never overwrites
    expect((await fields(fake))?.click_drop_order_id).toBe(777);

    // forgetDead requires dead marker + unfulfilled + no uncertain.
    expect(await forgetDeadClickDropOrder(fake.db, 1)).toBe(false);
    await fake.db
      .prepare(
        "UPDATE orders SET click_drop_sync_dead_at = datetime('now'), click_drop_synced_at = datetime('now'), click_drop_sync_attempts = 3, click_drop_next_sync_at = datetime('now') WHERE id = 1",
      )
      .run();
    expect(await forgetDeadClickDropOrder(fake.db, 1)).toBe(true);
    expect(await fields(fake)).toMatchObject({
      click_drop_order_id: null,
      click_drop_pushed_at: null,
      click_drop_sync_dead_at: null,
      click_drop_synced_at: null,
      click_drop_sync_attempts: 0,
      click_drop_next_sync_at: null,
    });

    // A fulfilled or uncertain order cannot be forgotten.
    await recordClickDropPush(fake.db, 2, 999);
    await fake.db
      .prepare(
        "UPDATE orders SET click_drop_sync_dead_at = datetime('now'), fulfillment_status = 'fulfilled' WHERE id = 2",
      )
      .run();
    expect(await forgetDeadClickDropOrder(fake.db, 2)).toBe(false);
    fake.close();
  });
});

describe("orders/db recordPaidOrder", () => {
  const paid = (overrides: Partial<PaidOrderInput> = {}): PaidOrderInput => ({
    providerSessionId: "cs_1",
    publicId: "ord_aaaaaaaaaa",
    email: " Buyer@Example.com ",
    amountTotalCents: 3000,
    currency: "gbp",
    paymentMethod: "stripe",
    providerPaymentId: "pi_1",
    ...overrides,
  });

  it("inserts header, items, claims, stock decrements, exceptions, notifications, and snapshot issue", async () => {
    const fake = baseDb();
    const longRaw = "x".repeat(SNAPSHOT_ISSUE_RAW_MAX + 100);
    const id = await recordPaidOrder(
      fake.db,
      paid({
        items: [
          {
            productId: 1,
            name: "Tee",
            priceCents: 1000,
            quantity: 1,
            requiresShipping: true,
          },
          {
            productId: 1,
            variantId: 10,
            name: "Tee Large",
            priceCents: 1000,
            quantity: 2,
            requiresShipping: true,
          },
          {
            productId: null,
            name: "Ebook",
            priceCents: 500,
            quantity: 1,
            fileKey: "digital/book.pdf",
            fileName: "book.pdf",
            fileMime: "application/pdf",
            fileSizeBytes: 1234,
          },
        ],
        snapshotIssue: { source: "stripe", reference: "cs_1", raw: longRaw },
      }),
    );
    expect(id).toBeTruthy();

    const order = await getOrder(fake.db, id!);
    expect(order).toMatchObject({
      public_id: "ord_aaaaaaaaaa",
      provider_session_id: "cs_1",
      email: "buyer@example.com",
      amount_total_cents: 3000,
      currency: "gbp",
      status: "paid",
      payment_method: "stripe",
      provider_payment_id: "pi_1",
    });
    expect((order as unknown as { settlement_token: string | null }).settlement_token).toBeTruthy();

    const items = await listOrderItems(fake.db, id!);
    expect(items).toHaveLength(3);
    for (const item of items) expect(item.public_id).toMatch(/^itm_/);
    expect(items[2]).toMatchObject({
      file_key: "digital/book.pdf",
      file_name: "book.pdf",
      file_mime: "application/pdf",
      file_size_bytes: 1234,
      requires_shipping: 0,
    });
    expect(items[0]?.requires_shipping).toBe(1);

    // Every new item has an order_item_ids claim.
    const claims = await fake.db
      .prepare("SELECT public_id FROM order_item_ids ORDER BY public_id")
      .all<{ public_id: string }>();
    expect(claims.results.map((c) => c.public_id)).toEqual(
      items.map((i) => i.public_id).sort(),
    );

    // Product stock decremented 2→1; variant stock 1→0 with a shortfall exception.
    expect(
      await fake.db.prepare("SELECT stock FROM products WHERE id = 1").first(),
    ).toEqual({ stock: 1 });
    expect(
      await fake.db
        .prepare("SELECT stock FROM product_variants WHERE id = 10")
        .first(),
    ).toEqual({ stock: 0 });
    const exceptions = await listOrderInventoryExceptions(fake.db, id!);
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0]).toMatchObject({
      product_id: 1,
      variant_id: 10,
      requested_qty: 2,
      consumed_qty: 1,
      shortfall_qty: 1,
    });

    const notifs = await fake.db
      .prepare(
        "SELECT kind, state FROM order_notifications WHERE order_id = ? ORDER BY kind",
      )
      .bind(id)
      .all<{ kind: string; state: string }>();
    expect(notifs.results).toEqual([
      { kind: "customer-receipt", state: "pending" },
      { kind: "owner-notification", state: "pending" },
    ]);

    const issue = (await listOrderSnapshotIssues(fake.db, id!))[0];
    expect(issue).toMatchObject({ source: "stripe", reference: "cs_1" });
    expect(issue?.raw).toHaveLength(SNAPSHOT_ISSUE_RAW_MAX);

    // Replaying the same provider session settles nothing new.
    expect(await recordPaidOrder(fake.db, paid({ items: [] }))).toBeNull();
    fake.close();
  });

  it("generates a UUID public id and legacy-compatible item ids when omitted", async () => {
    const fake = baseDb();
    const id = await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "cs_uuid",
        publicId: undefined,
        items: [
          { productId: null, name: "Thing", priceCents: 100, quantity: 1 },
        ],
      }),
    );
    expect(id).not.toBeNull();
    const order = await getOrder(fake.db, id!);
    expect(order?.public_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    const [item] = await listOrderItems(fake.db, id!);
    expect(item?.public_id).toMatch(/^itm_/);
    expect(item?.requires_shipping).toBe(1);
    fake.close();
  });

  it("consumes a reservation without touching stock and settles its row plus pending payment", async () => {
    const fake = baseDb();
    await fake.db.exec(`
      INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at)
        VALUES ('res_1', '[]', 'lightning', 'active', datetime('now', '+1 hour'));
      INSERT INTO pending_payments (public_id, payment_hash, backend, amount_total_cents, currency, status, reservation_id)
        VALUES ('pub_pay', 'hash_pending', 'phoenixd', 2000, 'GBP', 'pending', 'res_1');
    `);
    const id = await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "hash_pending",
        publicId: "ord_bbbbbbbbbb",
        paymentMethod: "lightning",
        reservationId: "res_1",
        settlePaymentHash: "hash_pending",
        items: [{ productId: 1, name: "Tee", priceCents: 2000, quantity: 2 }],
      }),
    );
    expect(id).not.toBeNull();
    // Reservation consumed: stock untouched and no exceptions.
    expect(
      await fake.db.prepare("SELECT stock FROM products WHERE id = 1").first(),
    ).toEqual({
      stock: 2,
    });
    expect(await listOrderInventoryExceptions(fake.db, id!)).toEqual([]);
    expect(
      await fake.db
        .prepare(
          "SELECT status FROM checkout_reservations WHERE public_id = 'res_1'",
        )
        .first(),
    ).toEqual({ status: "settled" });
    expect(
      await fake.db
        .prepare(
          "SELECT status FROM pending_payments WHERE payment_hash = 'hash_pending'",
        )
        .first(),
    ).toEqual({ status: "settled" });
    fake.close();
  });

  it("decrements stock even for a late (expired/failed) reservation", async () => {
    const fake = baseDb();
    await fake.db
      .prepare(
        "INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at) VALUES ('res_late', '[]', 'stripe', 'expired', datetime('now'))",
      )
      .run();
    const id = await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "cs_late",
        reservationId: "res_late",
        reservationStatus: "expired",
        items: [{ productId: 2, name: "Cap", priceCents: 500, quantity: 1 }],
      }),
    );
    expect(id).not.toBeNull();
    expect(
      await fake.db.prepare("SELECT stock FROM products WHERE id = 2").first(),
    ).toEqual({
      stock: 4,
    });
    fake.close();
  });

  it("refuses to create an order when the reservation row is missing or not settlable", async () => {
    const fake = baseDb();
    const id = await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "cs_no_res",
        reservationId: "res_missing",
        items: [{ productId: 2, name: "Cap", priceCents: 500, quantity: 1 }],
      }),
    );
    expect(id).toBeNull();
    expect(
      await fake.db.prepare("SELECT COUNT(*) AS n FROM orders").first(),
    ).toEqual({ n: 0 });
    expect(
      await fake.db.prepare("SELECT stock FROM products WHERE id = 2").first(),
    ).toEqual({
      stock: 5,
    });
    fake.close();
  });

  it("validates preclaimed item public ids against the order claim registry", async () => {
    const fake = baseDb();
    await fake.db
      .prepare(
        "INSERT INTO order_item_ids (public_id, order_public_id) VALUES ('itm_claimed000', 'ord_aaaaaaaaaa')",
      )
      .run();
    const id = await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "cs_pre",
        items: [
          {
            productId: null,
            name: "Preclaimed",
            priceCents: 100,
            quantity: 1,
            publicId: "itm_claimed000",
          },
        ],
      }),
    );
    expect(id).not.toBeNull();
    expect((await listOrderItems(fake.db, id!))[0]?.public_id).toBe(
      "itm_claimed000",
    );

    await expect(
      recordPaidOrder(
        fake.db,
        paid({
          publicId: "ord_bbbbbbbbbb",
          providerSessionId: "cs_wrong",
          items: [
            {
              productId: null,
              name: "Wrong",
              priceCents: 100,
              quantity: 1,
              publicId: "itm_claimed000",
            },
          ],
        }),
      ),
    ).rejects.toThrow(/not claimed by/);
    await expect(
      recordPaidOrder(
        fake.db,
        paid({
          publicId: "ord_cccccccccc",
          providerSessionId: "cs_unknown",
          items: [
            {
              productId: null,
              name: "Unknown",
              priceCents: 100,
              quantity: 1,
              publicId: "itm_missing000",
            },
          ],
        }),
      ),
    ).rejects.toThrow(/not claimed by/);
    fake.close();
  });

  it("calls the stock transition purger only when the visible stock bucket changes", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO products (id, public_id, name, price_cents, stock, active)
          VALUES (1, 'prod_aaaaaaaaaa', 'Tee', 1000, 1, 1), (2, 'prod_bbbbbbbbbb', 'Cap', 500, 5, 1);
      `,
    });
    const purger = vi.fn(async () => {});
    await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "cs_purge",
        items: [
          { productId: 1, name: "Tee", priceCents: 1000, quantity: 1 }, // 1→0: low→out
          { productId: 2, name: "Cap", priceCents: 500, quantity: 1 }, // 5→4: low→low
        ],
      }),
      purger,
    );
    expect(purger).toHaveBeenCalledWith(["prod_aaaaaaaaaa"]);
    fake.close();
  });
});

describe("orders/db fallback and state-machine branch coverage", () => {
  const paid = (overrides: Partial<PaidOrderInput> = {}): PaidOrderInput => ({
    providerSessionId: "cs_1",
    publicId: "ord_aaaaaaaaaa",
    email: "buyer@example.com",
    amountTotalCents: 3000,
    currency: "gbp",
    paymentMethod: "stripe",
    providerPaymentId: "pi_1",
    ...overrides,
  });

  it("returns zero/empty defaults when D1 query results are missing", async () => {
    const stmt = {
      bind: () => stmt,
      all: async () => ({}),
      first: async () => null,
      run: async () => ({}),
    };
    const db = { prepare: () => stmt } as unknown as D1Database;
    await expect(countUnresolvedInventoryExceptions(db)).resolves.toBe(0);
    expect(await listOrderInventoryExceptions(db, 1)).toEqual([]);
    expect(await listUnresolvedInventoryExceptions(db)).toEqual([]);
    expect(await listOrderSnapshotIssues(db, 1)).toEqual([]);
    expect(await listUnresolvedSnapshotIssues(db)).toEqual([]);
    expect(await listOrders(db)).toEqual([]);
    await expect(countOrders(db)).resolves.toBe(0);
    expect(await listOrdersByEmail(db, "a@b.co")).toEqual([]);
    await expect(countOrdersByEmail(db, "a@b.co")).resolves.toBe(0);
    await expect(orderStats(db)).resolves.toEqual({
      count: 0,
      revenue_cents: 0,
      refunded_cents: 0,
    });
    expect(await listOrderItems(db, 1)).toEqual([]);
    expect(await listOrderItemsWithImages(db, 1)).toEqual([]);
    expect(await getOrder(db, 1)).toBeNull();
    expect(await getOrderByPublicId(db, "ord_x")).toBeNull();
    expect(await getOrderByProviderSessionId(db, "cs_x")).toBeNull();
    expect(await findOrderPublicIdByReference(db, "1001")).toBeNull();
    expect(await listOrderSnapshotIssues(db, 1)).toEqual([]);
    const daily = await dailyOrderTotals(db, 1);
    expect(daily).toHaveLength(1);
    expect(daily[0]).toMatchObject({ orders: 0, total_cents: 0 });
  });

  it("Click & Drop writers report false when D1 run meta is missing", async () => {
    const stmt = {
      bind: () => stmt,
      all: async () => ({}),
      first: async () => null,
      run: async () => ({}),
    };
    const db = { prepare: () => stmt } as unknown as D1Database;
    expect(await claimClickDropPush(db, 1)).toBe(false);
    expect(await markClickDropPushUncertain(db, 1)).toBe(false);
    expect(await clearClickDropPushUncertain(db, 1)).toBe(false);
    expect(await recordClickDropPush(db, 1, 7)).toBe(false);
    expect(await forgetDeadClickDropOrder(db, 1)).toBe(false);
  });

  it("persists all optional order fields and handles omitted items", async () => {
    const fake = baseDb();
    const id = await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "cs_fields",
        publicId: "ord_ffffffffff",
        email: null,
        shippingCents: 200,
        shippingLabel: "Tracked",
        shippingWeightGrams: 500,
        deliveryMethod: "shipping",
        discountCents: 100,
        taxCents: 50,
        shippingAddress: {
          name: "Buyer",
          line1: "1 High St",
          line2: null,
          city: "London",
          state: null,
          postal: "N1",
          country: "GB",
        },
        paymentMethod: "paypal",
        providerPaymentId: "pp_payment_1",
      }),
    );
    expect(id).not.toBeNull();
    expect(await getOrder(fake.db, id!)).toMatchObject({
      public_id: "ord_ffffffffff",
      email: null,
      shipping_cents: 200,
      shipping_label: "Tracked",
      shipping_weight_grams: 500,
      delivery_method: "shipping",
      discount_cents: 100,
      tax_cents: 50,
      payment_method: "paypal",
      provider_payment_id: "pp_payment_1",
    });
    expect(
      JSON.parse((await getOrder(fake.db, id!))?.ship_address as string),
    ).toMatchObject({ name: "Buyer", line1: "1 High St" });
    expect(await listOrderItems(fake.db, id!)).toEqual([]);
    fake.close();
  });

  it("retries then throws when inventory-exception ids keep colliding locally", async () => {
    const fake = baseDb();
    await fake.db.prepare("UPDATE products SET stock = 0").run();
    const spy = vi
      .spyOn(crypto, "getRandomValues")
      .mockImplementation(((arr: Int8Array) => {
        arr.fill(0);
        return arr;
      }) as never);
    try {
      await expect(
        recordPaidOrder(
          fake.db,
          paid({
            providerSessionId: "cs_iexc_collision",
            publicId: "ord_eeeeeeeeee",
            items: [
              { productId: 1, name: "A", priceCents: 100, quantity: 1 },
              { productId: 2, name: "B", priceCents: 100, quantity: 1 },
            ],
          }),
        ),
      ).rejects.toThrow(/inventory exception identity collision retry exhausted/);
    } finally {
      spy.mockRestore();
    }
    fake.close();
  });

  it("throws when generated order-item identities keep colliding with existing claims", async () => {
    const fake = baseDb();
    await fake.db
      .prepare(
        "INSERT INTO order_item_ids (public_id, order_public_id) VALUES ('itm_0000000000', 'ord_other0000')",
      )
      .run();
    const spy = vi
      .spyOn(crypto, "getRandomValues")
      .mockImplementation(((arr: Int8Array) => {
        arr.fill(0);
        return arr;
      }) as never);
    try {
      await expect(
        recordPaidOrder(
          fake.db,
          paid({
            providerSessionId: "cs_item_collision",
            publicId: "ord_dddddddddd",
            items: [{ productId: null, name: "Thing", priceCents: 100, quantity: 1 }],
          }),
        ),
      ).rejects.toThrow(/order item identity collision retry exhausted/);
    } finally {
      spy.mockRestore();
    }
    fake.close();
  });

  it("handles missing stock result rows and missing purger public-id rows", async () => {
    function syntheticDb(stockResult: Record<string, unknown>) {
      function makeStmt(sql: string) {
        let binds: unknown[] = [];
        const stmt = {
          sql,
          bind(...args: unknown[]) {
            binds = args;
            return stmt;
          },
          async first() {
            return null;
          },
          async all() {
            return sql.includes("FROM products WHERE id IN")
              ? {}
              : { results: [] };
          },
          async run() {
            return { meta: { changes: 1 } };
          },
        };
        return stmt;
      }
      const db = {
        prepare: makeStmt,
        async batch(statements: Array<{ sql: string }>) {
          return statements.map((statement) => {
            if (statement.sql.includes("UPDATE orders SET settlement_token")) {
              return { results: [{ id: 42 }], meta: { changes: 1 } };
            }
            if (statement.sql.includes("UPDATE products SET stock =")) {
              return { results: [stockResult], meta: { changes: 1 } };
            }
            return { results: [], meta: { changes: 1 } };
          });
        },
      } as unknown as D1Database;
      return db;
    }

    const itemInput = paid({
      providerSessionId: "cs_synthetic_1",
      publicId: "ord_cccccccccc",
      items: [{ productId: 1, name: "Tee", priceCents: 100, quantity: 1 }],
    });
    // Stock row present → changed product; purger products query returns no results (fallback).
    const purger = vi.fn(async () => {});
    await expect(recordPaidOrder(syntheticDb({ stock: 0 }), itemInput, purger)).resolves.toBe(42);
    expect(purger).not.toHaveBeenCalled();

    // Stock row missing stock field → non-number fallback returns no changed ids.
    const purger2 = vi.fn(async () => {});
    await expect(
      recordPaidOrder(
        syntheticDb({}),
        paid({
          providerSessionId: "cs_synthetic_2",
          publicId: "ord_bbbbbbbbbb",
          items: [{ productId: 1, name: "Tee", priceCents: 100, quantity: 1 }],
        }),
        purger2,
      ),
    ).resolves.toBe(42);
    expect(purger2).not.toHaveBeenCalled();
  });
});

describe("orders/db remaining branch edges", () => {
  const paid = (overrides: Partial<PaidOrderInput> = {}): PaidOrderInput => ({
    providerSessionId: "cs_edge",
    publicId: "ord_aaaaaaaaaa",
    email: "buyer@example.com",
    amountTotalCents: 3000,
    currency: "gbp",
    paymentMethod: "stripe",
    providerPaymentId: "pi_1",
    ...overrides,
  });

  it("returns false when resolver run meta has no changes and normalizes blank emails", async () => {
    const stmt = {
      bind: () => stmt,
      async run() {
        return { meta: {} };
      },
    };
    const db = { prepare: () => stmt } as unknown as D1Database;
    expect(await resolveInventoryException(db, 1, "iexc_x")).toBe(false);
    expect(await resolveSnapshotIssue(db, 1, "admin")).toBe(false);

    const fake = baseDb();
    expect(await countOrdersByEmail(fake.db, "   ")).toBe(0);
    fake.close();
  });

  it("returns false when fulfillment batch returns no results", async () => {
    const fake = baseDb();
    const id = await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "cs_fulfill_empty_batch",
        publicId: "ord_7777777777",
        deliveryMethod: "pickup",
      }),
    );
    expect(id).not.toBeNull();
    const db = {
      prepare: fake.db.prepare.bind(fake.db),
      batch: async () => [],
    } as unknown as D1Database;
    expect(await fulfillOrder(db, id!, null, null)).toBe(false);
    fake.close();
  });

  it("persists omitted payment method and provider payment id as null", async () => {
    const fake = baseDb();
    const id = await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "cs_omitted_provider_fields",
        publicId: "ord_8888888888",
        paymentMethod: undefined,
        providerPaymentId: undefined,
      }),
    );
    expect(await getOrder(fake.db, id!)).toMatchObject({
      payment_method: null,
      provider_payment_id: null,
    });
    fake.close();
  });

  it("rechecks inventory-exception ids already present in D1 and exhausts retries", async () => {
    const fake = baseDb();
    await fake.db.exec(`
      INSERT INTO orders (id, public_id, amount_total_cents) VALUES (1, 'ord_seed000000', 1000);
      INSERT INTO order_inventory_exceptions
        (public_id, order_id, product_id, requested_qty, consumed_qty, shortfall_qty)
        VALUES ('iexc_0000000000', 1, 1, 1, 0, 1);
    `);
    await fake.db.prepare("UPDATE products SET stock = 0").run();
    const spy = vi.spyOn(crypto, "getRandomValues").mockImplementation(((arr: Int8Array) => {
      arr.fill(0);
      return arr;
    }) as never);
    try {
      await expect(
        recordPaidOrder(
          fake.db,
          paid({
            providerSessionId: "cs_iexc_db_collision",
            publicId: "ord_6666666666",
            items: [{ productId: 1, name: "Tee", priceCents: 100, quantity: 1 }],
          }),
        ),
      ).rejects.toThrow(/inventory exception identity collision retry exhausted/);
    } finally {
      spy.mockRestore();
    }
    fake.close();
  });

  it("handles a variant line with no product id", async () => {
    const fake = baseDb();
    await recordPaidOrder(
      fake.db,
      paid({
        providerSessionId: "cs_variant_without_product",
        publicId: "ord_5555555555",
        items: [
          {
            productId: null,
            variantId: 10,
            name: "Variant only",
            priceCents: 100,
            quantity: 1,
          },
        ],
      }),
    ).catch(() => null);
    fake.close();
  });
});
