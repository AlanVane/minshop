import { handle } from '@astrojs/cloudflare/handler';
import { env } from 'cloudflare:workers';
import { sweepStaleNotifications } from './features/email/outbox';
import { releaseExpiredReservations } from './features/orders/reservations';
import { sweepAbandonedGuestAccess } from './features/orders/guestAccess';
import { runScheduledPass } from './features/ops/scheduledPass';
import { getSecret } from './features/secrets/store';
import { getSetting } from './features/settings/db';
import { syncPendingClickDropOrders } from './features/shipping/clickDropSync';
import { sweepExpiredSumUpCheckouts } from './features/payments/sumupSweep';
import { sweepExpiredOpenNodeCharges } from './features/payments/opennodeSweep';
import { sweepExpiredPayPalOrders } from './features/payments/paypalSweep';
import { sweepExpiredChipPurchases } from './features/payments/chipSweep';
import { sweepExpiredPaystackTransactions } from './features/payments/paystackSweep';
import { sweepExpiredStripeSessions } from './features/payments/stripeSweep';
import { sweepExpiredLightningInvoices } from './features/payments/lightningSweep';

/**
 * Worker entrypoint.
 *
 * `fetch` is Astro's, unchanged — this file exists only so the Worker can also
 * export `scheduled`. (Astro's adapter generates the entry otherwise; the
 * wrangler `main` pointing here is what swaps it. See the Cloudflare adapter's
 * custom-entrypoint docs.)
 *
 * WHY a cron at all: every recurring job in minshop was previously driven by
 * incoming traffic — the notification sweep piggybacks on live settlements, and
 * expired inventory holds are released by the NEXT shopper's reservation. That
 * inverts the risk: the quieter the store, the longer a failed confirmation
 * email goes unretried and the longer sold-out-looking stock stays locked. A
 * store with one order a day could sit a full day in that state.
 *
 * Everything here is idempotent and bounded, because a cron can overlap a live
 * request doing the same work: the notification claim is a conditional UPDATE,
 * and reservation release is guarded per row. Nothing below is exclusive to the
 * cron — it is the same code the request paths call, just on a clock.
 *
 * Each sweep is also raced against a wall-clock deadline, because one provider
 * that stops answering would otherwise hold the invocation open and strand
 * every later sweep. The abandoned request is not cancelled: it is left to the
 * platform's own request timeout while the rest of the pass runs.
 */
async function runScheduledSweeps(): Promise<void> {
  const db = env.DB;

  // A cron has no request to take an origin from. rememberStoreUrl records it
  // from live traffic; until a first order has flowed there is nothing queued
  // to retry anyway, so skipping is correct rather than merely safe. Never
  // guess here — a wrong origin sends real customers dead links.
  let origin: string | null = null;
  try {
    origin = await getSetting(db, 'store_url');
  } catch (err) {
    console.error('Scheduled store URL lookup failed:', err);
  }

  // Self-rendered Lightning invoices settle only by webhook or an open /pay
  // tab. Poll them BEFORE the inventory sweep below: a paid invoice whose
  // callback was lost must be recorded before its stock is freed.
  const steps: Array<{ label: string; run: () => Promise<unknown> | unknown }> = [
    { label: 'Lightning', run: () => sweepExpiredLightningInvoices(db, origin) },
    // Inventory next: it needs no configuration and it is the one that silently
    // costs sales, since held stock reads as sold out to every shopper.
    { label: 'reservation release', run: () => releaseExpiredReservations(db, 50) },
    // Guest credentials next. Unconditionally, unlike the notification sweep
    // below: its deadlines are ours, not a provider's, so it needs no store URL.
    // This pass is the only driver; settlements do not duplicate it.
    { label: 'guest access', run: () => sweepAbandonedGuestAccess(db) },
  ];

  // Notification retry needs the origin resolved above.
  if (origin) {
    steps.push({ label: 'notifications', run: () => sweepStaleNotifications(db, origin) });
  }

  steps.push(
    // Stripe expiry/failure is webhook-only. Re-fetch expired sessions so a lost
    // callback cannot hold inventory forever; paid settles, expired releases,
    // anything still open waits for the next pass.
    { label: 'Stripe', run: () => sweepExpiredStripeSessions(db, origin) },
    // OpenNode settlement/expiry is webhook-only. Re-fetch expired charges so a
    // lost callback cannot hold inventory forever; "expired" and "failed" release,
    // while "underpaid" is parked for a human because the sats may have arrived.
    { label: 'OpenNode', run: () => sweepExpiredOpenNodeCharges(db, origin) },
    // SumUp releases stock only from a return/webhook nudge. Re-fetch expired
    // pending rows so a lost nudge cannot hold inventory forever; only the
    // provider's FAILED/EXPIRED answer releases the reservation.
    { label: 'SumUp', run: () => sweepExpiredSumUpCheckouts(db, origin) },
    // PayPal's return/webhook can both be lost. Re-fetch expired pending rows;
    // release only on PayPal's own VOIDED/EXPIRED/DECLINED state, and capture an
    // APPROVED order so a lost return does not lose a real payment.
    { label: 'PayPal', run: () => sweepExpiredPayPalOrders(db, origin) },
    // CHIP purchases stay payable past our hold. At the TTL, cancel any purchase
    // CHIP still considers payable before the reservation sweep frees its stock.
    { label: 'CHIP', run: () => sweepExpiredChipPurchases(db, origin) },
    // Paystack only webhooks successes. Re-verify expired pending transactions;
    // abandoned ones release, pending ones are re-checked later.
    { label: 'Paystack', run: () => sweepExpiredPaystackTransactions(db, origin) },
    // Click & Drop has no webhook for custom API keys — poll orders we pushed
    // and fulfill when C&D shows printed/shipped/tracking.
    {
      label: 'Click & Drop',
      run: async () => {
        const token = await getSecret(db, 'royal_mail_click_drop_api_key');
        if (token) {
          await syncPendingClickDropOrders(db, token, { limit: 25, origin });
        }
      },
    },
  );

  // Each sweep catches its own errors and races a deadline, so one hung or
  // failing provider never strands the others.
  await runScheduledPass(steps, { timeoutMs: 15_000 });
}
export default {
  fetch: handle,

  // Each sweep catches its own errors, so one failing job never strands the
  // others. waitUntil keeps the invocation alive for the whole pass.
  scheduled(_controller, _env, ctx) {
    ctx.waitUntil(runScheduledSweeps());
  },
  // Bindings are reached through the `cloudflare:workers` env import (as every
  // other module here does), so the handler itself needs no Env generic.
} satisfies ExportedHandler<Cloudflare.Env>;
