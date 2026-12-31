# Deployment, Backup & Go-Live Guide

This guide explains how to deploy the College Placement Portal safely to a single Linux server (or equivalent managed host) with **PostgreSQL 16**, **HTTPS**, **real Cloudflare Turnstile keys**, **real SMTP email**, and **tested backups**.

> **Never put real passwords, API keys, or SMTP credentials in Git.**  
> Store production secrets only in server environment files with restricted permissions (`chmod 600`).

---

## 1. Hosting architecture (recommended)

For a single campus (~27 departments), a single reliable Linux VPS (e.g. Ubuntu 24.04 LTS, 2 vCPU, 2–4 GB RAM, SSD persistent disk) is simple and inexpensive:

```text
Internet (HTTPS :443)
  -> Reverse Proxy (Caddy or Nginx)
       - Serves static files from /srv/placement/web/dist
       - Proxies /api/* to http://127.0.0.1:4000
       - Adds TLS + HSTS + security headers
  -> Node.js 20+ API + built-in notification worker (systemd service)
       - Reads /etc/placement/portal.env (chmod 600)
       - Stores private uploads in /var/lib/placement/uploads (persistent disk)
       - Connects to local or managed PostgreSQL 16
```

> **Note on scaling and rate limits:**
> - **Shared in PostgreSQL (`rate_limit_buckets`, hashed keys, fail-closed `503`):** Login (`RATE_LIMIT_LOGIN_IP_MAX=600`, `RATE_LIMIT_LOGIN_ACCOUNT_MAX=10` per `15 min`), password reset requests (`RATE_LIMIT_RESET_IP_MAX=30`, `RATE_LIMIT_RESET_ACCOUNT_MAX=5` per `15 min`), and two-step code checks (`RATE_LIMIT_MFA_IP_MAX=60`, `RATE_LIMIT_MFA_USER_MAX=10` per `15 min`).
> - **In-memory per Node process (NOT shared between server copies):** General API limit (`RATE_LIMIT_API_MAX=3000` per `1 min`) and link/token consume limit (`RATE_LIMIT_TOKEN_MAX=600` per `15 min`). All defaults are sized for campus Wi-Fi NAT and can be tuned via `.env`.

---

## 2. Production prerequisites

### A. Domain & DNS
- Point a campus subdomain (for example `placement.yourcollege.edu`) to your server's public IP address via an `A` (and optional `AAAA`) DNS record.
- Open firewall ports `80` and `443` only (plus `22` for SSH). Keep PostgreSQL (`5432`) and the Node API (`4000`) bound to localhost / private network only.

### B. Real Cloudflare Turnstile keys
1. Sign in to the Cloudflare dashboard and open **Turnstile**.
2. Create a widget for your **real domain** (e.g. `placement.yourcollege.edu`).
3. Choose **Managed** mode (recommended).
4. Save:
   - **Site Key** (public) -> passed at **frontend build time** as `VITE_TURNSTILE_SITE_KEY`
   - **Secret Key** (private) -> stored only in `/etc/placement/portal.env` as `TURNSTILE_SECRET_KEY`

The server refuses to start in production if `TURNSTILE_SECRET_KEY` starts with `1x00000000`, and the production web bundle refuses to silently fall back to the test site key if `VITE_TURNSTILE_SITE_KEY` is missing.

### C. Real SMTP email
Use a reliable transactional email provider or your institution's authenticated SMTP relay (e.g. Google Workspace SMTP relay, Microsoft 365, Amazon SES, Brevo, Postmark).
- Configure **SPF**, **DKIM**, and **DMARC** DNS records on the sending domain so student activation and alert emails do not land in spam.
- Set in `/etc/placement/portal.env`:
  ```env
  EMAIL_MODE=smtp
  EMAIL_FROM="Campus Placement Cell <placement@yourcollege.edu>"
  SMTP_HOST=smtp.yourprovider.example
  SMTP_PORT=587
  SMTP_SECURE=false
  SMTP_USER=<SMTP_USERNAME>
  SMTP_PASS=<SMTP_PASSWORD>
  ```
- For implicit TLS on port `465`, set `SMTP_PORT=465` and `SMTP_SECURE=true`.

---

## 3. Production environment file

Create `/etc/placement/portal.env` owned by the service user with `chmod 600`:

