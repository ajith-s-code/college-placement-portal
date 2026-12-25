# Phased Implementation Plan — College Placement Portal

> Each phase ends with automated tests run, results reported, any unfinished items listed, and a pause for approval before the next phase starts.

---

## Stack & Repository Layout
- **Frontend**: `web/` — React, TypeScript, Vite, Tailwind CSS (`Barlow Condensed` + `Source Sans 3`).
- **Backend**: `server/` — Node.js, Express, TypeScript, `pg` (parameterized SQL), `zod`, `argon2`, `nodemailer`, `multer`, `csv-parse`.
- **Database**: PostgreSQL 13+, migrations in `migrations/` (raw SQL, no ORM schema generation).
- **Docs**: `docs/` — setup, deployment, backup/restore guide.

---

## Schema Gaps Identified (Resolved via New Migrations Only)
`placement_portal_schema.sql` stays verbatim as `migrations/001_initial_schema.sql`. New migrations address:
1. **`002_auth_sessions_tokens.sql`** — adds `sessions` (httpOnly cookie sessions + CSRF secret + expiry), `auth_tokens` (single-use expiring SHA-256 hashed activation/reset links), and `users.activated_at` so invited users complete activation before logging in.
2. **`003_drive_final_round_and_reregister.sql`** — adds `drive_rounds.is_final BOOLEAN NOT NULL DEFAULT FALSE` with a partial unique index allowing at most one final round per drive; extends `check_registration()` trigger to also run on `UPDATE` when status transitions from `'withdrawn'` to `'registered'`.
3. **`004_notifications_queue.sql`** — adds `subject`, `event_key`, `email_status` (`pending`/`sent`/`retry`/`failed`), `email_attempts`, `next_retry_at`, and `last_error` to `notifications`, with unique index on `(user_id, event_key) WHERE event_key IS NOT NULL` for zero-duplicate delivery and Postgres-backed retries.
4. **`005_stored_files.sql`** — adds `stored_files` metadata table (`id`, `storage_key`, `original_name`, `mime_type`, `size_bytes`, `sha256`, `purpose`, `owner_id`, `drive_id`, `created_at`) so all uploads live outside webroot and downloads are strictly auth-checked.
5. **`006_drive_details_and_rules.sql`** — adds optional `drives.location` and `drives.package_details` text columns; tightens `check_registration()` trigger so withdrawal is allowed only from `registered` before `deadline` and `withdrawn` cannot be overwritten except by eligible re-registration; adds deferred constraint trigger ensuring `is_final` round is the highest-numbered round; blocks `round_results` inserts/updates for `withdrawn` applications; enforces `https://` on external `prep_materials.content_url`.

---

## Phase 1 — Scaffold, Migrations & Fake Seed Data
- Initialize workspace config (`package.json`, `.gitignore`, `.env.example`, `server/`, `web/`, `migrations/`).
- Copy `placement_portal_schema.sql` verbatim as `migrations/001_initial_schema.sql`.
- Add migrations `002` through `006` and a transactional SQL migration runner (`schema_migrations`).
- Add Super Admin bootstrap script reading `SUPER_ADMIN_NAME`, `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD` from `.env`.
- Add fake seed script: ~27 departments, Officers, sample Coordinators, ~60 fake students, companies, drives (draft/published/closed/cancelled, with `location` and `package_details`), rounds (with `is_final`), applications, results, prep materials.
- **Tests**: migration idempotency, `eligible_drives` view accuracy, trigger rejection on ineligible/late INSERT, withdrawal only from `registered` before deadline, `withdrawn` overwrite guard, ineligible/late re-register UPDATE, single `is_final` round uniqueness and highest-numbered constraint, `round_results` blocking `withdrawn` applications, `https://` external prep URL check, `one_coordinator_per_dept` constraint, composite FK integrity on `round_results`.

## Phase 2 — Auth, Security Controls & RBAC Core
- Express app skeleton with security headers (`helmet`), CORS, cookie parser, structured logging, centralized error handling (no leaked stack traces/SQL).
- Argon2id password hashing + account lockout (`failed_logins`, `locked_until`).
- Cloudflare Turnstile server-side verification middleware.
- Rate limiting on login, activation, password reset, and API routes.
- PostgreSQL-backed `sessions` (`httpOnly`, `SameSite=Lax`, `Secure` in prod) + CSRF token generation & validation middleware.
- Single-use expiring email links for account activation and password reset (`auth_tokens`).
- Login (no role selector — role read from DB), logout, current-user endpoint, change password (`must_change_password` support).
- RBAC & scope helpers (`requireAuth`, `requireRole`, department scope helper) + `audit_log` writer.
- Mailer service (`nodemailer` SMTP + safe test/dev capture transport).
- **Tests**: login without role selector, wrong password increments `failed_logins` & locks out, Turnstile failure blocks login, CSRF missing/invalid rejected, expired/reused activation & reset tokens rejected, unactivated user cannot log in, revoked session rejected, RBAC checks deny unauthorized roles.

