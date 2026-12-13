import type { D1Database } from '@cloudflare/workers-types';

/**
 * The order_notifications state machine — every statement that moves a row
 * between states, and nothing else. Split from outbox.ts (which owns message
 * building and sending) so this half has NO `cloudflare:workers` dependency:
 * test/integration/reservations.mjs runs these exact statements against a real
 * miniflare D1, where a unit-test fake would let malformed SQL or bind
 * ordering pass unnoticed.
 */

export const NOTIFICATION_KINDS = ['customer-receipt', 'owner-notification', 'order-shipped'] as const;

/**
 * Shipped mail is per package. The versioned kind carries the shipment public
 * id, so two packages on one order get two rows instead of colliding on the
 * (order_id, kind) primary key. The legacy fixed kind stays readable for rows
 * queued before the cutover.
 */
export const SHIPMENT_SHIPPED_PREFIX = 'order-shipped:';
export type ShipmentShippedKind = `${typeof SHIPMENT_SHIPPED_PREFIX}${string}`;

export function isShipmentShippedKind(kind: string): kind is ShipmentShippedKind {
  return (
    kind.startsWith(SHIPMENT_SHIPPED_PREFIX) &&
    kind.length > SHIPMENT_SHIPPED_PREFIX.length
  );
}

export function shipmentShippedKind(publicId: string): ShipmentShippedKind {
  return `${SHIPMENT_SHIPPED_PREFIX}${publicId}`;
}

/**
 * Versioned-kind family for guest-link reissue (see the public-ID plan): each
 * reissue queues `guest-link-reissue:<generation>` so a repeat reissue gets its
 * own row and idempotency key instead of colliding with the first. The
 * deliverer recognises the prefix rather than a fixed string, and skips any
 * event whose generation no longer matches order_guest_access.generation.
 */
export const GUEST_LINK_REISSUE_PREFIX = 'guest-link-reissue:';
export type GuestLinkReissueKind = `${typeof GUEST_LINK_REISSUE_PREFIX}${number}`;

export type NotificationKind =
  | (typeof NOTIFICATION_KINDS)[number]
  | GuestLinkReissueKind
  | ShipmentShippedKind;

export function isGuestLinkReissueKind(kind: string): kind is GuestLinkReissueKind {
  return kind.startsWith(GUEST_LINK_REISSUE_PREFIX) && reissueGeneration(kind) !== null;
}

