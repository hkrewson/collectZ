/**
 * collectZ backend entry point.
 *
 * This file is responsible for:
 *   - Express app setup and middleware stack
 *   - Mounting route modules
 *   - Verifying (or, in legacy startup mode, running) migrations and the runtime-role guard
 *   - Starting the HTTP server
 *
 * Business logic, database queries, and service integrations live in:
 *   routes/     — HTTP handlers
 *   middleware/ — auth, validation, error handling
 *   services/   — TMDB, barcode, crypto, audit
 *   db/         — connection pool and migration runner
 */

'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const appMeta = require('./app-meta.json');

const { runMigrations, assertSchemaCurrent } = require('./db/migrations');
const pool = require('./db/pool');
const { assertRuntimeRolePolicy, normalizeRuntimeRolePolicy } = require('./db/runtimeRole');
const { requestLogger, errorHandler } = require('./middleware/errors');
const { auditRequestOutcome, getMode } = require('./middleware/audit');
const { metricsMiddleware } = require('./middleware/metrics');
const { csrfProtection } = require('./middleware/csrf');
const { requestIdMiddleware } = require('./middleware/requestId');
const { isHomelabEdition } = require('./config/productEdition');

const { authRouter, authPlatformRouter } = require('./routes/auth');
const mobileAuthRouter = require('./routes/mobileAuth');
const coreRouter = require('./routes/core');
const mediaRouter = require('./routes/media');
const { adminCommonRouter } = require('./routes/admin');
const { sharedIntegrationsRouter } = require('./routes/integrations');
const spaceIntegrationsRouter = require('./routes/spaceIntegrations');
const librariesRouter = require('./routes/libraries');
const spacesRouter = require('./routes/spaces');
const dashboardRouter = require('./routes/dashboard');
const wishlistRouter = require('./routes/wishlist');
const captureItemsRouter = require('./routes/captureItems');
const captureBatchesRouter = require('./routes/captureBatches');
const eventsRouter = require('./routes/events');
const collectiblesRouter = require('./routes/collectibles');
const collectibleTraitsRouter = require('./routes/collectibleTraits');
const objectRelationshipsRouter = require('./routes/objectRelationships');
const mcpRouter = require('./routes/mcp');
const { supportSharedRouter } = require('./routes/support');
const { cleanupExpiredSessions, SESSION_MAX_PER_USER, SESSION_TTL_DAYS } = require('./services/sessions');
const { startAutomaticLoanReminderScheduler, getAutomaticLoanReminderRuntimeConfig } = require('./services/loanReminders');
const {
  createAuthorizedDurableWorkerStore,
  createAuthorizedSyncJobServiceStore
} = require('./services/durableJobs');

