import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import type { Order } from "../orders/db";
import {
  acknowledgeRefundReview,
  correctProviderRefund,
  countOpenRefundReviews,
  countProviderRefundCorrections,
  dismissRefundEvent,
  getRefundByPublicId,
  listRefunds,
  listUnmatchedRefundEvents,
  openRefundReview,
  openReviewIfOverRefunded,
  PROVIDER_REFUND_DECREASED,
  recordExternalRefund,
  refundableCents,
  reversedRefundIds,
  syncProviderRefund,
  voidRecordedRefund,
  type Refund,
} from "./db";

function order(overrides: Partial<Order> = {}): Order {
  return {
    amount_total_cents: 2500,
    refunded_cents: 0,
    ...overrides,
  } as Order;
}

function refund(overrides: Partial<Refund> = {}): Refund {
  return {
    id: 1,
    public_id: "rfnd_aaaaaaaaaa",
    order_id: 1,
    kind: "manual_external",
    status: "succeeded",
    amount_cents: 500,
    provider: null,
    provider_refund_id: null,
    provider_event_id: null,
    reason: null,
    note: null,
    created_by: null,
    idempotency_key: "k1",
    reverses_refund_id: null,
    created_at: "2026-12-16 00:00:00",
    updated_at: "2026-12-16 00:00:00",
    ...overrides,
  };
}

describe("refundableCents", () => {
  it("returns the remaining balance", () => {
    expect(
      refundableCents(
        order({ amount_total_cents: 2500, refunded_cents: 1000 }),
      ),
    ).toBe(1500);
  });

  it("floors at zero when refunds exceed the total", () => {
    expect(
      refundableCents(
        order({ amount_total_cents: 2500, refunded_cents: 3000 }),
      ),
    ).toBe(0);
    expect(
      refundableCents(
        order({ amount_total_cents: 2500, refunded_cents: 2500 }),
      ),
    ).toBe(0);
  });
});

