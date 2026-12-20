import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

export type OtpPurpose = 'email_verification' | 'password_reset';

export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const RESET_GRANT_TTL_MS = 10 * 60 * 1000;

export interface OtpRecord {
  id: string;
  email: string;
  userId: string | null;
  purpose: OtpPurpose;
  codeSalt: string;
  codeHash: string;
  expiresAt: string;
  attempts: number;
  maxAttempts: number;
  usedAt: string | null;
  invalidatedAt: string | null;
  resetTokenHash: string | null;
  resetTokenExpiresAt: string | null;
  createdAt: string;
}

export interface OtpStore {
  getLatest(email: string, purpose: OtpPurpose): Promise<OtpRecord | null>;
  invalidateActive(email: string, purpose: OtpPurpose, nowIso: string): Promise<void>;
  insert(record: Omit<OtpRecord, 'id'>): Promise<OtpRecord>;
  incrementAttempts(id: string, attempts: number, invalidatedAt: string | null): Promise<void>;
  markUsed(id: string, usedAt: string, resetTokenHash?: string | null, resetTokenExpiresAt?: string | null): Promise<void>;
  findByResetTokenHash(email: string, tokenHash: string): Promise<OtpRecord | null>;
  consumeResetGrant(id: string): Promise<void>;
}

export function generateSixDigitOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(OTP_LENGTH, '0');
}

export function hashOtpCode(code: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(code, salt, 32, { N: 16384, r: 8, p: 1 });
  return { salt, hash: derived.toString('hex') };
}

export function verifyOtpHash(code: string, saltHex: string, expectedHashHex: string): boolean {
  try {
    if (!/^\d{6}$/.test(code)) return false;
    const derived = crypto.scryptSync(code, saltHex, 32, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(expectedHashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function generateResetGrant(): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, tokenHash: hashResetGrant(token) };
}

export function hashResetGrant(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export type IssueOtpResult =
  | {
      ok: true;
      code: string;
      recordId: string;
      expiresAtIso: string;
      expiresInSeconds: number;
      resendCooldownSeconds: number;
    }
  | {
      ok: false;
      reason: 'cooldown';
      retryAfterSeconds: number;
    };

export async function issueOtp(
  store: OtpStore,
  input: {
    email: string;
    userId: string | null;
    purpose: OtpPurpose;
    nowMs?: number;
  },
): Promise<IssueOtpResult> {
  const email = normalizeEmail(input.email);
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const latest = await store.getLatest(email, input.purpose);
  if (latest) {
    const elapsedMs = nowMs - Date.parse(latest.createdAt);
    if (elapsedMs >= 0 && elapsedMs < OTP_RESEND_COOLDOWN_MS) {
      const retryAfterSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsedMs) / 1000);
      return { ok: false, reason: 'cooldown', retryAfterSeconds };
    }
  }

  await store.invalidateActive(email, input.purpose, nowIso);

  const code = generateSixDigitOtp();
  const { salt, hash } = hashOtpCode(code);
  const expiresAtIso = new Date(nowMs + OTP_TTL_MS).toISOString();

  const saved = await store.insert({
    email,
    userId: input.userId,
    purpose: input.purpose,
    codeSalt: salt,
    codeHash: hash,
    expiresAt: expiresAtIso,
    attempts: 0,
    maxAttempts: OTP_MAX_ATTEMPTS,
    usedAt: null,
    invalidatedAt: null,
    resetTokenHash: null,
    resetTokenExpiresAt: null,
    createdAt: nowIso,
  });

  return {
    ok: true,
    code,
    recordId: saved.id,
    expiresAtIso,
    expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    resendCooldownSeconds: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000),
  };
}

export type VerifyOtpResult =
  | { ok: true; record: OtpRecord; resetGrant?: string; resetExpiresInSeconds?: number }
  | { ok: false; reason: 'not_found' | 'expired' | 'invalid' | 'too_many_attempts'; remainingAttempts?: number };

