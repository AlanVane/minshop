-- 0058: remember an uncertain Click & Drop create.
--
-- C&D does not dedupe by orderReference. The 10-minute push lease in
-- click_drop_pushed_at protects concurrent requests, but once it expires an
-- uncertain outcome (timeout, 5xx, unreadable response) is indistinguishable
-- from "never pushed", so a retry can create a second remote order. A durable
-- marker blocks the push until a human confirms no C&D order exists and clears
-- it. Additive; NULL means no uncertain push.

ALTER TABLE orders ADD COLUMN click_drop_push_uncertain_at TEXT;