describe("reversedRefundIds", () => {
  it("collects the id a manual_reversal points at", () => {
    const history = [
      refund({ id: 1 }),
      refund({ id: 2, kind: "manual_reversal", reverses_refund_id: 1 }),
    ];
    expect([...reversedRefundIds(history)]).toEqual([1]);
  });

  it("ignores reversals with no target and non-reversal kinds carrying a target", () => {
    const history = [
      refund({ id: 3, kind: "manual_reversal", reverses_refund_id: null }),
      refund({ id: 4, kind: "manual_external", reverses_refund_id: 7 }),
      refund({ id: 5, kind: "provider_sync", reverses_refund_id: 8 }),
      refund({ id: 6, kind: "demo", reverses_refund_id: 9 }),
      refund({ id: 10, kind: "provider_correction", reverses_refund_id: 11 }),
    ];
    expect(reversedRefundIds(history).size).toBe(0);
  });

  it("returns an empty set for an empty history", () => {
    expect(reversedRefundIds([]).size).toBe(0);
  });
});

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO orders (id, public_id, amount_total_cents, status, provider_refunded_cents, external_refunded_cents)
        VALUES (1, 'ord_aaaaaaaaaa', 1000, 'paid', 0, 0),
               (2, 'ord_bbbbbbbbbb', 1000, 'pending', 0, 0),
               (3, 'ord_cccccccccc', 1000, 'refunded', 800, 200);
    `,
  });
}

const orderRow = async (fake: ReturnType<typeof createFakeD1>, id = 1) =>
  fake.db
    .prepare(
      "SELECT status, provider_refunded_cents, external_refunded_cents, refunded_cents, refund_review_reason, refund_reviewed_at, refund_reviewed_by FROM orders WHERE id = ?",
    )
    .bind(id)
    .first<{
      status: string;
      provider_refunded_cents: number;
      external_refunded_cents: number;
      refunded_cents: number;
      refund_review_reason: string | null;
      refund_reviewed_at: string | null;
      refund_reviewed_by: string | null;
    }>();

describe("recordExternalRefund", () => {
  it("rejects non-positive or fractional amounts", async () => {
    const fake = seeded();
    for (const amountCents of [0, -10, 10.5]) {
      await expect(
        recordExternalRefund(fake.db, {
          orderId: 1,
          amountCents,
          idempotencyKey: "k",
        }),
      ).resolves.toEqual({ ok: false, reason: "invalid_amount" });
    }
    expect(await listRefunds(fake.db, 1)).toEqual([]);
    fake.close();
  });

  it("records a partial external refund and flips status only when fully refunded", async () => {
    const fake = seeded();
    const partial = await recordExternalRefund(fake.db, {
      orderId: 1,
      amountCents: 300,
      idempotencyKey: "k1",
      provider: "bank_transfer",
      reason: "Goodwill",
      note: "Sent by bank",
      createdBy: "admin1",
    });
    expect(partial).toMatchObject({
      ok: true,
      refundedCents: 300,
      fullyRefunded: false,
    });
    if (!partial.ok) throw new Error("expected ok");
    expect(partial.refund).toMatchObject({
      order_id: 1,
      kind: "manual_external",
      status: "succeeded",
      amount_cents: 300,
      provider: "bank_transfer",
      reason: "Goodwill",
      note: "Sent by bank",
      created_by: "admin1",
      idempotency_key: "k1",
    });
    expect(partial.refund.public_id).toMatch(/^rfnd_/);
    expect(await orderRow(fake)).toMatchObject({
      status: "paid",
      external_refunded_cents: 300,
      refunded_cents: 300,
    });

    const rest = await recordExternalRefund(fake.db, {
      orderId: 1,
      amountCents: 700,
      idempotencyKey: "k2",
      kind: "demo",
    });
    expect(rest).toMatchObject({
      ok: true,
      refundedCents: 1000,
      fullyRefunded: true,
    });
    if (!rest.ok) throw new Error("expected ok");
    expect(rest.refund.kind).toBe("demo");
    expect(await orderRow(fake)).toMatchObject({
      status: "refunded",
      external_refunded_cents: 1000,
      refunded_cents: 1000,
    });
    fake.close();
  });

  it("returns duplicate for a reused idempotency key and touches nothing", async () => {
    const fake = seeded();
    const first = await recordExternalRefund(fake.db, {
      orderId: 1,
      amountCents: 300,
      idempotencyKey: "repeat",
    });
    expect(first.ok).toBe(true);
    const second = await recordExternalRefund(fake.db, {
      orderId: 1,
      amountCents: 900,
      idempotencyKey: "repeat",
    });
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error("expected failure");
    expect(second.reason).toBe("duplicate");
    expect(second.refund?.idempotency_key).toBe("repeat");
    expect((await orderRow(fake))?.external_refunded_cents).toBe(300);
    fake.close();
  });

  it("rejects over-balance and non-refundable orders", async () => {
    const fake = seeded();
    const tooMuch = await recordExternalRefund(fake.db, {
      orderId: 1,
      amountCents: 1001,
      idempotencyKey: "big",
    });
    expect(tooMuch).toEqual({ ok: false, reason: "insufficient_balance" });

    const pending = await recordExternalRefund(fake.db, {
      orderId: 2,
      amountCents: 100,
      idempotencyKey: "pending",
    });
    expect(pending).toEqual({ ok: false, reason: "not_refundable" });
    const missing = await recordExternalRefund(fake.db, {
      orderId: 999,
      amountCents: 100,
      idempotencyKey: "missing",
    });
    expect(missing).toEqual({ ok: false, reason: "not_refundable" });
    expect(await listRefunds(fake.db, 1)).toEqual([]);
    fake.close();
  });
});

describe("syncProviderRefund", () => {
  it("returns not_found / not_refundable for missing or unpaid orders", async () => {
    const fake = seeded();
    const base = {
      cumulativeRefundedCents: 100,
      provider: "stripe",
      idempotencyKey: "stripe:event:e0",
    };
    expect(
      await syncProviderRefund(fake.db, { ...base, orderId: 999 }),
    ).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await syncProviderRefund(fake.db, { ...base, orderId: 2 })).toEqual({
      ok: false,
      reason: "not_refundable",
    });
    fake.close();
  });

  it("advances the provider component absolutely and records the delta in the ledger", async () => {
    const fake = seeded();
    const first = await syncProviderRefund(fake.db, {
      orderId: 1,
      cumulativeRefundedCents: 400,
      provider: "stripe",
      idempotencyKey: "stripe:event:ev1",
      providerRefundId: "re_1",
      providerEventId: "ev1",
      reason: "Webhook",
      createdBy: "system",
    });
    expect(first).toMatchObject({
      ok: true,
      advanced: true,
      deltaCents: 400,
      refundedCents: 400,
      fullyRefunded: false,
    });
    if (!first.ok || !first.advanced) throw new Error("expected advance");
    expect(first.refund).toMatchObject({
      kind: "provider_sync",
      status: "succeeded",
      amount_cents: 400,
      provider: "stripe",
      provider_refund_id: "re_1",
      provider_event_id: "ev1",
      reason: "Webhook",
      created_by: "system",
    });
    expect(await orderRow(fake)).toMatchObject({
      status: "paid",
      provider_refunded_cents: 400,
      refunded_cents: 400,
    });

    // A replay with the same absolute total is a harmless no-op.
    const replay = await syncProviderRefund(fake.db, {
      orderId: 1,
      cumulativeRefundedCents: 400,
      provider: "stripe",
      idempotencyKey: "stripe:event:ev1",
      providerRefundId: "re_1",
    });
    expect(replay).toEqual({ ok: true, advanced: false, refundedCents: 400 });
    expect(await listRefunds(fake.db, 1)).toHaveLength(1);

    // Lower non-state values are ignored (monotonic).
    const lower = await syncProviderRefund(fake.db, {
      orderId: 1,
      cumulativeRefundedCents: 300,
      provider: "stripe",
      idempotencyKey: "stripe:event:ev1b",
    });
    expect(lower).toEqual({ ok: true, advanced: false, refundedCents: 400 });
    fake.close();
  });

  it("reaches fully refunded when provider + external components cover the total", async () => {
    const fake = seeded();
    const external = await recordExternalRefund(fake.db, {
      orderId: 1,
      amountCents: 300,
      idempotencyKey: "ext",
    });
    expect(external.ok).toBe(true);
    const synced = await syncProviderRefund(fake.db, {
      orderId: 1,
      cumulativeRefundedCents: 700,
      provider: "stripe",
      idempotencyKey: "stripe:event:ev2",
      providerRefundId: "re_2",
      providerEventId: "ev2",
    });
    expect(synced).toMatchObject({
      ok: true,
      advanced: true,
      deltaCents: 700,
      refundedCents: 1000,
      fullyRefunded: true,
    });
    expect(await orderRow(fake)).toMatchObject({
      status: "refunded",
      provider_refunded_cents: 700,
      external_refunded_cents: 300,
      refunded_cents: 1000,
    });
    fake.close();
  });

  it("ignores a second sync carrying an already-recorded provider refund id", async () => {
    const fake = seeded();
    await syncProviderRefund(fake.db, {
      orderId: 1,
      cumulativeRefundedCents: 400,
      provider: "stripe",
      idempotencyKey: "stripe:event:ev1",
      providerRefundId: "re_1",
      providerEventId: "ev1",
    });
    const duplicate = await syncProviderRefund(fake.db, {
      orderId: 1,
      cumulativeRefundedCents: 600,
      provider: "stripe",
      idempotencyKey: "stripe:event:ev2",
      providerRefundId: "re_1",
      providerEventId: "ev2",
    });
    expect(duplicate).toEqual({
      ok: true,
      advanced: false,
      refundedCents: 400,
    });
    expect((await orderRow(fake))?.provider_refunded_cents).toBe(400);
    expect(await listRefunds(fake.db, 1)).toHaveLength(1);
    fake.close();
  });
});

describe("correctProviderRefund", () => {
  it("returns not_found/not_refundable and no-op when nothing decreased", async () => {
    const fake = seeded();
    const input = {
      cumulativeRefundedCents: 0,
      provider: "stripe",
      idempotencyKey: "stripe:event:state",
    };
    expect(
      await correctProviderRefund(fake.db, { ...input, orderId: 999 }),
    ).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(
      await correctProviderRefund(fake.db, { ...input, orderId: 2 }),
    ).toEqual({
      ok: false,
      reason: "not_refundable",
    });
    expect(
      await correctProviderRefund(fake.db, {
        ...input,
        orderId: 1,
        cumulativeRefundedCents: 0,
      }),
    ).toEqual({ ok: true, corrected: false, refundedCents: 0 });
    fake.close();
  });

  it("lowers the provider total, records a negative ledger row, reopens review, and can unrestore fully-refunded status", async () => {
    const fake = seeded();
    // Order 3 starts fully refunded (800 provider + 200 external = 1000).
    await fake.db
      .prepare(
        "UPDATE orders SET refund_review_reason = 'old', refund_reviewed_at = datetime('now'), refund_reviewed_by = 'admin1' WHERE id = 3",
      )
      .run();
    const result = await correctProviderRefund(fake.db, {
      orderId: 3,
      cumulativeRefundedCents: 500,
      provider: "stripe",
      idempotencyKey: "stripe:correction:ev9",
      reason: "Provider refund total decreased",
      createdBy: "system",
    });
    expect(result).toMatchObject({
      ok: true,
      corrected: true,
      correctionCents: -300,
      refundedCents: 700,
      fullyRefunded: false,
    });
    if (!result.ok || !result.corrected) throw new Error("expected correction");
    expect(result.refund).toMatchObject({
      kind: "provider_correction",
      status: "succeeded",
      amount_cents: -300,
      provider: "stripe",
      provider_event_id: null,
    });
    expect(await orderRow(fake, 3)).toMatchObject({
      status: "paid",
      provider_refunded_cents: 500,
      external_refunded_cents: 200,
      refunded_cents: 700,
      refund_review_reason: PROVIDER_REFUND_DECREASED,
      refund_reviewed_at: null,
      refund_reviewed_by: null,
    });
    // Replaying the same correction key cannot decrement twice.
    const replay = await correctProviderRefund(fake.db, {
      orderId: 3,
      cumulativeRefundedCents: 400,
      provider: "stripe",
      idempotencyKey: "stripe:correction:ev9",
    });
    expect(replay).toEqual({ ok: true, corrected: false, refundedCents: 700 });
    expect((await orderRow(fake, 3))?.provider_refunded_cents).toBe(500);
    fake.close();
  });

  it("keeps a refunded status when the lowered total still covers the order", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents, status, provider_refunded_cents, external_refunded_cents)
          VALUES (5, 'ord_dddddddddd', 1000, 'refunded', 900, 100);
      `,
    });
    const result = await correctProviderRefund(fake.db, {
      orderId: 5,
      cumulativeRefundedCents: 900,
      provider: "stripe",
      idempotencyKey: "k5",
    });
    expect(result).toEqual({ ok: true, corrected: false, refundedCents: 1000 });
    const ok = await correctProviderRefund(fake.db, {
      orderId: 5,
      cumulativeRefundedCents: 901,
      provider: "stripe",
      idempotencyKey: "k6",
    });
    expect(ok).toEqual({ ok: true, corrected: false, refundedCents: 1000 });
    fake.close();
  });
});

