export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
}

export interface SupabaseAuthStatus {
  provider: 'supabase';
  configured: boolean;
  serviceRoleConfigured: boolean;
  otpReady: boolean;
  missingKeys: string[];
  email?: {
    provider: 'resend';
    configured: boolean;
    missingKeys: string[];
  };
}

export type AuthErrorCode =
  | 'invalid_credentials'
  | 'email_not_confirmed'
  | 'expired_invitation'
  | 'expired_verification'
  | 'invalid_otp'
  | 'too_many_attempts'
  | 'resend_cooldown'
  | 'invalid_reset_link'
  | 'unauthorized'
  | 'account_locked'
  | 'network_error'
  | 'email_delivery_failed'
  | 'session_expired'
  | 'account_disabled'
  | 'not_configured'
  | 'email_in_use'
  | 'weak_password'
  | 'unexpected';

export interface FriendlyAuthError {
  code: AuthErrorCode;
  title: string;
  message: string;
  actionHint: string;
}

export class AuthClientError extends Error {
  code: string;
  status: number;
  missingKeys?: string[];
  retryAfterSeconds?: number;
  remainingAttempts?: number;
  email?: string;

  constructor(
    code: string,
    message: string,
    status: number,
    extras?: {
      missingKeys?: string[];
      retryAfterSeconds?: number;
      remainingAttempts?: number;
      email?: string;
    },
  ) {
    super(message);
    this.name = 'AuthClientError';
    this.code = code;
    this.status = status;
    this.missingKeys = extras?.missingKeys;
    this.retryAfterSeconds = extras?.retryAfterSeconds;
    this.remainingAttempts = extras?.remainingAttempts;
    this.email = extras?.email;
  }
}

let currentAccessToken: string | null = null;
let currentUser: AuthUser | null = null;
const authListeners = new Set<(user: AuthUser | null) => void>();

function notifyListeners() {
  for (const listener of authListeners) {
    listener(currentUser);
  }
}

function setSession(user: AuthUser | null, accessToken: string | null) {
  currentUser = user;
  currentAccessToken = accessToken;
  notifyListeners();
}

export function getCurrentUser(): AuthUser | null {
  return currentUser;
}

export function getAccessToken(): string | null {
  return currentAccessToken;
}

export function subscribeAuthState(listener: (user: AuthUser | null) => void): () => void {
  authListeners.add(listener);
  return () => {
    authListeners.delete(listener);
  };
}

export function mapAuthError(err: unknown): FriendlyAuthError {
  const rawCode =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const msg = err instanceof Error ? err.message : '';

  switch (rawCode) {
    case 'SUPABASE_NOT_CONFIGURED':
    case 'OTP_ADMIN_KEY_REQUIRED':
    case 'RESEND_NOT_CONFIGURED':
      return {
        code: 'not_configured',
        title: 'Service setup required',
        message: msg || 'Complete Supabase and Resend setup in AI Studio Secrets.',
        actionHint: 'Check SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY, and RESEND_FROM_EMAIL.',
      };
    case 'invalid_credentials':
      return {
        code: 'invalid_credentials',
        title: 'Invalid credentials',
        message: 'The email address or password you entered did not match an active Retail360 account.',
        actionHint: 'Double-check your credentials or reset your password.',
      };
    case 'email_not_confirmed':
      return {
        code: 'email_not_confirmed',
        title: 'Email verification required',
        message: 'Enter the 6-digit verification code sent to your email before signing in.',
        actionHint: 'Request a fresh verification code if your previous code expired.',
      };
    case 'invalid_otp':
      return {
        code: 'invalid_otp',
        title: 'Incorrect code',
        message: msg || 'The 6-digit code you entered is incorrect.',
        actionHint: 'Check the latest code sent to your email and try again.',
      };
    case 'expired_verification':
      return {
        code: 'expired_verification',
        title: 'Code expired',
        message: msg || 'This 6-digit code has expired.',
        actionHint: 'Click Resend code to receive a fresh 6-digit code.',
      };
    case 'too_many_attempts':
      return {
        code: 'too_many_attempts',
        title: 'Too many incorrect attempts',
        message: msg || 'This verification code has been locked after too many attempts.',
        actionHint: 'Click Resend code to generate a new 6-digit code.',
      };
    case 'resend_cooldown':
      return {
        code: 'resend_cooldown',
        title: 'Please wait before resending',
        message: msg || 'A code was sent recently.',
        actionHint: 'Wait for the cooldown timer to reach zero before requesting another code.',
      };
    case 'email_delivery_failed':
      return {
        code: 'email_delivery_failed',
        title: 'Email delivery failed',
        message: msg || 'Resend could not deliver the verification email.',
        actionHint: 'Verify your RESEND_FROM_EMAIL sender domain and try resending the code.',
      };
    case 'account_locked':
      return {
        code: 'account_locked',
        title: 'Too many attempts',
        message: msg || 'Too many requests were detected for this account.',
        actionHint: 'Wait a minute before retrying.',
      };
    case 'account_disabled':
      return {
        code: 'account_disabled',
        title: 'Account disabled',
        message: 'This Retail360 account has been disabled.',
        actionHint: 'Contact your business owner or support to reactivate access.',
      };
    case 'network_error':
      return {
        code: 'network_error',
        title: 'Network connection failure',
        message: 'We could not reach the Retail360 server.',
        actionHint: 'Check your internet connection and retry.',
      };
    case 'invalid_reset_link':
      return {
        code: 'invalid_reset_link',
        title: 'Reset session expired',
        message: msg || 'Your password reset authorization expired or was already used.',
        actionHint: 'Request a new 6-digit reset code.',
      };
    case 'email_in_use':
      return {
        code: 'email_in_use',
        title: 'Account already exists',
        message: 'An account is already registered with this business email address.',
        actionHint: 'Sign in with your existing account or reset your password.',
      };
    case 'weak_password':
      return {
        code: 'weak_password',
        title: 'Password is too weak',
        message: msg || 'Please choose a stronger password with at least 10 characters, mixed case, number, and symbol.',
        actionHint: 'Use the password strength checklist below the input.',
      };
    default:
      return {
        code: 'unexpected',
        title: 'Authentication error',
        message: msg || 'An unexpected error interrupted authentication.',
        actionHint: 'Try again or return to the sign-in screen.',
      };
  }
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function getAuthStatus(): Promise<SupabaseAuthStatus> {
  const res = await fetch('/api/auth/status');
  const data = await parseJsonSafe(res);
  return {
    provider: 'supabase',
    configured: Boolean(data.configured),
    serviceRoleConfigured: Boolean(data.serviceRoleConfigured),
    otpReady: Boolean(data.otpReady),
    missingKeys: Array.isArray(data.missingKeys) ? data.missingKeys.map(String) : [],
    email: data.email as SupabaseAuthStatus['email'],
  };
}

export async function restoreSession(): Promise<{ user: AuthUser | null; configured: boolean }> {
  try {
    const status = await getAuthStatus();
    if (!status.configured) {
      setSession(null, null);
      return { user: null, configured: false };
    }
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'Retail360' },
    });
    if (!res.ok) {
      setSession(null, null);
      return { user: null, configured: true };
    }
    const data = await parseJsonSafe(res);
    const user = (data.user as AuthUser | null) || null;
    const token = typeof data.accessToken === 'string' ? data.accessToken : null;
    setSession(user, token);
    return { user, configured: true };
  } catch {
    setSession(null, null);
    return { user: null, configured: true };
  }
}

