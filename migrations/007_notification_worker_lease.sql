-- Add short lease columns so multiple background workers safely share the queue
-- and recover automatically if a worker stops midway while sending an email.

ALTER TABLE notifications
  ADD COLUMN claimed_by    TEXT,
  ADD COLUMN claimed_until TIMESTAMPTZ;

CREATE INDEX notifications_claimable_idx
  ON notifications (next_retry_at, id)
  WHERE email_status IN ('pending', 'retry');
