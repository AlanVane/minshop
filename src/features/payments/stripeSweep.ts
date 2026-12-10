import type { D1Database } from '@cloudflare/workers-types';
import { getSecret } from '../secrets/store';
import { getStoreSettings } from '../settings/db';
import { recordPaidWebhookOrder } from '../orders/recordWebhook';
import { markPendingExpired } from './lightning/pending';
import { settleStripeSession } from './stripe';

/**
 * Backstop for a lost Stripe expiry/failure webhook.
 *
 * Stripe settlement and expiry arrive only by webhook. Re-fetch an expired
 * pending session and settle it if paid, or release the hold only on Stripe's
 * own "expired" answer. Anything still open keeps its hold for the next pass —
 * local time alone must not free inventory Stripe still considers payable.
 */
export async function sweepExpiredStripeSessions(
  db: D1Database,
  origin: string | null,
  limit = 25,
): Promise<number> {
  const secretKey = await getSecret(db, 'stripe_secret_key');
  if (!secretKey) return 0;
  const settings = await getStoreSettings(db);

  const { results } = await db
    .prepare(
      `SELECT payment_hash, public_id, reservation_id FROM pending_payments
        WHERE backend = 'stripe' AND status = 'pending'
          AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now')
        ORDER BY expires_at LIMIT ?`,
    )
    .bind(limit)
    .all<{ payment_hash: string; public_id: string; reservation_id: string | null }>();

  let settled = 0;
  for (const row of results ?? []) {
    try {
      const result = await settleStripeSession(secretKey, row.payment_hash, row);
      if (!result) continue;
      if (result.order) {
        await recordPaidWebhookOrder(result, origin, 'stripe', settings);
        settled++;
      } else if (result.releaseReservationId) {
        // Release first; marking the pending row expired is what stops retries,
        // so it only happens after the release succeeded.
        await recordPaidWebhookOrder(result, origin, 'stripe', settings);
        await markPendingExpired(db, row.payment_hash);
      }
    } catch (err) {
      console.error('Stripe stale-session sweep failed:', row.payment_hash, err);
    }
  }
  return settled;
}
