-- Mark each drive's final round and enforce eligibility/deadline on re-registration and withdrawal

ALTER TABLE drive_rounds
  ADD COLUMN is_final BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX drive_rounds_one_final_per_drive
  ON drive_rounds (drive_id)
  WHERE is_final;

CREATE OR REPLACE FUNCTION check_registration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD.status = 'withdrawn' AND NEW.status = 'registered') THEN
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
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'registered' AND NEW.status = 'withdrawn' THEN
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

DROP TRIGGER IF EXISTS trg_check_registration ON applications;
CREATE TRIGGER trg_check_registration
  BEFORE INSERT OR UPDATE OF status ON applications
  FOR EACH ROW EXECUTE FUNCTION check_registration();