## Phase 3 — Core APIs: Admin, Officer, Coordinator, Student, CSV Import & Files
- **Super Admin**: departments CRUD, officers & coordinators CRUD (one active coordinator per dept), resend activation, deactivate/reactivate, audit log reader.
- **Student CSV Import**: upload CSV (size/type checked) → validate & preview errors/warnings (no writes) → confirm to create users + `student_profiles` + activation tokens + queued invite emails in one transaction.
- **Officer (`admin`)**: companies CRUD, drives CRUD + departments/batches assignment + publish/close/cancel, drive rounds CRUD (with `is_final` toggle), drive attachments upload/delete.
- **Student**: own profile (strictly read-only department/batch/CGPA/arrears), resume PDF upload (type/size/magic-byte checked), open eligible drives (`eligible_drives` AND `deadline >= now()`, ordered by `deadline ASC`), applied drives (including closed/past drives with round-by-round progress), register, withdraw (before deadline), re-register after withdrawal (updating existing row).
- **Coordinator**: read-only, strictly scoped to own `department_id` — registrations, results, and eligible-not-registered follow-up list.
- **File Downloads (`/api/files/:id`) & Storage Module**: single storage abstraction (`server/src/storage/`) backed by persistent private local disk (included in backups) using random UUID keys, size checks, and magic-byte type verification. Strict authorization:
  - Resumes: PDF only, visible to owning student and officers only (not coordinators).
  - Drive attachments: visible to officers, coordinators of targeted departments (`drive_departments`), and students who are eligible or have applied.
  - Prep files: authenticated download for portal users.
- **Tests**: cross-student & cross-coordinator isolation (cannot access other students or other departments), coordinator denied resume downloads, coordinator allowed targeted drive attachment & denied non-targeted attachment, coordinator write attempts return 403, student academic-field edit attempts rejected, ineligible/late/duplicate registration failures, withdraw + re-register lifecycle (before & after deadline), file upload MIME/size/magic-byte rejections, unauthorized file download rejections, CSV import preview-then-confirm.

## Phase 4 — Results Engine, Preparation Hub & Background Notifications
- **Results Upload**: preview-then-confirm matching by `register_no`, accepting only actively registered (non-withdrawn) applications on that drive. Reject `withdrawn` students in preview AND block saving them on the server (and DB trigger). Preview reports mismatches, projected status transitions, and **applicants still in the process with no result in the file**.
- **Status Update Engine**:
  - Officers may upload non-final results before a final round exists.
  - Final round must be unique and highest-numbered per drive.
  - Precedence (never overwrite `withdrawn`): any `not_cleared`/`absent` → `rejected`; else cleared final round → `selected`; else cleared any non-final round → `shortlisted`; else `registered`.
  - Recalculate inside **one transaction** when results are added, corrected, or deleted, or when the final round changes. A corrected status notifies the student.
- **Preparation Materials**: CRUD for Officers (external `https://` URL only, or type/size-checked file upload via storage module), searchable/filterable by `aptitude`, `technical`, `interview` and query text.
- **Notifications & Background Worker**:
  - Enqueue in-app + email notifications on drive publish (all eligible students) and result publish (affected students), deduplicated by `event_key`.
  - Background worker polling with `FOR UPDATE SKIP LOCKED`, exponential backoff retries, max retry cap, marking `emailed_at` on success.
  - Endpoints for listing notifications, unread count, and marking read.
- **Tests**: result preview mismatches (unknown reg no, unregistered, withdrawn, invalid outcome), status rules (`shortlisted`, `selected`, `rejected`) + corrections, prep search & RBAC, notification deduplication on repeated publish, retry backoff & eventual send/failure states.

## Phase 5 — Frontend Foundation & "The Departure Board" Design System
- Vite + React + TypeScript + Tailwind setup with exact palette tokens (`#FAFBFC`, `#14213D`, `#1F3A5F`, `#F2A900`, `#1B7F5B`, `#B3261E`) and Google Fonts (`Barlow Condensed`, `Source Sans 3`).
- Core UI primitives (no card grids, no gradients, no decorative animation): Board Row, Status Flap with signature departure-board flip motion (`prefers-reduced-motion` respected), Round Progress Line, accessible plain-language Loading/Empty/Error/Success states, keyboard focus styles, confirmation dialogs.
- Auth client (cookie credentials + CSRF header), route guards, Login (no role selector, Turnstile), Activation, Forgot/Reset Password, Forced Password Change views.
- Mobile-first layout shell with bottom navigation for students and clean navigation for Officer, Coordinator, and Super Admin.
- **Tests**: frontend typecheck, lint, build, and component tests for Status Flap, Login (no role selector), and accessible states.

## Phase 6 — Role Workspaces
- **Student**: Departure Board home (drives ordered by closing time, live countdown, company, role, one clear action), round-by-round application progress below it (including closed drives), drive detail & attachments, searchable preparation hub, notifications, read-only profile + resume upload.
- **Placement Officer**: Companies, Drives manager (departments, batches, rounds with Final Round toggle, attachments, publish/close/cancel), Student CSV Import wizard (upload → preview errors → confirm), Results Desk (preview mismatches & status changes → confirm & publish), Preparation Materials manager.
- **Coordinator**: Read-only follow-up desk for own department (eligible not registered, registrations, results).
- **Super Admin**: Departments (~27), Officers & Coordinators (with active coordinator guard & resend activation), Audit log viewer.
- **Tests**: frontend typecheck, build, key interactive tests (and browser walkthrough if requested/applicable).

## Phase 7 — Final Verification, Setup Docs, Deployment & Backup Guide
- Full automated test suite run across backend & frontend.
- `README.md`: complete local setup, `.env` reference, migrations, Super Admin bootstrap, seed data, test commands.
- `docs/DEPLOYMENT_AND_BACKUP.md`: production deployment (HTTPS reverse proxy, cookies, Turnstile, SMTP, worker supervision, private file storage) and PostgreSQL + file backup/restore procedure.
- Verify no real secrets or non-fake data exist anywhere in the repo.