```env
NODE_ENV=production
PORT=4000
APP_BASE_URL=https://placement.yourcollege.edu
API_BASE_URL=https://placement.yourcollege.edu
TRUST_PROXY=true

DATABASE_URL=postgres://placement_app:<STRONG_DB_PASSWORD>@127.0.0.1:5432/placement_portal

SESSION_COOKIE_NAME=placement_session
SESSION_COOKIE_SECURE=true
SESSION_TTL_HOURS=24
CSRF_COOKIE_NAME=placement_csrf

MAX_FAILED_LOGINS=5
LOCKOUT_MINUTES=15
AUTH_TOKEN_EXPIRY_HOURS=24
PASSWORD_RESET_EXPIRY_MINUTES=60

TURNSTILE_ENABLED=true
TURNSTILE_SECRET_KEY=<REAL_CLOUDFLARE_SECRET_KEY>

EMAIL_MODE=smtp
EMAIL_FROM="Campus Placement Cell <placement@yourcollege.edu>"
SMTP_HOST=<REAL_SMTP_HOST>
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<REAL_SMTP_USER>
SMTP_PASS=<REAL_SMTP_PASSWORD>

WORKER_ENABLED=true
WORKER_POLL_INTERVAL_MS=5000
WORKER_MAX_EMAIL_ATTEMPTS=5

UPLOAD_DIR=/var/lib/placement/uploads
MAX_RESUME_BYTES=5242880
MAX_ATTACHMENT_BYTES=10485760
MAX_PREP_FILE_BYTES=15728640
MAX_CSV_BYTES=5242880

# Only needed once during initial setup — remove after bootstrapping
SUPER_ADMIN_NAME=Placement Super Admin
SUPER_ADMIN_EMAIL=superadmin@yourcollege.edu
SUPER_ADMIN_PASSWORD=<STRONG_UNIQUE_PASSWORD_16_PLUS>
```

Do **not** set `DEV_*` variables or `TEST_DATABASE_URL` in production.

In `NODE_ENV=production`, the server automatically refuses to boot if:
- `APP_BASE_URL` does not start with `https://`
- `SESSION_COOKIE_SECURE` is not `true`
- `EMAIL_MODE` is not `smtp`
- `SMTP_HOST` is blank
- `TURNSTILE_ENABLED` is `false` or uses the dev test secret key

---

## 4. Build, migrate, and bootstrap

Run as the dedicated unprivileged app user (e.g. `placement`):

```bash
# Install dependencies and build server + web
npm ci
VITE_TURNSTILE_SITE_KEY=<REAL_CLOUDFLARE_SITE_KEY> npm run build

# Create private upload directory (outside webroot)
sudo mkdir -p /var/lib/placement/uploads
sudo chown -R placement:placement /var/lib/placement/uploads
sudo chmod 700 /var/lib/placement/uploads

# Run migrations (001 through 016)
set -a && source /etc/placement/portal.env && set +a
npm run db:migrate

# Create the first real Super Admin account (idempotent)
npm run bootstrap:admin
```

After verifying you can sign in as Super Admin, remove `SUPER_ADMIN_PASSWORD` from `/etc/placement/portal.env`.

---

## 5. Run with `systemd`

Create `/etc/systemd/system/placement-portal.service`:

```ini
[Unit]
Description=College Placement Portal API and Worker
After=network.target postgresql.service

[Service]
Type=simple
User=placement
WorkingDirectory=/srv/placement
EnvironmentFile=/etc/placement/portal.env
ExecStart=/usr/bin/node /srv/placement/server/dist/index.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

Enable and start:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now placement-portal
sudo systemctl status placement-portal
curl -sf http://127.0.0.1:4000/api/health
```

---

## 6. HTTPS reverse proxy (Caddy or Nginx)

### Option A: Caddy (automatic HTTPS certificates)

`/etc/caddy/Caddyfile`:

```caddyfile
placement.yourcollege.edu {
  encode gzip

  header {
    Strict-Transport-Security "max-age=31536000; includeSubDomains"
    X-Content-Type-Options "nosniff"
    X-Frame-Options "DENY"
    Referrer-Policy "strict-origin-when-cross-origin"
    Content-Security-Policy "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' https://challenges.cloudflare.com; base-uri 'self'; form-action 'self'"
  }

  handle /api/* {
    reverse_proxy 127.0.0.1:4000
  }

  handle {
    root * /srv/placement/web/dist
    try_files {path} /index.html
    file_server
  }
}
```

### Option B: Nginx (with Certbot)

Key blocks inside your TLS `server { listen 443 ssl http2; ... }`:

```nginx
root /srv/placement/web/dist;
index index.html;
client_max_body_size 16m;

add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Content-Security-Policy "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' https://challenges.cloudflare.com; base-uri 'self'; form-action 'self'" always;

location /api/ {
  proxy_pass http://127.0.0.1:4000;
  proxy_set_header Host $host;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}

location / {
  try_files $uri /index.html;
}
```

