-- Course-wise preparation material assignments.
-- Non-destructive: all existing materials default to is_all_courses = TRUE.

ALTER TABLE prep_materials
  ADD COLUMN is_all_courses BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE prep_material_departments (
  prep_material_id BIGINT NOT NULL REFERENCES prep_materials ON DELETE CASCADE,
  department_id    INT    NOT NULL REFERENCES departments,
  PRIMARY KEY (prep_material_id, department_id)
);

CREATE INDEX idx_prep_material_departments_dept
  ON prep_material_departments (department_id);
