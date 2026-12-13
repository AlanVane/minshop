/**
 * The label-purchase state machine, now scoped to a shipment. Dependency-free
 * on purpose, matching outboxStore: the D1 integration script exercises this SQL
 * against a real database, where the claim semantics actually live.
 *
 * The invariants, in one place:
 * - One row per shipment (PRIMARY KEY) — the claim that stops double purchases.
 * - Quoting and claiming are CONDITIONAL writes gated on the shipment still
 *   being pending and the order still being paid, shipping, and not already
 *   fulfilled. A partially fulfilled order can still label its next package.
 * - An ambiguous provider outcome parks the row in 'uncertain' and nothing
 *   retries it automatically; provider reconciliation or an explicit
 *   risk-bearing override is required.
 * - Every settled submitted attempt is copied to shipping_label_attempts before
 *   the mutable active row can be reused or removed.
 *
 * The old provider `shipment_id` column is now `provider_shipment_id`. The
 * local package id is `shipment_id`. Never pass one where the other is meant.
 */

import type { D1Database } from "@cloudflare/workers-types";
import {
  ensureSingleShipment,
  getSingleShipmentForOrder,
} from "../shipments/db.ts";
import { orderProjectionStatement } from "../shipments/projection.ts";

export type LabelStatus =
  "quoted" | "purchasing" | "purchased" | "failed" | "uncertain";

/**
 * How long a 'purchasing' row is presumed to have a live request behind it.
 * This is a UI signal ONLY — "show progress" vs "offer reconciliation". It
 * never reopens the shipment: a submitted purchase may still complete at the
 * provider long after any local timeout, so the only thing that can settle it
 * is the provider's own answer, not a lease.
 */
export const PURCHASE_LEASE_SECONDS = 120;

/** A purchasing row whose lease has expired — probably crashed, POSSIBLY still
 *  completing. Reconcile against the provider; never assume. */
export function isPurchaseStale(
  record: Pick<LabelRecord, "status" | "updated_at">,
): boolean {
  if (record.status !== "purchasing") return false;
  const updated = Date.parse(`${record.updated_at.replace(" ", "T")}Z`);
  return (
    !Number.isFinite(updated) ||
    Date.now() - updated >= PURCHASE_LEASE_SECONDS * 1000
  );
}

export interface LabelRecord {
  shipment_id: number;
  status: LabelStatus;
  /** The provider's opaque quote/shipment id (Shippo shipment, TGE quote). */
  provider_shipment_id: string;
  rate_id: string | null;
  transaction_id: string | null;
  provider: string | null;
  service: string | null;
  amount_cents: number | null;
  tracking_number: string | null;
  label_url: string | null;
  error: string | null;
  claim_token: string | null;
  updated_at: string;
}

export type LabelAttemptOutcome =
  "purchased" | "refunded" | "failed" | "force_discarded";

export interface LabelAttemptRecord {
  id: number;
  shipment_id: number;
  claim_token: string;
  outcome: LabelAttemptOutcome;
  provider_shipment_id: string;
  rate_id: string | null;
  transaction_id: string | null;
  provider: string | null;
  service: string | null;
  amount_cents: number | null;
  tracking_number: string | null;
  label_url: string | null;
  error: string | null;
  created_at: string;
  settled_at: string;
}

/** The shipment must still be worth labelling: pending, paid, shipping order. */
const SHIPMENT_ELIGIBLE = `EXISTS (
  SELECT 1 FROM shipments s
    JOIN orders o ON o.id = s.order_id
   WHERE s.id = ?1 AND s.status = 'pending' AND o.status = 'paid'
     AND o.delivery_method = 'shipping'
     AND o.fulfillment_status IN ('unfulfilled', 'partially_fulfilled')
)`;

export async function getLabelRecordByShipment(
  db: D1Database,
  shipmentId: number,
): Promise<LabelRecord | null> {
  return db
    .prepare("SELECT * FROM shipping_labels WHERE shipment_id = ?")
    .bind(shipmentId)
    .first<LabelRecord>();
}

/** Order-level compatibility reader: the order's only shipment. */
export async function getLabelRecord(
  db: D1Database,
  orderId: number,
): Promise<LabelRecord | null> {
  const shipment = await getSingleShipmentForOrder(db, orderId);
  return shipment ? getLabelRecordByShipment(db, shipment.id) : null;
}