export async function authenticatedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const buildHeaders = (token: string | null) => {
    const headers = new Headers(init.headers);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return headers;
  };

  let res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: buildHeaders(currentAccessToken),
  });

  if (res.status === 401 && currentAccessToken) {
    const refreshed = await restoreSession();
    if (refreshed.user && currentAccessToken) {
      res = await fetch(url, {
        ...init,
        credentials: 'include',
        headers: buildHeaders(currentAccessToken),
      });
    }
  }
  return res;
}

export async function logAuthEvent(
  event: string,
  outcome: 'success' | 'failure' | 'challenge',
  portal: 'platform_admin' | 'business_backoffice' | 'pos_terminal' | 'auth',
): Promise<void> {
  try {
    await fetch('/api/auth/event-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, outcome, portal }),
    });
  } catch {
  }
}

function throwFromResponse(data: Record<string, unknown>, fallbackMsg: string, status: number): never {
  throw new AuthClientError(String(data.code || 'unexpected'), String(data.error || fallbackMsg), status, {
    missingKeys: Array.isArray(data.missingKeys) ? data.missingKeys.map(String) : undefined,
    retryAfterSeconds: typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined,
    remainingAttempts: typeof data.remainingAttempts === 'number' ? data.remainingAttempts : undefined,
    email: typeof data.email === 'string' ? data.email : undefined,
  });
}

export async function signInWithEmail(email: string, password: string, rememberMe: boolean): Promise<AuthUser> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password, rememberMe }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throwFromResponse(data, 'Unable to sign in.', res.status);
  }
  const user = data.user as AuthUser;
  const token = typeof data.accessToken === 'string' ? data.accessToken : null;
  setSession(user, token);
  return user;
}

export async function registerWithEmail(input: {
  email: string;
  password: string;
  fullName: string;
}): Promise<{
  user: AuthUser | null;
  pendingEmail: string;
  accountCreated: boolean;
  needsVerification: boolean;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
}> {
  const res = await fetch('/api/auth/signup', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: input.email.trim(),
      password: input.password,
      fullName: input.fullName.trim(),
    }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throwFromResponse(data, 'Unable to start account verification.', res.status);
  }
  return {
    user: (data.user as AuthUser | null) ?? null,
    pendingEmail: typeof data.pendingEmail === 'string' ? data.pendingEmail : input.email.trim().toLowerCase(),
    accountCreated: Boolean(data.accountCreated),
    needsVerification: Boolean(data.needsVerification),
    expiresInSeconds: typeof data.expiresInSeconds === 'number' ? data.expiresInSeconds : 600,
    resendCooldownSeconds: typeof data.resendCooldownSeconds === 'number' ? data.resendCooldownSeconds : 60,
  };
}

