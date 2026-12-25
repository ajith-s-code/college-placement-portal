# Project Rules — College Placement Management & Preparation Portal

## 1. Workflow & Verification Discipline
- Build **one phase at a time**. After each phase: run all relevant tests, report actual output, list anything unfinished, and **wait for approval** before starting the next phase.
- Never claim something works unless it was executed and observed in this session.
- If a requirement is unclear or conflicts with the schema, stop and ask before guessing.
- Use **fake data only** in seeds, fixtures, screenshots, and tests.
- Keep all secrets in `.env` (gitignored); commit only `.env.example` with placeholders.

## 2. Database & Migration Rules
- PostgreSQL 13+ with parameterized SQL (`pg`). **No ORM schema generation.**
- `placement_portal_schema.sql` is immutable and copied verbatim as migration `001_initial_schema.sql`.
- Every schema change must be a new, numbered, forward-only SQL file inside `migrations/` tracked in a `schema_migrations` table.
- Keep `eligible_drives` as the **single source of truth** for eligibility across listing, alerts, registration, and coordinator follow-up lists.
- Open-drive lists for students must require BOTH membership in `eligible_drives` AND `d.deadline >= now()`.
- Students must still see drives they already applied to after the deadline passes or status changes to `closed`/`cancelled`.
- Re-registering after `withdrawn` updates the existing `applications` row and must pass the same eligibility and `deadline >= now()` checks (enforced at both API layer and DB trigger).
- Withdrawal (`status = 'withdrawn'`) is allowed **only** from `registered` and while the drive is `published` with `deadline >= now()`. Never overwrite `withdrawn` except via explicit eligible re-registration before the deadline. Both rules are enforced in PostgreSQL.
- `drives` includes optional `location` and `package_details` text columns (added in migration `006`).

## 3. Roles & Server-Side Authorization
Enforce authentication, role checks, and ownership/department scoping on the server for **every** API route and **every** file download:
- **`super_admin`**: manages departments (~27), Placement Officers (`admin`), Coordinators (`coordinator`), and views audit logs.
- **`admin` (Placement Officer)**: manages companies, drives, rounds, results, student CSV imports, and preparation materials.
- **`coordinator`**: **strictly read-only**, own `department_id` only. Sees registrations, results, and eligible students who have not registered.
- **`student`**: own records and eligible/applied drives only. Can register, withdraw before deadline, re-register before deadline, and view/download allowed resources. **Cannot edit** `department_id`, `batch_year`, `cgpa`, or `arrears`.

## 4. Security & Account Rules
- **No role selector** on login. The server looks up the user's role from the database.
- Strong password hashing with **Argon2id**.
- **Cloudflare Turnstile** verified server-side on login and password-reset requests (using official Cloudflare test keys only in dev/test).
- **Rate limiting** on auth and upload endpoints.
- **Temporary lockout** tracked via `users.failed_logins` and `users.locked_until`.
- **Server-side cookie sessions** (`httpOnly`, `SameSite=Lax`, `Secure` in production) stored in PostgreSQL; revoke on logout and password change/reset.
- **CSRF protection** on every state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`).
- Expiring, single-use **hashed** tokens (SHA-256) for account activation and password reset links sent by email. Never store or log raw tokens.
- Bootstrap the initial Super Admin from environment variables (`SUPER_ADMIN_*`).
- Strict input validation (`zod`) on every request body, query, and parameter.
- File uploads: keep private persistent disk storage behind **one storage module** (`server/src/storage/`) so it can be swapped later; validate size and actual file type (magic bytes); store under random UUID keys outside public webroot; serve only through auth-checked download endpoints with `X-Content-Type-Options: nosniff` and safe `Content-Disposition`.
- File & link visibility rules:
  - **Resumes**: PDF only; visible **only** to their owning student and Placement Officers (`admin`).
  - **Drive attachments**: visible to Placement Officers (`admin`), coordinators of departments included in `drive_departments`, and students who are eligible (`eligible_drives`) or have applied.
  - **External prep links**: must use `https://` (enforced by API validation and DB CHECK constraint when no uploaded `file_id` is attached).
- Never expose stack traces, SQL errors, or secrets to clients.
- Log sensitive actions (auth lockouts, role/department changes, imports, drive publishing, result publishing, file deletions) in `audit_log`.

## 5. Drives, Results, Imports & Notifications
- **CSV student import**: two-step flow — validate and return full preview with row-level errors/warnings (zero writes), then confirm to commit in a transaction and queue activation emails.
- **Final round & status rule**: `drive_rounds.is_final` marks at most one final round per drive, and **it must be the highest-numbered round** (enforced by DB partial unique index and deferred constraint trigger). Officers may upload non-final round results before a final round exists.
  - Status precedence (never overwrite `withdrawn`):
    1. Any `not_cleared` or `absent` → `rejected`
    2. Else cleared final round → `selected`
    3. Else cleared any non-final round → `shortlisted`
    4. Else → `registered`
  - Recalculate `applications.status` inside **one transaction** whenever results are added, corrected, or deleted, or when the final round changes. A corrected status must notify the student (in-app + email).
- **Result upload**: two-step flow — match by `register_no`, accept only actively registered (non-withdrawn) students on that drive. Reject `withdrawn` students in the preview AND block saving their results on the server (and DB trigger). Preview must show mismatches, projected status updates, and **applicants still in the process who have no result in the file**.
- **Notifications**: publishing a drive or results creates in-app rows and queued email deliveries in PostgreSQL with a unique `event_key` per `(user_id, event_key)` to guarantee zero duplicates. Background worker processes pending/failed emails with exponential backoff and retry limits using `FOR UPDATE SKIP LOCKED`.

## 6. Design Rules: "The Departure Board"
- **Palette**:
  - Paper `#FAFBFC`
  - Ink `#14213D`
  - Board Blue `#1F3A5F`
  - Amber `#F2A900` — **fill with Ink text only, never small text**
  - Green `#1B7F5B`
  - Red `#B3261E`
- **Typography**: `Barlow Condensed` (board headings) and `Source Sans 3` (all other UI/body text).
- **Layout**:
  - Student home: open eligible drives ordered by closing time (`deadline ASC`), showing time left, company, role, and one clear action. Below it: round-by-round progress line for each application.
  - Officer: efficient posting and results desk.
  - Coordinator: focused follow-up list.
  - **No card grids, no gradients, no decorative animation.**
- **Motion**: one signature motion only — a departure-board flip when a status changes. Respect `prefers-reduced-motion: reduce`.
- **Accessibility & Responsiveness**: mobile-first, bottom navigation for students, keyboard accessible with visible focus states, WCAG-readable contrast, and plain-worded loading, empty, error, and success states.

## 7. Code & Repo Conventions
- TypeScript strict mode on both backend (`server/`) and frontend (`web/`).
- No dead stubs or fake success responses in production code.
- Automated tests cover RBAC isolation, eligibility/deadline/duplicate/re-registration rules, upload type & size checks, CSV & result previews, status transitions, and notification dedupe/retries.
