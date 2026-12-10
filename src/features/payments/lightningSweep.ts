import type { D1Database } from '@cloudflare/workers-types';
import { getStoreSettings } from '../settings/db';
import { recordPaidWebhookOrder } from '../orders/recordWebhook';
import {
  markPendingExpired,
  pendingToPaidOrder,
  type PendingPayment,
} from './lightning/pending';
import { getLightningBackend } from './lightning';

/**
 * Backstop for a lost Lightning settlement callback.
 *
 * A self-rendered Lightning invoice settles only when its webhook arrives or a
 * /pay tab re-polls the node. Both can be lost, leaving a paid invoice
 * unrecorded until the generic reservation sweep releases its stock. Re-poll
 * expired invoices here — and run this BEFORE that release sweep in the cron.
 */
export async function sweepExpiredLightningInvoices(
  db: D1Database,
  origin: string | null,
  limit = 25,
): Promise<number> {
  const settings = await getStoreSettings(db);
  const backend = await getLightningBackend().catch(() => null);
  if (!backend) return 0;

  // A row from a backend the store no longer runs cannot be polled safely, so
  // only the active backend is swept; the others fall to the generic expiry.
  const { results } = await db
    .prepare(
      `SELECT * FROM pending_payments
        WHERE backend = ? AND status = 'pending'
          AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now')
        ORDER BY expires_at LIMIT ?`,
    )
    .bind(backend.name, limit)
    .all<PendingPayment>();

  let settled = 0;
  for (const row of results ?? []) {
    try {
      const status = await backend.getIncoming(row.payment_hash);
      if (status.paid) {
        await recordPaidWebhookOrder(
          { type: 'lightning.paid', order: pendingToPaidOrder(row) },
          origin,
          'lightning',
          settings,
        );
        settled++;
      } else {
        // Release first; marking the row expired stops retries, so it only
        // happens after the release succeeded.
        await recordPaidWebhookOrder(
          {
            type: 'lightning.expired',
            releaseReservationId: row.reservation_id ?? row.public_id,
          },
          origin,
          'lightning',
          settings,
        );
        await markPendingExpired(db, row.payment_hash);
      }
    } catch (err) {
      // A node error tells us nothing about the payment — leave it pending.
      console.error('Lightning stale-invoice sweep failed:', row.payment_hash, err);
    }
  }
  return settled;
}
