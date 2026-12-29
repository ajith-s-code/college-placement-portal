-- Company registration form tracking, share consent, and result/trigger guards.
-- Non-destructive: all existing drives default to 'in_portal' and existing applications
-- default to share_consent = FALSE.

CREATE TYPE registration_type AS ENUM ('in_portal', 'company_form');
CREATE TYPE form_tracking_status AS ENUM ('link_opened', 'submitted', 'confirmed', 'rejected');

-- Allow storing private proof screenshots (PNG, JPG, or PDF) for company form submissions.
ALTER TYPE file_purpose ADD VALUE IF NOT EXISTS 'form_proof';

ALTER TABLE drives
  ADD COLUMN registration_type registration_type NOT NULL DEFAULT 'in_portal',
  ADD COLUMN registration_url  TEXT;

ALTER TABLE drives
  ADD CONSTRAINT drives_company_form_url_chk
  CHECK (
    registration_type = 'in_portal'
    OR (registration_url IS NOT NULL AND registration_url ~* '^https://')
  );

ALTER TABLE applications
  ADD COLUMN share_consent    BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN share_consent_at TIMESTAMPTZ;

CREATE TABLE drive_form_tracking (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  drive_id           BIGINT NOT NULL REFERENCES drives ON DELETE CASCADE,
  student_id         BIGINT NOT NULL REFERENCES student_profiles,
  form_status        form_tracking_status NOT NULL,
  link_opened_at     TIMESTAMPTZ,
  first_submitted_at TIMESTAMPTZ,
  submitted_at       TIMESTAMPTZ,
  proof_file_id      UUID REFERENCES stored_files ON DELETE SET NULL,
  share_consent      BOOLEAN NOT NULL DEFAULT FALSE,
  share_consent_at   TIMESTAMPTZ,
  reviewed_by        BIGINT REFERENCES users,
  reviewed_at        TIMESTAMPTZ,
  rejection_reason   TEXT,
  confirmed_via      TEXT CHECK (confirmed_via IS NULL OR confirmed_via IN ('manual', 'csv')),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (drive_id, student_id)
);

CREATE INDEX idx_drive_form_tracking_drive_status
  ON drive_form_tracking (drive_id, form_status);
CREATE INDEX idx_drive_form_tracking_student
  ON drive_form_tracking (student_id);

CREATE TRIGGER trg_touch_form_tracking
  BEFORE UPDATE ON drive_form_tracking
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Extend check_registration() so staff confirmation / company CSV import can create
-- applications rows for eligible students on company_form drives even after the deadline
-- or after the drive is closed, while student-initiated registration remains strictly gated
-- on published status, eligibility, and deadline >= now().
CREATE OR REPLACE FUNCTION check_registration() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_staff_confirm BOOLEAN := current_setting('placement.staff_confirm', true) = 'on';
BEGIN
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD.status = 'withdrawn' AND NEW.status = 'registered') THEN
    IF TG_OP = 'INSERT' AND v_staff_confirm THEN
      IF NOT EXISTS (
        SELECT 1
        FROM drives d
        JOIN companies c ON c.id = d.company_id AND c.deleted_at IS NULL
        JOIN drive_departments dd ON dd.drive_id = d.id
        JOIN departments dep ON dep.id = dd.department_id AND dep.deleted_at IS NULL
        JOIN users u ON u.id = NEW.student_id
          AND u.department_id = dd.department_id
          AND u.role = 'student'
          AND u.is_active
          AND u.deleted_at IS NULL
        JOIN student_profiles s ON s.user_id = u.id
        JOIN drive_batches b ON b.drive_id = d.id AND b.batch_year = s.batch_year
        WHERE d.id = NEW.drive_id
          AND d.deleted_at IS NULL
          AND d.registration_type = 'company_form'
          AND d.status IN ('published', 'closed')
          AND (d.max_arrears IS NULL OR s.arrears <= d.max_arrears)
      ) THEN
        RAISE EXCEPTION 'Student is not eligible for staff confirmation on this company form drive';
      END IF;
      RETURN NEW;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM eligible_drives e
      JOIN drives d ON d.id = e.drive_id
      WHERE e.drive_id = NEW.drive_id
        AND e.student_id = NEW.student_id
        AND d.deadline >= now()
    ) THEN
      RAISE EXCEPTION 'Student is not eligible or registration is closed';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'withdrawn' AND NEW.status <> 'withdrawn' THEN
    RAISE EXCEPTION 'Withdrawn application cannot be overwritten';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status = 'withdrawn' AND OLD.status <> 'withdrawn' THEN
    IF OLD.status <> 'registered' THEN
      RAISE EXCEPTION 'Only registered applications can be withdrawn';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM drives d
      WHERE d.id = NEW.drive_id
        AND d.status = 'published'
        AND d.deadline >= now()
    ) THEN
      RAISE EXCEPTION 'Withdrawal deadline has passed or drive is closed';
    END IF;
  END IF;

  RETURN NEW;
END $$;

-- Block saving round results for company_form students unless they are submitted or confirmed.
CREATE OR REPLACE FUNCTION block_result_for_unverified_form() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_reg_type registration_type;
  v_student_id BIGINT;
  v_form_status form_tracking_status;
BEGIN
  SELECT d.registration_type INTO v_reg_type
  FROM drives d
  WHERE d.id = NEW.drive_id;

  IF v_reg_type = 'company_form' THEN
    SELECT a.student_id INTO v_student_id
    FROM applications a
    WHERE a.id = NEW.application_id;

    SELECT ft.form_status INTO v_form_status
    FROM drive_form_tracking ft
    WHERE ft.drive_id = NEW.drive_id AND ft.student_id = v_student_id;

    IF v_form_status IS NULL OR v_form_status NOT IN ('submitted', 'confirmed') THEN
      RAISE EXCEPTION 'Cannot record results until the student has submitted or been confirmed on the company form';
    END IF;
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_block_result_for_unverified_form ON round_results;
CREATE TRIGGER trg_block_result_for_unverified_form
  BEFORE INSERT OR UPDATE ON round_results
  FOR EACH ROW EXECUTE FUNCTION block_result_for_unverified_form();