const app = express();
const PORT = process.env.PORT || 3001;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const APP_NAME = appMeta.app || 'collectZ';
const APP_VERSION = process.env.APP_VERSION || appMeta.backend || appMeta.version;
const FRONTEND_VERSION = appMeta.frontend || appMeta.version || APP_VERSION;
const BACKEND_VERSION = appMeta.backend || appMeta.version || APP_VERSION;
const BUILD_LABEL = `v${APP_VERSION || 'unknown'}`;
const HOMELAB_EDITION = isHomelabEdition();
const SESSION_CLEANUP_INTERVAL_MINUTES = Math.max(1, Number(process.env.SESSION_CLEANUP_INTERVAL_MINUTES || 60));
const DURABLE_JOB_RECOVERY_INTERVAL_SECONDS = Math.max(15, Number(process.env.DURABLE_JOB_RECOVERY_INTERVAL_SECONDS || 30));
const RATE_LIMIT_WINDOW_MINUTES = Math.max(1, Number(process.env.RATE_LIMIT_WINDOW_MINUTES || 15));
const RATE_LIMIT_WINDOW_MS = RATE_LIMIT_WINDOW_MINUTES * 60 * 1000;
const RATE_LIMIT_GLOBAL_MAX = Math.max(50, Number(process.env.RATE_LIMIT_GLOBAL_MAX || (IS_PRODUCTION ? 600 : 5000)));
const RATE_LIMIT_AUTH_MAX = Math.max(5, Number(process.env.RATE_LIMIT_AUTH_MAX || (IS_PRODUCTION ? 20 : 200)));
const RATE_LIMIT_INVITE_MAX = Math.max(5, Number(process.env.RATE_LIMIT_INVITE_MAX || (IS_PRODUCTION ? 20 : 200)));
const RATE_LIMIT_ADMIN_MAX = Math.max(30, Number(process.env.RATE_LIMIT_ADMIN_MAX || 300));
const RATE_LIMIT_MEDIA_READ_MAX = Math.max(60, Number(process.env.RATE_LIMIT_MEDIA_READ_MAX || 600));
const RATE_LIMIT_MEDIA_WRITE_MAX = Math.max(20, Number(process.env.RATE_LIMIT_MEDIA_WRITE_MAX || 240));
const RATE_LIMIT_IMPORT_START_MAX = Math.max(5, Number(process.env.RATE_LIMIT_IMPORT_START_MAX || 60));
const RATE_LIMIT_SYNC_POLL_MAX = Math.max(30, Number(process.env.RATE_LIMIT_SYNC_POLL_MAX || 600));
const RATE_LIMIT_EXTERNAL_API_MAX = Math.max(5, Number(process.env.RATE_LIMIT_EXTERNAL_API_MAX || 30));
const RATE_LIMIT_MCP_MAX = Math.max(30, Number(process.env.RATE_LIMIT_MCP_MAX || (IS_PRODUCTION ? 240 : 2000)));
const PLAYWRIGHT_E2E_BYPASS_TOKEN = String(process.env.PLAYWRIGHT_E2E_BYPASS_TOKEN || '').trim();
const PLAYWRIGHT_E2E_BYPASS_COOKIE = 'playwright_e2e_bypass';
const AUTO_LOAN_REMINDER_RUNTIME = getAutomaticLoanReminderRuntimeConfig();
const durableWorkerStore = createAuthorizedDurableWorkerStore({ pool });
const syncJobServiceStore = createAuthorizedSyncJobServiceStore({ pool });
const PLEX_WEBHOOK_IMPORT_RUNTIME = typeof mediaRouter.getPlexWebhookImportAutoProcessorRuntimeConfig === 'function'
  ? mediaRouter.getPlexWebhookImportAutoProcessorRuntimeConfig()
  : { enabled: false };
const PLEX_WATCH_STATE_REFRESH_RUNTIME = typeof mediaRouter.getPlexWatchStateRefreshRuntimeConfig === 'function'
  ? mediaRouter.getPlexWatchStateRefreshRuntimeConfig()
  : { enabled: false };
const PLEX_RECONCILIATION_SYNC_RUNTIME = typeof mediaRouter.getPlexReconciliationSyncRuntimeConfig === 'function'
  ? mediaRouter.getPlexReconciliationSyncRuntimeConfig()
  : { enabled: false };
const APPLE_ITUNES_WISHLIST_PRICE_REFRESH_RUNTIME = typeof wishlistRouter.getAppleItunesWishlistPriceRefreshRuntimeConfig === 'function'
  ? wishlistRouter.getAppleItunesWishlistPriceRefreshRuntimeConfig()
  : { enabled: false };
const parseBoolean = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase().trim());
};

const skipStartupMigrationsForIdentityCertification = () => (
  process.env.NODE_ENV === 'test'
  && parseBoolean(process.env.IDENTITY_UPGRADE_CERTIFICATION, false)
  && parseBoolean(process.env.IDENTITY_CERTIFICATION_SKIP_STARTUP_MIGRATIONS, false)
);

const resolveDatabaseMigrationsMode = () => {
  const mode = String(process.env.DATABASE_MIGRATIONS_MODE || 'startup').trim().toLowerCase();
  if (!['startup', 'external'].includes(mode)) {
    throw new Error('DATABASE_MIGRATIONS_MODE must be either "startup" or "external".');
  }
  return mode;
};

