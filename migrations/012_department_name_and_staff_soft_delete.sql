-- Add department_name to departments so each department-and-course entry stores
-- both its department name and course name (with stream: aided/unaided).
-- Add deleted_at to users so deactivated staff can be soft-deleted, removed from
-- the staff list, and have their email freed while keeping past records intact.

ALTER TABLE departments
  ADD COLUMN department_name TEXT NOT NULL DEFAULT '';

UPDATE departments
SET department_name = trim(regexp_replace(name, '\s*\((Aided|Unaided)\)\s*$', '', 'i'))
WHERE department_name = '';

ALTER TABLE users
  ADD COLUMN deleted_at TIMESTAMPTZ;
