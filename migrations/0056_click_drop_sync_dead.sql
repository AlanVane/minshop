-- A Click & Drop order deleted in the Royal Mail dashboard can never be polled
-- to a terminal state. Marking it stops the cron sweep retrying it forever and
-- starving the orders queued behind it.
ALTER TABLE orders ADD COLUMN click_drop_sync_dead_at TEXT;
