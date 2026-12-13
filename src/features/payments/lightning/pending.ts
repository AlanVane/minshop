import type { D1Database } from '@cloudflare/workers-types';
import type { PaidOrderInput, OrderItemInput, ShippingAddress, SnapshotIssue } from '../../orders/db';
import { parseCheckoutSnapshot, SNAPSHOT_ISSUE_RAW_MAX } from '../../orders/checkoutSnapshot.ts';

/**
 * Pending payments — the in-flight state between starting a hosted checkout
 * and the customer paying it. NOT an order until settled (see migrations/0014).
 * Shared by the self-rendered Lightning backends (phoenixd / LNbits) and every
 * hosted rail whose webhook cannot echo our cart snapshot (OpenNode, SumUp,
 * PayPal, CHIP).
 */
export interface PendingPayment {
  id: number;
  public_id: string;
  payment_hash: string;
  backend: string;
  bolt11: string | null; // null for hosted (opennode) — no invoice to render
  amount_sat: number | null;
  amount_total_cents: number;
  currency: string;
  email: string | null;
  items: string | null; // compact checkout snapshot (orders/checkoutSnapshot)
  shipping_cents: number;
  /** Which service was chosen, and what the shipment weighed when it was priced.
   *  Under weight bands the amount alone no longer explains itself. */
  shipping_label: string | null;
  shipping_weight_grams: number | null;
  delivery_method: string | null; // 'pickup' | 'shipping' | NULL (legacy/none)
  ship_address: string | null; // JSON (ShippingAddress) or null
  /** Explicit link for post-0021 rows; null preserves legacy settlement. */
  reservation_id: string | null;
  status: string; // 'pending' | 'settled' | 'expired' | 'review' | 'refunded'
  expires_at: string | null;
  created_at: string;
}

export interface NewPendingPayment {
  publicId: string;
  paymentHash: string;
  backend: string;
  bolt11: string | null;
  amountSat: number | null;
  amountTotalCents: number;
  currency: string;
  email: string | null;
  /** Pre-serialized JSON cart snapshot persisted server-side. */
  itemsJson: string | null;
  shippingCents?: number;
  shippingLabel?: string | null;
  shippingWeightGrams?: number | null;
  deliveryMethod?: 'pickup' | 'shipping' | null;
  /** Pre-serialized JSON ShippingAddress, or null. */
  shipAddressJson?: string | null;
  /** Inventory hold created with this payment; absent for legacy rows. */
  reservationId?: string | null;
  expiresAt: string | null;
}