// Externalized migrations imply the backend holds only the runtime credential,
// so the privilege guard defaults to enforce in that mode.
const prepareDatabaseForStartup = async () => {
  const migrationsMode = resolveDatabaseMigrationsMode();
  const rolePolicy = normalizeRuntimeRolePolicy(
    process.env.DATABASE_RUNTIME_ROLE_POLICY,
    migrationsMode === 'external' ? 'enforce' : 'warn'
  );
  if (skipStartupMigrationsForIdentityCertification()) {
    console.warn('Identity upgrade certification: startup migrations are disabled for baseline behavior verification.');
  } else if (migrationsMode === 'external') {
    const client = await pool.connect();
    try {
      await assertSchemaCurrent(client);
    } finally {
      client.release();
    }
  } else {
    console.warn(
      'DATABASE_MIGRATIONS_MODE=startup: the backend is applying migrations itself, which requires the schema-owner credential. ' +
      'Use the one-shot migrate service and a non-owner runtime role for production installs.'
    );
    await runMigrations();
  }
  const client = await pool.connect();
  try {
    await assertRuntimeRolePolicy(client, { policy: rolePolicy });
    if (migrationsMode === 'external') {
      await require('./db/scopeBroker').assertScopeBrokerPolicy(process.env.DATABASE_URL, {
        ssl: ['true', '1'].includes(process.env.DATABASE_SSL) ? { rejectUnauthorized: false } : false,
        connectionTimeoutMillis: 5000
      });
    }
  } finally {
    client.release();
  }
};

const parseTrustProxy = (value) => {
  if (value === undefined || value === null || value === '') {
    return process.env.NODE_ENV === 'production' ? 1 : false;
  }
  const normalized = String(value).toLowerCase().trim();
  if (normalized === 'true' || normalized === 'yes' || normalized === 'on') return true;
  if (normalized === 'false' || normalized === 'no' || normalized === 'off') return false;
  const asNumber = Number(normalized);
  if (Number.isInteger(asNumber) && asNumber >= 0) return asNumber;
  return process.env.NODE_ENV === 'production' ? 1 : false;
};

const resolveDbPassword = () => {
  const direct = String(process.env.DB_PASSWORD || '').trim();
  if (direct) return direct;
  const databaseUrl = String(process.env.DATABASE_URL || '').trim();
  if (!databaseUrl) return '';
  try {
    const parsed = new URL(databaseUrl);
    return decodeURIComponent(parsed.password || '');
  } catch (_) {
    return '';
  }
};

const requestHasPlaywrightBypass = (req) => {
  if (!PLAYWRIGHT_E2E_BYPASS_TOKEN) return false;
  return (
    String(req.headers['x-playwright-e2e-bypass'] || '').trim() === PLAYWRIGHT_E2E_BYPASS_TOKEN
    || String(req.cookies?.[PLAYWRIGHT_E2E_BYPASS_COOKIE] || '').trim() === PLAYWRIGHT_E2E_BYPASS_TOKEN
  );
};

const shouldSkipLocalRateLimit = () => !IS_PRODUCTION;

const WEAK_SECRET_VALUES = new Set([
  'changeme',
  'change-me',
  'replace-me',
  'replace_me',
  'replace-this',
  'dev',
  'development',
  'password',
  'secret',
  '123456',
  '000000',
  'your_session_secret',
  'your_integration_encryption_key'
]);

const isWeakSecret = (value, minimumLength = 32) => {
  const raw = String(value || '').trim();
  if (raw.length < minimumLength) return true;
  const normalized = raw.toLowerCase();
  if (WEAK_SECRET_VALUES.has(normalized)) return true;
  if (/^(.)\1+$/.test(raw)) return true;
  return false;
};

const validateStartupSecurityConfig = () => {
  if (process.env.NODE_ENV !== 'production') return;

  if (!resolveDbPassword()) {
    throw new Error('DB_PASSWORD must be set in production');
  }
  if (!process.env.SESSION_SECRET) {
    throw new Error('SESSION_SECRET must be set in production');
  }
  if (!process.env.INTEGRATION_ENCRYPTION_KEY) {
    throw new Error('INTEGRATION_ENCRYPTION_KEY must be set in production');
  }
  if (isWeakSecret(process.env.SESSION_SECRET, 32)) {
    throw new Error('SESSION_SECRET is too weak in production (minimum 32 chars, non-placeholder value)');
  }
  if (isWeakSecret(process.env.INTEGRATION_ENCRYPTION_KEY, 32)) {
    throw new Error('INTEGRATION_ENCRYPTION_KEY is too weak in production (minimum 32 chars, non-placeholder value)');
  }
  if (!parseBoolean(process.env.SESSION_COOKIE_SECURE, true)) {
    throw new Error('SESSION_COOKIE_SECURE must be true in production');
  }
};

