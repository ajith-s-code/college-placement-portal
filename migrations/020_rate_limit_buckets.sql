-- Shared PostgreSQL-backed rate-limit buckets for login, password reset, and two-step code checks.
-- Keys store SHA-256 hashes of IP addresses, emails, and user IDs, never raw values.

CREATE TABLE rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY,
  hits       INT NOT NULL CHECK (hits >= 0),
  reset_at   TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_rate_limit_buckets_reset_at
  ON rate_limit_buckets (reset_at);
