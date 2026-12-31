-- Compulsory TOTP two-step login for Placement Officer and Super Admin accounts.
-- Also revokes all existing sessions for those roles so nobody can skip setup.

ALTER TABLE users
  ADD COLUMN mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN mfa_secret_encrypted TEXT,
  ADD COLUMN mfa_pending_secret_encrypted TEXT,
  ADD COLUMN mfa_enrolled_at TIMESTAMPTZ,
  ADD COLUMN mfa_last_used_step BIGINT,
  ADD COLUMN mfa_failed_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN mfa_locked_until TIMESTAMPTZ;

CREATE TABLE mfa_recovery_codes (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX mfa_recovery_codes_user_unused_idx
  ON mfa_recovery_codes (user_id)
  WHERE used_at IS NULL;

-- Track whether a session has completed two-step verification.
-- Existing student/coordinator sessions remain unaffected; all existing
-- Placement Officer and Super Admin sessions are revoked immediately below.
ALTER TABLE sessions
  ADD COLUMN mfa_verified BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN mfa_pending_expires_at TIMESTAMPTZ;

UPDATE sessions
SET revoked_at = now()
WHERE revoked_at IS NULL
  AND user_id IN (
    SELECT id FROM users WHERE role IN ('admin', 'super_admin')
  );