export async function signOutSession(): Promise<void> {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-Requested-With': 'Retail360',
        ...(currentAccessToken ? { Authorization: `Bearer ${currentAccessToken}` } : {}),
      },
    });
  } finally {
    setSession(null, null);
  }
}

export async function sendPasswordRecovery(email: string): Promise<{
  expiresInSeconds: number;
  resendCooldownSeconds: number;
}> {
  const res = await fetch('/api/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim() }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throwFromResponse(data, 'Unable to send password reset code.', res.status);
  }
  return {
    expiresInSeconds: typeof data.expiresInSeconds === 'number' ? data.expiresInSeconds : 600,
    resendCooldownSeconds: typeof data.resendCooldownSeconds === 'number' ? data.resendCooldownSeconds : 60,
  };
}

export async function resendVerification(email: string): Promise<{
  expiresInSeconds: number;
  resendCooldownSeconds: number;
}> {
  const res = await fetch('/api/auth/resend-verification', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim() }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throwFromResponse(data, 'Unable to resend verification code.', res.status);
  }
  return {
    expiresInSeconds: typeof data.expiresInSeconds === 'number' ? data.expiresInSeconds : 600,
    resendCooldownSeconds: typeof data.resendCooldownSeconds === 'number' ? data.resendCooldownSeconds : 60,
  };
}

export async function verifyEmailOtp(email: string, code: string): Promise<{ user: AuthUser; message: string }> {
  const res = await fetch('/api/auth/verify-otp', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), code: code.trim() }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throwFromResponse(data, 'Verification code invalid or expired.', res.status);
  }
  return {
    user: data.user as AuthUser,
    message: typeof data.message === 'string' ? data.message : 'Email verified successfully.',
  };
}

export async function verifyPasswordResetOtp(
  email: string,
  code: string,
): Promise<{ resetGrant: string; expiresInSeconds: number }> {
  const res = await fetch('/api/auth/verify-reset-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), code: code.trim() }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throwFromResponse(data, 'Reset code invalid or expired.', res.status);
  }
  return {
    resetGrant: String(data.resetGrant || ''),
    expiresInSeconds: typeof data.expiresInSeconds === 'number' ? data.expiresInSeconds : 600,
  };
}

export async function completePasswordReset(
  input: { email: string; resetGrant: string },
  newPassword: string,
): Promise<void> {
  const res = await fetch('/api/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: input.email.trim(),
      resetGrant: input.resetGrant,
      newPassword,
    }),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throwFromResponse(data, 'Unable to update password.', res.status);
  }
}

export async function setupTotp2FA(email?: string): Promise<{
  secretBase32: string;
  otpauthUri: string;
  backupCodes: string[];
}> {
  const res = await authenticatedFetch('/api/auth/2fa/setup', {
    method: 'POST',
    body: JSON.stringify(email ? { email } : {}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Could not initialize 2FA setup.');
  return data;
}

export async function verifyTotp2FA(payload: {
  code: string;
}): Promise<{ verified: boolean; method?: string; error?: string }> {
  const res = await authenticatedFetch('/api/auth/2fa/verify', {
    method: 'POST',
    body: JSON.stringify({ code: payload.code }),
  });
  return res.json();
}

export interface InspectedInvitation {
  tenantId: string;
  businessName: string;
  inviterOrg: string;
  email: string;
  role: string;
  branchName?: string;
  fullName?: string;
  employeeCode?: string;
  expiresAtIso: string;
}

export async function inspectStaffInvitation(token: string): Promise<
  | { valid: true; invitation: InspectedInvitation }
  | { valid: false; reason: 'expired_invitation' | 'invalid_reset_link' | 'invalid_token'; error: string }
> {
  const res = await fetch('/api/auth/staff-invite/inspect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  return res.json();
}

export async function acceptStaffInvitation(input: {
  token: string;
  password: string;
  pin?: string;
}): Promise<{ accepted: boolean; email: string; message: string }> {
  const res = await fetch('/api/auth/staff-invite/accept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throwFromResponse(data, 'Unable to accept staff invitation.', res.status);
  }
  return {
    accepted: Boolean(data.accepted),
    email: String(data.email || ''),
    message: typeof data.message === 'string'
      ? data.message
      : 'Your account is active. Sign in with the password you just created.',
  };
}

export function maskEmailAddress(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return email;
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}${'*'.repeat(Math.max(2, local.length - visible.length))}@${domain}`;
}

export function evaluatePasswordStrength(password: string): {
  score: number;
  label: 'Weak' | 'Fair' | 'Strong' | 'Very strong';
  checks: {
    length: boolean;
    upper: boolean;
    lower: boolean;
    number: boolean;
    symbol: boolean;
  };
} {
  const checks = {
    length: password.length >= 10,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /\d/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password),
  };
  const score = Object.values(checks).filter(Boolean).length;
  const label = score <= 2 ? 'Weak' : score === 3 ? 'Fair' : score === 4 ? 'Strong' : 'Very strong';
  return { score, label, checks };
}