describe("voidRecordedRefund", () => {
  it("records a negative manual_reversal, clamps the external component, and re-derives status", async () => {
    const fake = seeded();
    const recorded = await recordExternalRefund(fake.db, {
      orderId: 1,
      amountCents: 1000,
      idempotencyKey: "ext-full",
    });
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) throw new Error("expected ok");
    expect((await orderRow(fake))?.status).toBe("refunded");

    const voided = await voidRecordedRefund(fake.db, {
      refundId: recorded.refund.id,
      idempotencyKey: "void-1",
      reason: "Entered twice",
      createdBy: "admin1",
    });
    expect(voided).toMatchObject({
      ok: true,
      refundedCents: 0,
      fullyRefunded: false,
    });
    if (!voided.ok) throw new Error("expected ok");
    expect(voided.refund).toMatchObject({
      kind: "manual_reversal",
      status: "succeeded",
      amount_cents: -1000,
      reverses_refund_id: recorded.refund.id,
      reason: "Entered twice",
      created_by: "admin1",
    });
    expect(await orderRow(fake)).toMatchObject({
      status: "paid",
      external_refunded_cents: 0,
      refunded_cents: 0,
    });
    const history = await listRefunds(fake.db, 1);
    expect([...reversedRefundIds(history)]).toEqual([recorded.refund.id]);

    // Replaying the same idempotency key returns duplicate; a new key cannot
    // reverse the same entry a second time.
    const replay = await voidRecordedRefund(fake.db, {
      refundId: recorded.refund.id,
      idempotencyKey: "void-1",
    });
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.reason).toBe("duplicate");
    const again = await voidRecordedRefund(fake.db, {
      refundId: recorded.refund.id,
      idempotencyKey: "void-2",
    });
    expect(again).toEqual({ ok: false, reason: "not_refundable" });
    expect((await orderRow(fake))?.external_refunded_cents).toBe(0);
    fake.close();
  });

  it("refuses missing, unsucceeded, and provider-authoritative refund rows", async () => {
    const fake = seeded();
    const external = await recordExternalRefund(fake.db, {
      orderId: 1,
      amountCents: 100,
      idempotencyKey: "ext",
    });
    if (!external.ok) throw new Error("expected ok");
    const provider = await syncProviderRefund(fake.db, {
      orderId: 1,
      cumulativeRefundedCents: 200,
      provider: "stripe",
      idempotencyKey: "sync",
      providerRefundId: "re_x",
    });
    if (!provider.ok || !provider.advanced) throw new Error("expected advance");

    expect(
      await voidRecordedRefund(fake.db, { refundId: 999, idempotencyKey: "v" }),
    ).toEqual({ ok: false, reason: "not_refundable" });
    expect(
      await voidRecordedRefund(fake.db, {
        refundId: provider.refund.id,
        idempotencyKey: "v-provider",
      }),
    ).toEqual({ ok: false, reason: "not_refundable" });

    await fake.db
      .prepare("UPDATE refunds SET status = 'failed' WHERE id = ?")
      .bind(external.refund.id)
      .run();
    expect(
      await voidRecordedRefund(fake.db, {
        refundId: external.refund.id,
        idempotencyKey: "v-failed",
      }),
    ).toEqual({ ok: false, reason: "not_refundable" });
    fake.close();
  });

  it("allows voiding demo refunds", async () => {
    const fake = seeded();
    const demo = await recordExternalRefund(fake.db, {
      orderId: 1,
      amountCents: 250,
      idempotencyKey: "demo",
      kind: "demo",
    });
    if (!demo.ok) throw new Error("expected ok");
    const voided = await voidRecordedRefund(fake.db, {
      refundId: demo.refund.id,
      idempotencyKey: "v-demo",
    });
    expect(voided.ok).toBe(true);
    expect((await orderRow(fake))?.refunded_cents).toBe(0);
    fake.close();
  });
});

