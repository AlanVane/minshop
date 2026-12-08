import type { D1Database } from '@cloudflare/workers-types';
import { getSecret } from '../secrets/store';
import { getStoreSettings } from '../settings/db';
import { recordPaidWebhookOrder } from '../orders/recordWebhook';
import { markPendingExpired } from './lightning/pending';
import { settlePayPalOrder } from './paypal';

/**
 * Backstop for lost PayPal return/webhook notifications.
 *
 * Local expiry alone must not free inventory: a PayPal order may still be
 * payable after our hold's TTL. Re-fetch the provider's order and release only
 * on its own VOIDED/EXPIRED/DECLINED answer; capture an APPROVED order so a
 * lost return does not lose a real payment.
 */
export async function sweepExpiredPayPalOrders(
  db: D1Database,
  origin: string | null,
  limit = 25,
): Promise<number> {
  const clientId = await getSecret(db, 'paypal_client_id');
  const clientSecret = await getSecret(db, 'paypal_client_secret');
  const webhookId = await getSecret(db, 'paypal_webhook_id');
  if (!clientId || !clientSecret || !webhookId) return 0;

  const settings = await getStoreSettings(db);
  const config = {
    clientId,
    clientSecret,
    webhookId,
    apiBase: settings.paypalApiUrl ?? undefined,
  };

  const { results } = await db
    .prepare(
      `SELECT payment_hash FROM pending_payments
        WHERE backend = 'paypal' AND status = 'pending'
          AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now')
        ORDER BY expires_at LIMIT ?`,
    )
    .bind(limit)
    .all<{ payment_hash: string }>();

  let settled = 0;
  for (const row of results ?? []) {
    try {
      const result = await settlePayPalOrder(db, config, row.payment_hash);
      if (result.order) {
        await recordPaidWebhookOrder(result, origin ?? '', 'paypal', settings);
        settled++;
      } else if (result.releaseReservationId) {
        // Release the hold first; only mark the pending row expired after that
        // succeeds so a failed release is retried by the next sweep.
        await recordPaidWebhookOrder(result, origin ?? '', 'paypal', settings);
        await markPendingExpired(db, row.payment_hash);
      } else if (result.pendingReservationId) {
        await recordPaidWebhookOrder(result, origin ?? '', 'paypal', settings);
      }
    } catch (err) {
      console.error('PayPal stale-order sweep failed:', row.payment_hash, err);
    }
  }
  return settled;
}