/** The <generation> a reissue kind carries, or null for a malformed kind. */
export function reissueGeneration(kind: string): number | null {
  if (!kind.startsWith(GUEST_LINK_REISSUE_PREFIX)) return null;
  const raw = kind.slice(GUEST_LINK_REISSUE_PREFIX.length);
  const n = Number(raw);
  return /^\d+$/.test(raw) && Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function guestLinkReissueKind(generation: number): GuestLinkReissueKind {
  return `${GUEST_LINK_REISSUE_PREFIX}${generation}`;
}

/**
 * Every kind the deliverer and the admin retry accept: the fixed kinds plus
 * the versioned shipment and reissue families. Shared so a row can only be
 * retried if delivery would recognise it.
 */
export function isNotificationKind(kind: string): kind is NotificationKind {
  return (
    (NOTIFICATION_KINDS as readonly string[]).includes(kind) ||
    isGuestLinkReissueKind(kind) ||
    isShipmentShippedKind(kind)
  );
}

/**
 * Queue one notification row outside the settlement batch (reissue). INSERT OR
 * IGNORE: the (order_id, kind) PK makes a repeat of the SAME versioned kind a
 * no-op, which is exactly the idempotency the versioned kind exists to scope.
 */
export async function queueNotification(
  db: D1Database,
  orderId: number,
  kind: NotificationKind,
): Promise<void> {
  await db
    .prepare('INSERT OR IGNORE INTO order_notifications (order_id, kind) VALUES (?, ?)')
    .bind(orderId, kind)
    .run();
}

/**
 * Every kind an order could still deliver: pending, or processing with an
 * expired lease. The deliverer iterates THIS rather than the fixed kind list so
 * versioned reissue rows are picked up by the same claim/send/mark machinery.
 */
export async function listUndeliveredKinds(
  db: D1Database,
  orderId: number,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT kind FROM order_notifications
        WHERE order_id = ?
          AND (state = 'pending'
               OR (state = 'processing' AND lease_expires_at < datetime('now')))
        ORDER BY created_at, kind`,
    )
    .bind(orderId)
    .all<{ kind: string }>();
  return (results ?? []).map((r) => r.kind);
}

/**
 * Rows the deliverer gave up on: dead (retries exhausted) or skipped (not
 * applicable at delivery time). The order page reads this to explain a missing
 * email; dead rows also get a retry action, which goes through
 * requeueDeadNotification rather than writing state from the page.
 */
export interface FailedNotification {
  kind: string;
  state: 'dead' | 'skipped';
  attempts: number;
  last_error: string | null;
  created_at: string;
}

export async function listFailedNotifications(
  db: D1Database,
  orderId: number,
): Promise<FailedNotification[]> {
  const { results } = await db
    .prepare(
      `SELECT kind, state, attempts, last_error, created_at
         FROM order_notifications
        WHERE order_id = ? AND state IN ('dead', 'skipped')
        ORDER BY created_at DESC, kind`,
    )
    .bind(orderId)
    .all<FailedNotification>();
  return results ?? [];
}

/**
 * Revive one dead row for another delivery attempt — the admin's explicit way
 * out. Only `dead` qualifies: `skipped` means the send was never applicable
 * (a retry would re-derive the same answer), and `sent` must never be re-sent.
 * The whole retry budget is reset so the row gets the same five attempts a
 * fresh row would; the claim, sweep, and fencing tokens then own it again.
 * Returns whether this call actually moved a row.
 */
export async function requeueDeadNotification(
  db: D1Database,
  orderId: number,
  kind: NotificationKind,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE order_notifications
          SET state = 'pending', attempts = 0, lease_expires_at = NULL,
              next_attempt_at = NULL, sent_at = NULL, last_error = NULL
        WHERE order_id = ? AND kind = ? AND state = 'dead'`,
    )
    .bind(orderId, kind)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * Orders with a row the sweep may attempt: a pending row past the age floor
 * AND past its own backoff, or a processing row whose lease expired. The
 * backoff filter is what stops a few retrying orders from occupying every
 * sweep batch while due rows wait behind them.
 */
export async function listStaleNotificationOrders(
  db: D1Database,
  limit: number,
  minAgeSeconds: number,
): Promise<number[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT order_id FROM order_notifications
        WHERE (state = 'pending'
               AND created_at < datetime('now', ?1)
               AND (next_attempt_at IS NULL OR datetime(next_attempt_at) <= datetime('now')))
           OR (state = 'processing' AND lease_expires_at < datetime('now'))
        ORDER BY created_at
        LIMIT ?2`,
    )
    .bind(`-${minAgeSeconds} seconds`, limit)
    .all<{ order_id: number }>();
  return (results ?? []).map((row) => row.order_id);
}

/** Attempts after which a row is abandoned as 'dead' (last_error says why). */
export const MAX_ATTEMPTS = 5;
/** Claim lease. A deliverer that dies mid-send frees its row this much later. */
export const LEASE_SECONDS = 120;

/**
 * Claim one row: pending, or processing with an expired lease (a dead
 * deliverer's abandoned claim). Exactly one concurrent caller wins. Returns
 * the attempt number, or null when there is nothing to claim (row absent,
 * already sent/skipped/dead, or validly leased by someone else).
 */
export async function claimNotification(
  db: D1Database,
  orderId: number,
  kind: NotificationKind,
): Promise<number | null> {
  // An abandoned claim (deliverer cancelled mid-send — waitUntil is bounded to
  // ~30s after the response) consumed its attempt at claim time. Once the
  // attempts are spent, park the row instead of reclaiming it forever: HTTP
  // cancellation is exactly the failure mode this table exists to bound.
  await db
    .prepare(
      `UPDATE order_notifications
          SET state = 'dead', lease_expires_at = NULL,
              last_error = COALESCE(last_error, 'delivery repeatedly interrupted (lease expired)')
        WHERE order_id = ? AND kind = ? AND state = 'processing'
          AND lease_expires_at < datetime('now') AND attempts >= ${MAX_ATTEMPTS}`,
    )
    .bind(orderId, kind)
    .run();
  const row = await db
    .prepare(
      `UPDATE order_notifications
          SET state = 'processing',
              attempts = attempts + 1,
              lease_expires_at = datetime('now', '+${LEASE_SECONDS} seconds')
        WHERE order_id = ? AND kind = ? AND attempts < ${MAX_ATTEMPTS}
          AND (
            (state = 'pending'
              AND (next_attempt_at IS NULL OR datetime(next_attempt_at) <= datetime('now')))
            OR (state = 'processing' AND lease_expires_at < datetime('now'))
          )
        RETURNING attempts`,
    )
    .bind(orderId, kind)
    .first<{ attempts: number }>();
  return row?.attempts ?? null;
}

// Every completion update carries the claim's attempt number as a FENCING
// token (`AND attempts = ?`): if worker A's lease expired and worker B
// reclaimed the row (incrementing attempts), a late-resuming A no longer
// matches and cannot clear B's live lease or mark B's work terminal.

export async function markNotificationSent(
  db: D1Database,
  orderId: number,
  kind: NotificationKind,
  attempts: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE order_notifications
          SET state = 'sent', sent_at = datetime('now'), lease_expires_at = NULL, last_error = NULL
        WHERE order_id = ? AND kind = ? AND state = 'processing' AND attempts = ?`,
    )
    .bind(orderId, kind, attempts)
    .run();
}

export async function markNotificationSkipped(
  db: D1Database,
  orderId: number,
  kind: NotificationKind,
  attempts: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE order_notifications
          SET state = 'skipped', lease_expires_at = NULL
        WHERE order_id = ? AND kind = ? AND state = 'processing' AND attempts = ?`,
    )
    .bind(orderId, kind, attempts)
    .run();
}

/**
 * Failure: release for retry, or park as 'dead' once attempts are exhausted
 * (or immediately, for conditions no retry can cure — `terminal`). `attempts`
 * is always the claim's own number: it is the fencing token, never a way to
 * force a state.
 */
export async function markNotificationFailed(
  db: D1Database,
  orderId: number,
  kind: NotificationKind,
  attempts: number,
  error: unknown,
  terminal = false,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await db
    .prepare(
      `UPDATE order_notifications
          SET state = ?, lease_expires_at = NULL, last_error = ?,
              next_attempt_at = CASE
                WHEN ? = 'dead' THEN NULL
                ELSE datetime('now', '+' || (attempts * 5) || ' minutes')
              END
        WHERE order_id = ? AND kind = ? AND state = 'processing' AND attempts = ?`,
    )
    .bind(
      terminal || attempts >= MAX_ATTEMPTS ? 'dead' : 'pending',
      message.slice(0, 500),
      terminal || attempts >= MAX_ATTEMPTS ? 'dead' : 'pending',
      orderId,
      kind,
      attempts,
    )
    .run();
}
