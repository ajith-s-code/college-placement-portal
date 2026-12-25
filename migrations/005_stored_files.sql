-- Metadata for private uploaded files stored outside public webroot

CREATE TYPE file_purpose AS ENUM ('student_resume', 'drive_attachment', 'prep_material');

CREATE TABLE stored_files (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key   TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    BIGINT NOT NULL CHECK (size_bytes > 0),
  sha256        TEXT NOT NULL,
  purpose       file_purpose NOT NULL,
  owner_id      BIGINT NOT NULL REFERENCES users,
  drive_id      BIGINT REFERENCES drives ON DELETE CASCADE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX stored_files_owner_idx ON stored_files (owner_id);
CREATE INDEX stored_files_drive_idx ON stored_files (drive_id);

ALTER TABLE student_profiles
  ADD COLUMN resume_file_id UUID REFERENCES stored_files ON DELETE SET NULL;

ALTER TABLE drive_attachments
  ADD COLUMN file_id UUID REFERENCES stored_files ON DELETE SET NULL;

ALTER TABLE prep_materials
  ADD COLUMN file_id UUID REFERENCES stored_files ON DELETE SET NULL;
