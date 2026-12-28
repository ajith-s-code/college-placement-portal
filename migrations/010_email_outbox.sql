-- Dedicated background email outbox for transactional emails that must NOT appear
-- as in-app notifications (staff activation and password reset links).
-- body_text is cleared immediately after successful send or terminal failure so
-- single-use secret links do not remain readable in the database.

CREATE TABLE email_outbox (
  id             BIGSERIAL PRIMARY KEY,
  to_email       TEXT NOT NULL,
  subject        TEXT NOT NULL,
  body_text      TEXT NOT NULL,
  email_status   email_delivery_status NOT NULL DEFAULT 'pending',
  email_attempts INT NOT NULL DEFAULT 0 CHECK (email_attempts >= 0),
  next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  emailed_at     TIMESTAMPTZ,
  last_error     TEXT,
  claimed_by     TEXT,
  claimed_until  TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_email_outbox_due
  ON email_outbox (next_retry_at, id)
  WHERE email_status IN ('pending', 'retry');
