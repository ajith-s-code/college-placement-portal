import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { createTurnstileVerifier, type TurnstileVerifier } from './auth/turnstile.js';
import type { ServerEnv } from './config/env.js';
import type { DbPool } from './db/types.js';
import { createMailer, type Mailer } from './mail/mailer.js';
import { createAttachSession } from './middleware/auth.js';
import { requireCsrf } from './middleware/csrf.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createRateLimiters, type RateLimitConfig } from './middleware/rateLimit.js';
import { createAuthRouter } from './routes/auth.js';
import { createCoordinatorRouter } from './routes/coordinator.js';
import { createFilesRouter } from './routes/files.js';
import { createHealthRouter } from './routes/health.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { createOfficerRouter } from './routes/officer.js';
import { createPrepRouter } from './routes/prep.js';
import { createStudentRouter } from './routes/student.js';
import { createSuperAdminRouter } from './routes/superAdmin.js';
import { LocalDiskStorage, type FileStorage } from './storage/index.js';

export interface CreateAppOptions {
  db: DbPool;
  env: Pick<
    ServerEnv,
    | 'APP_BASE_URL'
    | 'TRUST_PROXY'
    | 'SESSION_COOKIE_NAME'
    | 'SESSION_COOKIE_SECURE'
    | 'SESSION_TTL_HOURS'
    | 'CSRF_COOKIE_NAME'
    | 'MAX_FAILED_LOGINS'
    | 'LOCKOUT_MINUTES'
    | 'AUTH_TOKEN_EXPIRY_HOURS'
    | 'PASSWORD_RESET_EXPIRY_MINUTES'
    | 'TURNSTILE_ENABLED'
    | 'TURNSTILE_SECRET_KEY'
    | 'EMAIL_MODE'
    | 'EMAIL_FROM'
    | 'SMTP_HOST'
    | 'SMTP_PORT'
    | 'SMTP_SECURE'
    | 'SMTP_USER'
    | 'SMTP_PASS'
    | 'UPLOAD_DIR'
    | 'MAX_RESUME_BYTES'
    | 'MAX_FORM_PROOF_BYTES'
    | 'MAX_ATTACHMENT_BYTES'
    | 'MAX_PREP_FILE_BYTES'
    | 'MAX_CSV_BYTES'
    | 'MAX_CSV_ROWS'
  >;
  mailer?: Mailer;
  storage?: FileStorage;
  verifyTurnstile?: TurnstileVerifier;
  rateLimits?: RateLimitConfig;
}

export function createApp(options: CreateAppOptions): Express {
  const { db, env } = options;
  const app = express();

  app.disable('x-powered-by');
  if (env.TRUST_PROXY) {
    app.set('trust proxy', 1);
  }

  app.use(helmet());
  app.use(
    cors({
      origin: env.APP_BASE_URL,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const rateLimiters = createRateLimiters(options.rateLimits);
  const mailer =
    options.mailer ??
    createMailer({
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
  const storage = options.storage ?? new LocalDiskStorage(env.UPLOAD_DIR);
  const verifyTurnstile =
    options.verifyTurnstile ??
    createTurnstileVerifier({
      enabled: env.TURNSTILE_ENABLED,
      secretKey: env.TURNSTILE_SECRET_KEY,
    });

  const cookieConfig = {
    sessionCookieName: env.SESSION_COOKIE_NAME,
    csrfCookieName: env.CSRF_COOKIE_NAME,
    secure: env.SESSION_COOKIE_SECURE,
    ttlHours: env.SESSION_TTL_HOURS,
  };

  app.use('/api', rateLimiters.api);
  app.use(createAttachSession(db, cookieConfig.sessionCookieName));
  app.use(requireCsrf);

  app.use('/api', createHealthRouter(db));
  app.use(
    '/api/auth',
    createAuthRouter({
      db,
      cookieConfig,
      appBaseUrl: env.APP_BASE_URL,
      maxFailedLogins: env.MAX_FAILED_LOGINS,
      lockoutMinutes: env.LOCKOUT_MINUTES,
      passwordResetExpiryMinutes: env.PASSWORD_RESET_EXPIRY_MINUTES,
      verifyTurnstile,
      rateLimiters,
    }),
  );
  app.use(
    '/api/super-admin',
    createSuperAdminRouter({
      db,
      appBaseUrl: env.APP_BASE_URL,
      authTokenExpiryHours: env.AUTH_TOKEN_EXPIRY_HOURS,
    }),
  );
  app.use(
    '/api/officer',
    createOfficerRouter({
      db,
      storage,
      mailer,
      appBaseUrl: env.APP_BASE_URL,
      authTokenExpiryHours: env.AUTH_TOKEN_EXPIRY_HOURS,
      maxAttachmentBytes: env.MAX_ATTACHMENT_BYTES,
      maxCsvBytes: env.MAX_CSV_BYTES,
      maxCsvRows: env.MAX_CSV_ROWS,
    }),
  );
  app.use('/api/coordinator', createCoordinatorRouter({ db }));
  app.use(
    '/api/student',
    createStudentRouter({
      db,
      storage,
      maxResumeBytes: env.MAX_RESUME_BYTES,
      maxFormProofBytes: env.MAX_FORM_PROOF_BYTES,
      appBaseUrl: env.APP_BASE_URL,
      authTokenExpiryHours: env.AUTH_TOKEN_EXPIRY_HOURS,
    }),
  );
  app.use('/api/files', createFilesRouter({ db, storage }));
  app.use(
    '/api/prep',
    createPrepRouter({
      db,
      storage,
      maxPrepFileBytes: env.MAX_PREP_FILE_BYTES,
    }),
  );
  app.use('/api/notifications', createNotificationsRouter({ db }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