export async function verifyOtp(
  store: OtpStore,
  input: {
    email: string;
    purpose: OtpPurpose;
    code: string;
    nowMs?: number;
  },
): Promise<VerifyOtpResult> {
  const email = normalizeEmail(input.email);
  const cleanedCode = input.code.replace(/\s+/g, '');
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const latest = await store.getLatest(email, input.purpose);
  if (!latest || latest.usedAt || latest.invalidatedAt) {
    return { ok: false, reason: 'not_found' };
  }

  if (nowMs > Date.parse(latest.expiresAt)) {
    await store.incrementAttempts(latest.id, latest.attempts, nowIso);
    return { ok: false, reason: 'expired' };
  }

  if (latest.attempts >= latest.maxAttempts) {
    await store.incrementAttempts(latest.id, latest.attempts, nowIso);
    return { ok: false, reason: 'too_many_attempts', remainingAttempts: 0 };
  }

  const matched = verifyOtpHash(cleanedCode, latest.codeSalt, latest.codeHash);
  if (!matched) {
    const nextAttempts = latest.attempts + 1;
    const lockNow = nextAttempts >= latest.maxAttempts ? nowIso : null;
    await store.incrementAttempts(latest.id, nextAttempts, lockNow);
    if (lockNow) {
      return { ok: false, reason: 'too_many_attempts', remainingAttempts: 0 };
    }
    return {
      ok: false,
      reason: 'invalid',
      remainingAttempts: Math.max(0, latest.maxAttempts - nextAttempts),
    };
  }

  if (input.purpose === 'password_reset') {
    const grant = generateResetGrant();
    const grantExpiresAt = new Date(nowMs + RESET_GRANT_TTL_MS).toISOString();
    await store.markUsed(latest.id, nowIso, grant.tokenHash, grantExpiresAt);
    return {
      ok: true,
      record: { ...latest, usedAt: nowIso },
      resetGrant: grant.token,
      resetExpiresInSeconds: Math.floor(RESET_GRANT_TTL_MS / 1000),
    };
  }

  await store.markUsed(latest.id, nowIso, null, null);
  return { ok: true, record: { ...latest, usedAt: nowIso } };
}

export async function consumeResetGrant(
  store: OtpStore,
  input: { email: string; resetGrant: string; nowMs?: number },
): Promise<{ ok: true; userId: string } | { ok: false; reason: 'invalid' | 'expired' }> {
  const email = normalizeEmail(input.email);
  const nowMs = input.nowMs ?? Date.now();
  const tokenHash = hashResetGrant(input.resetGrant);
  const record = await store.findByResetTokenHash(email, tokenHash);
  if (!record || !record.userId || !record.resetTokenExpiresAt) {
    return { ok: false, reason: 'invalid' };
  }
  if (nowMs > Date.parse(record.resetTokenExpiresAt)) {
    await store.consumeResetGrant(record.id);
    return { ok: false, reason: 'expired' };
  }
  await store.consumeResetGrant(record.id);
  return { ok: true, userId: record.userId };
}

function mapRow(r: Record<string, unknown>): OtpRecord {
  return {
    id: String(r.id),
    email: String(r.email),
    userId: r.user_id ? String(r.user_id) : null,
    purpose: r.purpose as OtpPurpose,
    codeSalt: String(r.code_salt),
    codeHash: String(r.code_hash),
    expiresAt: String(r.expires_at),
    attempts: Number(r.attempts ?? 0),
    maxAttempts: Number(r.max_attempts ?? OTP_MAX_ATTEMPTS),
    usedAt: r.used_at ? String(r.used_at) : null,
    invalidatedAt: r.invalidated_at ? String(r.invalidated_at) : null,
    resetTokenHash: r.reset_token_hash ? String(r.reset_token_hash) : null,
    resetTokenExpiresAt: r.reset_token_expires_at ? String(r.reset_token_expires_at) : null,
    createdAt: String(r.created_at),
  };
}