export async function listLabelAttemptsByShipment(
  db: D1Database,
  shipmentId: number,
  limit = 25,
): Promise<LabelAttemptRecord[]> {
  const result = await db
    .prepare(
      `SELECT *
         FROM shipping_label_attempts
        WHERE shipment_id = ?1
        ORDER BY settled_at DESC, id DESC
        LIMIT ?2`,
    )
    .bind(shipmentId, limit)
    .all<LabelAttemptRecord>();
  return result.results ?? [];
}

/** Order-wide audit trail, joined through the order's shipments. */
export async function listLabelAttempts(
  db: D1Database,
  orderId: number,
  limit = 25,
): Promise<LabelAttemptRecord[]> {
  const result = await db
    .prepare(
      `SELECT a.*
         FROM shipping_label_attempts a
         JOIN shipments s ON s.id = a.shipment_id
        WHERE s.order_id = ?1
        ORDER BY a.settled_at DESC, a.id DESC
        LIMIT ?2`,
    )
    .bind(orderId, limit)
    .all<LabelAttemptRecord>();
  return result.results ?? [];
}

/**
 * Record a fresh quote. Succeeds only while no purchase has been attempted:
 * an existing quoted/failed row is replaced (new rates supersede old), but a
 * purchasing/uncertain/purchased row refuses — those represent money.
 */
