-- Make student CGPA optional and remove minimum CGPA from drive eligibility checks.
-- Keeps historical student_profiles.cgpa values (now nullable) and resets existing
-- drives.min_cgpa to 0 while removing the CGPA filter from eligible_drives.

ALTER TABLE student_profiles
  ALTER COLUMN cgpa DROP NOT NULL;

UPDATE drives
SET min_cgpa = 0
WHERE min_cgpa <> 0;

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
  AND (d.max_arrears IS NULL OR s.arrears <= d.max_arrears);