export function createSupabaseOtpStore(admin: SupabaseClient): OtpStore {
  return {
    async getLatest(email, purpose) {
      const { data, error } = await admin
        .from('email_verification_otps')
        .select('*')
        .eq('email', email)
        .eq('purpose', purpose)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? mapRow(data as Record<string, unknown>) : null;
    },

    async invalidateActive(email, purpose, nowIso) {
      const { error } = await admin
        .from('email_verification_otps')
        .update({ invalidated_at: nowIso })
        .eq('email', email)
        .eq('purpose', purpose)
        .is('used_at', null)
        .is('invalidated_at', null);
      if (error) throw new Error(error.message);
    },

    async insert(record) {
      const { data, error } = await admin
        .from('email_verification_otps')
        .insert({
          email: record.email,
          user_id: record.userId,
          purpose: record.purpose,
          code_salt: record.codeSalt,
          code_hash: record.codeHash,
          expires_at: record.expiresAt,
          attempts: record.attempts,
          max_attempts: record.maxAttempts,
          created_at: record.createdAt,
        })
        .select('*')
        .single();
      if (error || !data) throw new Error(error?.message || 'Unable to store verification code.');
      return mapRow(data as Record<string, unknown>);
    },

    async incrementAttempts(id, attempts, invalidatedAt) {
      const update: Record<string, unknown> = { attempts };
      if (invalidatedAt) update.invalidated_at = invalidatedAt;
      const { error } = await admin.from('email_verification_otps').update(update).eq('id', id);
      if (error) throw new Error(error.message);
    },

    async markUsed(id, usedAt, resetTokenHash = null, resetTokenExpiresAt = null) {
      const { error } = await admin
        .from('email_verification_otps')
        .update({
          used_at: usedAt,
          reset_token_hash: resetTokenHash,
          reset_token_expires_at: resetTokenExpiresAt,
        })
        .eq('id', id);
      if (error) throw new Error(error.message);
    },

    async findByResetTokenHash(email, tokenHash) {
      const { data, error } = await admin
        .from('email_verification_otps')
        .select('*')
        .eq('email', email)
        .eq('purpose', 'password_reset')
        .eq('reset_token_hash', tokenHash)
        .not('used_at', 'is', null)
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? mapRow(data as Record<string, unknown>) : null;
    },

    async consumeResetGrant(id) {
      const { error } = await admin
        .from('email_verification_otps')
        .update({ reset_token_hash: null, reset_token_expires_at: null })
        .eq('id', id);
      if (error) throw new Error(error.message);
    },
  };
}

export function createInMemoryOtpStore(): OtpStore {
  const rows: OtpRecord[] = [];
  return {
    async getLatest(email, purpose) {
      const matching = rows
        .filter((r) => r.email === email && r.purpose === purpose)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return matching[0] ? { ...matching[0] } : null;
    },
    async invalidateActive(email, purpose, nowIso) {
      for (const r of rows) {
        if (r.email === email && r.purpose === purpose && !r.usedAt && !r.invalidatedAt) {
          r.invalidatedAt = nowIso;
        }
      }
    },
    async insert(record) {
      const saved: OtpRecord = { ...record, id: crypto.randomUUID() };
      rows.push(saved);
      return { ...saved };
    },
    async incrementAttempts(id, attempts, invalidatedAt) {
      const row = rows.find((r) => r.id === id);
      if (row) {
        row.attempts = attempts;
        if (invalidatedAt) row.invalidatedAt = invalidatedAt;
      }
    },
    async markUsed(id, usedAt, resetTokenHash = null, resetTokenExpiresAt = null) {
      const row = rows.find((r) => r.id === id);
      if (row) {
        row.usedAt = usedAt;
        row.resetTokenHash = resetTokenHash;
        row.resetTokenExpiresAt = resetTokenExpiresAt;
      }
    },
    async findByResetTokenHash(email, tokenHash) {
      const row = rows.find(
        (r) =>
          r.email === email &&
          r.purpose === 'password_reset' &&
          r.resetTokenHash === tokenHash &&
          Boolean(r.usedAt),
      );
      return row ? { ...row } : null;
    },
    async consumeResetGrant(id) {
      const row = rows.find((r) => r.id === id);
      if (row) {
        row.resetTokenHash = null;
        row.resetTokenExpiresAt = null;
      }
    },
  };
}
