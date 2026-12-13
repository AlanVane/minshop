-- 0059: back off retried order notifications.
--
-- The 5-minute cron previously re-claimed a failed row on the next pass, so all
-- five attempts were spent in about 25 minutes. A longer provider outage then
-- parked receipts and guest-link reissues as dead. `next_attempt_at` makes the
-- delay grow with the attempt count. Additive; NULL means immediately eligible.

ALTER TABLE order_notifications ADD COLUMN next_attempt_at TEXT;
