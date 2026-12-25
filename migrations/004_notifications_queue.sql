-- Notification deduplication and background email delivery retry queue

CREATE TYPE email_delivery_status AS ENUM ('pending', 'sent', 'retry', 'failed');

ALTER TABLE notifications
  ADD COLUMN subject        TEXT NOT NULL DEFAULT 'Placement Portal Update',
  ADD COLUMN event_key      TEXT,
  ADD COLUMN email_status   email_delivery_status NOT NULL DEFAULT 'pending',
  ADD COLUMN email_attempts INT NOT NULL DEFAULT 0 CHECK (email_attempts >= 0),
  ADD COLUMN next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN last_error     TEXT;

CREATE UNIQUE INDEX notifications_user_event_uq
  ON notifications (user_id, event_key)
  WHERE event_key IS NOT NULL;

CREATE INDEX notifications_email_queue_idx
  ON notifications (next_retry_at, id)
  WHERE email_status IN ('pending', 'retry');
