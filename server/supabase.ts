import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Request, Response } from 'express';

export interface SupabaseConfigStatus {
  configured: boolean;
  missingKeys: string[];
}

export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  const missingKeys: string[] = [];
  if (!process.env.SUPABASE_URL?.trim()) missingKeys.push('SUPABASE_URL');
  if (!process.env.SUPABASE_ANON_KEY?.trim()) missingKeys.push('SUPABASE_ANON_KEY');
  return {
    configured: missingKeys.length === 0,
    missingKeys,
  };
}

function getSupabaseCreds(): { url: string; anonKey: string } {
  const url = process.env.SUPABASE_URL?.trim() || '';
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim() || '';
  if (!url || !anonKey) {
    throw new Error('SUPABASE_NOT_CONFIGURED');
  }
  return { url, anonKey };
}

export function createAnonClient(): SupabaseClient {
  const { url, anonKey } = getSupabaseCreds();
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function createUserClient(accessToken: string): SupabaseClient {
  const { url, anonKey } = getSupabaseCreds();
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}

export function createAdminClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim() || '';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function sendSupabaseUnconfigured(res: Response): void {
  const status = getSupabaseConfigStatus();
  res.status(503).json({
    code: 'SUPABASE_NOT_CONFIGURED',
    error: 'Supabase is not configured yet. Add SUPABASE_URL and SUPABASE_ANON_KEY in AI Studio Secrets to enable login, signup, and database access.',
    missingKeys: status.missingKeys,
  });
}

export const REFRESH_COOKIE_NAME = 'r360_rt';
export const PENDING_SIGNUP_COOKIE_NAME = 'r360_ps';
const REMEMBER_COOKIE_NAME = 'r360_rm';

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function setRefreshCookies(res: Response, refreshToken: string, rememberMe: boolean): void {
  const maxAgePart = rememberMe ? '; Max-Age=2592000' : '';
  const baseAttrs = '; Path=/api/auth; HttpOnly; Secure; SameSite=None; Partitioned';
  res.setHeader('Set-Cookie', [
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(refreshToken)}${maxAgePart}${baseAttrs}`,
    `${REMEMBER_COOKIE_NAME}=${rememberMe ? '1' : '0'}${maxAgePart}${baseAttrs}`,
  ]);
}

export function clearRefreshCookies(res: Response): void {
  const attrs = '; Path=/api/auth; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0';
  res.setHeader('Set-Cookie', [
    `${REFRESH_COOKIE_NAME}=${attrs}`,
    `${REMEMBER_COOKIE_NAME}=${attrs}`,
  ]);
}

export function setPendingSignupCookie(res: Response, encryptedToken: string, maxAgeSeconds = 900): void {
  const attrs = `; Path=/api/auth; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAgeSeconds}`;
  res.append('Set-Cookie', `${PENDING_SIGNUP_COOKIE_NAME}=${encodeURIComponent(encryptedToken)}${attrs}`);
}

export function clearPendingSignupCookie(res: Response): void {
  const attrs = '; Path=/api/auth; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0';
  res.append('Set-Cookie', `${PENDING_SIGNUP_COOKIE_NAME}=${attrs}`);
}

export function verifyCookieCsrf(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'Retail360') {
    return true;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '')
    .toString()
    .split(',')[0]
    .trim();
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function serializeAuthUser(user: {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown> | null;
}) {
  const metaName =
    typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name.trim()
      ? user.user_metadata.full_name.trim()
      : '';
  return {
    id: user.id,
    email: user.email || '',
    displayName: metaName || (user.email ? user.email.split('@')[0] : 'Retail360 User'),
    emailVerified: Boolean(user.email_confirmed_at),
  };
}
