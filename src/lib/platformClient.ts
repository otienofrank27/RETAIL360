export interface PlatformStatusResponse {
  ready: boolean;
  initialized: boolean;
  setupTokenConfigured: boolean;
  migrationRequired?: boolean;
  supabaseMissing?: boolean;
}

export interface PlatformAdminProfile {
  id: string;
  email: string;
  displayName: string;
  role: 'super_admin';
  isInitial: boolean;
  mfaEnabled: boolean;
  lastLoginAt?: string | null;
}

export interface PlatformSessionInfo {
  id: string;
  mfaVerifiedAt?: string;
  expiresAt: string;
}

export interface PlatformOverview {
  totalTenants: number;
  activeTenants: number;
  suspendedTenants: number;
  totalBranches: number;
  totalTerminals: number;
  totalSales: number;
  activeSuperAdminSessions: number;
  failedPlatformLogins24h: number;
  initializationLocked: boolean;
  initializedAt: string | null;
}

export interface PlatformTenantRow {
  id: string;
  name: string;
  industry: string;
  currency: string;
  status: 'active' | 'suspended' | 'pending';
  subscription_tier: string;
  owner_email: string;
  created_at: string;
}

export interface PlatformSessionRow {
  id: string;
  ip_address: string | null;
  user_agent: string | null;
  mfa_verified_at: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoked_reason: string | null;
}

export interface PlatformAuditRow {
  id: string;
  actor_email: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  ip_address: string | null;
  summary: string;
  created_at: string;
}

export interface PlatformLoginAttemptRow {
  id: string;
  email_attempted: string | null;
  ip_address: string | null;
  stage: string;
  outcome: string;
  reason: string | null;
  created_at: string;
}

async function platformFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ ok: boolean; status: number; data?: T; error?: string; code?: string }> {
  try {
    const res = await fetch(path, {
      ...options,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'Retail360',
        ...(options.headers || {}),
      },
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: json,
        error: json.error || `Request failed (${res.status})`,
        code: json.code,
      };
    }
    return { ok: true, status: res.status, data: json };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error reaching Platform Control API.',
    };
  }
}

export function fetchPlatformStatus() {
  return platformFetch<PlatformStatusResponse>('/api/platform/status', { method: 'GET' });
}

export function beginPlatformSetup(payload: {
  setupToken: string;
  email: string;
  displayName: string;
  password: string;
}) {
  return platformFetch<{
    stage: 'mfa_enrollment';
    email: string;
    secretBase32: string;
    otpauthUri: string;
    backupCodes: string[];
    expiresInSeconds: number;
  }>('/api/platform/setup/begin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function completePlatformSetup(totpCode: string) {
  return platformFetch<{
    initialized: boolean;
    admin: PlatformAdminProfile;
    session: PlatformSessionInfo;
  }>('/api/platform/setup/complete', {
    method: 'POST',
    body: JSON.stringify({ totpCode }),
  });
}

export function platformLoginPassword(email: string, password: string) {
  return platformFetch<{ mfaRequired: boolean; expiresInSeconds: number }>(
    '/api/platform/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    },
  );
}

export function platformVerifyMfa(code: string) {
  return platformFetch<{
    authenticated: boolean;
    method: 'totp' | 'backup_code';
    remainingBackupCodes?: number;
    admin: PlatformAdminProfile;
    session: PlatformSessionInfo;
  }>('/api/platform/auth/mfa', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export function fetchPlatformMe() {
  return platformFetch<{
    authenticated: boolean;
    admin: PlatformAdminProfile;
    session: PlatformSessionInfo;
  }>('/api/platform/auth/me', { method: 'GET' });
}

export function platformLogout() {
  return platformFetch<{ loggedOut: boolean }>('/api/platform/auth/logout', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function fetchPlatformOverview() {
  return platformFetch<{ overview: PlatformOverview }>('/api/platform/dashboard/overview');
}

export function fetchPlatformTenants() {
  return platformFetch<{ tenants: PlatformTenantRow[] }>('/api/platform/dashboard/tenants');
}

export function updatePlatformTenantStatus(
  tenantId: string,
  status: 'active' | 'suspended',
  reason?: string,
) {
  return platformFetch<{ tenant: { id: string; name: string; status: string } }>(
    `/api/platform/dashboard/tenants/${encodeURIComponent(tenantId)}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status, reason }),
    },
  );
}

export function fetchPlatformSessions() {
  return platformFetch<{ currentSessionId: string; sessions: PlatformSessionRow[] }>(
    '/api/platform/dashboard/sessions',
  );
}

export function revokePlatformSession(sessionId: string) {
  return platformFetch<{ revoked: boolean; sessionId: string }>(
    `/api/platform/dashboard/sessions/${encodeURIComponent(sessionId)}/revoke`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export function revokeAllPlatformSessions(includeCurrent: boolean) {
  return platformFetch<{ revoked: boolean; includeCurrent: boolean }>(
    '/api/platform/dashboard/sessions/revoke-all',
    { method: 'POST', body: JSON.stringify({ includeCurrent }) },
  );
}

export function fetchPlatformAuditLogs() {
  return platformFetch<{ logs: PlatformAuditRow[] }>('/api/platform/dashboard/audit-logs');
}

export function fetchPlatformLoginAttempts() {
  return platformFetch<{ attempts: PlatformLoginAttemptRow[] }>(
    '/api/platform/dashboard/login-attempts',
  );
}

export function navigatePlatform(path: string, replace = false): void {
  if (typeof window === 'undefined') return;
  if (replace) {
    window.history.replaceState({}, '', path);
  } else {
    window.history.pushState({}, '', path);
  }
  window.dispatchEvent(new PopStateEvent('popstate'));
}