export async function recordQuoteForShipment(
  db: D1Database,
  shipmentId: number,
  providerShipmentId: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO shipping_labels (shipment_id, status, provider_shipment_id)
       SELECT ?1, 'quoted', ?2 WHERE ${SHIPMENT_ELIGIBLE}
       ON CONFLICT(shipment_id) DO UPDATE SET
         provider_shipment_id = excluded.provider_shipment_id,
         status = 'quoted',
         rate_id = NULL,
         transaction_id = NULL,
         provider = NULL,
         service = NULL,
         amount_cents = NULL,
         tracking_number = NULL,
         label_url = NULL,
         claim_token = NULL,
         error = NULL,
         updated_at = datetime('now')
       WHERE shipping_labels.status IN ('quoted', 'failed')
       RETURNING shipment_id`,
    )
    .bind(shipmentId, providerShipmentId)
    .first();
  return row != null;
}

/** Order-level compatibility wrapper: create or use the order's one shipment. */
export async function recordQuote(
  db: D1Database,
  orderId: number,
  providerShipmentId: string,
): Promise<boolean> {
  const shipment = await ensureSingleShipment(db, orderId);
  if (!shipment) return false;
  return recordQuoteForShipment(db, shipment.id, providerShipmentId);
}

/**
 * Claim the purchase BEFORE the provider call. Exactly one concurrent submit
 * can flip quoted → purchasing; the loser's conditional UPDATE matches nothing.
 * Returns the provider quote id to buy from — never the one posted by the
 * browser.
 */
export async function claimPurchaseForShipment(
  db: D1Database,
  shipmentId: number,
  rateId: string,
): Promise<{ providerShipmentId: string; claimToken: string } | null> {
  // A fresh random token per claim: status alone cannot fence attempts across
  // time. A claim that outlives its lease, gets discarded, and completes late
  // must find that its token no longer matches the (recreated) row — writing
  // its label into a newer attempt's row would fulfil the package twice over.
  const claimToken = crypto.randomUUID();
  const row = await db
    .prepare(
      `UPDATE shipping_labels
          SET status = 'purchasing', rate_id = ?2, claim_token = ?3,
              updated_at = datetime('now')
        WHERE shipment_id = ?1 AND status = 'quoted' AND ${SHIPMENT_ELIGIBLE}
        RETURNING provider_shipment_id`,
    )
    .bind(shipmentId, rateId, claimToken)
    .first<{ provider_shipment_id: string }>();
  return row
    ? { providerShipmentId: row.provider_shipment_id, claimToken }
    : null;
}

/**
 * Order-level compatibility wrapper. `providerQuoteId` is the provider's opaque
 * quote id used to fetch rates and buy the label; `localShipmentId` is this
 * order's package row. They are different kinds of id and must never be passed
 * for one another.
 */
export async function claimPurchase(
  db: D1Database,
  orderId: number,
  rateId: string,
): Promise<{
  providerQuoteId: string;
  localShipmentId: number;
  claimToken: string;
} | null> {
  const shipment = await getSingleShipmentForOrder(db, orderId);
  if (!shipment) return null;
  const claim = await claimPurchaseForShipment(db, shipment.id, rateId);
  return claim
    ? {
        providerQuoteId: claim.providerShipmentId,
        localShipmentId: shipment.id,
        claimToken: claim.claimToken,
      }
    : null;
}

export interface PurchasedRecord {
  transactionId: string;
  provider: string;
  service: string;
  amountCents: number;
  trackingNumber: string;
  labelUrl: string;
  carrierCode: string;
}

/**
 * The confirmed charge lands atomically: active label row, append-only audit
 * row, guarded shipment dispatch, order projection, and shipped-notification
 * outbox. The shipment update refuses if another path already dispatched it or
 * the order stopped being a paid shipping order mid-purchase; the label is
 * still recorded so the money is visible for reconciliation.
 *
 * Accepts 'uncertain' as well as 'purchasing': provider reconciliation settles
 * a parked attempt with the same fencing (its stored claim token).
 */
export async function recordPurchasedForShipment(
  db: D1Database,
  shipmentId: number,
  orderId: number,
  claimToken: string,
  p: PurchasedRecord,
): Promise<{
  recorded: boolean;
  orderFulfilled: boolean;
  shipmentShipped: boolean;
}> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE shipping_labels
            SET status = 'purchased', transaction_id = ?2, provider = ?3,
                service = ?4, amount_cents = ?5, tracking_number = ?6,
                label_url = ?7, error = NULL, updated_at = datetime('now')
          WHERE shipment_id = ?1 AND status IN ('purchasing', 'uncertain')
            AND claim_token = ?8`,
      )
      .bind(
        shipmentId,
        p.transactionId,
        p.provider,
        p.service,
        p.amountCents,
        p.trackingNumber,
        p.labelUrl,
        claimToken,
      ),
    // The active row is mutable; this append-only copy is the durable money
    // trail and survives replacement quotes and later label purchases.
    db
      .prepare(
        `INSERT OR IGNORE INTO shipping_label_attempts (
           shipment_id, claim_token, outcome, provider_shipment_id, rate_id,
           transaction_id, provider, service, amount_cents, tracking_number,
           label_url, error, created_at
         )
         SELECT shipment_id, claim_token, 'purchased', provider_shipment_id,
                rate_id, transaction_id, provider, service, amount_cents,
                tracking_number, label_url, error, created_at
           FROM shipping_labels
          WHERE shipment_id = ?1 AND status = 'purchased'
            AND claim_token = ?2 AND transaction_id = ?3`,
      )
      .bind(shipmentId, claimToken, p.transactionId),
    // Only a pending package can be dispatched by this purchase. A manual
    // fulfillment or a refund that landed during the provider call wins; the
    // label row above still records the spent money.
    db
      .prepare(
        `UPDATE shipments
            SET status = 'shipped', carrier = ?2, tracking_number = ?3,
                label_url = ?4, shipped_at = datetime('now'),
                updated_at = datetime('now')
          WHERE id = ?1 AND status = 'pending'
            AND EXISTS (
              SELECT 1 FROM shipping_labels l
               WHERE l.shipment_id = shipments.id
                 AND l.status = 'purchased' AND l.claim_token = ?5
            )
            AND EXISTS (
              SELECT 1 FROM orders o
               WHERE o.id = shipments.order_id AND o.status = 'paid'
                 AND o.delivery_method = 'shipping'
                 AND o.fulfillment_status IN ('unfulfilled', 'partially_fulfilled')
            )`,
      )
      .bind(
        shipmentId,
        p.carrierCode,
        p.trackingNumber,
        p.labelUrl,
        claimToken,
      ),
    // Immediately after the shipment UPDATE so `changes()` below is that
    // transition, not the projection write.
    // Same queue contract as outboxStore.queueNotification, inlined so it
    // joins this batch and carries THIS shipment's tracking. A skipped row is
    // revived (the deliverer gave up on this dispatch attempt — package no
    // longer shipped, email off), and so is a sent row: an unshipped then
    // re-shipped package is a real dispatch with new tracking, so the customer
    // must be told again. Dead stays dead (parked after retries; the admin
    // retry action is the only way out). `changes()` is the preceding shipment
    // UPDATE: a duplicate settle no-ops there, so it cannot revive a row on
    // its own.
    db
      .prepare(
        `INSERT INTO order_notifications (order_id, kind)
         SELECT order_id, 'order-shipped:' || public_id
           FROM shipments
          WHERE id = ?1 AND status = 'shipped' AND changes() > 0
            AND EXISTS (
              SELECT 1 FROM shipping_labels l
               WHERE l.shipment_id = shipments.id
                 AND l.status = 'purchased' AND l.claim_token = ?2
            )
         ON CONFLICT(order_id, kind) DO UPDATE SET
           state = 'pending', attempts = 0, lease_expires_at = NULL,
           next_attempt_at = NULL, sent_at = NULL, last_error = NULL
         WHERE order_notifications.state IN ('skipped', 'sent')`,
      )
      .bind(shipmentId, claimToken),
    orderProjectionStatement(db, orderId),
  ]);
  // Zero-row transitions are reconciliation signals, not success. `recorded`
  // false = this attempt was superseded; its label exists only at the provider.
  const recorded = (results[0]?.meta?.changes ?? 0) > 0;
  const shipmentShipped = (results[2]?.meta?.changes ?? 0) > 0;
  let orderFulfilled = false;
  if (shipmentShipped) {
    const row = await db
      .prepare("SELECT fulfillment_status FROM orders WHERE id = ?")
      .bind(orderId)
      .first<{ fulfillment_status: string }>();
    orderFulfilled = row?.fulfillment_status === "fulfilled";
  }
  return { recorded, orderFulfilled, shipmentShipped };
}

