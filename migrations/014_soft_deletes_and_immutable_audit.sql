-- Soft-delete support across core entities, unambiguous active course uniqueness,
-- partial unique indexes ignoring deleted rows, updated eligible_drives view and
-- final-round trigger, and append-only immutability on audit_log.

-- 1. Soft-delete columns
ALTER TABLE departments
  ADD COLUMN deleted_at TIMESTAMPTZ;

ALTER TABLE companies
  ADD COLUMN deleted_at TIMESTAMPTZ;

ALTER TABLE drives
  ADD COLUMN deleted_at TIMESTAMPTZ;

ALTER TABLE drive_rounds
  ADD COLUMN deleted_at TIMESTAMPTZ;

ALTER TABLE round_results
  ADD COLUMN deleted_at TIMESTAMPTZ;

ALTER TABLE prep_materials
  ADD COLUMN deleted_at TIMESTAMPTZ;

-- 2. Departments: active courses must be unique on (normalized lowercase course name, stream)
-- regardless of department_name, so CSV import is never ambiguous.
ALTER TABLE departments
  DROP CONSTRAINT IF EXISTS departments_name_key;

CREATE UNIQUE INDEX departments_course_stream_uq
  ON departments (
    lower(trim(regexp_replace(name, '\s*\((Aided|Unaided)\)\s*$', '', 'i'))),
    stream
  )
  WHERE deleted_at IS NULL;

-- 3. Companies: active company names unique case-insensitively.
ALTER TABLE companies
  DROP CONSTRAINT IF EXISTS companies_name_key;

CREATE UNIQUE INDEX companies_name_active_uq
  ON companies (lower(name))
  WHERE deleted_at IS NULL;

-- 4. Drive rounds: active round numbers and final round unique per drive.
ALTER TABLE drive_rounds
  DROP CONSTRAINT IF EXISTS drive_rounds_drive_id_round_no_key;

CREATE UNIQUE INDEX drive_rounds_active_round_no_uq
  ON drive_rounds (drive_id, round_no)
  WHERE deleted_at IS NULL;

DROP INDEX IF EXISTS drive_rounds_one_final_per_drive;

CREATE UNIQUE INDEX drive_rounds_one_final_per_drive
  ON drive_rounds (drive_id)
  WHERE is_final AND deleted_at IS NULL;

-- Update final-round ordering trigger to ignore soft-deleted rounds.
CREATE OR REPLACE FUNCTION check_final_round_is_highest() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_drive_id BIGINT;
  v_final_no SMALLINT;
  v_max_no   SMALLINT;
BEGIN
  v_drive_id := COALESCE(NEW.drive_id, OLD.drive_id);

  SELECT round_no INTO v_final_no
  FROM drive_rounds
  WHERE drive_id = v_drive_id AND is_final = TRUE AND deleted_at IS NULL;

  IF v_final_no IS NOT NULL THEN
    SELECT max(round_no) INTO v_max_no
    FROM drive_rounds
    WHERE drive_id = v_drive_id AND deleted_at IS NULL;

    IF v_max_no > v_final_no THEN
      RAISE EXCEPTION 'The final round must be the highest-numbered round for the drive';
    END IF;
  END IF;

  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_final_round_highest ON drive_rounds;
CREATE CONSTRAINT TRIGGER trg_final_round_highest
  AFTER INSERT OR UPDATE OF round_no, is_final, deleted_at ON drive_rounds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_final_round_is_highest();

-- 5. eligible_drives view excludes soft-deleted users, drives, companies, and departments.
CREATE OR REPLACE VIEW eligible_drives AS
SELECT d.id AS drive_id, s.user_id AS student_id
FROM drives d
JOIN companies c ON c.id = d.company_id AND c.deleted_at IS NULL
JOIN drive_departments dd ON dd.drive_id = d.id
JOIN departments dep ON dep.id = dd.department_id AND dep.deleted_at IS NULL
JOIN users u ON u.department_id = dd.department_id
  AND u.role = 'student'
  AND u.is_active
  AND u.deleted_at IS NULL
JOIN student_profiles s ON s.user_id = u.id
JOIN drive_batches b ON b.drive_id = d.id AND b.batch_year = s.batch_year
WHERE d.status = 'published'
  AND d.deleted_at IS NULL
  AND s.cgpa >= d.min_cgpa
  AND (d.max_arrears IS NULL OR s.arrears <= d.max_arrears);

-- 6. Make audit_log strictly append-only at the database level.
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only and cannot be modified or deleted';
END $$;

DROP TRIGGER IF EXISTS trg_audit_log_immutable ON audit_log;
CREATE TRIGGER trg_audit_log_immutable
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();