export async function createPendingPayment(db: D1Database, p: NewPendingPayment): Promise<void> {
  await db
    .prepare(
      `INSERT INTO pending_payments
         (public_id, payment_hash, backend, bolt11, amount_sat, amount_total_cents, currency, email, items, shipping_cents, shipping_label, shipping_weight_grams, delivery_method, ship_address, expires_at, reservation_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      p.publicId,
      p.paymentHash,
      p.backend,
      p.bolt11,
      p.amountSat,
      p.amountTotalCents,
      p.currency,
      p.email,
      p.itemsJson,
      p.shippingCents ?? 0,
      p.shippingLabel ?? null,
      p.shippingWeightGrams ?? null,
      p.deliveryMethod ?? null,
      p.shipAddressJson ?? null,
      p.expiresAt,
      p.reservationId ?? null,
    )
    .run();
}

export async function getPendingByPublicId(
  db: D1Database,
  publicId: string,
): Promise<PendingPayment | null> {
  return db
    .prepare('SELECT * FROM pending_payments WHERE public_id = ?')
    .bind(publicId)
    .first<PendingPayment>();
}

/**
 * Charges a provider left in an ambiguous state (today: OpenNode underpaid).
 * They are not orders and the sweep no longer touches them, so the admin needs
 * an explicit list and a human decision.
 */
export async function listReviewPendingPayments(
  db: D1Database,
  limit = 50,
): Promise<PendingPayment[]> {
  const { results } = await db
    .prepare(
      "SELECT * FROM pending_payments WHERE status = 'review' ORDER BY created_at DESC LIMIT ?",
    )
    .bind(limit)
    .all<PendingPayment>();
  return results ?? [];
}

/** Close a review row after a human refunded or accepted it. */
export async function markPendingReviewed(
  db: D1Database,
  paymentHash: string,
  status: 'refunded' | 'expired',
): Promise<boolean> {
  const result = await db
    .prepare(
      "UPDATE pending_payments SET status = ? WHERE payment_hash = ? AND status = 'review'",
    )
    .bind(status, paymentHash)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function getPendingByHash(
  db: D1Database,
  paymentHash: string,
): Promise<PendingPayment | null> {
  return db
    .prepare('SELECT * FROM pending_payments WHERE payment_hash = ?')
    .bind(paymentHash)
    .first<PendingPayment>();
}

/** Flip a pending row to 'settled' (idempotent — recordPaidOrder is the real guard). */
export async function markPendingSettled(db: D1Database, paymentHash: string): Promise<void> {
  await db
    .prepare(`UPDATE pending_payments SET status = 'settled' WHERE payment_hash = ?`)
    .bind(paymentHash)
    .run();
}

/**
 * Flip a pending row to 'expired' after the provider confirmed it cannot settle.
 * Conditional so a late paid webhook that already marked it settled wins.
 */
export async function markPendingExpired(db: D1Database, paymentHash: string): Promise<void> {
  await db
    .prepare(`UPDATE pending_payments SET status = 'expired' WHERE payment_hash = ? AND status = 'pending'`)
    .bind(paymentHash)
    .run();
}

/** Push a still-pending row's next sweep deadline forward without changing status. */
export async function touchPendingExpiry(
  db: D1Database,
  paymentHash: string,
  expiresAt: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE pending_payments SET expires_at = ? WHERE payment_hash = ? AND status = 'pending'`,
    )
    .bind(expiresAt, paymentHash)
    .run();
}

/**
 * Build a PaidOrderInput from a settled pending row (no bindings). The cart snapshot was
 * stored as the compact checkout snapshot shape: [{ id, q, n, p }].
 * Lives here (not in a provider) so it stays free of `cloudflare:workers` imports
 * and is unit-testable. Shared by the Lightning and OpenNode providers.
 */
export function pendingToPaidOrder(p: PendingPayment): PaidOrderInput {
  let items: OrderItemInput[] = [];
  let snapshotIssue: SnapshotIssue | null = null;
  if (p.items) {
    const parsed = parseCheckoutSnapshot(p.items);
    if (parsed) {
      items = parsed;
    } else {
      snapshotIssue = {
        source: 'pending_payment',
        reference: p.public_id,
        raw: p.items.slice(0, SNAPSHOT_ISSUE_RAW_MAX),
      };
      // A paid order still needs its header recorded; log the corrupt snapshot
      // so the missing lines are diagnosable instead of silently disappearing.
      console.error(
        JSON.stringify({
          event: 'checkout_snapshot_parse_failed',
          source: 'pending_payment',
          publicId: p.public_id,
        }),
      );
    }
  }
  let shippingAddress: ShippingAddress | null = null;
  if (p.ship_address) {
    try {
      shippingAddress = JSON.parse(p.ship_address) as ShippingAddress;
    } catch {
      shippingAddress = null;
    }
  }
  return {
    providerSessionId: p.payment_hash,
    publicId: p.public_id,
    reservationId: p.reservation_id ?? undefined,
    email: p.email,
    amountTotalCents: p.amount_total_cents,
    shippingCents: p.shipping_cents,
    shippingLabel: p.shipping_label,
    shippingWeightGrams: p.shipping_weight_grams,
    deliveryMethod: p.delivery_method === 'pickup' ? 'pickup' : p.delivery_method === 'shipping' ? 'shipping' : null,
    shippingAddress,
    currency: p.currency,
    items,
    snapshotIssue,
    // Settle this pending row inside the order batch — no separate round trip.
    settlePaymentHash: p.payment_hash,
  };
}