describe("refund lookups, reviews, and event queue", () => {
  it("looks up by public id, lists newest first, and counts corrections", async () => {
    const fake = seeded();
    await fake.db
      .prepare(
        `INSERT INTO refunds (id, public_id, order_id, kind, status, amount_cents, idempotency_key, created_at, updated_at)
         VALUES (1, 'rfnd_aaaaaaaaaa', 1, 'manual_external', 'succeeded', 100, 'k1', '2026-01-01 10:00:00', '2026-01-01 10:00:00'),
                (2, 'rfnd_bbbbbbbbbb', 1, 'provider_correction', 'succeeded', -50, 'k2', '2026-01-02 10:00:00', '2026-01-02 10:00:00'),
                (3, 'rfnd_cccccccccc', 2, 'provider_correction', 'succeeded', -25, 'k3', '2026-01-03 10:00:00', '2026-01-03 10:00:00')`,
      )
      .run();
    expect((await getRefundByPublicId(fake.db, "rfnd_bbbbbbbbbb"))?.id).toBe(2);
    expect(await getRefundByPublicId(fake.db, "rfnd_missing000")).toBeNull();
    expect((await listRefunds(fake.db, 1)).map((r) => r.id)).toEqual([2, 1]);
    expect(await listRefunds(fake.db, 999)).toEqual([]);
    expect(await countProviderRefundCorrections(fake.db, 1)).toBe(1);
    expect(await countProviderRefundCorrections(fake.db, 2)).toBe(1);
    expect(await countProviderRefundCorrections(fake.db, 999)).toBe(0);
    fake.close();
  });

  it("opens, reopens, acknowledges, and counts refund reviews", async () => {
    const fake = seeded();
    await openRefundReview(fake.db, 1, "first");
    expect((await orderRow(fake))?.refund_review_reason).toBe("first");

    await acknowledgeRefundReview(fake.db, 1, "admin1");
    expect(await orderRow(fake)).toMatchObject({
      refund_review_reason: "first",
      refund_reviewed_by: "admin1",
    });
    expect((await orderRow(fake))?.refund_reviewed_at).toBeTruthy();
    await expect(countOpenRefundReviews(fake.db)).resolves.toBe(0);

    // New conflict clears acknowledgement.
    await openRefundReview(fake.db, 1, "second");
    expect(await orderRow(fake)).toMatchObject({
      refund_review_reason: "second",
      refund_reviewed_at: null,
      refund_reviewed_by: null,
    });
    await expect(countOpenRefundReviews(fake.db)).resolves.toBe(1);

    // Acknowledging an unflagged order is a no-op.
    await acknowledgeRefundReview(fake.db, 2, "admin1");
    expect((await orderRow(fake, 2))?.refund_reviewed_at).toBeNull();
    fake.close();
  });

  it("openReviewIfOverRefunded flags only when components exceed the order total", async () => {
    const fake = seeded();
    expect(await openReviewIfOverRefunded(fake.db, 1)).toBeNull();
    expect((await orderRow(fake))?.refund_review_reason).toBeNull();

    await fake.db
      .prepare(
        "UPDATE orders SET provider_refunded_cents = 600, external_refunded_cents = 500 WHERE id = 1",
      )
      .run();
    expect(await openReviewIfOverRefunded(fake.db, 1)).toBe(
      "exceeds_order_total",
    );
    expect((await orderRow(fake))?.refund_review_reason).toBe(
      "exceeds_order_total",
    );
    // Exactly at the total is not over-refunded.
    await openRefundReview(fake.db, 2, "marker");
    await fake.db
      .prepare(
        "UPDATE orders SET provider_refunded_cents = 600, external_refunded_cents = 400 WHERE id = 2",
      )
      .run();
    expect(await openReviewIfOverRefunded(fake.db, 2)).toBeNull();
    expect((await orderRow(fake, 2))?.refund_review_reason).toBe("marker");
    fake.close();
  });

  it("lists unmatched/failed refund events with the joined order id", async () => {
    const fake = seeded();
    await fake.db
      .prepare(
        `INSERT INTO refund_sync_events
           (provider_event_id, provider, provider_payment_id, cumulative_refunded_cents, status, created_at)
         VALUES
           ('ev_unmatched', 'stripe', 'pi_unknown', 100, 'unmatched', '2026-01-01 10:00:00'),
           ('ev_failed', 'stripe', 'pi_1', 100, 'failed', '2026-01-03 10:00:00'),
           ('ev_processed', 'stripe', 'pi_1', 100, 'processed', '2026-01-02 10:00:00'),
           ('ev_pending', 'stripe', 'pi_2', 100, 'pending', '2026-01-04 10:00:00')`,
      )
      .run();
    await fake.db
      .prepare("UPDATE orders SET provider_payment_id = 'pi_1' WHERE id = 1")
      .run();
    const rows = await listUnmatchedRefundEvents(fake.db);
    expect(rows.map((r) => r.provider_event_id)).toEqual([
      "ev_failed",
      "ev_unmatched",
    ]);
    expect(rows[0]).toMatchObject({
      provider_event_id: "ev_failed",
      order_id: 1,
    });
    expect(rows[1]).toMatchObject({
      provider_event_id: "ev_unmatched",
      order_id: null,
    });
    expect(
      (await listUnmatchedRefundEvents(fake.db, 1)).map(
        (r) => r.provider_event_id,
      ),
    ).toEqual(["ev_failed"]);
    fake.close();
  });

  it("dismisses only failed events and preserves the original failure reason", async () => {
    const fake = seeded();
    await fake.db
      .prepare(
        `INSERT INTO refund_sync_events
           (provider_event_id, provider, provider_payment_id, cumulative_refunded_cents, status, last_error)
         VALUES
           ('ev_failed', 'stripe', 'pi_1', 100, 'failed', 'currency_mismatch'),
           ('ev_unmatched', 'stripe', 'pi_x', 100, 'unmatched', NULL)`,
      )
      .run();
    await expect(
      dismissRefundEvent(fake.db, "ev_failed", "admin1"),
    ).resolves.toBe(true);
    const failed = await fake.db
      .prepare(
        "SELECT status, processed_at, last_error FROM refund_sync_events WHERE provider_event_id = 'ev_failed'",
      )
      .first<{
        status: string;
        processed_at: string | null;
        last_error: string | null;
      }>();
    expect(failed?.status).toBe("dismissed");
    expect(failed?.processed_at).toBeTruthy();
    expect(failed?.last_error).toBe("currency_mismatch — dismissed by admin1");

    await expect(
      dismissRefundEvent(fake.db, "ev_unmatched", "admin1"),
    ).resolves.toBe(false);
    await expect(
      dismissRefundEvent(fake.db, "ev_missing", "admin1"),
    ).resolves.toBe(false);
    const unmatched = await fake.db
      .prepare(
        "SELECT status FROM refund_sync_events WHERE provider_event_id = 'ev_unmatched'",
      )
      .first<{ status: string }>();
    expect(unmatched?.status).toBe("unmatched");
    fake.close();
  });
});