/** Order-level compatibility wrapper. */
export async function recordPurchased(
  db: D1Database,
  orderId: number,
  claimToken: string,
  p: PurchasedRecord,
): Promise<{
  recorded: boolean;
  orderFulfilled: boolean;
  shipmentShipped: boolean;
}> {
  const shipment = await getSingleShipmentForOrder(db, orderId);
  if (!shipment)
    return { recorded: false, orderFulfilled: false, shipmentShipped: false };
  return recordPurchasedForShipment(db, shipment.id, orderId, claimToken, p);
}

/** The provider said no. Safe to quote again. */
export async function markLabelFailedForShipment(
  db: D1Database,
  shipmentId: number,
  claimToken: string,
  error: string,
): Promise<boolean> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE shipping_labels
            SET status = 'failed', error = ?2, updated_at = datetime('now')
          WHERE shipment_id = ?1 AND status IN ('purchasing', 'uncertain')
            AND claim_token = ?3`,
      )
      .bind(shipmentId, error, claimToken),
    db
      .prepare(
        `INSERT OR IGNORE INTO shipping_label_attempts (
           shipment_id, claim_token, outcome, provider_shipment_id, rate_id,
           transaction_id, provider, service, amount_cents, tracking_number,
           label_url, error, created_at
         )
         SELECT shipment_id, claim_token, 'failed', provider_shipment_id,
                rate_id, transaction_id, provider, service, amount_cents,
                tracking_number, label_url, error, created_at
           FROM shipping_labels
          WHERE shipment_id = ?1 AND status = 'failed' AND claim_token = ?2
            AND error = ?3`,
      )
      .bind(shipmentId, claimToken, error),
  ]);
  return (results[0]?.meta?.changes ?? 0) > 0;
}

export async function markLabelFailed(
  db: D1Database,
  orderId: number,
  claimToken: string,
  error: string,
): Promise<boolean> {
  const shipment = await getSingleShipmentForOrder(db, orderId);
  return shipment
    ? markLabelFailedForShipment(db, shipment.id, claimToken, error)
    : false;
}

/** The outcome is unknown — park it; a human resolves it against the provider. */
export async function markLabelUncertainForShipment(
  db: D1Database,
  shipmentId: number,
  claimToken: string,
  error: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE shipping_labels
          SET status = 'uncertain', error = ?2, updated_at = datetime('now')
        WHERE shipment_id = ?1 AND status = 'purchasing' AND claim_token = ?3`,
    )
    .bind(shipmentId, error, claimToken)
    .run();
}

export async function markLabelUncertain(
  db: D1Database,
  orderId: number,
  claimToken: string,
  error: string,
): Promise<void> {
  const shipment = await getSingleShipmentForOrder(db, orderId);
  if (shipment) {
    await markLabelUncertainForShipment(db, shipment.id, claimToken, error);
  }
}

/**
 * Abandon a quote or a definitively-failed attempt. NOTHING ELSE: a purchase
 * that was submitted ('purchasing', however old) or answered ambiguously
 * ('uncertain') may still have moved money, and locally deleting it would let
 * a second real purchase start while the first completes.
 */
