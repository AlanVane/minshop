import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  claimPurchase,
  claimPurchaseForShipment,
  discardLabelAttempt,
  discardLabelAttemptForShipment,
  forceDiscardLabelAttempt,
  forceDiscardLabelAttemptForShipment,
  getLabelRecord,
  getLabelRecordByShipment,
  isPurchaseStale,
  listLabelAttempts,
  listLabelAttemptsByShipment,
  markLabelFailed,
  markLabelFailedForShipment,
  markLabelUncertain,
  markLabelUncertainForShipment,
  PURCHASE_LEASE_SECONDS,
  recordPurchased,
  recordPurchasedForShipment,
  recordQuote,
  recordQuoteForShipment,
  recordRefundedAttempt,
  recordRefundedAttemptForShipment,
  type LabelRecord,
  type PurchasedRecord,
} from "./labelStore";

function sqliteNow(offsetSeconds = 0): string {
  const d = new Date(Date.now() + offsetSeconds * 1000);
  return d.toISOString().slice(0, 19).replace("T", " ");
}

const record = (
  overrides: Partial<Pick<LabelRecord, "status" | "updated_at">> = {},
): Pick<LabelRecord, "status" | "updated_at"> => ({
  status: "purchasing",
  updated_at: sqliteNow(),
  ...overrides,
});