describe("refund ledger retry and fallback branches", () => {
  it("retries a public-id collision inside the refund write batch", async () => {
    const fake = seeded();
    let calls = 0;
    const conflictOnce = {
      prepare: fake.db.prepare.bind(fake.db),
      batch: async (statements: unknown[]) => {
        calls += 1;
        if (calls === 1) {
          throw new Error("UNIQUE constraint failed: refunds.public_id");
        }
        return fake.db.batch(statements as never);
      },
    } as unknown as D1Database;
    const ok = await recordExternalRefund(conflictOnce, {
      orderId: 1,
      amountCents: 300,
      idempotencyKey: "retry-key",
    });
    expect(ok.ok).toBe(true);
    expect(calls).toBe(2);

    let failures = 0;
    const alwaysConflict = {
      prepare: fake.db.prepare.bind(fake.db),
      batch: async () => {
        failures += 1;
        throw new Error("UNIQUE constraint failed: refunds.public_id");
      },
    } as unknown as D1Database;
    await expect(
      recordExternalRefund(alwaysConflict, {
        orderId: 1,
        amountCents: 100,
        idempotencyKey: "exhaust-key",
      }),
    ).rejects.toThrow("UNIQUE constraint failed: refunds.public_id");
    expect(failures).toBe(3);

    const nonConflict = {
      prepare: fake.db.prepare.bind(fake.db),
      batch: async () => {
        throw new Error("D1 down");
      },
    } as unknown as D1Database;
    await expect(
      recordExternalRefund(nonConflict, {
        orderId: 1,
        amountCents: 100,
        idempotencyKey: "err-key",
      }),
    ).rejects.toThrow("D1 down");
    fake.close();
  });

  it("dismisses failed events without an operator name", async () => {
    const fake = seeded();
    await fake.db
      .prepare(
        `INSERT INTO refund_sync_events
           (provider_event_id, provider, provider_payment_id, cumulative_refunded_cents, status, last_error)
         VALUES ('ev_no_name', 'stripe', 'pi_1', 100, 'failed', NULL)`,
      )
      .run();
    await expect(dismissRefundEvent(fake.db, "ev_no_name", null)).resolves.toBe(true);
    expect(
      await fake.db
        .prepare(
          "SELECT status, last_error FROM refund_sync_events WHERE provider_event_id = 'ev_no_name'",
        )
        .first(),
    ).toEqual({ status: "dismissed", last_error: "conflict — dismissed" });
    fake.close();
  });

  it("returns empty/zero defaults when query results are missing", async () => {
    const stmt = {
      bind: () => stmt,
      all: async () => ({}),
      first: async () => null,
    };
    const db = { prepare: () => stmt } as unknown as D1Database;
    expect(await listRefunds(db, 1)).toEqual([]);
    await expect(countProviderRefundCorrections(db, 1)).resolves.toBe(0);
    expect(await listUnmatchedRefundEvents(db)).toEqual([]);
    await expect(countOpenRefundReviews(db)).resolves.toBe(0);
  });

  it("uses safe defaults when applied batches cannot read their ledger totals", async () => {
    let targetRead = false;
    const stmt = (sql: string) => {
      const shape = {
        bind: () => shape,
        async first() {
          if (sql.includes("provider_refunded_cents AS p, amount_total_cents AS t")) {
            return { p: 100, t: 1000, status: "paid" };
          }
          if (sql.includes("provider_refunded_cents AS p, status")) {
            return { p: 800, status: "paid" };
          }
          if (sql.includes("SELECT * FROM refunds WHERE id = ?")) {
            return { id: 5, order_id: 1, kind: "manual_external", status: "succeeded", amount_cents: 100 };
          }
          if (sql.includes("SELECT refunded_cents, amount_total_cents, status")) {
            return null; // orderTotals missing
          }
          if (sql.includes("SELECT * FROM refunds WHERE idempotency_key = ?")) {
            targetRead = true;
            return null;
          }
          return null;
        },
        async all() {
          return { results: [] };
        },
        async run() {
          return { meta: { changes: 1 } };
        },
      };
      return shape;
    };
    const db = {
      prepare: stmt,
      async batch() {
        return [
          { results: [{ id: 1 }], meta: { changes: 1 } },
          { results: [{ id: 1 }], meta: { changes: 1 } },
          { results: [{ id: 1 }], meta: { changes: 1 } },
          { results: [], meta: { changes: 1 } },
        ];
      },
    } as unknown as D1Database;

    const ext = await recordExternalRefund(db, {
      orderId: 1,
      amountCents: 100,
      idempotencyKey: "fallback-ext",
    });
    expect(ext).toMatchObject({ ok: true, refundedCents: 0, fullyRefunded: true });

    const synced = await syncProviderRefund(db, {
      orderId: 1,
      cumulativeRefundedCents: 400,
      provider: "stripe",
      idempotencyKey: "fallback-sync",
    });
    expect(synced).toEqual({
      ok: true,
      advanced: true,
      deltaCents: 300,
      refundedCents: 0,
      fullyRefunded: true,
      refund: null,
    });

    const corrected = await correctProviderRefund(db, {
      orderId: 1,
      cumulativeRefundedCents: 500,
      provider: "stripe",
      idempotencyKey: "fallback-correct",
    });
    expect(corrected).toMatchObject({
      ok: true,
      corrected: true,
      correctionCents: -300,
      refundedCents: 0,
      fullyRefunded: true,
    });

    const voided = await voidRecordedRefund(db, {
      refundId: 5,
      idempotencyKey: "fallback-void",
    });
    expect(voided).toMatchObject({ ok: true, refundedCents: 0, fullyRefunded: true });
    expect(targetRead).toBe(true);
  });
});

