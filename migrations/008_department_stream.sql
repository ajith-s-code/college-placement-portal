-- Track whether each course (department) is Aided or Unaided UG.

CREATE TYPE department_stream AS ENUM ('aided', 'unaided');

ALTER TABLE departments
  ADD COLUMN stream department_stream NOT NULL DEFAULT 'unaided';

CREATE INDEX departments_stream_idx ON departments (stream, code);
