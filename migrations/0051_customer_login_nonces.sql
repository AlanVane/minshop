-- One-time nonces for customer magic-link sign-in.
--
-- The signed token carries only the nonce; the email and expiry live here, so a
-- link can be consumed exactly once even if it is replayed from history. The
-- token's HMAC key is also scoped to magic links, so it can never be replayed as
-- a customer_session cookie.
CREATE TABLE IF NOT EXISTS customer_login_nonces (
  nonce_hash TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_customer_login_nonces_expiry
  ON customer_login_nonces(expires_at);
