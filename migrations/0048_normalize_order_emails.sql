-- 0048: normalize order emails at rest.
--
-- recordPaidOrder stores trimmed, lower-cased addresses for new orders; older
-- rows may predate that and still carry mixed case. Reads used lower(trim(email))
-- to compensate, which made idx_orders_email_created unusable. Normalize once
-- so lookups can be plain equality.
--
-- SQLite lower() folds ASCII only, exactly like the old read expression; a
-- non-ASCII address that did not match before still does not match now.
UPDATE orders
   SET email = lower(trim(email))
 WHERE email IS NOT NULL
   AND email <> lower(trim(email));
