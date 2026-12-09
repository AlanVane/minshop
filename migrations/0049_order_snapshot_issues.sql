-- 0049: durable reconciliation for a corrupt checkout snapshot.
--
-- Settlement still records the paid order header when the compact snapshot
-- cannot be parsed, so revenue and the customer are not lost. This table keeps
-- the failure visible to a merchant instead of only in the logs. One snapshot
-- per order, hence order_id as the primary key.
CREATE TABLE IF NOT EXISTS order_snapshot_issues (
  order_id     INTEGER PRIMARY KEY REFERENCES orders(id),
  source       TEXT NOT NULL,        -- 'stripe' | 'pending_payment' | ...
  reference    TEXT,                 -- provider session id or pending public id
  raw          TEXT,                 -- the unparseable snapshot, bounded in code
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at  TEXT,
  resolved_by  TEXT
);

CREATE INDEX IF NOT EXISTS idx_order_snapshot_issues_unresolved
  ON order_snapshot_issues (resolved_at, created_at);
