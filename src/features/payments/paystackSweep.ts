import type { D1Database } from "@cloudflare/workers-types";
import { getSecret } from "../secrets/store";
import { getStoreSettings } from "../settings/db";
import { recordPaidWebhookOrder } from "../orders/recordWebhook";
import { markPendingExpired, touchPendingExpiry } from "./lightning/pending";
import { settlePaystackTransaction } from "./paystack";

/** Re-check an unfinished Paystack checkout at most this often. */
const RETRY_SECONDS = 30 * 60;
/**
 * Paystack access codes expire within roughly a day. After this long, a still
 * unpaid checkout is treated as abandoned and its inventory hold is released.
 */
const MAX_HOLD_MS = 24 * 60 * 60 * 1000;

function ageMs(createdAt: string): number {
  const normalized = createdAt.includes("T")
    ? createdAt
    : `${createdAt.replace(" ", "T")}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? Date.now() - parsed : 0;
}

/**
 * Backstop for Paystack's success-only webhooks.
 *
 * Paystack does not send failure/expiry events, so an expired pending row is
 * re-verified. Success settles; abandoned/reversed releases; a still-pending
 * checkout keeps its hold and is re-checked later. After a day (Paystack's
 * checkout lifetime), anything unpaid is released.
 */
export async function sweepExpiredPaystackTransactions(
  db: D1Database,
  origin: string | null,
  limit = 25,
): Promise<number> {
  const secretKey = await getSecret(db, "paystack_secret_key");
  if (!secretKey) return 0;
  const webhookSecret = await getSecret(db, "paystack_webhook_secret");
  const settings = await getStoreSettings(db);
  const config = {
    secretKey,
    webhookSecret: webhookSecret ?? undefined,
  };

  const { results } = await db
    .prepare(
      `SELECT payment_hash, public_id, created_at FROM pending_payments
        WHERE backend = 'paystack' AND status = 'pending'
          AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now')
        ORDER BY expires_at LIMIT ?`,
    )
    .bind(limit)
    .all<{ payment_hash: string; public_id: string; created_at: string }>();

  let settled = 0;
  for (const row of results ?? []) {
    try {
      const result = await settlePaystackTransaction(
        db,
        config,
        row.payment_hash,
      );
      if (result.order) {
        await recordPaidWebhookOrder(
          result,
          origin ?? "",
          "paystack",
          settings,
        );
        settled++;
      } else if (result.releaseReservationId) {
        await recordPaidWebhookOrder(
          result,
          origin ?? "",
          "paystack",
          settings,
        );
        await markPendingExpired(db, row.payment_hash);
      } else if (ageMs(row.created_at) >= MAX_HOLD_MS) {
        // Past Paystack's checkout lifetime: release rather than hold stock
        // forever for a link nobody can pay.
        await recordPaidWebhookOrder(
          {
            type: "paystack.abandoned",
            releaseReservationId: row.public_id,
          },
          origin ?? "",
          "paystack",
          settings,
        );
        await markPendingExpired(db, row.payment_hash);
      } else {
        await touchPendingExpiry(
          db,
          row.payment_hash,
          new Date(Date.now() + RETRY_SECONDS * 1000).toISOString(),
        );
      }
    } catch (err) {
      console.error(
        "Paystack stale-transaction sweep failed:",
        row.payment_hash,
        err,
      );
    }
  }
  return settled;
}
