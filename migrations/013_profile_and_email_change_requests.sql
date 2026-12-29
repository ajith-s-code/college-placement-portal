-- Student profile change requests (register_no, course/department, batch_year, cgpa)
-- reviewed by the Staff Coordinator of the student's current course, and
-- student email change confirmations sent as hashed single-use links to the new address.

CREATE TYPE change_request_status AS ENUM ('pending', 'approved', 'rejected');

CREATE TABLE profile_change_requests (
  id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  student_id              BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  current_department_id   INT NOT NULL REFERENCES departments (id),
  requested_register_no   TEXT,
  requested_department_id INT REFERENCES departments (id),
  requested_batch_year    SMALLINT CHECK (requested_batch_year IS NULL OR requested_batch_year BETWEEN 2000 AND 2100),
  requested_cgpa          NUMERIC(4,2) CHECK (requested_cgpa IS NULL OR requested_cgpa BETWEEN 0 AND 10),
  reason                  TEXT,
  status                  change_request_status NOT NULL DEFAULT 'pending',
  reviewed_by             BIGINT REFERENCES users (id),
  reviewed_at             TIMESTAMPTZ,
  review_note             TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    requested_register_no IS NOT NULL
    OR requested_department_id IS NOT NULL
    OR requested_batch_year IS NOT NULL
    OR requested_cgpa IS NOT NULL
  )
);

CREATE UNIQUE INDEX one_pending_profile_change_per_student
  ON profile_change_requests (student_id)
  WHERE status = 'pending';

CREATE INDEX idx_profile_change_requests_dept_status
  ON profile_change_requests (current_department_id, status, created_at DESC);

CREATE TABLE email_change_requests (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  new_email    TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  expires_at   TIMESTAMPTZ NOT NULL,
  confirmed_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_email_change_requests_user
  ON email_change_requests (user_id, confirmed_at);
