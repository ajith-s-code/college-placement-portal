-- College Placement Portal: PostgreSQL schema (version 13 or later)
BEGIN;

CREATE TYPE user_role     AS ENUM ('super_admin','admin','coordinator','student');
CREATE TYPE drive_status  AS ENUM ('draft','published','closed','cancelled');
CREATE TYPE app_status    AS ENUM ('registered','shortlisted','selected','rejected','withdrawn');
CREATE TYPE round_outcome AS ENUM ('cleared','not_cleared','absent');
CREATE TYPE prep_category AS ENUM ('aptitude','technical','interview');

-- 1. People
CREATE TABLE departments (
  id   INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE users (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name                 TEXT NOT NULL,
  email                TEXT NOT NULL,
  password_hash        TEXT NOT NULL,
  role                 user_role NOT NULL,
  department_id        INT REFERENCES departments,
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
  failed_logins        INT NOT NULL DEFAULT 0,
  locked_until         TIMESTAMPTZ,
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, role),
  CHECK ((role IN ('student','coordinator')) = (department_id IS NOT NULL))
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));
CREATE UNIQUE INDEX one_coordinator_per_dept ON users (department_id)
  WHERE role = 'coordinator' AND is_active;

CREATE TABLE student_profiles (
  user_id     BIGINT PRIMARY KEY,
  role        user_role NOT NULL DEFAULT 'student' CHECK (role = 'student'),
  register_no TEXT NOT NULL UNIQUE,
  batch_year  SMALLINT NOT NULL,              -- passing-out year
  cgpa        NUMERIC(4,2) NOT NULL CHECK (cgpa BETWEEN 0 AND 10),
  arrears     SMALLINT NOT NULL DEFAULT 0 CHECK (arrears >= 0),
  resume_url  TEXT,
  FOREIGN KEY (user_id, role) REFERENCES users (id, role)
);

-- 2. Drives
CREATE TABLE companies (
  id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name    TEXT NOT NULL UNIQUE,
  website TEXT
);

CREATE TABLE drives (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  BIGINT NOT NULL REFERENCES companies,
  title       TEXT NOT NULL,
  description TEXT,
  drive_email TEXT,
  drive_date  DATE NOT NULL,
  deadline    TIMESTAMPTZ NOT NULL,
  min_cgpa    NUMERIC(4,2) NOT NULL DEFAULT 0 CHECK (min_cgpa BETWEEN 0 AND 10),
  max_arrears SMALLINT CHECK (max_arrears >= 0),   -- NULL means no limit
  status      drive_status NOT NULL DEFAULT 'draft',
  created_by  BIGINT NOT NULL REFERENCES users,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE drive_departments (
  drive_id      BIGINT REFERENCES drives ON DELETE CASCADE,
  department_id INT    REFERENCES departments,
  PRIMARY KEY (drive_id, department_id)
);

CREATE TABLE drive_batches (
  drive_id   BIGINT REFERENCES drives ON DELETE CASCADE,
  batch_year SMALLINT,
  PRIMARY KEY (drive_id, batch_year)
);

CREATE TABLE drive_attachments (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  drive_id  BIGINT NOT NULL REFERENCES drives ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  file_url  TEXT NOT NULL
);

-- 3. Registration and shortlisting
CREATE TABLE applications (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  drive_id   BIGINT NOT NULL REFERENCES drives,
  student_id BIGINT NOT NULL REFERENCES student_profiles,
  status     app_status NOT NULL DEFAULT 'registered',
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (drive_id, student_id),
  UNIQUE (id, drive_id)
);

CREATE TABLE drive_rounds (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  drive_id BIGINT NOT NULL REFERENCES drives ON DELETE CASCADE,
  round_no SMALLINT NOT NULL CHECK (round_no > 0),
  name     TEXT NOT NULL,
  UNIQUE (drive_id, round_no),
  UNIQUE (id, drive_id)
);

CREATE TABLE round_results (
  round_id       BIGINT,
  application_id BIGINT,
  drive_id       BIGINT NOT NULL,      -- keeps round and application on one drive
  outcome        round_outcome NOT NULL,
  uploaded_by    BIGINT NOT NULL REFERENCES users,
  uploaded_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (round_id, application_id),
  FOREIGN KEY (round_id, drive_id) REFERENCES drive_rounds (id, drive_id),
  FOREIGN KEY (application_id, drive_id) REFERENCES applications (id, drive_id)
);

-- 4. Preparation, alerts and audit
CREATE TABLE prep_materials (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title       TEXT NOT NULL,
  category    prep_category NOT NULL,
  content_url TEXT NOT NULL,
  uploaded_by BIGINT NOT NULL REFERENCES users,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users,
  drive_id   BIGINT REFERENCES drives ON DELETE CASCADE,
  message    TEXT NOT NULL,
  is_read    BOOLEAN NOT NULL DEFAULT FALSE,
  emailed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id   BIGINT REFERENCES users,
  action     TEXT NOT NULL,
  details    JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ON student_profiles (batch_year);
CREATE INDEX ON users (department_id);
CREATE INDEX ON drive_departments (department_id);
CREATE INDEX ON applications (student_id);
CREATE INDEX ON notifications (user_id, is_read);

-- 5. Eligibility: one definition, used for listing, alerts and registration
CREATE VIEW eligible_drives AS
SELECT d.id AS drive_id, s.user_id AS student_id
FROM drives d
JOIN drive_departments dd ON dd.drive_id = d.id
JOIN users u ON u.department_id = dd.department_id AND u.role = 'student' AND u.is_active
JOIN student_profiles s ON s.user_id = u.id
JOIN drive_batches b ON b.drive_id = d.id AND b.batch_year = s.batch_year
WHERE d.status = 'published'
  AND s.cgpa >= d.min_cgpa
  AND (d.max_arrears IS NULL OR s.arrears <= d.max_arrears);

CREATE FUNCTION check_registration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM eligible_drives e JOIN drives d ON d.id = e.drive_id
                 WHERE e.drive_id = NEW.drive_id AND e.student_id = NEW.student_id
                   AND d.deadline >= now()) THEN
    RAISE EXCEPTION 'Student is not eligible or registration is closed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_check_registration BEFORE INSERT ON applications
  FOR EACH ROW EXECUTE FUNCTION check_registration();

CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
CREATE TRIGGER trg_touch BEFORE UPDATE ON applications
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMIT;
