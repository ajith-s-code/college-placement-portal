-- Drive details (company link, no-link flag, info-only CGPA note), optional drive images,
-- and registered-only Next steps with optional images (e.g. QR codes).
-- Non-destructive: existing drives and applications continue working untouched.

ALTER TYPE file_purpose ADD VALUE IF NOT EXISTS 'drive_image';
ALTER TYPE file_purpose ADD VALUE IF NOT EXISTS 'next_step_image';

ALTER TABLE drives
  ADD COLUMN company_link     TEXT,
  ADD COLUMN no_link_provided BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN cgpa_note        TEXT;

ALTER TABLE drives
  ADD CONSTRAINT drives_company_link_https_chk
  CHECK (company_link IS NULL OR company_link ~* '^https://');

-- Backfill existing non-draft in-portal drives without a link so they stay valid.
UPDATE drives
SET no_link_provided = TRUE
WHERE registration_type = 'in_portal'
  AND company_link IS NULL
  AND status IN ('published', 'closed', 'cancelled');

CREATE TABLE drive_images (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  drive_id   BIGINT NOT NULL REFERENCES drives ON DELETE CASCADE,
  file_id    UUID   NOT NULL REFERENCES stored_files ON DELETE CASCADE,
  sort_order SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX idx_drive_images_drive
  ON drive_images (drive_id, sort_order, id)
  WHERE deleted_at IS NULL;

CREATE TABLE drive_next_steps (
  drive_id     BIGINT PRIMARY KEY REFERENCES drives ON DELETE CASCADE,
  instructions TEXT NOT NULL,
  link_url     TEXT CHECK (link_url IS NULL OR link_url ~* '^https://'),
  revision     INT  NOT NULL DEFAULT 1,
  posted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by   BIGINT NOT NULL REFERENCES users
);

CREATE TABLE drive_next_step_images (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  drive_id   BIGINT NOT NULL REFERENCES drives ON DELETE CASCADE,
  file_id    UUID   NOT NULL REFERENCES stored_files ON DELETE CASCADE,
  sort_order SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX idx_drive_next_step_images_drive
  ON drive_next_step_images (drive_id, sort_order, id)
  WHERE deleted_at IS NULL;
