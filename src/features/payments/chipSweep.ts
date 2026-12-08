import type { D1Database } from '@cloudflare/workers-types';
import { getSecret } from '../secrets/store';
import { getStoreSettings } from '../settings/db';
import { recordPaidWebhookOrder } from '../orders/recordWebhook';
import { markPendingExpired } from './lightning/pending';
import { settleChipPurchase } from './chip';

/**
 * Backstop for lost CHIP webhooks.
 *
 * CHIP purchases stay payable until they expire or are cancelled, so local
 * time alone must not free inventory: at the hold's TTL this re-fetches the
 * purchase, settles it if paid, releases it if CHIP already killed it, and
 * otherwise CANCELS it before releasing the hold. Without the cancel a buyer
 * could pay after the reservation sweep freed the stock.
 */
export async function sweepExpiredChipPurchases(
  db: D1Database,
  origin: string | null,
  limit = 25,
): Promise<number> {
  const apiKey = await getSecret(db, 'chip_api_key');
  if (!apiKey) return 0;
  const settings = await getStoreSettings(db);
  const brandId = settings.chipBrandId;
  if (!brandId) return 0;

  const config = {
    apiKey,
    brandId,
    apiBase: settings.chipApiUrl ?? undefined,
  };

  const { results } = await db
    .prepare(
      `SELECT payment_hash FROM pending_payments
        WHERE backend = 'chip' AND status = 'pending'
          AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now')
        ORDER BY expires_at LIMIT ?`,
    )
    .bind(limit)
    .all<{ payment_hash: string }>();

  let settled = 0;
  for (const row of results ?? []) {
    try {
      const result = await settleChipPurchase(db, config, row.payment_hash, {
        cancelUnpaid: true,
      });
      if (result.order) {
        await recordPaidWebhookOrder(result, origin ?? '', 'chip', settings);
        settled++;
      } else if (result.releaseReservationId) {
        // Release the hold first; only mark the pending row expired once that
        // succeeds so a failed release is retried by the next sweep.
        await recordPaidWebhookOrder(result, origin ?? '', 'chip', settings);
        await markPendingExpired(db, row.payment_hash);
      }
    } catch (err) {
      console.error('CHIP stale-purchase sweep failed:', row.payment_hash, err);
    }
  }
  return settled;
}
