-- 0053: move label state from the order to the shipment. Additive in intent,
-- but a primary-key change needs a table rebuild.
--
-- The old `shipping_labels.shipment_id` was the provider's opaque quote id
-- (Shippo shipment, TGE quote). The local package now also has an id, so the
-- old column is renamed `provider_shipment_id` and `shipment_id` becomes the
-- local FK. Keeping both names distinct is what stops a provider id from ever
-- being used as a local shipment id.
--
-- `shipping_label_attempts` is the money trail: every row is copied, and the
-- shipment FK is resolved through its order. Shipments are never hard-deleted,
-- so an attempt can always be joined back to the order.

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
