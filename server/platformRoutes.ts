import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { makeSafeId } from '../shared/validation.ts';
import {
  asyncHandler,
  base32Encode,
  checkLockout,
  clearLockout,
  createRateLimiter,
  hashSecretScrypt,
  logSecurityEvent,
  recordLockoutFailure,
  verifySecretScrypt,
  verifyTotpCode,
} from './securityHelpers.ts';
import {
  createAdminClient,
  parseCookies,
  verifyCookieCsrf,
} from './supabase.ts';

export const PLATFORM_SESSION_COOKIE = 'r360_pa_sid';
export const PLATFORM_MFA_COOKIE = 'r360_pa_mfa';
export const PLATFORM_SETUP_COOKIE = 'r360_pa_setup';

const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours max session lifetime
const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const SETUP_STAGE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_LOGIN_FAILURES = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const MIN_SETUP_TOKEN_LENGTH = 24;

// Process-level fallback key when env vars are unset (never written to disk)
const EPHEMERAL_PLATFORM_KEY = crypto.randomBytes(32).toString('hex');

// Precomputed dummy scrypt hash used for constant-time comparison when email is unknown
const DUMMY_PASSWORD_SALT = crypto.randomBytes(16).toString('hex');
const DUMMY_PASSWORD_HASH = hashSecretScrypt(
  crypto.randomBytes(24).toString('hex'),
  DUMMY_PASSWORD_SALT,
).hash;

// In-memory state to block concurrent or repeated setup attempts within the same runtime
let setupInFlight = false;
let runtimeSetupInvalidated = false;

export const SuperAdminPasswordSchema = z
  .string()
  .min(12, 'Super Admin password must be at least 12 characters long.')
  .max(160)
  .refine((val) => /[A-Z]/.test(val), 'Password must include an uppercase letter.')
  .refine((val) => /[a-z]/.test(val), 'Password must include a lowercase letter.')
  .refine((val) => /\d/.test(val), 'Password must include a number.')
  .refine((val) => /[^A-Za-z0-9]/.test(val), 'Password must include a special character.');

const SetupBeginSchema = z.object({
  setupToken: z.string().trim().min(MIN_SETUP_TOKEN_LENGTH, 'Initialization credential is invalid.').max(256),
  email: z.string().trim().email('Enter a valid email address.').max(200),
  displayName: z.string().trim().min(2, 'Display name must be at least 2 characters.').max(120),
  password: SuperAdminPasswordSchema,
});

const SetupCompleteSchema = z.object({
  totpCode: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app.'),
});

const PlatformLoginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(200),
  password: z.string().min(1, 'Password is required.').max(200),
});

const PlatformMfaSchema = z.object({
  code: z.string().trim().min(6, 'Enter a 6-digit authenticator code or recovery code.').max(20),
});

const TenantStatusUpdateSchema = z.object({
  status: z.enum(['active', 'suspended']),
  reason: z.string().trim().min(3).max(240).optional(),
});

export function validateSuperAdminPassword(password: string): { ok: boolean; error?: string } {
  const parsed = SuperAdminPasswordSchema.safeParse(password);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message || 'Password does not meet security requirements.' };
  }
  return { ok: true };
}

export function hashOpaqueToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function getPlatformEncryptionKey(): Buffer {
  const secret =
    process.env.PLATFORM_ENCRYPTION_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.OFFLINE_SIGNING_SECRET?.trim() ||
    EPHEMERAL_PLATFORM_KEY;
  return crypto.createHash('sha256').update(`r360-platform-aes:${secret}`).digest();
}

