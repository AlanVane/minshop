// The boundary every admin-initiated provider refund total goes through.
//
// `syncProviderRefund` moves one component of the ledger; `openReviewIfOverRefunded`
// decides whether the two components now contradict the order. Doing the second
// only on some routes is how a provider-only total lands next to a hand-recorded
// one and silently exceeds the order — the very case the review exists for.
//
// Kept separate from `db.ts` so a route imports one function and cannot pick up
// the raw sync by accident.

import type { ProviderSyncInput, ProviderSyncResult } from './db.ts';
import { openReviewIfOverRefunded, syncProviderRefund } from './db.ts';

export interface ProviderRefundSync {
  synced: ProviderSyncResult;
  /** Set when the combined totals now exceed the order; null otherwise. */
  conflict: string | null;
}

/**
 * Record the provider's absolute cumulative refunded total and review the
 * result. A failed sync applied nothing, so it cannot open a conflict.
 */
export async function syncProviderRefundWithReview(
  db: D1Database,
  input: ProviderSyncInput,
): Promise<ProviderRefundSync> {
  const synced = await syncProviderRefund(db, input);
  const conflict = synced.ok
    ? await openReviewIfOverRefunded(db, input.orderId)
    : null;
  return { synced, conflict };
}