describe("refund ledger null-total fallbacks", () => {
  function refundDb(opts: {
    current: { p: number; t?: number; status: string } | null;
    batchResults?: unknown[];
    totals?: { refunded_cents: number; amount_total_cents: number; status: string } | null;
  }) {
    const shapeFor = (sql: string) => {
      const shape = {
        bind: () => shape,
        async first() {
          if (sql.includes("provider_refunded_cents AS p")) return opts.current;
          if (sql.includes("refunded_cents, amount_total_cents, status")) {
            return opts.totals ?? null;
          }
          return null;
        },
        async all() {
          return { results: [] };
        },
        async run() {
          return { meta: { changes: 1 } };
        },
      };
      return shape;
    };
    return {
      prepare: shapeFor,
      batch: async () => opts.batchResults ?? [],
    } as unknown as D1Database;
  }

  it("returns zero totals when provider sync is a no-op or loses its guarded update", async () => {
    const early = refundDb({
      current: { p: 500, t: 1000, status: "paid" },
      totals: null,
    });
    await expect(
      syncProviderRefund(early, {
        orderId: 1,
        cumulativeRefundedCents: 500,
        provider: "stripe",
        idempotencyKey: "sync-early",
      }),
    ).resolves.toEqual({ ok: true, advanced: false, refundedCents: 0 });

    const lost = refundDb({
      current: { p: 100, t: 1000, status: "paid" },
      batchResults: [
        { results: [], meta: { changes: 0 } },
        { results: [], meta: { changes: 0 } },
        { results: [], meta: { changes: 0 } },
      ],
      totals: null,
    });
    await expect(
      syncProviderRefund(lost, {
        orderId: 1,
        cumulativeRefundedCents: 400,
        provider: "stripe",
        idempotencyKey: "sync-lost",
      }),
    ).resolves.toEqual({ ok: true, advanced: false, refundedCents: 0 });
  });

  it("returns zero totals when correction is a no-op or loses its guarded update", async () => {
    const early = refundDb({
      current: { p: 500, status: "paid" },
      totals: null,
    });
    await expect(
      correctProviderRefund(early, {
        orderId: 1,
        cumulativeRefundedCents: 500,
        provider: "stripe",
        idempotencyKey: "correct-early",
      }),
    ).resolves.toEqual({ ok: true, corrected: false, refundedCents: 0 });

    const lost = refundDb({
      current: { p: 500, status: "paid" },
      batchResults: [
        { results: [], meta: { changes: 0 } },
        { results: [], meta: { changes: 0 } },
        { results: [], meta: { changes: 0 } },
        { results: [], meta: { changes: 0 } },
      ],
      totals: null,
    });
    await expect(
      correctProviderRefund(lost, {
        orderId: 1,
        cumulativeRefundedCents: 400,
        provider: "stripe",
        idempotencyKey: "correct-lost",
      }),
    ).resolves.toEqual({ ok: true, corrected: false, refundedCents: 0 });
  });
});
