# College Placement Management & Preparation Portal

A single-campus placement portal for managing drives, registrations, eligibility, round results, preparation materials, and student alerts across Aided and Unaided UG courses. Designed around **The Departure Board** aesthetic—flat, high-contrast, mobile-first, and accessible.

> **Never commit `.env` or put real passwords/keys in code or documentation.**  
> Use `.env.example` as your template.

---

## What you need before starting (Windows)

1. **Node.js 20 or newer** (LTS recommended) — download from [nodejs.org](https://nodejs.org/).
2. **PostgreSQL 16** — download from [postgresql.org/download/windows](https://www.postgresql.org/download/windows/).  
   During installation, remember the `postgres` password you set and keep port `5432`.
3. **Git** — download from [git-scm.com](https://git-scm.com/).

Verify your installations in **PowerShell**:

```powershell
node -v
npm.cmd -v
psql --version
```

> **Windows PowerShell tip:** If PowerShell blocks `npm` scripts with an execution policy error, run **`npm.cmd`** instead of `npm` (used in all commands below).

---

## Step-by-step local setup (Windows)

### 1. Install project packages

Open PowerShell in the project folder and run:

```powershell
npm.cmd install
```

### 2. Create two empty PostgreSQL databases

Keep your local development database and your automated test database **separate** (tests wipe and recreate tables in the test database).

Open **SQL Shell (psql)** or run in PowerShell:

```powershell
psql -U postgres -c "CREATE DATABASE placement_portal_dev;"
psql -U postgres -c "CREATE DATABASE placement_portal_test;"
```

*(Enter the PostgreSQL password you chose during installation when prompted.)*

### 3. Create your `.env` file

Copy `.env.example` to `.env`:

```powershell
Copy-Item .env.example .env
```

Open `.env` in a text editor and update these values (using your own local passwords):

```env
NODE_ENV=development
PORT=4000
APP_BASE_URL=http://localhost:5173
API_BASE_URL=http://localhost:4000
TRUST_PROXY=false

DATABASE_URL=postgres://postgres:<YOUR_PG_PASSWORD>@localhost:5432/placement_portal_dev
TEST_DATABASE_URL=postgres://postgres:<YOUR_PG_PASSWORD>@localhost:5432/placement_portal_test

SESSION_COOKIE_SECURE=false
EMAIL_MODE=console

# Official Cloudflare Turnstile always-pass test keys (local development ONLY)
TURNSTILE_ENABLED=true
TURNSTILE_SITE_KEY=1x00000000000000000000AA
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA

# Required only for `npm.cmd run bootstrap:admin`
SUPER_ADMIN_NAME=Campus Super Admin
SUPER_ADMIN_EMAIL=superadmin@campus-fake.edu
SUPER_ADMIN_PASSWORD=<YOUR_STRONG_PASSWORD_12_PLUS_CHARS>

# Required ONLY for `npm.cmd run db:seed` in development
DEV_SUPER_ADMIN_PASSWORD=<YOUR_DEV_SUPER_ADMIN_PASSWORD_12_PLUS_CHARS>
DEV_OFFICER_PASSWORD=<YOUR_DEV_OFFICER_PASSWORD_12_PLUS_CHARS>
DEV_COORDINATOR_PASSWORD=<YOUR_DEV_COORDINATOR_PASSWORD_12_PLUS_CHARS>
DEV_STUDENT_PASSWORD=<YOUR_DEV_STUDENT_PASSWORD_12_PLUS_CHARS>
```

> If port `5173` is already in use, Vite picks `5174`. In that case set `APP_BASE_URL=http://localhost:5174` so CORS and emailed links match your browser URL.

### 4. Run database migrations

This creates all tables, views, triggers, and rules (`001` through `013`). It is safe to re-run and never deletes existing data.

```powershell
npm.cmd run db:migrate
```

### 5. Load fake demo data (optional, development only)

To explore the portal with **25 UG courses (8 Aided, 17 Unaided)**, fake companies, drives, students, applications, and prep materials:

```powershell
npm.cmd run db:seed
```

`db:seed` refuses to run unless `NODE_ENV=development`. It creates demo logins using the passwords you typed in `.env`:

| Role | Email | Password env var |
| --- | --- | --- |
| Super Admin | `superadmin@campus-fake.edu` | `DEV_SUPER_ADMIN_PASSWORD` |
| Placement Officer | `officer1@campus-fake.edu` | `DEV_OFFICER_PASSWORD` |
| Staff Coordinator (B.Sc. Computer Science — Unaided) | `coord.ucs@campus-fake.edu` | `DEV_COORDINATOR_PASSWORD` |
| Student (`2026UCS101`, `U-CS` Unaided) | `2026ucs101@student-fake.edu` | `DEV_STUDENT_PASSWORD` |

Or, if you want a clean database with only a Super Admin account (no fake data), skip `db:seed` and run:

```powershell
npm.cmd run bootstrap:admin
```

### 6. Start the backend and frontend

Open **two** PowerShell windows in the project folder:

**Window 1 — API server + background email worker (`http://localhost:4000`):**
```powershell
npm.cmd run dev:server
```

**Window 2 — Web app (`http://localhost:5173`):**
```powershell
npm.cmd run dev:web
```

Open the URL printed by Vite (usually `http://localhost:5173` or `http://localhost:5174`) in your browser.  
With `EMAIL_MODE=console`, activation links, password reset links, and alert emails print directly in Window 1 instead of being emailed.

---

## Useful commands

| Command | What it does |
| --- | --- |
| `npm.cmd run typecheck` | Type-checks `server` and `web` |
| `npm.cmd run build` | Builds `server/dist` and `web/dist` |
| `npm.cmd test` | Runs all server & PostgreSQL tests against `TEST_DATABASE_URL` |
| `npm.cmd run test:web` | Runs all React frontend tests |
| `npm.cmd run db:migrate` | Applies any new SQL migrations in `migrations/` |
| `npm.cmd run bootstrap:admin` | Creates the initial Super Admin from `.env` (idempotent) |
| `npm.cmd run db:seed` | Seeds fake data (development only) |

---

## Project layout

```text
migrations/        Ordered SQL migrations (001_initial_schema.sql – 013_...)
server/            Express 5 + TypeScript API, auth, RBAC, storage, worker
  src/
    auth/          Argon2id hashing, sessions, tokens, Turnstile, audit log
    db/            pg pool, atomic migration runner, fake dev seed
    mail/          Nodemailer SMTP + dev console + test memory mailers
    middleware/    Session, role, CSRF, rate limiting, error handling
    notifications/ Idempotent enqueue & lease-based background worker
    results/       Result preview, validation, atomic status recalculation
    routes/        REST routes per role + files, prep, notifications
    storage/       Single FileStorage interface (local disk today)
    utils/         India-time formatting, CSV validation, pagination
  tests/           Real PostgreSQL 16 integration, RBAC, and worker tests
web/               React + TypeScript + Vite + Tailwind CSS v4 frontend
  src/
    auth/          Session context and role home routing
    components/    AppShell, StatusFlap, DepartmentStreamPicker, Turnstile
    lib/           API client (CSRF-aware), course labels, India-time helpers
    pages/         Student, Officer, Coordinator, Super Admin, and Auth pages
    test/          Vitest + Testing Library frontend tests
docs/
  DEPLOYMENT_AND_BACKUP.md
  USER_GUIDE.md
```

---

## Troubleshooting

- **Login says CAPTCHA verification failed:** Make sure both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set to the test keys in `.env` and that you restarted `dev:server` after editing `.env`.
- **CORS error or login cookie does not stick:** Check that `APP_BASE_URL` in `.env` exactly matches the browser URL (including port, e.g. `http://localhost:5174` vs `http://localhost:5173`).
- **`ECONNREFUSED 127.0.0.1:5432`:** Start the PostgreSQL 16 Windows service from **Services** (`postgresql-x64-16`).
- **Port already in use:** Change `PORT` in `.env` (and update `web/vite.config.ts` proxy target if you move the API off `4000`).

---

## More documentation

- [Deployment, Backup & Go-Live Checklist](docs/DEPLOYMENT_AND_BACKUP.md)
- [User Guide (all four roles)](docs/USER_GUIDE.md)
- [Project Rules](PROJECT_RULES.md)
- [Implementation Plan](IMPLEMENTATION_PLAN.md)