describe("isPurchaseStale", () => {
  it("is false for any non-purchasing status", () => {
    for (const status of [
      "quoted",
      "purchased",
      "failed",
      "uncertain",
    ] as const) {
      expect(isPurchaseStale(record({ status }))).toBe(false);
    }
    expect(
      isPurchaseStale({ status: "purchased", updated_at: "garbage" }),
    ).toBe(false);
  });

  it("is false for a fresh purchasing lease", () => {
    expect(isPurchaseStale(record({ updated_at: sqliteNow(-10) }))).toBe(false);
  });

  it("is true once the lease reaches the exact threshold", () => {
    const fmt = (ms: number) =>
      new Date(ms).toISOString().slice(0, 19).replace("T", " ");
    const boundary = fmt(Date.now() - PURCHASE_LEASE_SECONDS * 1000);
    expect(isPurchaseStale(record({ updated_at: boundary }))).toBe(true);
    const justBefore = fmt(Date.now() - PURCHASE_LEASE_SECONDS * 1000 + 2000);
    expect(isPurchaseStale(record({ updated_at: justBefore }))).toBe(false);
  });

  it("treats an unparseable updated_at on a purchasing row as stale", () => {
    expect(
      isPurchaseStale({ status: "purchasing", updated_at: "not a date" }),
    ).toBe(true);
  });
});

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO orders (id, public_id, amount_total_cents, status, delivery_method, fulfillment_status)
        VALUES
          (1, 'ord_aaaaaaaaaa', 5000, 'paid', 'shipping', 'unfulfilled'),
          (2, 'ord_bbbbbbbbbb', 5000, 'paid', 'pickup', 'unfulfilled'),
          (3, 'ord_cccccccccc', 5000, 'pending', 'shipping', 'unfulfilled');
      INSERT INTO shipments (id, public_id, order_id, status)
        VALUES (10, 'shp_aaaaaaaaaa', 1, 'pending'), (20, 'shp_bbbbbbbbbb', 2, 'pending'),
               (30, 'shp_cccccccccc', 3, 'pending');
    `,
  });
}

const purchased: PurchasedRecord = {
  transactionId: "tx_1",
  provider: "shippo",
  service: "USPS Ground",
  amountCents: 750,
  trackingNumber: "TRACK123",
  labelUrl: "https://labels.test/10.pdf",
  carrierCode: "usps",
};

async function labelRow(
  fake: ReturnType<typeof createFakeD1>,
  shipmentId = 10,
) {
  return fake.db
    .prepare("SELECT * FROM shipping_labels WHERE shipment_id = ?")
    .bind(shipmentId)
    .first<Record<string, unknown>>();
}

describe("label records and attempts", () => {
  it("reads label records by shipment and by a single-shipment order", async () => {
    const fake = seeded();
    await recordQuoteForShipment(fake.db, 10, "shp_quote_10");
    const byShipment = await getLabelRecordByShipment(fake.db, 10);
    expect(byShipment).toMatchObject({
      shipment_id: 10,
      status: "quoted",
      provider_shipment_id: "shp_quote_10",
    });
    expect(await getLabelRecord(fake.db, 1)).toEqual(byShipment);
    expect(await getLabelRecordByShipment(fake.db, 999)).toBeNull();
    expect(await getLabelRecord(fake.db, 999)).toBeNull();
    fake.close();
  });

  it("lists attempts for a shipment and across an order, newest settled first", async () => {
    const fake = seeded();
    await fake.db
      .prepare(
        `INSERT INTO shipping_label_attempts (id, shipment_id, claim_token, outcome, provider_shipment_id, created_at, settled_at)
         VALUES (1, 10, 'tok_a', 'failed', 'q1', '2026-01-01 10:00:00', '2026-01-01 10:00:00'),
                (2, 10, 'tok_b', 'purchased', 'q2', '2026-01-02 10:00:00', '2026-01-02 10:00:00'),
                (3, 30, 'tok_c', 'purchased', 'q3', '2026-01-03 10:00:00', '2026-01-03 10:00:00')`,
      )
      .run();
    expect(
      (await listLabelAttemptsByShipment(fake.db, 10)).map((a) => a.id),
    ).toEqual([2, 1]);
    expect(
      (await listLabelAttemptsByShipment(fake.db, 10, 1)).map((a) => a.id),
    ).toEqual([2]);
    expect((await listLabelAttempts(fake.db, 1)).map((a) => a.id)).toEqual([
      2, 1,
    ]);
    expect((await listLabelAttempts(fake.db, 3)).map((a) => a.id)).toEqual([3]);
    expect(await listLabelAttempts(fake.db, 999)).toEqual([]);
    fake.close();
  });
});

describe("quote and claim", () => {
  it("records a quote only for eligible pending shipments and replaces quoted/failed rows", async () => {
    const fake = seeded();
    expect(await recordQuoteForShipment(fake.db, 10, "q1")).toBe(true);
    expect((await labelRow(fake))?.status).toBe("quoted");
    expect(await recordQuoteForShipment(fake.db, 10, "q2")).toBe(true);
    expect(await labelRow(fake)).toMatchObject({
      provider_shipment_id: "q2",
      status: "quoted",
    });

    // Pickup and unpaid orders are not eligible; missing shipment is false.
    expect(await recordQuoteForShipment(fake.db, 20, "q3")).toBe(false);
    expect(await recordQuoteForShipment(fake.db, 30, "q3")).toBe(false);
    expect(await recordQuoteForShipment(fake.db, 999, "q3")).toBe(false);
    await expect(recordQuote(fake.db, 1, "q4")).resolves.toBe(true);
    expect((await labelRow(fake))?.provider_shipment_id).toBe("q4");
    await expect(recordQuote(fake.db, 999, "q5")).resolves.toBe(false);
    fake.close();
  });

  it("refuses to overwrite rows that may represent money", async () => {
    const fake = seeded();
    await recordQuoteForShipment(fake.db, 10, "q1");
    for (const status of ["purchasing", "uncertain", "purchased"] as const) {
      await fake.db
        .prepare("UPDATE shipping_labels SET status = ? WHERE shipment_id = 10")
        .bind(status)
        .run();
      expect(await recordQuoteForShipment(fake.db, 10, "new")).toBe(false);
      expect((await labelRow(fake))?.provider_shipment_id).toBe("q1");
    }
    await fake.db
      .prepare(
        "UPDATE shipping_labels SET status = 'failed' WHERE shipment_id = 10",
      )
      .run();
    expect(await recordQuoteForShipment(fake.db, 10, "after-fail")).toBe(true);
    expect((await labelRow(fake))?.provider_shipment_id).toBe("after-fail");
    fake.close();
  });

  it("claimPurchaseForShipment flips quoted to purchasing once and returns the stored provider id", async () => {
    const fake = seeded();
    expect(await claimPurchaseForShipment(fake.db, 10, "rate_1")).toBeNull(); // no quote yet

    await recordQuoteForShipment(fake.db, 10, "q1");
    const claim = await claimPurchaseForShipment(fake.db, 10, "rate_1");
    expect(claim).toMatchObject({ providerShipmentId: "q1" });
    expect(claim?.claimToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(await labelRow(fake)).toMatchObject({
      status: "purchasing",
      rate_id: "rate_1",
      claim_token: claim?.claimToken,
    });

    // A concurrent second claim loses.
    expect(await claimPurchaseForShipment(fake.db, 10, "rate_2")).toBeNull();
    fake.close();
  });

  it("claimPurchase wrapper returns the quote, local shipment, and token", async () => {
    const fake = seeded();
    await recordQuoteForShipment(fake.db, 10, "q1");
    const claim = await claimPurchase(fake.db, 1, "rate_1");
    expect(claim).toMatchObject({
      providerQuoteId: "q1",
      localShipmentId: 10,
    });
    expect(claim?.claimToken).toBeTruthy();
    expect(await claimPurchase(fake.db, 999, "rate_1")).toBeNull();
    expect(await claimPurchase(fake.db, 2, "rate_1")).toBeNull();
    fake.close();
  });

  it("rejects claiming an ineligible shipment (order no longer shippable)", async () => {
    const fake = seeded();
    await recordQuoteForShipment(fake.db, 10, "q1");
    await fake.db
      .prepare("UPDATE orders SET status = 'refunded' WHERE id = 1")
      .run();
    expect(await claimPurchaseForShipment(fake.db, 10, "rate_1")).toBeNull();
    expect((await labelRow(fake))?.status).toBe("quoted");
    fake.close();
  });
});

describe("purchase, failure, uncertainty, and discard", () => {
  async function claimed() {
    const fake = seeded();
    await recordQuoteForShipment(fake.db, 10, "q1");
    const claim = (await claimPurchaseForShipment(fake.db, 10, "rate_1"))!;
    return { fake, claim };
  }

  it("recordPurchasedForShipment records the label, audit row, shipment dispatch, order projection, and notification", async () => {
    const { fake, claim } = await claimed();
    const result = await recordPurchasedForShipment(
      fake.db,
      10,
      1,
      claim.claimToken,
      purchased,
    );
    expect(result).toEqual({
      recorded: true,
      orderFulfilled: true,
      shipmentShipped: true,
    });

    expect(await labelRow(fake)).toMatchObject({
      status: "purchased",
      transaction_id: "tx_1",
      provider: "shippo",
      service: "USPS Ground",
      amount_cents: 750,
      tracking_number: "TRACK123",
      label_url: "https://labels.test/10.pdf",
      error: null,
    });
    const shipment = await fake.db
      .prepare(
        "SELECT status, carrier, tracking_number, label_url FROM shipments WHERE id = 10",
      )
      .first<Record<string, unknown>>();
    expect(shipment).toMatchObject({
      status: "shipped",
      carrier: "usps",
      tracking_number: "TRACK123",
      label_url: "https://labels.test/10.pdf",
    });
    const order = await fake.db
      .prepare(
        "SELECT fulfillment_status, tracking_number FROM orders WHERE id = 1",
      )
      .first<Record<string, unknown>>();
    expect(order).toMatchObject({
      fulfillment_status: "fulfilled",
      tracking_number: "TRACK123",
    });

    expect((await listLabelAttemptsByShipment(fake.db, 10))[0]).toMatchObject({
      claim_token: claim.claimToken,
      outcome: "purchased",
      transaction_id: "tx_1",
    });
    expect(
      await fake.db
        .prepare(
          "SELECT order_id, kind, state FROM order_notifications WHERE order_id = 1",
        )
        .first<Record<string, unknown>>(),
    ).toMatchObject({
      order_id: 1,
      kind: "order-shipped:shp_aaaaaaaaaa",
      state: "pending",
    });

    // A replay with the same token changes nothing.
    const replay = await recordPurchasedForShipment(
      fake.db,
      10,
      1,
      claim.claimToken,
      purchased,
    );
    expect(replay).toEqual({
      recorded: false,
      orderFulfilled: false,
      shipmentShipped: false,
    });
    fake.close();
  });

  it("recordPurchasedForShipment refuses superseded tokens or non-purchasing rows", async () => {
    const { fake, claim } = await claimed();
    const wrong = await recordPurchasedForShipment(
      fake.db,
      10,
      1,
      "stale-token",
      purchased,
    );
    expect(wrong).toEqual({
      recorded: false,
      orderFulfilled: false,
      shipmentShipped: false,
    });
    expect((await labelRow(fake))?.status).toBe("purchasing");

    // A successful purchase is recorded once; a second call is a no-op.
    await recordPurchasedForShipment(
      fake.db,
      10,
      1,
      claim.claimToken,
      purchased,
    );
    expect(
      await recordPurchasedForShipment(
        fake.db,
        10,
        1,
        claim.claimToken,
        purchased,
      ),
    ).toMatchObject({ recorded: false, shipmentShipped: false });
    fake.close();
  });

  it("recordPurchasedForShipment keeps the label money when the shipment can no longer dispatch", async () => {
    const fake = seeded();
    await fake.db
      .prepare("UPDATE shipments SET status = 'cancelled' WHERE id = 10")
      .run();
    await recordQuoteForShipment(fake.db, 10, "q1");
    const claim = { claimToken: "tok_manual" };
    await fake.db
      .prepare(
        "INSERT INTO shipping_labels (shipment_id, status, provider_shipment_id, claim_token) VALUES (10, 'purchasing', 'q1', 'tok_manual')",
      )
      .run();
    const result = await recordPurchasedForShipment(
      fake.db,
      10,
      1,
      claim.claimToken,
      purchased,
    );
    expect(result).toMatchObject({
      recorded: true,
      shipmentShipped: false,
      orderFulfilled: false,
    });
    expect((await labelRow(fake))?.status).toBe("purchased");
    expect(
      await fake.db
        .prepare("SELECT status FROM shipments WHERE id = 10")
        .first<{ status: string }>(),
    ).toEqual({ status: "cancelled" });
    fake.close();
  });

  it("recordPurchased wrapper requires a single shipment for the order", async () => {
    const { fake, claim } = await claimed();
    const result = await recordPurchased(
      fake.db,
      1,
      claim.claimToken,
      purchased,
    );
    expect(result).toMatchObject({ recorded: true, shipmentShipped: true });
    expect(await recordPurchased(fake.db, 999, "tok", purchased)).toEqual({
      recorded: false,
      orderFulfilled: false,
      shipmentShipped: false,
    });
    fake.close();
  });

  it("markLabelFailedForShipment fails only a matching purchasing/uncertain claim and audits it", async () => {
    const { fake, claim } = await claimed();
    expect(await markLabelFailedForShipment(fake.db, 10, "wrong", "boom")).toBe(
      false,
    );
    expect((await labelRow(fake))?.status).toBe("purchasing");

    expect(
      await markLabelFailedForShipment(fake.db, 10, claim.claimToken, "boom"),
    ).toBe(true);
    expect(await labelRow(fake)).toMatchObject({
      status: "failed",
      error: "boom",
    });
    expect((await listLabelAttemptsByShipment(fake.db, 10))[0]).toMatchObject({
      outcome: "failed",
      error: "boom",
    });
    // Retry with the same token is now a no-op on the status, and no duplicate attempt.
    expect(
      await markLabelFailedForShipment(fake.db, 10, claim.claimToken, "boom"),
    ).toBe(false);
    expect((await listLabelAttemptsByShipment(fake.db, 10)).length).toBe(1);

    // Wrapper resolves the single shipment.
    await recordQuoteForShipment(fake.db, 10, "q2");
    const c2 = (await claimPurchaseForShipment(fake.db, 10, "rate_2"))!;
    expect(await markLabelFailed(fake.db, 1, c2.claimToken, "second")).toBe(
      true,
    );
    expect(await markLabelFailed(fake.db, 999, "tok", "x")).toBe(false);
    fake.close();
  });

  it("markLabelUncertain parks only a matching purchasing claim; wrappers resolve the order shipment", async () => {
    const { fake, claim } = await claimed();
    await markLabelUncertainForShipment(fake.db, 10, "wrong", "timeout");
    expect((await labelRow(fake))?.status).toBe("purchasing");
    await markLabelUncertainForShipment(
      fake.db,
      10,
      claim.claimToken,
      "timeout",
    );
    expect(await labelRow(fake)).toMatchObject({
      status: "uncertain",
      error: "timeout",
    });
    // Already uncertain: a second call does not overwrite.
    await markLabelUncertainForShipment(
      fake.db,
      10,
      claim.claimToken,
      "second",
    );
    expect((await labelRow(fake))?.error).toBe("timeout");

    // Wrapper on settlement-like state via failed → quote → claim again.
    await fake.db
      .prepare("UPDATE shipping_labels SET status = 'failed' WHERE shipment_id = 10")
      .run();
    await recordQuoteForShipment(fake.db, 10, "q2");
    const c2 = (await claimPurchaseForShipment(fake.db, 10, "rate_2"))!;
    await markLabelUncertain(fake.db, 1, c2.claimToken, "timeout-2");
    expect((await labelRow(fake))?.error).toBe("timeout-2");
    await markLabelUncertain(fake.db, 999, "tok", "ignored");
    fake.close();
  });

  it("discardLabelAttemptForShipment deletes only quoted/failed rows", async () => {
    const fake = seeded();
    await recordQuoteForShipment(fake.db, 10, "q1");
    expect(await discardLabelAttemptForShipment(fake.db, 10)).toBe(true);
    expect(await labelRow(fake)).toBeNull();

    await recordQuoteForShipment(fake.db, 10, "q2");
    const claim = (await claimPurchaseForShipment(fake.db, 10, "rate_1"))!;
    expect(await discardLabelAttemptForShipment(fake.db, 10)).toBe(false);
    expect((await labelRow(fake))?.status).toBe("purchasing");

    await markLabelFailedForShipment(fake.db, 10, claim.claimToken, "x");
    expect(await discardLabelAttemptForShipment(fake.db, 10)).toBe(true);
    expect(await labelRow(fake)).toBeNull();

    expect(await discardLabelAttemptForShipment(fake.db, 999)).toBe(false);
    expect(await discardLabelAttempt(fake.db, 999)).toBe(false);
    await recordQuoteForShipment(fake.db, 10, "q3");
    expect(await discardLabelAttempt(fake.db, 1)).toBe(true);
    fake.close();
  });

  it("recordRefundedAttemptForShipment marks the label failed and retags the attempt as refunded", async () => {
    const { fake, claim } = await claimed();
    // Refunding a purchasing attempt before it ever became purchased.
    expect(
      await recordRefundedAttemptForShipment(fake.db, 10, "wrong", purchased),
    ).toBe(false);
    expect(
      await recordRefundedAttemptForShipment(
        fake.db,
        10,
        claim.claimToken,
        purchased,
      ),
    ).toBe(true);
    const row = await labelRow(fake);
    expect(row).toMatchObject({
      status: "failed",
      transaction_id: "tx_1",
      provider: "shippo",
      tracking_number: "TRACK123",
    });
    expect(String(row?.error)).toContain("Purchased then refunded");
    const attempts = await listLabelAttemptsByShipment(fake.db, 10);
    expect(attempts[0]).toMatchObject({
      outcome: "refunded",
      transaction_id: "tx_1",
    });

    // Purchased then refunded: the original attempt row is retagged, not duplicated.
    const { fake: f2, claim: c2 } = await claimed();
    await recordPurchasedForShipment(f2.db, 10, 1, c2.claimToken, purchased);
    expect(
      await recordRefundedAttempt(f2.db, 1, c2.claimToken, purchased),
    ).toBe(true);
    const after = await listLabelAttemptsByShipment(f2.db, 10);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      claim_token: c2.claimToken,
      outcome: "refunded",
    });
    // Shipment/package facts stay shipped; only the label row changed.
    expect(
      await f2.db
        .prepare("SELECT status FROM shipments WHERE id = 10")
        .first<{ status: string }>(),
    ).toEqual({ status: "shipped" });
    expect(
      await recordRefundedAttempt(f2.db, 999, c2.claimToken, purchased),
    ).toBe(false);
    fake.close();
    f2.close();
  });

  it("forceDiscardLabelAttemptForShipment archives and deletes purchasing/uncertain rows only", async () => {
    const { fake, claim } = await claimed();
    expect(await forceDiscardLabelAttemptForShipment(fake.db, 10)).toBe(true);
    expect(await labelRow(fake)).toBeNull();
    const attempts = await listLabelAttemptsByShipment(fake.db, 10);
    expect(attempts[0]).toMatchObject({
      claim_token: claim.claimToken,
      outcome: "force_discarded",
    });

    // Quoted row is not discardable by force (use the safe discard instead).
    await recordQuoteForShipment(fake.db, 10, "q2");
    expect(await forceDiscardLabelAttemptForShipment(fake.db, 10)).toBe(false);
    expect((await labelRow(fake))?.status).toBe("quoted");
    expect(await forceDiscardLabelAttemptForShipment(fake.db, 999)).toBe(false);

    // Wrapper resolves the order shipment.
    expect(await forceDiscardLabelAttempt(fake.db, 1)).toBe(false);
    await claimPurchaseForShipment(fake.db, 10, "rate_2");
    expect(await forceDiscardLabelAttempt(fake.db, 1)).toBe(true);
    expect(await forceDiscardLabelAttempt(fake.db, 999)).toBe(false);
    fake.close();
  });
});

describe("labelStore fallback results", () => {
  function emptyResultDb() {
    const stmt = {
      bind: () => stmt,
      all: async () => ({}),
      first: async () => null,
      run: async () => ({}),
    };
    return {
      prepare: () => stmt,
      batch: async () => [],
    } as unknown as D1Database;
  }

  it("returns empty/false defaults when D1 results are missing", async () => {
    const db = emptyResultDb();
    expect(await listLabelAttemptsByShipment(db, 10)).toEqual([]);
    expect(await listLabelAttempts(db, 1)).toEqual([]);
    expect(await recordPurchasedForShipment(db, 10, 1, "tok", purchased)).toEqual({
      recorded: false,
      orderFulfilled: false,
      shipmentShipped: false,
    });
    expect(await markLabelFailedForShipment(db, 10, "tok", "err")).toBe(false);
    expect(await discardLabelAttemptForShipment(db, 10)).toBe(false);
    expect(await recordRefundedAttemptForShipment(db, 10, "tok", purchased)).toBe(false);
    expect(await forceDiscardLabelAttemptForShipment(db, 10)).toBe(false);

    // Wrappers without a single shipment also fail safely.
    expect(await recordPurchased(db, 1, "tok", purchased)).toMatchObject({
      recorded: false,
    });
    expect(await markLabelFailed(db, 1, "tok", "err")).toBe(false);
    expect(await discardLabelAttempt(db, 1)).toBe(false);
    expect(await recordRefundedAttempt(db, 1, "tok", purchased)).toBe(false);
    expect(await forceDiscardLabelAttempt(db, 1)).toBe(false);
    expect(await recordQuote(db, 1, "q")).toBe(false);
  });
});
