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
import { blockInDemo, blockWhenUploadsDisabled } from './middleware/demo.js';
import { AppError, errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createRateLimiters, type RateLimitConfig } from './middleware/rateLimit.js';
import { createAuthRouter } from './routes/auth.js';
import { createCoordinatorRouter } from './routes/coordinator.js';
import { createFilesRouter } from './routes/files.js';
import { createHealthRouter } from './routes/health.js';
import { createInternalRouter } from './routes/internal.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { createOfficerRouter } from './routes/officer.js';
import { createPrepRouter } from './routes/prep.js';
import { createStudentRouter } from './routes/student.js';
import { createSuperAdminRouter } from './routes/superAdmin.js';
import {
  DisabledStorage,
  LocalDiskStorage,
  createClamAvScanner,
  createNoopVirusScanner,
  type FileStorage,
  type VirusScanner,
} from './storage/index.js';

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
  > &
    Partial<
      Pick<
        ServerEnv,
        | 'DEMO_MODE'
        | 'DEMO_OFFICER_EMAIL'
        | 'MFA_ENCRYPTION_KEY'
        | 'UPLOADS_ENABLED'
        | 'CLAMAV_ENABLED'
        | 'CLAMAV_HOST'
        | 'CLAMAV_PORT'
        | 'CLAMAV_TIMEOUT_MS'
        | 'CRON_SECRET'
        | 'MAX_DRIVE_IMAGE_BYTES'
        | 'RATE_LIMIT_LOGIN_IP_MAX'
        | 'RATE_LIMIT_LOGIN_ACCOUNT_MAX'
        | 'RATE_LIMIT_LOGIN_WINDOW_MINUTES'
        | 'RATE_LIMIT_RESET_IP_MAX'
        | 'RATE_LIMIT_RESET_ACCOUNT_MAX'
        | 'RATE_LIMIT_RESET_WINDOW_MINUTES'
        | 'RATE_LIMIT_MFA_IP_MAX'
        | 'RATE_LIMIT_MFA_USER_MAX'
        | 'RATE_LIMIT_MFA_WINDOW_MINUTES'
        | 'RATE_LIMIT_TOKEN_MAX'
        | 'RATE_LIMIT_TOKEN_WINDOW_MINUTES'
        | 'RATE_LIMIT_API_MAX'
        | 'RATE_LIMIT_API_WINDOW_MINUTES'
      >
    >;
  mailer?: Mailer;
  storage?: FileStorage;
  virusScanner?: VirusScanner;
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

  const envRateLimits: RateLimitConfig = {
    loginMax: env.RATE_LIMIT_LOGIN_IP_MAX,
    loginAccountMax: env.RATE_LIMIT_LOGIN_ACCOUNT_MAX,
    loginWindowMs:
      env.RATE_LIMIT_LOGIN_WINDOW_MINUTES !== undefined
        ? env.RATE_LIMIT_LOGIN_WINDOW_MINUTES * 60 * 1000
        : undefined,
    resetMax: env.RATE_LIMIT_RESET_IP_MAX,
    resetAccountMax: env.RATE_LIMIT_RESET_ACCOUNT_MAX,
    resetWindowMs:
      env.RATE_LIMIT_RESET_WINDOW_MINUTES !== undefined
        ? env.RATE_LIMIT_RESET_WINDOW_MINUTES * 60 * 1000
        : undefined,
    mfaIpMax: env.RATE_LIMIT_MFA_IP_MAX,
    mfaUserMax: env.RATE_LIMIT_MFA_USER_MAX,
    mfaWindowMs:
      env.RATE_LIMIT_MFA_WINDOW_MINUTES !== undefined
        ? env.RATE_LIMIT_MFA_WINDOW_MINUTES * 60 * 1000
        : undefined,
    tokenMax: env.RATE_LIMIT_TOKEN_MAX,
    tokenWindowMs:
      env.RATE_LIMIT_TOKEN_WINDOW_MINUTES !== undefined
        ? env.RATE_LIMIT_TOKEN_WINDOW_MINUTES * 60 * 1000
        : undefined,
    apiMax: env.RATE_LIMIT_API_MAX,
    apiWindowMs:
      env.RATE_LIMIT_API_WINDOW_MINUTES !== undefined
        ? env.RATE_LIMIT_API_WINDOW_MINUTES * 60 * 1000
        : undefined,
  };
  const rateLimiters = createRateLimiters(
    {
      ...Object.fromEntries(Object.entries(envRateLimits).filter(([, v]) => v !== undefined)),
      ...options.rateLimits,
    },
    db,
  );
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
  const demoMode = env.DEMO_MODE ?? false;
  const uploadsEnabled = env.UPLOADS_ENABLED ?? true;
  const emailEnabled = env.EMAIL_MODE !== 'disabled';

  const storage =
    options.storage ??
    (uploadsEnabled ? new LocalDiskStorage(env.UPLOAD_DIR) : new DisabledStorage());
  const virusScanner =
    options.virusScanner ??
    (env.CLAMAV_ENABLED
      ? createClamAvScanner({
          host: env.CLAMAV_HOST ?? '127.0.0.1',
          port: env.CLAMAV_PORT ?? 3310,
          timeoutMs: env.CLAMAV_TIMEOUT_MS ?? 10_000,
        })
      : createNoopVirusScanner());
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

  app.use('/api', createHealthRouter(db, { demoMode, uploadsEnabled, emailEnabled }));
  app.use('/api/internal', createInternalRouter(db, env.CRON_SECRET));

  if (!uploadsEnabled) {
    const uploadDisabledMsg = 'File uploads are disabled in this demo.';
    const uploadDisabled = blockWhenUploadsDisabled(false, uploadDisabledMsg);
    app.post('/api/student/profile/resume', uploadDisabled);
    app.post('/api/student/drives/:driveId/form-submitted', uploadDisabled);
    app.post('/api/officer/drives/:id/attachments', uploadDisabled);
    app.post('/api/officer/drives/:id/images', uploadDisabled);
    app.post('/api/officer/drives/:id/next-steps/images', uploadDisabled);
    app.post('/api/prep/upload', uploadDisabled);
  }

  if (demoMode) {
    const demoOfficerEmail = (env.DEMO_OFFICER_EMAIL ?? 'officer1@campus-fake.edu').trim().toLowerCase();
    const blockDemoOfficerManage: express.RequestHandler = (req, _res, next) => {
      if (
        req.auth?.user.role === 'admin' &&
        req.auth.user.email.toLowerCase() === demoOfficerEmail
      ) {
        next(
          new AppError(
            403,
            'The shared demo officer cannot manage accounts, courses, or two-step login settings.',
            { code: 'demo_officer_restricted' },
          ),
        );
        return;
      }
      next();
    };
    app.use('/api/super-admin/departments', (req, res, next) =>
      req.method === 'GET' ? next() : blockDemoOfficerManage(req, res, next),
    );
    app.use('/api/super-admin/staff', (req, res, next) =>
      req.method === 'GET' ? next() : blockDemoOfficerManage(req, res, next),
    );
    app.use('/api/super-admin/students', (req, res, next) =>
      req.method === 'GET' ? next() : blockDemoOfficerManage(req, res, next),
    );
    app.use('/api/auth/mfa', blockDemoOfficerManage);

    const accountLockedMsg = 'Account changes and deletions are disabled in this demo.';
    const accountLocked = blockInDemo(true, accountLockedMsg);
    app.post('/api/auth/change-password', accountLocked);
    app.post('/api/auth/password-reset/request', accountLocked);
    app.post('/api/auth/password-reset/confirm', accountLocked);
    app.post('/api/auth/activate', accountLocked);
    app.post('/api/auth/confirm-email-change', accountLocked);
    app.post('/api/student/profile/email-change-request', accountLocked);
    app.patch('/api/super-admin/staff/:id', accountLocked);
    app.delete('/api/super-admin/staff/:id', accountLocked);
    app.post('/api/super-admin/staff/:id/resend-activation', accountLocked);
    app.post('/api/super-admin/staff/:id/reset-mfa', accountLocked);
    app.post('/api/super-admin/staff/:id/restore', accountLocked);
    app.patch('/api/super-admin/students/:id', accountLocked);
    app.delete('/api/super-admin/students/:id', accountLocked);
    app.post('/api/super-admin/students/:id/restore', accountLocked);

    const csvConfirmLocked = blockInDemo(
      true,
      'CSV import confirmation is disabled in this demo. Preview still works.',
    );
    app.post('/api/officer/students/import/confirm', csvConfirmLocked);
    app.post('/api/officer/drives/:driveId/rounds/:roundId/results/confirm', csvConfirmLocked);
    app.post('/api/officer/drives/:driveId/form-submissions/import/confirm', csvConfirmLocked);
  }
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
      mfaEncryptionKey: env.MFA_ENCRYPTION_KEY,
      demoMode,
      demoOfficerEmail: env.DEMO_OFFICER_EMAIL,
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
      virusScanner,
      mailer,
      appBaseUrl: env.APP_BASE_URL,
      authTokenExpiryHours: env.AUTH_TOKEN_EXPIRY_HOURS,
      maxAttachmentBytes: env.MAX_ATTACHMENT_BYTES,
      maxDriveImageBytes: env.MAX_DRIVE_IMAGE_BYTES ?? 4 * 1024 * 1024,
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
      virusScanner,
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
      virusScanner,
      maxPrepFileBytes: env.MAX_PREP_FILE_BYTES,
    }),
  );
  app.use('/api/notifications', createNotificationsRouter({ db }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
