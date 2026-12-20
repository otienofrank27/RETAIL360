import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function getOfflineSigningSecret(): string {
  const configured = process.env.OFFLINE_SIGNING_SECRET?.trim() || '';
  if (configured.length >= 16) return configured;
  return EPHEMERAL_SIGNING_SECRET;
}

const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32).toString('hex');

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < buffer.length; i += 1) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function computeHotp(secretBytes: Buffer, counter: number): string {
  const buf = Buffer.alloc(8);
  let temp = counter;
  for (let i = 7; i >= 0; i -= 1) {
    buf[i] = temp & 0xff;
    temp = Math.floor(temp / 256);
  }
  const hmac = crypto.createHmac('sha1', secretBytes).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secretBase32: string, submittedCode: string, nowMs = Date.now()): boolean {
  const normalized = submittedCode.replace(/\D/g, '');
  if (normalized.length !== 6) return false;
  const secretBytes = base32Decode(secretBase32);
  if (secretBytes.length < 10) return false;
  const step = Math.floor(nowMs / 30_000);
  for (const drift of [-1, 0, 1]) {
    const expected = computeHotp(secretBytes, step + drift);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(normalized, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

export function hashSecretScrypt(secret: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 });
  return { salt, hash: derived.toString('hex') };
}

export function verifySecretScrypt(secret: string, saltHex: string, expectedHashHex: string): boolean {
  try {
    const derived = crypto.scryptSync(secret, saltHex, 32, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function signHmacEnvelope(
  payload: Record<string, unknown>,
  secret = getOfflineSigningSecret(),
): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyHmacEnvelope<T extends Record<string, unknown>>(
  token: string,
  secret = getOfflineSigningSecret(),
  nowMs = Date.now(),
): { valid: true; payload: T } | { valid: false; reason: 'invalid_token' | 'expired_token' } {
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'invalid_token' };
  const [encoded, sig] = parts;
  if (!encoded || !sig) return { valid: false, reason: 'invalid_token' };
  const expected = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'invalid_token' };
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    const expiresAtIso = typeof payload.expiresAtIso === 'string' ? payload.expiresAtIso : '';
    if (!expiresAtIso || Number.isNaN(Date.parse(expiresAtIso)) || nowMs >= Date.parse(expiresAtIso)) {
      return { valid: false, reason: 'expired_token' };
    }
    return { valid: true, payload };
  } catch {
    return { valid: false, reason: 'invalid_token' };
  }
}

export interface ServerTotpEnrollment {
  secretBase32: string;
  otpauthUri: string;
  backupCodeHashes: string[];
  failedAttempts: number;
  lockedUntilMs: number;
}

const totpEnrollments = new Map<string, ServerTotpEnrollment>();

export function createServerTotpEnrollment(userId: string, email: string): {
  secretBase32: string;
  otpauthUri: string;
  backupCodes: string[];
} {
  const secretBase32 = base32Encode(crypto.randomBytes(20));
  const issuer = 'Retail360';
  const label = encodeURIComponent(`${issuer}:${email}`);
  const otpauthUri = `otpauth://totp/${label}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

  const backupCodes = Array.from({ length: 8 }, () =>
    crypto.randomBytes(4).toString('hex').toUpperCase().match(/.{1,4}/g)!.join('-'),
  );
  const backupCodeHashes = backupCodes.map((code) =>
    crypto.createHash('sha256').update(code.replace(/-/g, '')).digest('hex'),
  );

  totpEnrollments.set(userId, {
    secretBase32,
    otpauthUri,
    backupCodeHashes,
    failedAttempts: 0,
    lockedUntilMs: 0,
  });

  return { secretBase32, otpauthUri, backupCodes };
}

export function verifyServerTotpForUser(
  userId: string,
  submittedCode: string,
  nowMs = Date.now(),
): { verified: true; method: 'totp' | 'backup_code' } | { verified: false; reason: 'not_enrolled' | 'locked' | 'invalid'; retryAfterSeconds?: number } {
  const enrollment = totpEnrollments.get(userId);
  if (!enrollment) return { verified: false, reason: 'not_enrolled' };

  if (enrollment.lockedUntilMs > nowMs) {
    return {
      verified: false,
      reason: 'locked',
      retryAfterSeconds: Math.ceil((enrollment.lockedUntilMs - nowMs) / 1000),
    };
  }

  const rawCode = submittedCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (/^\d{6}$/.test(rawCode) && verifyTotpCode(enrollment.secretBase32, rawCode, nowMs)) {
    enrollment.failedAttempts = 0;
    enrollment.lockedUntilMs = 0;
    return { verified: true, method: 'totp' };
  }

  if (enrollment.backupCodeHashes.length > 0) {
    const candidateHash = crypto.createHash('sha256').update(rawCode).digest('hex');
    const matchedIndex = enrollment.backupCodeHashes.findIndex((h) => {
      const a = Buffer.from(h, 'hex');
      const b = Buffer.from(candidateHash, 'hex');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    });
    if (matchedIndex >= 0) {
      enrollment.backupCodeHashes.splice(matchedIndex, 1);
      enrollment.failedAttempts = 0;
      enrollment.lockedUntilMs = 0;
      return { verified: true, method: 'backup_code' };
    }
  }

  enrollment.failedAttempts += 1;
  if (enrollment.failedAttempts >= 5) {
    enrollment.lockedUntilMs = nowMs + 5 * 60_000;
    enrollment.failedAttempts = 0;
    return { verified: false, reason: 'locked', retryAfterSeconds: 300 };
  }
  return { verified: false, reason: 'invalid' };
}

interface LockoutEntry {
  failures: number;
  lockedUntilMs: number;
}

const lockoutBuckets = new Map<string, LockoutEntry>();

export function checkLockout(key: string, nowMs = Date.now()): { locked: boolean; retryAfterSeconds: number } {
  const entry = lockoutBuckets.get(key);
  if (!entry) return { locked: false, retryAfterSeconds: 0 };
  if (entry.lockedUntilMs > nowMs) {
    return { locked: true, retryAfterSeconds: Math.ceil((entry.lockedUntilMs - nowMs) / 1000) };
  }
  if (entry.lockedUntilMs > 0 && entry.lockedUntilMs <= nowMs) {
    lockoutBuckets.delete(key);
  }
  return { locked: false, retryAfterSeconds: 0 };
}

export function recordLockoutFailure(key: string, maxFailures = 5, lockDurationMs = 5 * 60_000, nowMs = Date.now()): boolean {
  const entry = lockoutBuckets.get(key) || { failures: 0, lockedUntilMs: 0 };
  entry.failures += 1;
  if (entry.failures >= maxFailures) {
    entry.lockedUntilMs = nowMs + lockDurationMs;
    entry.failures = 0;
    lockoutBuckets.set(key, entry);
    return true;
  }
  lockoutBuckets.set(key, entry);
  if (lockoutBuckets.size > 5000) {
    for (const [k, v] of lockoutBuckets.entries()) {
      if (v.lockedUntilMs > 0 && v.lockedUntilMs <= nowMs) lockoutBuckets.delete(k);
    }
  }
  return false;
}

export function clearLockout(key: string): void {
  lockoutBuckets.delete(key);
}

const rateBuckets = new Map<string, number[]>();
export function createRateLimiter(
  maxRequests: number,
  windowMs: number,
  keyFn?: (req: Request) => string,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = keyFn ? keyFn(req) : `${req.ip || 'unknown'}:${req.baseUrl || req.path}`;
    const now = Date.now();
    const recent = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please wait before trying again.' });
      return;
    }
    recent.push(now);
    rateBuckets.set(key, recent);
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets.entries()) {
        if (v.every((ts) => now - ts >= windowMs)) rateBuckets.delete(k);
      }
    }
    next();
  };
}

export function logSecurityEvent(input: {
  event: string;
  outcome: 'success' | 'failure' | 'blocked' | 'alert';
  actor?: string;
  tenantId?: string;
  detail?: string;
}): void {
  console.info(
    JSON.stringify({
      type: 'SECURITY_EVENT',
      event: input.event,
      outcome: input.outcome,
      ...(input.actor ? { actor: input.actor.slice(0, 80) } : {}),
      ...(input.tenantId ? { tenantId: input.tenantId.slice(0, 80) } : {}),
      ...(input.detail ? { detail: input.detail.slice(0, 180) } : {}),
      timestamp: new Date().toISOString(),
    }),
  );
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export interface PendingSignupPayload {
  email: string;
  password: string;
  fullName: string;
  issuedAtMs: number;
  expiresAtMs: number;
}

const pendingSignupsByEmail = new Map<string, PendingSignupPayload>();

function getPendingSignupKey(): Buffer {
  const secret =
    process.env.PENDING_SIGNUP_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    EPHEMERAL_SIGNING_SECRET;
  return crypto.createHash('sha256').update(`r360-pending-signup:${secret}`).digest();
}

export function encryptPendingSignup(payload: PendingSignupPayload): string {
  const key = getPendingSignupKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptPendingSignup(
  token: string | undefined,
  nowMs = Date.now(),
): PendingSignupPayload | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const ciphertext = Buffer.from(dataB64, 'base64url');
    if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getPendingSignupKey(), iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as Partial<PendingSignupPayload>;
    if (
      typeof parsed.email !== 'string' ||
      typeof parsed.password !== 'string' ||
      typeof parsed.fullName !== 'string' ||
      typeof parsed.expiresAtMs !== 'number' ||
      nowMs > parsed.expiresAtMs
    ) {
      return null;
    }
    return {
      email: parsed.email.trim().toLowerCase(),
      password: parsed.password,
      fullName: parsed.fullName,
      issuedAtMs: typeof parsed.issuedAtMs === 'number' ? parsed.issuedAtMs : nowMs,
      expiresAtMs: parsed.expiresAtMs,
    };
  } catch {
    return null;
  }
}

export function storePendingSignup(payload: PendingSignupPayload, nowMs = Date.now()): string {
  const normalized = payload.email.trim().toLowerCase();
  const entry: PendingSignupPayload = {
    email: normalized,
    password: payload.password,
    fullName: payload.fullName,
    issuedAtMs: payload.issuedAtMs,
    expiresAtMs: payload.expiresAtMs,
  };
  pendingSignupsByEmail.set(normalized, entry);
  if (pendingSignupsByEmail.size > 5000) {
    for (const [k, v] of pendingSignupsByEmail.entries()) {
      if (nowMs > v.expiresAtMs) pendingSignupsByEmail.delete(k);
    }
  }
  return encryptPendingSignup(entry);
}

export function getPendingSignup(
  email: string,
  cookieToken?: string,
  nowMs = Date.now(),
): PendingSignupPayload | null {
  const normalized = email.trim().toLowerCase();
  const mem = pendingSignupsByEmail.get(normalized);
  if (mem) {
    if (nowMs <= mem.expiresAtMs) return mem;
    pendingSignupsByEmail.delete(normalized);
  }
  const fromCookie = decryptPendingSignup(cookieToken, nowMs);
  if (fromCookie && fromCookie.email === normalized) {
    return fromCookie;
  }
  return null;
}

export function deletePendingSignup(email: string): void {
  pendingSignupsByEmail.delete(email.trim().toLowerCase());
}

