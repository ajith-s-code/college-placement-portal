-- Auth sessions, single-use email tokens, activation timestamp, and audit log indexes

ALTER TABLE users
  ADD COLUMN activated_at TIMESTAMPTZ;

CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,              -- SHA-256 hash of opaque session token
  user_id    BIGINT NOT NULL REFERENCES users ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  user_agent TEXT,
  ip_address TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE TYPE auth_token_purpose AS ENUM ('account_activation', 'password_reset');

CREATE TABLE auth_tokens (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users ON DELETE CASCADE,
  purpose    auth_token_purpose NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,          -- SHA-256 hash of raw random token
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX auth_tokens_user_purpose_idx ON auth_tokens (user_id, purpose)
  WHERE used_at IS NULL;

CREATE INDEX audit_log_created_at_idx ON audit_log (created_at DESC);
CREATE INDEX audit_log_actor_id_idx ON audit_log (actor_id);
