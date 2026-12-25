-- Optional drive details (location, package_details) and database enforcement of
-- withdrawal, withdrawn-protection, final-round ordering, and https-only external prep URLs

ALTER TABLE drives
  ADD COLUMN location        TEXT,
  ADD COLUMN package_details TEXT;

-- Tighten applications status trigger:
-- 1. INSERT and withdrawn -> registered re-registration check eligibility & deadline.
-- 2. Withdrawal is allowed ONLY from registered while drive is published and deadline >= now().
-- 3. A withdrawn application can never be overwritten except by re-registering (status = 'registered').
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

DROP TRIGGER IF EXISTS trg_check_registration ON applications;
CREATE TRIGGER trg_check_registration
  BEFORE INSERT OR UPDATE OF status ON applications
  FOR EACH ROW EXECUTE FUNCTION check_registration();

-- Block saving round results for withdrawn applications at the database level as well.
CREATE OR REPLACE FUNCTION block_result_for_withdrawn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM applications a
    WHERE a.id = NEW.application_id
      AND a.status = 'withdrawn'
  ) THEN
    RAISE EXCEPTION 'Cannot record results for a withdrawn application';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_block_result_for_withdrawn ON round_results;
CREATE TRIGGER trg_block_result_for_withdrawn
  BEFORE INSERT OR UPDATE ON round_results
  FOR EACH ROW EXECUTE FUNCTION block_result_for_withdrawn();

-- Ensure the final round (when one exists) is always the highest-numbered round for its drive.
-- Deferred constraint trigger allows replacing/renumbering rounds inside one transaction.
CREATE OR REPLACE FUNCTION check_final_round_is_highest() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_drive_id BIGINT;
  v_final_no SMALLINT;
  v_max_no   SMALLINT;
BEGIN
  v_drive_id := COALESCE(NEW.drive_id, OLD.drive_id);

  SELECT round_no INTO v_final_no
  FROM drive_rounds
  WHERE drive_id = v_drive_id AND is_final = TRUE;

  IF v_final_no IS NOT NULL THEN
    SELECT max(round_no) INTO v_max_no
    FROM drive_rounds
    WHERE drive_id = v_drive_id;

    IF v_max_no > v_final_no THEN
      RAISE EXCEPTION 'The final round must be the highest-numbered round for the drive';
    END IF;
  END IF;

  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_final_round_highest ON drive_rounds;
CREATE CONSTRAINT TRIGGER trg_final_round_highest
  AFTER INSERT OR UPDATE OF round_no, is_final ON drive_rounds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_final_round_is_highest();

-- External preparation material links (no stored file_id) must use https://
ALTER TABLE prep_materials
  ADD CONSTRAINT prep_materials_external_https_chk
  CHECK (file_id IS NOT NULL OR content_url ~* '^https://');
