import { createApp } from '../server/dist/app.js';
import { loadServerEnv } from '../server/dist/config/env.js';
import { createPgPool } from '../server/dist/db/pool.js';
import { createMailer } from '../server/dist/mail/mailer.js';

let cachedApp = null;

function getApp() {
  if (cachedApp) return cachedApp;

  const env = loadServerEnv();
  const db = createPgPool(env.DATABASE_URL, {
    max: env.PG_POOL_MAX,
    idleTimeoutMillis: env.PG_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: 10_000,
  });

  const mailer = createMailer({
    mode: env.EMAIL_MODE,
    from: env.EMAIL_FROM,
    smtp: {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  });

  // No NotificationWorker or setInterval cleanup in serverless mode;
  // Vercel Cron invokes GET /api/internal/cleanup once per day.
  cachedApp = createApp({ db, env, mailer });
  return cachedApp;
}

export default function handler(req, res) {
  const app = getApp();
  return app(req, res);
}
