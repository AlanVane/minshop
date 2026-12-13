-- 0057: keep refund-state authority across the reconciliation queue.
--
-- A refund.failed / refund.updated event may lower the provider's cumulative
-- total; an ordinary charge.refunded must never do so. The webhook carries that
-- distinction as `allowDecrease`, but an unmatched event is persisted and
-- retried later, and the retry used to rebuild the input without it. The event
-- then fell through to the monotonic path, was marked processed, and the
-- decrease was lost forever. Persist the flag with the event so Retry keeps the
-- same authority as the original delivery.

ALTER TABLE refund_sync_events ADD COLUMN allow_decrease INTEGER NOT NULL DEFAULT 0;
