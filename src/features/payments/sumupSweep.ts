import type { D1Database } from "@cloudflare/workers-types";
import { getSecret } from "../secrets/store";
import { getStoreSettings } from "../settings/db";
import { recordPaidWebhookOrder } from "../orders/recordWebhook";
import { markPendingExpired } from "./lightning/pending";
import { settleSumUpCheckout } from "./sumup";

/**
 * Backstop for lost SumUp webhooks.
 *
 * SumUp settlement and release are nudged by the return URL and
 * CHECKOUT_STATUS_CHANGED. Both can be lost, so an expired pending row is
 * re-fetched from SumUp before anything is released: local time alone must not
 * free inventory that the provider may still consider payable.
 */
export async function sweepExpiredSumUpCheckouts(
  db: D1Database,
  origin: string | null,
  limit = 25,
): Promise<number> {
  const apiKey = await getSecret(db, "sumup_api_key");
  if (!apiKey) return 0;
  const settings = await getStoreSettings(db);
  const merchantCode = settings.sumupMerchantCode;
  if (!merchantCode) return 0;

  const { results } = await db
    .prepare(
      `SELECT payment_hash FROM pending_payments
        WHERE backend = 'sumup' AND status = 'pending'
          AND expires_at IS NOT NULL AND datetime(expires_at) <= datetime('now')
        ORDER BY expires_at LIMIT ?`,
    )
    .bind(limit)
    .all<{ payment_hash: string }>();

  let settled = 0;
  for (const row of results ?? []) {
    try {
      const result = await settleSumUpCheckout(
        db,
        { apiKey, merchantCode },
        row.payment_hash,
      );
      if (result.type === "sumup.paid" && result.order) {
        await recordPaidWebhookOrder(result, origin ?? "", "sumup", settings);
        settled++;
      } else if (result.releaseReservationId) {
        // recordPaidWebhookOrder releases the hold; only mark the pending row
        // after that succeeds so a failed release is retried next sweep.
        await recordPaidWebhookOrder(result, origin ?? "", "sumup", settings);
        await markPendingExpired(db, row.payment_hash);
      }
    } catch (err) {
      console.error(
        "SumUp stale-checkout sweep failed:",
        row.payment_hash,
        err,
      );
    }
  }
  return settled;
}