export function encryptPlatformSecret(plaintext: string): string {
  const key = getPlatformEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptPlatformSecret(envelope: string | null | undefined): string | null {
  if (!envelope) return null;
  const parts = envelope.split('.');
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    const data = Buffer.from(dataB64, 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || data.length === 0) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getPlatformEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function verifyPlatformSetupToken(
  submittedToken: string,
  configuredToken = process.env.PLATFORM_SETUP_TOKEN?.trim() || '',
  invalidated = runtimeSetupInvalidated,
): { ok: boolean; reason?: 'not_configured' | 'invalidated' | 'mismatch' } {
  if (invalidated) return { ok: false, reason: 'invalidated' };
  if (!configuredToken || configuredToken.length < MIN_SETUP_TOKEN_LENGTH) {
    return { ok: false, reason: 'not_configured' };
  }
  const submittedDigest = crypto.createHash('sha256').update(submittedToken.trim()).digest();
  const expectedDigest = crypto.createHash('sha256').update(configuredToken).digest();
  if (!crypto.timingSafeEqual(submittedDigest, expectedDigest)) {
    return { ok: false, reason: 'mismatch' };
  }
  return { ok: true };
}

export function buildPlatformCookieHeader(
  name: string,
  value: string,
  maxAgeSeconds: number,
  path = '/api/platform',
): string {
  const safeVal = maxAgeSeconds <= 0 ? '' : encodeURIComponent(value);
  return `${name}=${safeVal}; Path=${path}; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return (req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function getUserAgent(req: Request): string {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' ? ua.slice(0, 240) : 'unknown';
}

function isMissingTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    /does not exist|schema cache/i.test(err.message || '')
  );
}

interface PlatformAdminProfile {
  id: string;
  email: string;
  displayName: string;
  role: 'super_admin';
  isInitial: boolean;
  mfaEnabled: boolean;
  lastLoginAt: string | null;
}

interface PlatformAuthedRequest extends Request {
  platformAdmin?: PlatformAdminProfile;
  platformSession?: {
    id: string;
    mfaVerifiedAt: string;
    expiresAt: string;
  };
}

interface StagedSetupPayload {
  email: string;
  displayName: string;
  passwordSalt: string;
  passwordHash: string;
  mfaSecretBase32: string;
  backupCodeHashes: string[];
  setupTokenHash: string;
  expiresAtMs: number;
}

interface MfaChallengePayload {
  adminId: string;
  email: string;
  expiresAtMs: number;
}

async function getInitializationState(): Promise<
  | { ready: false; reason: 'supabase_unconfigured' | 'migration_required' }
  | { ready: true; initialized: boolean; initializedAt: string | null; setupTokenConfigured: boolean }
> {
  const admin = createAdminClient();
  if (!admin) {
    return { ready: false, reason: 'supabase_unconfigured' };
  }
  const { data: initRow, error: initErr } = await admin
    .from('platform_initialization')
    .select('id, initialized, initialized_at, setup_token_invalidated')
    .eq('id', 1)
    .maybeSingle();

  if (initErr) {
    if (isMissingTableError(initErr)) {
      return { ready: false, reason: 'migration_required' };
    }
    throw new Error(initErr.message);
  }

  const { count, error: countErr } = await admin
    .from('platform_admins')
    .select('id', { count: 'exact', head: true });

  if (countErr) {
    if (isMissingTableError(countErr)) {
      return { ready: false, reason: 'migration_required' };
    }
    throw new Error(countErr.message);
  }

  const dbInitialized =
    Boolean(initRow?.initialized) ||
    Boolean(initRow?.setup_token_invalidated) ||
    (count ?? 0) > 0;

  if (dbInitialized) {
    runtimeSetupInvalidated = true;
  }

  const envToken = process.env.PLATFORM_SETUP_TOKEN?.trim() || '';
  return {
    ready: true,
    initialized: dbInitialized || runtimeSetupInvalidated,
    initializedAt: initRow?.initialized_at ? String(initRow.initialized_at) : null,
    setupTokenConfigured: !dbInitialized && !runtimeSetupInvalidated && envToken.length >= MIN_SETUP_TOKEN_LENGTH,
  };
}

async function recordLoginAttempt(input: {
  emailAttempted?: string;
  ipAddress: string;
  userAgent: string;
  stage: 'setup' | 'password' | 'mfa' | 'session_check' | 'logout';
  outcome: 'success' | 'failure' | 'blocked' | 'locked' | 'challenge';
  reason?: string;
}): Promise<void> {
  const admin = createAdminClient();
  if (!admin) return;
  try {
    await admin.from('platform_login_attempts').insert({
      id: makeSafeId('pla'),
      email_attempted: input.emailAttempted ? input.emailAttempted.slice(0, 200) : null,
      ip_address: input.ipAddress,
      user_agent: input.userAgent,
      stage: input.stage,
      outcome: input.outcome,
      reason: input.reason ? input.reason.slice(0, 240) : null,
    });
  } catch {
    // Non-fatal logging failure; stdout security log always runs
  }
}

async function recordPlatformAudit(input: {
  adminId?: string | null;
  actorEmail?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  ipAddress?: string;
  summary: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const admin = createAdminClient();
  if (!admin) return;
  try {
    await admin.from('platform_audit_logs').insert({
      id: makeSafeId('paud'),
      admin_id: input.adminId || null,
      actor_email: input.actorEmail || null,
      action: input.action,
      target_type: input.targetType || null,
      target_id: input.targetId || null,
      ip_address: input.ipAddress || null,
      summary: input.summary,
      metadata: input.metadata || {},
    });
  } catch {
    // Non-fatal audit write error
  }
}

async function createPlatformSession(
  adminId: string,
  ipAddress: string,
  userAgent: string,
): Promise<{ rawToken: string; sessionId: string; expiresAtIso: string; mfaVerifiedAtIso: string }> {
  const admin = createAdminClient();
  if (!admin) throw new Error('SUPABASE_SERVICE_ROLE_KEY not configured.');

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashOpaqueToken(rawToken);
  const sessionId = makeSafeId('pses');
  const now = new Date();
  const expiresAtIso = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  const mfaVerifiedAtIso = now.toISOString();

  const { error } = await admin.from('platform_sessions').insert({
    id: sessionId,
    admin_id: adminId,
    token_hash: tokenHash,
    ip_address: ipAddress,
    user_agent: userAgent,
    mfa_verified_at: mfaVerifiedAtIso,
    expires_at: expiresAtIso,
  });

  if (error) {
    throw new Error(error.message);
  }
  return { rawToken, sessionId, expiresAtIso, mfaVerifiedAtIso };
}

function setNoStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
}

function requirePlatformCsrf(req: Request, res: Response, next: NextFunction): void {
  if (!verifyCookieCsrf(req)) {
    res.status(403).json({ error: 'Cross-site request rejected.' });
    return;
  }
  next();
}

const requireSuperAdmin = asyncHandler(
  async (req: PlatformAuthedRequest, res: Response, next: NextFunction) => {
    setNoStore(res);
    const admin = createAdminClient();
    if (!admin) {
      res.status(503).json({ error: 'Platform database service is not configured.' });
      return;
    }

    const cookies = parseCookies(req);
    const rawSession = cookies[PLATFORM_SESSION_COOKIE];
    if (!rawSession || rawSession.length < 32) {
      res.status(401).json({ error: 'Super Admin authentication required.' });
      return;
    }

    const tokenHash = hashOpaqueToken(rawSession);
    const { data: sessionRow, error: sessErr } = await admin
      .from('platform_sessions')
      .select('id, admin_id, mfa_verified_at, expires_at, revoked_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (sessErr) {
      if (isMissingTableError(sessErr)) {
        res.status(503).json({ error: 'Platform migration 006_platform_super_admin.sql has not been applied.' });
        return;
      }
      res.status(500).json({ error: 'Unable to validate platform session.' });
      return;
    }

    if (
      !sessionRow ||
      sessionRow.revoked_at ||
      !sessionRow.mfa_verified_at ||
      Date.parse(String(sessionRow.expires_at)) <= Date.now()
    ) {
      res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SESSION_COOKIE, '', 0));
      res.status(401).json({ error: 'Your Super Admin session has expired or been revoked.' });
      return;
    }

    const { data: adminRow, error: adminErr } = await admin
      .from('platform_admins')
      .select('id, email, display_name, role, is_initial, mfa_enabled, is_active, last_login_at')
      .eq('id', String(sessionRow.admin_id))
      .maybeSingle();

    if (
      adminErr ||
      !adminRow ||
      !adminRow.is_active ||
      adminRow.role !== 'super_admin' ||
      !adminRow.mfa_enabled
    ) {
      res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SESSION_COOKIE, '', 0));
      res.status(403).json({ error: 'Super Admin authorization denied.' });
      return;
    }

    // Best-effort heartbeat update
    void admin
      .from('platform_sessions')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', String(sessionRow.id));

    req.platformAdmin = {
      id: String(adminRow.id),
      email: String(adminRow.email),
      displayName: String(adminRow.display_name),
      role: 'super_admin',
      isInitial: Boolean(adminRow.is_initial),
      mfaEnabled: Boolean(adminRow.mfa_enabled),
      lastLoginAt: adminRow.last_login_at ? String(adminRow.last_login_at) : null,
    };
    req.platformSession = {
      id: String(sessionRow.id),
      mfaVerifiedAt: String(sessionRow.mfa_verified_at),
      expiresAt: String(sessionRow.expires_at),
    };
    next();
  },
);

export function registerPlatformRoutes(app: Express): void {
  const statusLimiter = createRateLimiter(30, 60_000, (req) => `pa_status:${getClientIp(req)}`);
  const setupLimiter = createRateLimiter(10, 60_000, (req) => `pa_setup:${getClientIp(req)}`);
  const loginLimiter = createRateLimiter(10, 60_000, (req) => `pa_login:${getClientIp(req)}`);
  const mfaLimiter = createRateLimiter(10, 60_000, (req) => `pa_mfa:${getClientIp(req)}`);
  const dashLimiter = createRateLimiter(60, 60_000, (req) => `pa_dash:${getClientIp(req)}`);

  // Ensure every platform response is strictly non-cacheable
  app.use('/api/platform', (_req, res, next) => {
    setNoStore(res);
    next();
  });

  // Public status probe (never leaks emails, tokens, secrets, or counts)
  app.get(
    '/api/platform/status',
    statusLimiter,
    asyncHandler(async (_req, res) => {
      const state = await getInitializationState();
      if (!state.ready) {
        res.status(503).json({
          ready: false,
          initialized: true, // Fail closed when DB/migration is missing
          setupTokenConfigured: false,
          migrationRequired: state.reason === 'migration_required',
          supabaseMissing: state.reason === 'supabase_unconfigured',
        });
        return;
      }
      res.json({
        ready: true,
        initialized: state.initialized,
        setupTokenConfigured: state.setupTokenConfigured,
      });
    }),
  );

  // Step 1 of first-time Super Admin initialization: validate one-time credential & issue MFA enrollment
  app.post(
    '/api/platform/setup/begin',
    setupLimiter,
    requirePlatformCsrf,
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const ua = getUserAgent(req);
      const lockKey = `pa_setup_lock:${ip}`;
      const lock = checkLockout(lockKey);
      if (lock.locked) {
        await recordLoginAttempt({
          ipAddress: ip,
          userAgent: ua,
          stage: 'setup',
          outcome: 'locked',
          reason: 'setup_lockout',
        });
        res.status(429).json({
          error: `Too many failed initialization attempts. Try again in ${lock.retryAfterSeconds}s.`,
        });
        return;
      }

      const state = await getInitializationState();
      if (!state.ready) {
        res.status(503).json({
          error:
            state.reason === 'migration_required'
              ? 'Run supabase/migrations/006_platform_super_admin.sql in Supabase SQL Editor first.'
              : 'Configure SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY first.',
          code: state.reason === 'migration_required' ? 'MIGRATION_REQUIRED' : 'SUPABASE_NOT_CONFIGURED',
        });
        return;
      }

      if (state.initialized) {
        await recordLoginAttempt({
          ipAddress: ip,
          userAgent: ua,
          stage: 'setup',
          outcome: 'blocked',
          reason: 'already_initialized',
        });
        res.status(403).json({
          code: 'ALREADY_INITIALIZED',
          error: 'Platform initialization has already been completed and is permanently disabled.',
        });
        return;
      }

      const parsed = SetupBeginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup input.' });
        return;
      }

      const tokenCheck = verifyPlatformSetupToken(parsed.data.setupToken);
      if (!tokenCheck.ok) {
        if (tokenCheck.reason === 'not_configured') {
          res.status(503).json({
            code: 'SETUP_TOKEN_NOT_CONFIGURED',
            error:
              'Server initialization credential (PLATFORM_SETUP_TOKEN, at least 24 characters) is not configured in Secrets.',
          });
          return;
        }
        if (tokenCheck.reason === 'invalidated') {
          res.status(403).json({
            code: 'ALREADY_INITIALIZED',
            error: 'Initialization credential has already been invalidated.',
          });
          return;
        }
        recordLockoutFailure(lockKey, MAX_LOGIN_FAILURES, LOCKOUT_DURATION_MS);
        await recordLoginAttempt({
          emailAttempted: parsed.data.email.toLowerCase(),
          ipAddress: ip,
          userAgent: ua,
          stage: 'setup',
          outcome: 'failure',
          reason: 'invalid_setup_token',
        });
        logSecurityEvent({
          event: 'platform_setup_invalid_token',
          outcome: 'alert',
          detail: `ip=${ip}`,
        });
        res.status(401).json({ error: 'Invalid initialization credential.' });
        return;
      }

      clearLockout(lockKey);

      const normalizedEmail = parsed.data.email.toLowerCase();
      const { salt, hash } = hashSecretScrypt(parsed.data.password);
      const mfaSecretBase32 = base32Encode(crypto.randomBytes(20));
      const issuer = 'Retail360 Platform Control';
      const label = encodeURIComponent(`${issuer}:${normalizedEmail}`);
      const otpauthUri = `otpauth://totp/${label}?secret=${mfaSecretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

      const backupCodes = Array.from({ length: 8 }, () =>
        crypto.randomBytes(4).toString('hex').toUpperCase().match(/.{1,4}/g)!.join('-'),
      );
      const backupCodeHashes = backupCodes.map((c) => hashOpaqueToken(c.replace(/-/g, '')));

      const staged: StagedSetupPayload = {
        email: normalizedEmail,
        displayName: parsed.data.displayName,
        passwordSalt: salt,
        passwordHash: hash,
        mfaSecretBase32,
        backupCodeHashes,
        setupTokenHash: hashOpaqueToken(parsed.data.setupToken.trim()),
        expiresAtMs: Date.now() + SETUP_STAGE_TTL_MS,
      };

      const encryptedStage = encryptPlatformSecret(JSON.stringify(staged));
      res.append(
        'Set-Cookie',
        buildPlatformCookieHeader(PLATFORM_SETUP_COOKIE, encryptedStage, SETUP_STAGE_TTL_MS / 1000),
      );

      res.json({
        stage: 'mfa_enrollment',
        email: normalizedEmail,
        secretBase32: mfaSecretBase32,
        otpauthUri,
        backupCodes,
        expiresInSeconds: SETUP_STAGE_TTL_MS / 1000,
      });
    }),
  );

  // Step 2 of first-time Super Admin initialization: verify MFA code & atomically claim singleton account
  app.post(
    '/api/platform/setup/complete',
    setupLimiter,
    requirePlatformCsrf,
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const ua = getUserAgent(req);

      if (setupInFlight) {
        res.status(409).json({
          code: 'SETUP_IN_PROGRESS',
          error: 'Another initialization request is already in progress.',
        });
        return;
      }

      const parsed = SetupCompleteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid 6-digit MFA code.' });
        return;
      }

      const cookies = parseCookies(req);
      const stagedRaw = decryptPlatformSecret(cookies[PLATFORM_SETUP_COOKIE]);
      if (!stagedRaw) {
        res.status(400).json({ error: 'Initialization session expired. Restart setup.' });
        return;
      }

      let staged: StagedSetupPayload;
      try {
        staged = JSON.parse(stagedRaw) as StagedSetupPayload;
      } catch {
        res.status(400).json({ error: 'Initialization session is invalid. Restart setup.' });
        return;
      }

      if (!staged.expiresAtMs || Date.now() > staged.expiresAtMs) {
        res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SETUP_COOKIE, '', 0));
        res.status(400).json({ error: 'Initialization session expired. Restart setup.' });
        return;
      }

      if (!verifyTotpCode(staged.mfaSecretBase32, parsed.data.totpCode)) {
        await recordLoginAttempt({
          emailAttempted: staged.email,
          ipAddress: ip,
          userAgent: ua,
          stage: 'setup',
          outcome: 'failure',
          reason: 'invalid_enrollment_totp',
        });
        res.status(401).json({
          error: 'Authenticator code did not match. Verify your device time and try again.',
        });
        return;
      }

      setupInFlight = true;
      try {
        const state = await getInitializationState();
        if (!state.ready) {
          res.status(503).json({ error: 'Platform database service is not ready.' });
          return;
        }
        if (state.initialized || runtimeSetupInvalidated) {
          res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SETUP_COOKIE, '', 0));
          res.status(409).json({
            code: 'ALREADY_INITIALIZED',
            error: 'Platform initialization has already been completed and is permanently disabled.',
          });
          return;
        }

        // Confirm the staged setup token digest still matches the active server credential
        const activeToken = process.env.PLATFORM_SETUP_TOKEN?.trim() || '';
        const activeDigest = activeToken ? hashOpaqueToken(activeToken) : '';
        if (
          !activeDigest ||
          activeDigest.length !== staged.setupTokenHash.length ||
          !crypto.timingSafeEqual(
            Buffer.from(activeDigest, 'hex'),
            Buffer.from(staged.setupTokenHash, 'hex'),
          )
        ) {
          res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SETUP_COOKIE, '', 0));
          res.status(403).json({ error: 'Initialization credential is no longer valid.' });
          return;
        }

        const admin = createAdminClient();
        if (!admin) {
          res.status(503).json({ error: 'SUPABASE_SERVICE_ROLE_KEY is required.' });
          return;
        }

        const adminId = makeSafeId('padmin');
        const auditId = makeSafeId('paud');
        const mfaSecretEnc = encryptPlatformSecret(staged.mfaSecretBase32);

        const { data: rpcRes, error: rpcErr } = await admin.rpc('claim_initial_super_admin', {
          p_admin_id: adminId,
          p_email: staged.email,
          p_display_name: staged.displayName,
          p_password_salt: staged.passwordSalt,
          p_password_hash: staged.passwordHash,
          p_mfa_secret_enc: mfaSecretEnc,
          p_mfa_backup_hashes: staged.backupCodeHashes,
          p_consumed_token_hash: staged.setupTokenHash,
          p_ip_address: ip,
          p_audit_id: auditId,
        });

        if (rpcErr) {
          if (isMissingTableError(rpcErr)) {
            res.status(503).json({ error: 'Run migration 006_platform_super_admin.sql first.' });
            return;
          }
          res.status(500).json({ error: 'Atomic initialization failed.' });
          return;
        }

        const outcome = rpcRes as { ok?: boolean; code?: string; error?: string } | null;
        if (!outcome?.ok) {
          runtimeSetupInvalidated = true;
          res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SETUP_COOKIE, '', 0));
          res.status(409).json({
            code: outcome?.code || 'ALREADY_INITIALIZED',
            error: outcome?.error || 'Platform initialization has already been completed.',
          });
          return;
        }

        // Permanently invalidate the runtime setup credential immediately
        runtimeSetupInvalidated = true;

        await recordLoginAttempt({
          emailAttempted: staged.email,
          ipAddress: ip,
          userAgent: ua,
          stage: 'setup',
          outcome: 'success',
          reason: 'initial_super_admin_claimed',
        });

        logSecurityEvent({
          event: 'platform_super_admin_initialized',
          outcome: 'success',
          actor: adminId,
          detail: `ip=${ip}`,
        });

        // Issue immediate authenticated MFA-verified Super Admin session
        const session = await createPlatformSession(adminId, ip, ua);
        res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SETUP_COOKIE, '', 0));
        res.append(
          'Set-Cookie',
          buildPlatformCookieHeader(PLATFORM_SESSION_COOKIE, session.rawToken, SESSION_TTL_MS / 1000),
        );

        res.status(201).json({
          initialized: true,
          admin: {
            id: adminId,
            email: staged.email,
            displayName: staged.displayName,
            role: 'super_admin',
            isInitial: true,
            mfaEnabled: true,
          },
          session: {
            id: session.sessionId,
            expiresAt: session.expiresAtIso,
          },
        });
      } finally {
        setupInFlight = false;
      }
    }),
  );

  // Permanent Super Admin Login — Step 1: Verify password against public.platform_admins
  app.post(
    '/api/platform/auth/login',
    loginLimiter,
    requirePlatformCsrf,
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const ua = getUserAgent(req);
      const parsed = PlatformLoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter your email and password.' });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const ipLockKey = `pa_login_ip:${ip}`;
      const emailLockKey = `pa_login_em:${email}`;

      const ipLock = checkLockout(ipLockKey);
      const emLock = checkLockout(emailLockKey);
      if (ipLock.locked || emLock.locked) {
        const retry = Math.max(ipLock.retryAfterSeconds, emLock.retryAfterSeconds);
        await recordLoginAttempt({
          emailAttempted: email,
          ipAddress: ip,
          userAgent: ua,
          stage: 'password',
          outcome: 'locked',
          reason: 'rate_or_account_lockout',
        });
        res.status(429).json({
          error: `Too many failed sign-in attempts. Retry in ${retry}s.`,
        });
        return;
      }

      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Platform database service is not configured.' });
        return;
      }

      const { data: row, error } = await admin
        .from('platform_admins')
        .select('id, email, role, is_active, mfa_enabled, password_salt, password_hash, failed_login_attempts, locked_until')
        .eq('email', email)
        .maybeSingle();

      if (error && isMissingTableError(error)) {
        res.status(503).json({ error: 'Platform migration 006_platform_super_admin.sql has not been applied.' });
        return;
      }

      // Check database-persisted account lockout
      if (row?.locked_until && Date.parse(String(row.locked_until)) > Date.now()) {
        const retrySec = Math.ceil((Date.parse(String(row.locked_until)) - Date.now()) / 1000);
        await recordLoginAttempt({
          emailAttempted: email,
          ipAddress: ip,
          userAgent: ua,
          stage: 'password',
          outcome: 'locked',
          reason: 'db_account_locked',
        });
        res.status(429).json({ error: `Account temporarily locked. Retry in ${retrySec}s.` });
        return;
      }

      // Always execute scrypt verification (using dummy hash if missing) to minimize timing leaks
      const salt = row ? String(row.password_salt) : DUMMY_PASSWORD_SALT;
      const hash = row ? String(row.password_hash) : DUMMY_PASSWORD_HASH;
      const passwordOk = verifySecretScrypt(parsed.data.password, salt, hash);

      if (!row || !passwordOk || !row.is_active || row.role !== 'super_admin' || !row.mfa_enabled) {
        recordLockoutFailure(ipLockKey, MAX_LOGIN_FAILURES * 2, LOCKOUT_DURATION_MS);
        recordLockoutFailure(emailLockKey, MAX_LOGIN_FAILURES, LOCKOUT_DURATION_MS);

        if (row) {
          const nextAttempts = Number(row.failed_login_attempts || 0) + 1;
          const shouldLock = nextAttempts >= MAX_LOGIN_FAILURES;
          await admin
            .from('platform_admins')
            .update({
              failed_login_attempts: shouldLock ? 0 : nextAttempts,
              locked_until: shouldLock ? new Date(Date.now() + LOCKOUT_DURATION_MS).toISOString() : null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', String(row.id));
        }

        await recordLoginAttempt({
          emailAttempted: email,
          ipAddress: ip,
          userAgent: ua,
          stage: 'password',
          outcome: 'failure',
          reason: !row ? 'not_platform_admin' : !passwordOk ? 'bad_password' : 'inactive_or_unauthorized',
        });

        logSecurityEvent({
          event: 'platform_login_failed',
          outcome: 'failure',
          detail: `ip=${ip}`,
        });

        res.status(401).json({ error: 'Invalid credentials or account not authorized for Platform Control.' });
        return;
      }

      clearLockout(emailLockKey);

      const challenge: MfaChallengePayload = {
        adminId: String(row.id),
        email: String(row.email),
        expiresAtMs: Date.now() + MFA_CHALLENGE_TTL_MS,
      };
      const encChallenge = encryptPlatformSecret(JSON.stringify(challenge));

      res.append(
        'Set-Cookie',
        buildPlatformCookieHeader(PLATFORM_MFA_COOKIE, encChallenge, MFA_CHALLENGE_TTL_MS / 1000),
      );

      await recordLoginAttempt({
        emailAttempted: email,
        ipAddress: ip,
        userAgent: ua,
        stage: 'password',
        outcome: 'challenge',
        reason: 'mfa_required',
      });

      res.json({
        mfaRequired: true,
        expiresInSeconds: MFA_CHALLENGE_TTL_MS / 1000,
      });
    }),
  );

  // Permanent Super Admin Login — Step 2: Mandatory MFA verification -> HttpOnly session cookie
  app.post(
    '/api/platform/auth/mfa',
    mfaLimiter,
    requirePlatformCsrf,
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const ua = getUserAgent(req);
      const parsed = PlatformMfaSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid MFA code.' });
        return;
      }

      const cookies = parseCookies(req);
      const rawChallenge = decryptPlatformSecret(cookies[PLATFORM_MFA_COOKIE]);
      if (!rawChallenge) {
        res.status(401).json({ error: 'MFA challenge expired. Sign in again with your password.' });
        return;
      }

      let challenge: MfaChallengePayload;
      try {
        challenge = JSON.parse(rawChallenge) as MfaChallengePayload;
      } catch {
        res.status(401).json({ error: 'Invalid MFA challenge. Sign in again.' });
        return;
      }

      if (!challenge.expiresAtMs || Date.now() > challenge.expiresAtMs) {
        res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_MFA_COOKIE, '', 0));
        res.status(401).json({ error: 'MFA challenge expired. Sign in again.' });
        return;
      }

      const lockKey = `pa_mfa:${challenge.adminId}`;
      const lock = checkLockout(lockKey);
      if (lock.locked) {
        res.status(429).json({
          error: `Too many failed MFA attempts. Retry in ${lock.retryAfterSeconds}s.`,
        });
        return;
      }

      const admin = createAdminClient();
      if (!admin) {
        res.status(503).json({ error: 'Platform database service is not configured.' });
        return;
      }

      const { data: row, error } = await admin
        .from('platform_admins')
        .select('id, email, display_name, role, is_initial, is_active, mfa_enabled, mfa_secret_enc, mfa_backup_hashes')
        .eq('id', challenge.adminId)
        .maybeSingle();

      if (error || !row || !row.is_active || row.role !== 'super_admin' || !row.mfa_enabled) {
        res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_MFA_COOKIE, '', 0));
        res.status(403).json({ error: 'Super Admin authorization denied.' });
        return;
      }

      const normalizedCode = parsed.data.code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const secretBase32 = decryptPlatformSecret(row.mfa_secret_enc ? String(row.mfa_secret_enc) : null);
      let verifiedMethod: 'totp' | 'backup_code' | null = null;
      let nextBackupHashes: string[] | null = null;

      if (secretBase32 && /^\d{6}$/.test(normalizedCode) && verifyTotpCode(secretBase32, normalizedCode)) {
        verifiedMethod = 'totp';
      } else if (Array.isArray(row.mfa_backup_hashes)) {
        const candidateHash = hashOpaqueToken(normalizedCode);
        const hashes = row.mfa_backup_hashes.map(String);
        const idx = hashes.findIndex((h) => {
          const a = Buffer.from(h, 'hex');
          const b = Buffer.from(candidateHash, 'hex');
          return a.length === b.length && crypto.timingSafeEqual(a, b);
        });
        if (idx >= 0) {
          verifiedMethod = 'backup_code';
          nextBackupHashes = hashes.filter((_, i) => i !== idx);
        }
      }

      if (!verifiedMethod) {
        recordLockoutFailure(lockKey, MAX_LOGIN_FAILURES, LOCKOUT_DURATION_MS);
        await recordLoginAttempt({
          emailAttempted: String(row.email),
          ipAddress: ip,
          userAgent: ua,
          stage: 'mfa',
          outcome: 'failure',
          reason: 'invalid_mfa_code',
        });
        res.status(401).json({ error: 'Verification code is invalid or expired.' });
        return;
      }

      clearLockout(lockKey);

      await admin
        .from('platform_admins')
        .update({
          failed_login_attempts: 0,
          locked_until: null,
          last_login_at: new Date().toISOString(),
          last_login_ip: ip,
          ...(nextBackupHashes !== null ? { mfa_backup_hashes: nextBackupHashes } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', String(row.id));

      const session = await createPlatformSession(String(row.id), ip, ua);
      res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_MFA_COOKIE, '', 0));
      res.append(
        'Set-Cookie',
        buildPlatformCookieHeader(PLATFORM_SESSION_COOKIE, session.rawToken, SESSION_TTL_MS / 1000),
      );

      await recordLoginAttempt({
        emailAttempted: String(row.email),
        ipAddress: ip,
        userAgent: ua,
        stage: 'mfa',
        outcome: 'success',
        reason: `method=${verifiedMethod}`,
      });

      await recordPlatformAudit({
        adminId: String(row.id),
        actorEmail: String(row.email),
        action: 'super_admin_login',
        targetType: 'platform_session',
        targetId: session.sessionId,
        ipAddress: ip,
        summary: `Super Admin authenticated via MFA (${verifiedMethod}).`,
        metadata: { method: verifiedMethod },
      });

      res.json({
        authenticated: true,
        method: verifiedMethod,
        remainingBackupCodes: nextBackupHashes !== null ? nextBackupHashes.length : undefined,
        admin: {
          id: String(row.id),
          email: String(row.email),
          displayName: String(row.display_name),
          role: 'super_admin',
          isInitial: Boolean(row.is_initial),
          mfaEnabled: true,
        },
        session: {
          id: session.sessionId,
          expiresAt: session.expiresAtIso,
        },
      });
    }),
  );

  // Current authenticated Super Admin session info
  app.get('/api/platform/auth/me', dashLimiter, requireSuperAdmin, (req: PlatformAuthedRequest, res) => {
    res.json({
      authenticated: true,
      admin: req.platformAdmin,
      session: req.platformSession,
    });
  });

  // Logout & revoke current session
  app.post(
    '/api/platform/auth/logout',
    requirePlatformCsrf,
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      const ua = getUserAgent(req);
      const cookies = parseCookies(req);
      const rawSession = cookies[PLATFORM_SESSION_COOKIE];
      const admin = createAdminClient();

      if (admin && rawSession) {
        const tokenHash = hashOpaqueToken(rawSession);
        await admin
          .from('platform_sessions')
          .update({
            revoked_at: new Date().toISOString(),
            revoked_reason: 'user_logout',
          })
          .eq('token_hash', tokenHash)
          .is('revoked_at', null);
      }

      await recordLoginAttempt({
        ipAddress: ip,
        userAgent: ua,
        stage: 'logout',
        outcome: 'success',
      });

      res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SESSION_COOKIE, '', 0));
      res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_MFA_COOKIE, '', 0));
      res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SETUP_COOKIE, '', 0));
      res.json({ loggedOut: true });
    }),
  );

  // =========================================================================
  // Protected Super Admin Dashboard APIs (requireSuperAdmin on EVERY route)
  // =========================================================================

  app.get(
    '/api/platform/dashboard/overview',
    dashLimiter,
    requireSuperAdmin,
    asyncHandler(async (_req: PlatformAuthedRequest, res) => {
      const admin = createAdminClient()!;
      const [
        tenantsRes,
        branchesRes,
        terminalsRes,
        salesRes,
        activeSessionsRes,
        failedLoginsRes,
        initRes,
      ] = await Promise.all([
        admin.from('tenants').select('id, status', { count: 'exact' }),
        admin.from('branches').select('id', { count: 'exact', head: true }),
        admin.from('terminals').select('id', { count: 'exact', head: true }),
        admin.from('sales').select('id', { count: 'exact', head: true }),
        admin
          .from('platform_sessions')
          .select('id', { count: 'exact', head: true })
          .is('revoked_at', null)
          .gt('expires_at', new Date().toISOString()),
        admin
          .from('platform_login_attempts')
          .select('id', { count: 'exact', head: true })
          .in('outcome', ['failure', 'blocked', 'locked'])
          .gt('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()),
        admin
          .from('platform_initialization')
          .select('initialized, initialized_at, setup_token_invalidated')
          .eq('id', 1)
          .maybeSingle(),
      ]);

      const tenantRows = tenantsRes.data || [];
      const activeTenants = tenantRows.filter((t) => t.status === 'active').length;
      const suspendedTenants = tenantRows.filter((t) => t.status === 'suspended').length;

      res.json({
        overview: {
          totalTenants: tenantsRes.count ?? tenantRows.length,
          activeTenants,
          suspendedTenants,
          totalBranches: branchesRes.count ?? 0,
          totalTerminals: terminalsRes.count ?? 0,
          totalSales: salesRes.count ?? 0,
          activeSuperAdminSessions: activeSessionsRes.count ?? 0,
          failedPlatformLogins24h: failedLoginsRes.count ?? 0,
          initializationLocked: Boolean(initRes.data?.initialized && initRes.data?.setup_token_invalidated),
          initializedAt: initRes.data?.initialized_at || null,
        },
      });
    }),
  );

  app.get(
    '/api/platform/dashboard/tenants',
    dashLimiter,
    requireSuperAdmin,
    asyncHandler(async (_req: PlatformAuthedRequest, res) => {
      const admin = createAdminClient()!;
      const { data, error } = await admin
        .from('tenants')
        .select('id, name, industry, currency, status, subscription_tier, owner_email, created_at')
        .order('created_at', { ascending: false })
        .limit(200);

      if (error) {
        res.status(500).json({ error: 'Failed to load businesses.' });
        return;
      }
      res.json({ tenants: data || [] });
    }),
  );

  app.patch(
    '/api/platform/dashboard/tenants/:tenantId/status',
    dashLimiter,
    requirePlatformCsrf,
    requireSuperAdmin,
    asyncHandler(async (req: PlatformAuthedRequest, res) => {
      const tenantId = String(req.params.tenantId || '').trim();
      if (!/^[a-zA-Z0-9_-]{2,128}$/.test(tenantId)) {
        res.status(400).json({ error: 'Invalid business identifier.' });
        return;
      }
      const parsed = TenantStatusUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid status update.' });
        return;
      }
      const admin = createAdminClient()!;
      const { data, error } = await admin
        .from('tenants')
        .update({ status: parsed.data.status, updated_at: new Date().toISOString() })
        .eq('id', tenantId)
        .select('id, name, status')
        .maybeSingle();

      if (error || !data) {
        res.status(404).json({ error: 'Business not found.' });
        return;
      }

      await recordPlatformAudit({
        adminId: req.platformAdmin!.id,
        actorEmail: req.platformAdmin!.email,
        action: parsed.data.status === 'suspended' ? 'tenant_suspended' : 'tenant_reactivated',
        targetType: 'tenant',
        targetId: tenantId,
        ipAddress: getClientIp(req),
        summary: `Business ${String(data.name)} marked ${parsed.data.status}.${parsed.data.reason ? ` Reason: ${parsed.data.reason}` : ''}`,
      });

      res.json({ tenant: data });
    }),
  );

  app.get(
    '/api/platform/dashboard/sessions',
    dashLimiter,
    requireSuperAdmin,
    asyncHandler(async (req: PlatformAuthedRequest, res) => {
      const admin = createAdminClient()!;
      const { data, error } = await admin
        .from('platform_sessions')
        .select('id, ip_address, user_agent, mfa_verified_at, created_at, last_seen_at, expires_at, revoked_at, revoked_reason')
        .eq('admin_id', req.platformAdmin!.id)
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) {
        res.status(500).json({ error: 'Failed to load sessions.' });
        return;
      }
      res.json({
        currentSessionId: req.platformSession!.id,
        sessions: data || [],
      });
    }),
  );

  app.post(
    '/api/platform/dashboard/sessions/:sessionId/revoke',
    dashLimiter,
    requirePlatformCsrf,
    requireSuperAdmin,
    asyncHandler(async (req: PlatformAuthedRequest, res) => {
      const sessionId = String(req.params.sessionId || '').trim();
      if (!/^[a-zA-Z0-9_-]{4,128}$/.test(sessionId)) {
        res.status(400).json({ error: 'Invalid session ID.' });
        return;
      }
      const admin = createAdminClient()!;
      const { data, error } = await admin
        .from('platform_sessions')
        .update({
          revoked_at: new Date().toISOString(),
          revoked_reason: 'admin_revoked',
        })
        .eq('id', sessionId)
        .eq('admin_id', req.platformAdmin!.id)
        .is('revoked_at', null)
        .select('id')
        .maybeSingle();

      if (error || !data) {
        res.status(404).json({ error: 'Active session not found.' });
        return;
      }

      await recordPlatformAudit({
        adminId: req.platformAdmin!.id,
        actorEmail: req.platformAdmin!.email,
        action: 'session_revoked',
        targetType: 'platform_session',
        targetId: sessionId,
        ipAddress: getClientIp(req),
        summary: `Revoked Super Admin session ${sessionId}.`,
      });

      if (sessionId === req.platformSession!.id) {
        res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SESSION_COOKIE, '', 0));
      }

      res.json({ revoked: true, sessionId });
    }),
  );

  app.post(
    '/api/platform/dashboard/sessions/revoke-all',
    dashLimiter,
    requirePlatformCsrf,
    requireSuperAdmin,
    asyncHandler(async (req: PlatformAuthedRequest, res) => {
      const includeCurrent = Boolean(req.body?.includeCurrent);
      const admin = createAdminClient()!;
      let query = admin
        .from('platform_sessions')
        .update({
          revoked_at: new Date().toISOString(),
          revoked_reason: includeCurrent ? 'revoke_all_sessions' : 'revoke_other_sessions',
        })
        .eq('admin_id', req.platformAdmin!.id)
        .is('revoked_at', null);

      if (!includeCurrent) {
        query = query.neq('id', req.platformSession!.id);
      }

      const { error } = await query;
      if (error) {
        res.status(500).json({ error: 'Failed to revoke sessions.' });
        return;
      }

      await recordPlatformAudit({
        adminId: req.platformAdmin!.id,
        actorEmail: req.platformAdmin!.email,
        action: includeCurrent ? 'all_sessions_revoked' : 'other_sessions_revoked',
        ipAddress: getClientIp(req),
        summary: includeCurrent
          ? 'Revoked all active Super Admin sessions including current.'
          : 'Revoked all other active Super Admin sessions.',
      });

      if (includeCurrent) {
        res.append('Set-Cookie', buildPlatformCookieHeader(PLATFORM_SESSION_COOKIE, '', 0));
      }

      res.json({ revoked: true, includeCurrent });
    }),
  );

  app.get(
    '/api/platform/dashboard/audit-logs',
    dashLimiter,
    requireSuperAdmin,
    asyncHandler(async (_req: PlatformAuthedRequest, res) => {
      const admin = createAdminClient()!;
      const { data, error } = await admin
        .from('platform_audit_logs')
        .select('id, actor_email, action, target_type, target_id, ip_address, summary, created_at')
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) {
        res.status(500).json({ error: 'Failed to load platform audit logs.' });
        return;
      }
      res.json({ logs: data || [] });
    }),
  );

  app.get(
    '/api/platform/dashboard/login-attempts',
    dashLimiter,
    requireSuperAdmin,
    asyncHandler(async (_req: PlatformAuthedRequest, res) => {
      const admin = createAdminClient()!;
      const { data, error } = await admin
        .from('platform_login_attempts')
        .select('id, email_attempted, ip_address, stage, outcome, reason, created_at')
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) {
        res.status(500).json({ error: 'Failed to load login attempts.' });
        return;
      }
      res.json({ attempts: data || [] });
    }),
  );
}
