-- 0053: move label state from the order to the shipment. Additive in intent,
-- but a primary-key change needs a table rebuild. The rebuild is one-shot; the
-- guards below make a partial copy abort instead of dropping rows, but they do
-- not make the DDL rerunnable.
--
-- The old `shipping_labels.shipment_id` was the provider's opaque quote id
-- (Shippo shipment, TGE quote). The local package now also has an id, so the
-- old column is renamed `provider_shipment_id` and `shipment_id` becomes the
-- local FK. Keeping both names distinct is what stops a provider id from ever
-- being used as a local shipment id.
--
-- `shipping_label_attempts` is the money trail: every row is copied, and the
-- shipment FK is resolved through its order. Shipments are never hard-deleted,
-- so an attempt can always be joined back to the order, and a row that cannot be
-- is a data bug: the guards below abort rather than drop it.

CREATE TABLE shipping_labels_new (
  shipment_id INTEGER PRIMARY KEY REFERENCES shipments(id),
  status TEXT NOT NULL,
  provider_shipment_id TEXT NOT NULL,
  rate_id TEXT,
  transaction_id TEXT,
  provider TEXT,
  service TEXT,
  amount_cents INTEGER,
  tracking_number TEXT,
  label_url TEXT,
  error TEXT,
  claim_token TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Both conversions below resolve the shipment by joining the order. A join that
-- finds no shipment would silently drop the row, and dropping a purchased label
-- or an attempt row loses money with no trace, so an orphan aborts instead. The
-- guard has to run before the INSERT, not after: once the source table is
-- dropped, the missing rows are unrecoverable.
--
-- The abort is a named CHECK constraint rather than `SELECT RAISE(ABORT, …)
-- WHERE EXISTS (…)`: RAISE is legal only inside a trigger program — SQLite
-- rejects it at prepare time with "RAISE() may only be used within a
-- trigger-program" — and a one-shot trigger would have to be created and
-- dropped just to fail once. SQLite reports the constraint name in the error.
CREATE TABLE IF NOT EXISTS _0053_labels_guard (
  x INTEGER NOT NULL,
  CONSTRAINT "0053: shipping label has no shipment to move to" CHECK (x = 0)
);
INSERT INTO _0053_labels_guard (x)
SELECT 1 FROM shipping_labels l
 WHERE NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = l.order_id);
DROP TABLE IF EXISTS _0053_labels_guard;

INSERT INTO shipping_labels_new (
  shipment_id, status, provider_shipment_id, rate_id, transaction_id, provider,
  service, amount_cents, tracking_number, label_url, error, claim_token,
  created_at, updated_at
)
SELECT
  s.id, l.status, l.shipment_id, l.rate_id, l.transaction_id, l.provider,
  l.service, l.amount_cents, l.tracking_number, l.label_url, l.error,
  l.claim_token, l.created_at, l.updated_at
FROM shipping_labels l
JOIN shipments s ON s.order_id = l.order_id;

DROP TABLE shipping_labels;
ALTER TABLE shipping_labels_new RENAME TO shipping_labels;

CREATE TABLE shipping_label_attempts_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shipment_id INTEGER NOT NULL REFERENCES shipments(id),
  claim_token TEXT NOT NULL UNIQUE,
  outcome TEXT NOT NULL CHECK (
    outcome IN ('purchased', 'refunded', 'failed', 'force_discarded')
  ),
  provider_shipment_id TEXT NOT NULL,
  rate_id TEXT,
  transaction_id TEXT,
  provider TEXT,
  service TEXT,
  amount_cents INTEGER,
  tracking_number TEXT,
  label_url TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  settled_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS _0053_attempts_guard (
  x INTEGER NOT NULL,
  CONSTRAINT "0053: label attempt has no shipment to move to" CHECK (x = 0)
);
INSERT INTO _0053_attempts_guard (x)
SELECT 1 FROM shipping_label_attempts a
 WHERE NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = a.order_id);
DROP TABLE IF EXISTS _0053_attempts_guard;

INSERT INTO shipping_label_attempts_new (
  id, shipment_id, claim_token, outcome, provider_shipment_id, rate_id,
  transaction_id, provider, service, amount_cents, tracking_number, label_url,
  error, created_at, settled_at
)
SELECT
  a.id, s.id, a.claim_token, a.outcome, a.shipment_id, a.rate_id,
  a.transaction_id, a.provider, a.service, a.amount_cents, a.tracking_number,
  a.label_url, a.error, a.created_at, a.settled_at
FROM shipping_label_attempts a
JOIN shipments s ON s.order_id = a.order_id;

DROP TABLE shipping_label_attempts;
ALTER TABLE shipping_label_attempts_new RENAME TO shipping_label_attempts;

CREATE INDEX idx_shipping_label_attempts_shipment
  ON shipping_label_attempts(shipment_id, settled_at DESC, id DESC);