// ── Trust proxy (required when behind nginx/Traefik) ─────────────────────────
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

// ── Core middleware ───────────────────────────────────────────────────────────
// IMPORTANT: request-id assignment must run before request logging so the
// log line, response header, audit trail, and exported GELF event share the
// same correlation id.
app.use(requestIdMiddleware);
app.use(requestLogger);

app.use(helmet());

app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(',') || 'http://localhost:3000',
  credentials: true  // Required for httpOnly cookie auth
}));

app.use('/api/mcp', express.json({ limit: '64kb' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(metricsMiddleware);
app.use(auditRequestOutcome);
app.use('/api', csrfProtection);

// ── Rate limiting ─────────────────────────────────────────────────────────────
const makeLimiter = ({ max, message, skip }) => rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req, res) => shouldSkipLocalRateLimit() || requestHasPlaywrightBypass(req) || (typeof skip === 'function' ? skip(req, res) : false),
  message
});

// Authoritative layer: app-level limits are the source of truth.
// Nginx proxy intentionally does not enforce request-rate limits.
const globalLimiter = makeLimiter({
  max: RATE_LIMIT_GLOBAL_MAX,
  message: { error: 'Rate limit exceeded for API traffic' },
  // Import status polling is governed by a dedicated limiter below.
  skip: (req) => req.path === '/media/sync-jobs'
});
const authLimiter = makeLimiter({
  max: RATE_LIMIT_AUTH_MAX,
  message: { error: 'Too many authentication attempts, please try again later' }
});
const inviteLimiter = makeLimiter({
  max: RATE_LIMIT_INVITE_MAX,
  message: { error: 'Too many invitation operations, please try again later' },
  skip: (req) => {
    const path = String(req.originalUrl || '').split('?')[0];
    const inviteMutation = (
      req.method === 'POST'
      && /^\/api\/spaces\/\d+\/invites\/?$/.test(path)
    ) || (
      req.method === 'PATCH'
      && /^\/api\/spaces\/\d+\/invites\/\d+\/revoke\/?$/.test(path)
    );
    return !inviteMutation;
  }
});
const adminLimiter = makeLimiter({
  max: RATE_LIMIT_ADMIN_MAX,
  message: { error: 'Too many admin requests, please slow down' }
});
const mediaReadLimiter = makeLimiter({
  max: RATE_LIMIT_MEDIA_READ_MAX,
  message: { error: 'Too many media read requests, please slow down' },
  skip: (req) => !['GET', 'HEAD'].includes(req.method)
});
const mediaWriteLimiter = makeLimiter({
  max: RATE_LIMIT_MEDIA_WRITE_MAX,
  message: { error: 'Too many media write requests, please slow down' },
  skip: (req) => ['GET', 'HEAD'].includes(req.method)
});
const importStartLimiter = makeLimiter({
  max: RATE_LIMIT_IMPORT_START_MAX,
  message: { error: 'Too many import start requests, please wait and retry' }
});
const syncPollLimiter = makeLimiter({
  max: RATE_LIMIT_SYNC_POLL_MAX,
  message: { error: 'Too many import status checks, please slow down' }
});
const externalApiLimiter = makeLimiter({
  max: RATE_LIMIT_EXTERNAL_API_MAX,
  message: { error: 'Too many external provider requests, please slow down' }
});
const mcpLimiter = makeLimiter({
  max: RATE_LIMIT_MCP_MAX,
  message: { error: 'Too many MCP requests, please slow down' }
});

app.use('/api/', globalLimiter);
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/password-reset', authLimiter);
app.use('/api/auth/email-verification', authLimiter);
app.use('/api/auth/reauthenticate', authLimiter);
app.use('/api/mobile/auth/login', authLimiter);
app.use('/api/mobile/auth/refresh', authLimiter);
app.use('/api/spaces', inviteLimiter);
app.use('/api/admin', adminLimiter);
app.use('/api/media', mediaReadLimiter);
app.use('/api/media', mediaWriteLimiter);
app.use('/api/media/import-plex', importStartLimiter);
app.use('/api/media/import-barcode', importStartLimiter);
app.use('/api/media/import-staging', importStartLimiter);
app.use('/api/media/import-csv', importStartLimiter);
app.use('/api/media/sync-jobs', syncPollLimiter);
app.use('/api/media/search-tmdb', externalApiLimiter);
app.use('/api/media/lookup/barcode', externalApiLimiter);
app.use('/api/media/lookup-upc', externalApiLimiter);
app.use('/api/mcp', mcpLimiter);