export async function discardLabelAttemptForShipment(
  db: D1Database,
  shipmentId: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `DELETE FROM shipping_labels
        WHERE shipment_id = ?1 AND status IN ('quoted', 'failed')`,
    )
    .bind(shipmentId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function discardLabelAttempt(
  db: D1Database,
  orderId: number,
): Promise<boolean> {
  const shipment = await getSingleShipmentForOrder(db, orderId);
  return shipment ? discardLabelAttemptForShipment(db, shipment.id) : false;
}

/**
 * The provider confirms the attempt bought a label that was then REFUNDED.
 * Record the original transaction for audit FIRST — only that recording
 * reopens quoting (status 'failed'), so the money trail survives.
 *
 * Accepts 'purchased' as well as 'purchasing'/'uncertain': a merchant sees the
 * refund in the provider dashboard after the label settled here, and this is
 * the manual reconciliation that closes the gap. The existing 'purchased'
 * attempt row is retagged 'refunded' (one claim token, one attempt); tracking
 * and fulfillment are left untouched because the package facts did not change.
 */
export async function recordRefundedAttemptForShipment(
  db: D1Database,
  shipmentId: number,
  claimToken: string,
  p: PurchasedRecord,
): Promise<boolean> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE shipping_labels
            SET status = 'failed', transaction_id = ?2, provider = ?3,
                service = ?4, amount_cents = ?5, tracking_number = ?6,
                label_url = ?7,
                error = 'Purchased then refunded at the label provider (transaction ' || ?2 || ').',
                updated_at = datetime('now')
          WHERE shipment_id = ?1
            AND status IN ('purchasing', 'uncertain', 'purchased')
            AND claim_token = ?8`,
      )
      .bind(
        shipmentId,
        p.transactionId,
        p.provider,
        p.service,
        p.amountCents,
        p.trackingNumber,
        p.labelUrl,
        claimToken,
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO shipping_label_attempts (
           shipment_id, claim_token, outcome, provider_shipment_id, rate_id,
           transaction_id, provider, service, amount_cents, tracking_number,
           label_url, error, created_at
         )
         SELECT shipment_id, claim_token, 'refunded', provider_shipment_id,
                rate_id, transaction_id, provider, service, amount_cents,
                tracking_number, label_url, error, created_at
           FROM shipping_labels
          WHERE shipment_id = ?1 AND status = 'failed'
            AND claim_token = ?2 AND transaction_id = ?3
         ON CONFLICT(claim_token) DO UPDATE SET outcome = 'refunded'`,
      )
      .bind(shipmentId, claimToken, p.transactionId),
  ]);
  return (results[0]?.meta?.changes ?? 0) > 0;
}

export async function recordRefundedAttempt(
  db: D1Database,
  orderId: number,
  claimToken: string,
  p: PurchasedRecord,
): Promise<boolean> {
  const shipment = await getSingleShipmentForOrder(db, orderId);
  return shipment
    ? recordRefundedAttemptForShipment(db, shipment.id, claimToken, p)
    : false;
}

/**
 * The MANUAL RISK-BEARING OVERRIDE for an attempt whose POST plausibly never
 * reached the provider. Deleting a submitted attempt abandons the single-shot
 * guarantee for this package: if the lost request completes after all, its
 * label exists only at the provider. Nothing calls it automatically.
 */
export async function forceDiscardLabelAttemptForShipment(
  db: D1Database,
  shipmentId: number,
): Promise<boolean> {
  const results = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO shipping_label_attempts (
           shipment_id, claim_token, outcome, provider_shipment_id, rate_id,
           transaction_id, provider, service, amount_cents, tracking_number,
           label_url, error, created_at
         )
         SELECT shipment_id, claim_token, 'force_discarded',
                provider_shipment_id, rate_id, transaction_id, provider,
                service, amount_cents, tracking_number, label_url, error,
                created_at
           FROM shipping_labels
          WHERE shipment_id = ?1 AND status IN ('purchasing', 'uncertain')
            AND claim_token IS NOT NULL`,
      )
      .bind(shipmentId),
    db
      .prepare(
        `DELETE FROM shipping_labels
          WHERE shipment_id = ?1 AND status IN ('purchasing', 'uncertain')`,
      )
      .bind(shipmentId),
  ]);
  return (results[1]?.meta?.changes ?? 0) > 0;
}

export async function forceDiscardLabelAttempt(
  db: D1Database,
  orderId: number,
): Promise<boolean> {
  const shipment = await getSingleShipmentForOrder(db, orderId);
  return shipment
    ? forceDiscardLabelAttemptForShipment(db, shipment.id)
    : false;
}