Always keep `TRUST_PROXY=true` in `/etc/placement/portal.env` when running behind Caddy or Nginx so rate limiting and audit logs see real client IPs instead of `127.0.0.1`.

---

## 7. Backups (database + uploaded files)

You must back up **both**:
1. PostgreSQL database (`placement_portal`)
2. Private uploaded files directory (`/var/lib/placement/uploads`)

Store daily backups in **two places**: locally on disk and copied off-site (encrypted) to object storage (e.g. S3, Cloudflare R2, Backblaze B2, or another institution server).

### Example backup script (`/usr/local/bin/backup-placement.sh`)

```bash
#!/usr/bin/env bash
set -euo pipefail

STAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_DIR=/var/backups/placement
UPLOAD_DIR=/var/lib/placement/uploads
mkdir -p "$BACKUP_DIR"

# 1. PostgreSQL custom-format dump (compressed, supports selective restore)
pg_dump -Fc -f "$BACKUP_DIR/db_${STAMP}.dump" placement_portal

# 2. Private uploads archive
tar -czf "$BACKUP_DIR/uploads_${STAMP}.tar.gz" -C "$UPLOAD_DIR" .

# 3. Checksums
sha256sum "$BACKUP_DIR/db_${STAMP}.dump" "$BACKUP_DIR/uploads_${STAMP}.tar.gz" > "$BACKUP_DIR/checksums_${STAMP}.sha256"

# 4. Keep 30 days locally (adjust for campus policy)
find "$BACKUP_DIR" -type f -mtime +30 -delete
```

Run daily at 2:00 am via cron (`crontab -e` for the `postgres` or backup user) and encrypt + sync `$BACKUP_DIR` off-site (e.g. with `restic`, `rclone crypt`, or `gpg` + `aws s3 cp`).

```cron
0 2 * * * /usr/local/bin/backup-placement.sh >> /var/log/placement-backup.log 2>&1
```

---

## 8. How to test a restore (do this before go-live and quarterly)

A backup you have never restored is not a backup. Test into a **separate temporary database and folder** so production stays untouched:

```bash
# 1. Pick a recent backup timestamp
STAMP=20261226_020000
BACKUP_DIR=/var/backups/placement

# 2. Verify checksums first
(cd "$BACKUP_DIR" && sha256sum -c "checksums_${STAMP}.sha256")

# 3. Restore database into a brand-new temporary database
createdb placement_restore_test
pg_restore --clean --if-exists --no-owner -d placement_restore_test "$BACKUP_DIR/db_${STAMP}.dump"

# 4. Spot-check row counts and migrations
psql -d placement_restore_test -c "SELECT version FROM schema_migrations ORDER BY version;"
psql -d placement_restore_test -c "SELECT table_name, (xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::int AS row_count FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name;"

# 5. Restore uploads into a temporary directory and compare a random stored_files key
mkdir -p /tmp/uploads_restore_test
tar -xzf "$BACKUP_DIR/uploads_${STAMP}.tar.gz" -C /tmp/uploads_restore_test
KEY=$(psql -tAc "SELECT storage_key FROM stored_files LIMIT 1;" placement_restore_test)
test -z "$KEY" || ls -la "/tmp/uploads_restore_test/$KEY"

# 6. Clean up temporary test database and folder
dropdb placement_restore_test
rm -rf /tmp/uploads_restore_test
```

Record the date and result of each restore drill in your campus operations log.

---

## 9. Go-live checklist

### Clean database & remove demo accounts / fake data
- [ ] Create a **brand-new empty** production database (`placement_portal`). **Do not** copy `placement_portal_dev` or `placement_portal_test`.
- [ ] Confirm **no** `DEV_*` passwords or `TEST_DATABASE_URL` exist in `/etc/placement/portal.env`.
- [ ] Confirm `npm run db:seed` was **never** run on production.
- [ ] If any test/demo accounts were ever created manually in production, verify zero `@campus-fake.edu` or `@student-fake.edu` accounts exist:
  ```sql
  SELECT id, email, role FROM users
  WHERE email LIKE '%-fake.edu' OR email LIKE '%example.edu';
  ```
  Deactivate or remove them on a pre-launch database (and delete any fake companies/drives/prep items).
- [ ] Run `npm run db:migrate`, then `npm run bootstrap:admin` once with a real campus Super Admin email and a unique 16+ character password.
- [ ] Remove `SUPER_ADMIN_PASSWORD` from `/etc/placement/portal.env` after signing in.
- [ ] Super Admin enters the real departments/courses (department name, course name, and Aided or Unaided) and creates real Placement Officer and Staff Coordinator accounts via the **Staff** screen (they receive single-use activation links).

