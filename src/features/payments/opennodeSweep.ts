import type { D1Database } from '@cloudflare/workers-types';
import { getSecret } from '../secrets/store';
import { getStoreSettings } from '../settings/db';
import { recordPaidWebhookOrder } from '../orders/recordWebhook';
import { markPendingExpired } from './lightning/pending';
import { settleOpenNodeCharge } from './opennode';
import { OPENNODE_CHECKOUT_TTL_SECONDS, RESERVATION_EXPIRY_GRACE_SECONDS } from './provider';

/**
 * Backstop for a lost OpenNode callback.
 *
 * OpenNode settlement and expiry arrive only by webhook. Re-fetch an expired
 * pending charge and settle it if paid, or release the hold only on OpenNode's
 * own "expired" answer. An unpaid/processing charge keeps its hold because the
 * hosted invoice may still be payable.
 */
export async function sweepExpiredOpenNodeCharges(
  db: D1Database,
  origin: string | null,
  limit = 25,
): Promise<number> {
  const apiKey = await getSecret(db, 'opennode_api_key');
  if (!apiKey) return 0;
  const settings = await getStoreSettings(db);
  const apiBase = settings.opennodeApiUrl ?? undefined;
  // Rows created before this sweep existed have no expires_at. Treat an old
  // created_at as the same TTL + grace the current write path records, so those
  // once-stuck holds can still settle or release.
  const staleAfter = `-${OPENNODE_CHECKOUT_TTL_SECONDS + RESERVATION_EXPIRY_GRACE_SECONDS} seconds`;

  const { results } = await db
    .prepare(
      `SELECT payment_hash FROM pending_payments
        WHERE backend = 'opennode' AND status = 'pending'
          AND (
            (expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now'))
            OR (expires_at IS NULL AND created_at <= datetime('now', ?))
          )
        ORDER BY COALESCE(expires_at, created_at) LIMIT ?`,
    )
    .bind(staleAfter, limit)
    .all<{ payment_hash: string }>();

  let settled = 0;
  for (const row of results ?? []) {
    try {
      const result = await settleOpenNodeCharge(db, apiKey, apiBase, row.payment_hash);
      if (result.order) {
        await recordPaidWebhookOrder(result, origin ?? '', 'opennode', settings);
        settled++;
      } else if (result.releaseReservationId) {
        // Release first; marking the pending row expired is what stops retries,
        // so it only happens after the release succeeded.
        await recordPaidWebhookOrder(result, origin ?? '', 'opennode', settings);
        await markPendingExpired(db, row.payment_hash);
      }
    } catch (err) {
      console.error('OpenNode stale-charge sweep failed:', row.payment_hash, err);
    }
  }
  return settled;
}