// ── Static file serving (cover uploads) ──────────────────────────────────────
app.use('/uploads', express.static('uploads'));

// ── Health check ──────────────────────────────────────────────────────────────
const healthPayload = () => ({
  status: 'ok',
  app: APP_NAME,
  version: APP_VERSION || 'unknown',
  frontend: FRONTEND_VERSION || 'unknown',
  backend: BACKEND_VERSION || 'unknown',
  build: BUILD_LABEL
});

app.get('/health', (_req, res) => res.json(healthPayload()));
app.get('/api/health', (_req, res) => res.json(healthPayload()));

// ── Routes ────────────────────────────────────────────────────────────────────
app.use(mcpRouter);
app.use('/api', coreRouter);
app.use('/api/auth', authRouter);
app.use('/api/mobile', require('./routes/tvAuth'));
app.use('/api/mobile', require('./routes/tvArtwork'));
app.use('/api/mobile', mobileAuthRouter);
if (!HOMELAB_EDITION) {
  app.use('/api/auth', authPlatformRouter);
}
// Profile endpoints live under auth routes but are exposed at /api/profile
// for backward compatibility with existing frontend calls
app.use('/api', authRouter);
app.use('/api', dashboardRouter);
app.use('/api', wishlistRouter);
app.use('/api', captureItemsRouter);
app.use('/api', captureBatchesRouter);
app.use('/api/media', mediaRouter);
app.use('/api', eventsRouter);
app.use('/api', collectiblesRouter);
app.use('/api', collectibleTraitsRouter);
app.use('/api', objectRelationshipsRouter);
app.use('/api/support', supportSharedRouter);
app.use('/api', sharedIntegrationsRouter);
app.use('/api', librariesRouter);
app.use('/api/admin', adminCommonRouter);
app.use('/api', spaceIntegrationsRouter);
if (!HOMELAB_EDITION) {
  app.use('/api/admin/settings/email-delivery', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });
  app.use('/api/admin/settings/integrations/test-pricecharting', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });
  app.use('/api/admin/settings/integrations/test-ebay', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });
  app.use('/api/admin/settings/integrations/test-logs', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });
  app.use('/api/admin/activity', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });
  app.use('/api/admin/loan-reminder-operations', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });
  app.use('/api/admin/spaces', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });
  app.use('/api/admin/users', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });
  app.use('/api', spacesRouter);
}

// 404 JSON for unmatched API routes so failures are explicit and loggable.
app.use('/api', (req, _res, next) => {
  const err = new Error(`API route not found: ${req.method} ${req.originalUrl}`);
  err.status = 404;
  next(err);
});

// ── Centralized error handler ─────────────────────────────────────────────────
// Must be registered LAST, after all routes.
app.use(errorHandler);