### Security & runtime verification
- [ ] `NODE_ENV=production`, `APP_BASE_URL=https://...`, `SESSION_COOKIE_SECURE=true`, `TRUST_PROXY=true`.
- [ ] Real Cloudflare Turnstile keys active on both frontend build (`VITE_TURNSTILE_SITE_KEY`) and server (`TURNSTILE_SECRET_KEY`); test login fails when widget is missing.
- [ ] Real SMTP email active (`EMAIL_MODE=smtp`); test an account activation email, password reset email, and drive publish alert arrive in a real inbox (not spam).
- [ ] HTTPS certificate valid, HTTP redirects to HTTPS, and security headers verified (`curl -I https://placement.yourcollege.edu`).
- [ ] `web/dist` contains **no** `.js.map` source maps.
- [ ] `/api/health` returns `{"status":"ok"}` and PostgreSQL port `5432` is NOT reachable from the internet.
- [ ] `npm audit` reports `0 vulnerabilities` on the release commit.
- [ ] Upload directory `/var/lib/placement/uploads` is outside webroot, writable only by the `placement` user (`chmod 700`), and included in backups.

### Operations & monitoring
- [ ] Daily backup cron job configured and copying **encrypted** backups off-site.
- [ ] Full restore test completed once into `placement_restore_test` + `/tmp/uploads_restore_test`.
- [ ] Monitoring/uptime check configured against `https://placement.yourcollege.edu/api/health`.
- [ ] Check server logs and `SELECT count(*) FROM notifications WHERE email_status = 'failed';` weekly.
- [ ] Plan quarterly updates for OS, Node.js, PostgreSQL, and npm packages.

---

## 10. Optional: ClamAV upload scanning on Windows

Upload virus scanning is **off by default** (`CLAMAV_ENABLED=false`). When turned on, **every** uploaded file (resumes, company-form proofs, drive attachments, drive images, Next steps images, preparation material files, and CSV uploads) is streamed to ClamAV (`clamd`) before being saved or parsed. If a file is infected (`400`) or if `clamd` is unavailable/times out (`503`), the upload is **rejected** and nothing is written to disk or the database.

### Step 1: Install ClamAV
1. Download the official Windows x64 installer (`.msi`) or portable zip from **https://www.clamav.net/downloads**.
2. Install it to `C:\Program Files\ClamAV` (default path).

### Step 2: Create configuration files
1. Open `C:\Program Files\ClamAV\conf_examples\`.
2. Copy `freshclam.conf.sample` to `C:\Program Files\ClamAV\freshclam.conf`.
3. Copy `clamd.conf.sample` to `C:\Program Files\ClamAV\clamd.conf`.
4. Open **both** files in a text editor and delete (or comment out with `#`) the line `Example`.
5. In `C:\Program Files\ClamAV\clamd.conf`, enable local TCP listening on port `3310`:
   ```ini
   TCPSocket 3310
   TCPAddr 127.0.0.1
   LogFile C:\Program Files\ClamAV\clamd.log
   DatabaseDirectory C:\Program Files\ClamAV\database
   ```
6. Make sure the `C:\Program Files\ClamAV\database` folder exists.

### Step 3: Download virus definitions and start `clamd`
Open PowerShell as Administrator:
```powershell
cd "C:\Program Files\ClamAV"
.\freshclam.exe
.\clamd.exe
```
Leave `clamd.exe` running (or install it as a Windows service using `.\clamd.exe --install` and `Start-Service clamd` for production). Schedule `freshclam.exe` daily via Windows Task Scheduler.

### Step 4: Turn on scanning in `.env`
Add or update these lines in `.env` (never expose port `3310` to the internet):
```ini
CLAMAV_ENABLED=true
CLAMAV_HOST=127.0.0.1
CLAMAV_PORT=3310
CLAMAV_TIMEOUT_MS=10000
```
Restart the API server.

### Step 5: Verify with the harmless EICAR test string
Check that port `3310` is reachable:
```powershell
Test-NetConnection 127.0.0.1 -Port 3310
```
When `CLAMAV_ENABLED=true`, uploading a file containing the harmless EICAR test string (`X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`) must be rejected with HTTP `400`, and stopping `clamd` must cause uploads to fail closed with HTTP `503`.
Note: do **not** enable `CLAMAV_ENABLED=true` on serverless demo hosting (such as Vercel) where no local `clamd` daemon is running.
