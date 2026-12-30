import { createApp } from './app.js';
import { startDailyAuthCleanup } from './auth/cleanup.js';
import { loadServerEnv } from './config/env.js';
import { createPgPool } from './db/pool.js';
import { createMailer } from './mail/mailer.js';
import { NotificationWorker } from './notifications/worker.js';

const env = loadServerEnv();
const db = createPgPool(env.DATABASE_URL, {
  max: env.PG_POOL_MAX,
  idleTimeoutMillis: env.PG_POOL_IDLE_TIMEOUT_MS,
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

const app = createApp({ db, env, mailer });
const worker = env.WORKER_ENABLED
  ? new NotificationWorker({
      db,
      mailer,
      maxAttempts: env.WORKER_MAX_EMAIL_ATTEMPTS,
      leaseSeconds: env.WORKER_LEASE_SECONDS,
      pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    })
  : null;

const cleanupHandle = startDailyAuthCleanup(db);

const server = app.listen(env.PORT, () => {
  console.log(`Placement Portal API listening on port ${env.PORT} (${env.NODE_ENV})`);
  if (worker) {
    worker.start();
    console.log('Notification background worker started.');
  }
});

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}, closing server...`);
  worker?.stop();
  cleanupHandle.stop();
  server.close(async () => {
    await db.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