// ── Server startup ────────────────────────────────────────────────────────────
const startServer = async () => {
  try {
    validateStartupSecurityConfig();
    await prepareDatabaseForStartup();
    // Identity certification intentionally boots historical schemas without
    // applying newer migrations. Do not invoke the migration-142 service
    // contract while verifying a pre-broker baseline.
    if (!skipStartupMigrationsForIdentityCertification()) {
      const staleJobCount = await syncJobServiceStore.recoverStaleLegacyJobs();
      if (staleJobCount > 0) {
        console.warn(`Recovered ${staleJobCount} stale sync job(s) after restart`);
      }
    }
    const effectivePlexWatchRefreshRuntime = typeof mediaRouter.getEffectivePlexWatchStateRefreshRuntimeConfig === 'function'
      ? await mediaRouter.getEffectivePlexWatchStateRefreshRuntimeConfig()
      : PLEX_WATCH_STATE_REFRESH_RUNTIME;
    const effectivePlexReconciliationRuntime = typeof mediaRouter.getEffectivePlexReconciliationSyncRuntimeConfig === 'function'
      ? await mediaRouter.getEffectivePlexReconciliationSyncRuntimeConfig()
      : PLEX_RECONCILIATION_SYNC_RUNTIME;
    // Run one cleanup pass on startup so stale rows are removed quickly.
    await cleanupExpiredSessions();
    const cleanupTimer = setInterval(async () => {
      try {
        await cleanupExpiredSessions();
      } catch (error) {
        console.error('Session cleanup job failed:', error.message);
      }
    }, SESSION_CLEANUP_INTERVAL_MINUTES * 60 * 1000);
    cleanupTimer.unref();
    const recoverDurableJobs = async () => {
      try {
        await durableWorkerStore.recoverExpiredLeases({ limit: 100 });
      } catch (error) {
        console.error('Durable job lease recovery failed:', error.message);
      }
    };
    await recoverDurableJobs();
    const durableJobRecoveryTimer = setInterval(
      recoverDurableJobs,
      DURABLE_JOB_RECOVERY_INTERVAL_SECONDS * 1000
    );
    durableJobRecoveryTimer.unref();
    startAutomaticLoanReminderScheduler();
    if (typeof mediaRouter.startPlexWebhookImportHintAutoProcessor === 'function') {
      mediaRouter.startPlexWebhookImportHintAutoProcessor();
    }
    if (typeof mediaRouter.startPlexWatchStateRefreshScheduler === 'function') {
      await mediaRouter.startPlexWatchStateRefreshScheduler();
    }
    if (typeof mediaRouter.startPlexReconciliationDurableWorker === 'function') {
      mediaRouter.startPlexReconciliationDurableWorker();
    }
    if (typeof mediaRouter.startPlexReconciliationPreviewDurableWorker === 'function') {
      mediaRouter.startPlexReconciliationPreviewDurableWorker();
    }
    if (typeof mediaRouter.startBookOrbitDurableWorker === 'function') {
      mediaRouter.startBookOrbitDurableWorker();
    }
    if (typeof mediaRouter.startValuationRefreshDurableWorker === 'function') {
      mediaRouter.startValuationRefreshDurableWorker();
    }
    if (typeof mediaRouter.startBookOrbitSyncScheduler === 'function') {
      mediaRouter.startBookOrbitSyncScheduler();
    }
    if (typeof mediaRouter.startPlexReconciliationSyncScheduler === 'function') {
      await mediaRouter.startPlexReconciliationSyncScheduler();
    }
    if (typeof wishlistRouter.startAppleItunesWishlistPriceRefreshScheduler === 'function') {
      wishlistRouter.startAppleItunesWishlistPriceRefreshScheduler();
    }
    app.listen(PORT, '0.0.0.0', () => {
      console.log(
        `collectZ backend ${BUILD_LABEL} listening on port ${PORT} (audit=${getMode()}, ` +
        `sessionTtlDays=${SESSION_TTL_DAYS}, sessionMaxPerUser=${SESSION_MAX_PER_USER}, ` +
        `sessionCleanupMinutes=${SESSION_CLEANUP_INTERVAL_MINUTES}, ` +
        `rateWindowMin=${RATE_LIMIT_WINDOW_MINUTES}, globalMax=${RATE_LIMIT_GLOBAL_MAX}, ` +
        `autoLoanReminders=${AUTO_LOAN_REMINDER_RUNTIME.enabled ? `on/${AUTO_LOAN_REMINDER_RUNTIME.intervalMinutes}m` : 'off'}, ` +
        `plexWebhookImportAuto=${PLEX_WEBHOOK_IMPORT_RUNTIME.enabled ? `on/${PLEX_WEBHOOK_IMPORT_RUNTIME.intervalSeconds}s` : 'off'}, ` +
        `plexWatchRefresh=${effectivePlexWatchRefreshRuntime.enabled ? `on/${effectivePlexWatchRefreshRuntime.intervalMinutes}m` : 'off'}, ` +
        `plexReconciliationSync=${effectivePlexReconciliationRuntime.enabled ? `on/${effectivePlexReconciliationRuntime.intervalMinutes}m` : 'off'}, ` +
        `appleWishlistPriceRefresh=${APPLE_ITUNES_WISHLIST_PRICE_REFRESH_RUNTIME.enabled ? `on/${APPLE_ITUNES_WISHLIST_PRICE_REFRESH_RUNTIME.intervalMinutes}m` : 'off'}, ` +
        `externalApiMax=${RATE_LIMIT_EXTERNAL_API_MAX})`
      );
    });
  } catch (error) {
    console.error('Fatal startup error:', error.message);
    process.exit(1);
  }
};

startServer();
