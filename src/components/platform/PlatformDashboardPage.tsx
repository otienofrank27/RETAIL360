import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Building2,
  ClipboardList,
  KeyRound,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  fetchPlatformAuditLogs,
  fetchPlatformLoginAttempts,
  fetchPlatformMe,
  fetchPlatformOverview,
  fetchPlatformSessions,
  fetchPlatformTenants,
  navigatePlatform,
  platformLogout,
  revokeAllPlatformSessions,
  revokePlatformSession,
  updatePlatformTenantStatus,
  type PlatformAdminProfile,
  type PlatformAuditRow,
  type PlatformLoginAttemptRow,
  type PlatformOverview,
  type PlatformSessionInfo,
  type PlatformSessionRow,
  type PlatformTenantRow,
} from '../../lib/platformClient.ts';
import { Retail360Mark } from '../auth/AuthControls.tsx';
import {
  btnDangerClass,
  btnSecondaryClass,
  EmptyState,
  formatIsoDate,
  KpiStat,
  Panel,
} from '../UiPrimitives.tsx';

type DashTab = 'overview' | 'tenants' | 'sessions' | 'attempts' | 'audit';

export function PlatformDashboardPage() {
  const [admin, setAdmin] = useState<PlatformAdminProfile | null>(null);
  const [session, setSession] = useState<PlatformSessionInfo | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<DashTab>('overview');

  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [tenants, setTenants] = useState<PlatformTenantRow[]>([]);
  const [sessions, setSessions] = useState<PlatformSessionRow[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState('');
  const [attempts, setAttempts] = useState<PlatformLoginAttemptRow[]>([]);
  const [logs, setLogs] = useState<PlatformAuditRow[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const loadData = useCallback(async () => {
    setRefreshing(true);
    try {
      const [ov, tn, ss, at, au] = await Promise.all([
        fetchPlatformOverview(),
        fetchPlatformTenants(),
        fetchPlatformSessions(),
        fetchPlatformLoginAttempts(),
        fetchPlatformAuditLogs(),
      ]);

      if ([ov, tn, ss, at, au].some((r) => r.status === 401 || r.status === 403)) {
        navigatePlatform('/platform-control/login', true);
        return;
      }

      if (ov.data) setOverview(ov.data.overview);
      if (tn.data) setTenants(tn.data.tenants);
      if (ss.data) {
        setSessions(ss.data.sessions);
        setCurrentSessionId(ss.data.currentSessionId);
      }
      if (at.data) setAttempts(at.data.attempts);
      if (au.data) setLogs(au.data.logs);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchPlatformMe().then((res) => {
      if (!active) return;
      if (!res.ok || !res.data?.authenticated) {
        navigatePlatform('/platform-control/login', true);
        return;
      }
      setAdmin(res.data.admin);
      setSession(res.data.session);
      setCheckingAuth(false);
      void loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  const handleSignOut = async () => {
    await platformLogout();
    navigatePlatform('/platform-control/login', true);
  };

  const handleToggleTenant = async (t: PlatformTenantRow) => {
    const nextStatus = t.status === 'suspended' ? 'active' : 'suspended';
    const res = await updatePlatformTenantStatus(
      t.id,
      nextStatus,
      nextStatus === 'suspended' ? 'Suspended from Platform Control' : 'Reactivated from Platform Control',
    );
    if (!res.ok) {
      setFeedback({ tone: 'err', text: res.error || 'Failed to update business status.' });
      return;
    }
    setFeedback({ tone: 'ok', text: `${t.name} is now ${nextStatus}.` });
    await loadData();
  };

  const handleRevokeSession = async (sessionId: string) => {
    const res = await revokePlatformSession(sessionId);
    if (!res.ok) {
      setFeedback({ tone: 'err', text: res.error || 'Failed to revoke session.' });
      return;
    }
    if (sessionId === currentSessionId) {
      navigatePlatform('/platform-control/login', true);
      return;
    }
    setFeedback({ tone: 'ok', text: 'Session revoked immediately.' });
    await loadData();
  };

  const handleRevokeOthers = async () => {
    const res = await revokeAllPlatformSessions(false);
    if (!res.ok) {
      setFeedback({ tone: 'err', text: res.error || 'Failed to revoke other sessions.' });
      return;
    }
    setFeedback({ tone: 'ok', text: 'All other active Super Admin sessions revoked.' });
    await loadData();
  };

  const handleRevokeAll = async () => {
    await revokeAllPlatformSessions(true);
    navigatePlatform('/platform-control/login', true);
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] flex items-center justify-center text-sm text-slate-500">
        Verifying Super Admin authorization...
      </div>
    );
  }

  const navItems: { key: DashTab; label: string; icon: React.FC<{ className?: string }> }[] = [
    { key: 'overview', label: 'Overview', icon: ShieldCheck },
    { key: 'tenants', label: 'Businesses', icon: Building2 },
    { key: 'sessions', label: 'Sessions & Revocation', icon: KeyRound },
    { key: 'attempts', label: 'Login Attempts', icon: Activity },
    { key: 'audit', label: 'Audit Trail', icon: ClipboardList },
  ];

  return (
    <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="sticky top-0 z-30 h-14 px-4 lg:px-8 bg-[#14263D] text-white flex items-center justify-between gap-4 border-b border-slate-800">
        <div className="flex items-center gap-3 min-w-0">
          <Retail360Mark className="h-8 rounded-lg" />
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-tight truncate">
              Retail360 Platform Control
            </p>
            <p className="text-[10px] text-slate-300 uppercase tracking-wider truncate">
              Super Admin Developer Console
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden sm:block text-right">
            <p className="text-xs font-medium leading-tight">{admin?.displayName}</p>
            <p className="text-[11px] text-slate-300 font-mono leading-tight">{admin?.email}</p>
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadData()}
            aria-label="Refresh platform data"
            className="p-1.5 rounded-lg border border-white/20 hover:bg-white/10"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/20 text-xs font-medium hover:bg-white/10"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      <div className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1C2A3B] px-4 lg:px-8">
        <nav className="max-w-7xl mx-auto flex items-center gap-1 overflow-x-auto">
          {navItems.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`inline-flex items-center gap-2 px-3.5 py-3 text-xs font-medium whitespace-nowrap border-b-2 transition-colors ${
                tab === key
                  ? 'border-[#E87935] text-[#14263D] dark:text-white'
                  : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </nav>
      </div>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 lg:px-8 py-6 space-y-5">
        {feedback && (
          <div
            className={`px-4 py-2.5 rounded-lg border text-xs flex items-center justify-between ${
              feedback.tone === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
                : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200'
            }`}
          >
            <span>{feedback.text}</span>
            <button type="button" onClick={() => setFeedback(null)} className="underline ml-4">
              Dismiss
            </button>
          </div>
        )}

        {tab === 'overview' && (
          <div className="space-y-5">
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <KpiStat
                label="Registered Businesses"
                value={String(overview?.totalTenants ?? 0)}
                meta={`${overview?.activeTenants ?? 0} active · ${overview?.suspendedTenants ?? 0} suspended`}
              />
              <KpiStat
                label="Total Branches & Terminals"
                value={`${overview?.totalBranches ?? 0} / ${overview?.totalTerminals ?? 0}`}
                meta={`${overview?.totalSales ?? 0} finalized sales`}
              />
              <KpiStat
                label="Active Super Admin Sessions"
                value={String(overview?.activeSuperAdminSessions ?? 1)}
                meta="MFA-verified HTTP-only cookies"
              />
              <KpiStat
                label="Failed Admin Logins (24h)"
                value={String(overview?.failedPlatformLogins24h ?? 0)}
                meta="Monitored in login attempts log"
              />
            </div>

            <Panel
              title="Security Posture & Initialization Lock"
              subtitle="Verified server-side controls active on Platform Control"
            >
              <dl className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5 text-xs">
                <div>
                  <dt className="text-slate-500">One-Time Setup Route</dt>
                  <dd className="mt-1 font-semibold flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                    <Lock className="w-3.5 h-3.5" />
                    {overview?.initializationLocked ? 'Permanently Locked' : 'Pending Verification'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Initialized At</dt>
                  <dd className="mt-1 font-mono">
                    {overview?.initializedAt ? formatIsoDate(overview.initializedAt) : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">MFA Enforcement</dt>
                  <dd className="mt-1 font-medium text-emerald-700 dark:text-emerald-400">
                    Mandatory (TOTP / Recovery)
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Current Session Expiry</dt>
                  <dd className="mt-1 font-mono">
                    {session?.expiresAt ? formatIsoDate(session.expiresAt) : '—'}
                  </dd>
                </div>
              </dl>
            </Panel>
          </div>
        )}

        {tab === 'tenants' && (
          <Panel
            title="Registered Businesses"
            subtitle="Cross-tenant directory (metadata only; operational secrets remain isolated)"
          >
            {tenants.length === 0 ? (
              <EmptyState title="No businesses registered" description="Independent business signups will appear here." />
            ) : (
              <div className="overflow-x-auto -mx-5 -my-5">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-3 px-4 font-medium">Business</th>
                      <th className="py-3 px-3 font-medium">Owner</th>
                      <th className="py-3 px-3 font-medium">Industry</th>
                      <th className="py-3 px-3 font-medium">Tier</th>
                      <th className="py-3 px-3 font-medium">Status</th>
                      <th className="py-3 px-3 font-medium">Created</th>
                      <th className="py-3 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {tenants.map((t) => (
                      <tr key={t.id}>
                        <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">
                          {t.name}
                          <p className="font-mono text-[10px] font-normal text-slate-500">{t.id}</p>
                        </td>
                        <td className="py-3 px-3 font-mono text-[11px]">{t.owner_email}</td>
                        <td className="py-3 px-3 capitalize">{t.industry.replace(/_/g, ' ')}</td>
                        <td className="py-3 px-3 capitalize">{t.subscription_tier}</td>
                        <td
                          className={`py-3 px-3 font-mono text-[11px] font-semibold ${
                            t.status === 'active'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {t.status}
                        </td>
                        <td className="py-3 px-3 text-slate-500 whitespace-nowrap">
                          {formatIsoDate(t.created_at)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => void handleToggleTenant(t)}
                            className={t.status === 'suspended' ? btnSecondaryClass : btnDangerClass}
                          >
                            {t.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}

        {tab === 'sessions' && (
          <Panel
            title="Active & Recent Super Admin Sessions"
            subtitle="Revoking a session immediately invalidates its server-side hash"
            action={
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => void handleRevokeOthers()} className={btnSecondaryClass}>
                  Revoke Others
                </button>
                <button type="button" onClick={() => void handleRevokeAll()} className={btnDangerClass}>
                  Revoke All
                </button>
              </div>
            }
          >
            {sessions.length === 0 ? (
              <EmptyState title="No sessions recorded" description="Sessions appear after MFA login." />
            ) : (
              <div className="overflow-x-auto -mx-5 -my-5">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-3 px-4 font-medium">Session ID</th>
                      <th className="py-3 px-3 font-medium">IP Address</th>
                      <th className="py-3 px-3 font-medium">Last Seen</th>
                      <th className="py-3 px-3 font-medium">Expires</th>
                      <th className="py-3 px-3 font-medium">State</th>
                      <th className="py-3 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {sessions.map((s) => {
                      const isCurrent = s.id === currentSessionId;
                      const expired = Date.parse(s.expires_at) <= Date.now();
                      const active = !s.revoked_at && !expired;
                      return (
                        <tr key={s.id}>
                          <td className="py-3 px-4 font-mono text-[11px]">
                            {s.id}
                            {isCurrent && (
                              <span className="ml-2 text-[10px] font-sans font-semibold text-[#E87935]">
                                (current)
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-3 font-mono text-[11px]">{s.ip_address || '—'}</td>
                          <td className="py-3 px-3 whitespace-nowrap text-slate-500">
                            {formatIsoDate(s.last_seen_at)}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap text-slate-500">
                            {formatIsoDate(s.expires_at)}
                          </td>
                          <td
                            className={`py-3 px-3 font-mono text-[11px] font-medium ${
                              active ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'
                            }`}
                          >
                            {s.revoked_at ? `revoked (${s.revoked_reason || 'manual'})` : expired ? 'expired' : 'active'}
                          </td>
                          <td className="py-3 px-4 text-right">
                            {active ? (
                              <button
                                type="button"
                                onClick={() => void handleRevokeSession(s.id)}
                                className={btnDangerClass}
                              >
                                Revoke
                              </button>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}

        {tab === 'attempts' && (
          <Panel
            title="Platform Login & Initialization Attempts"
            subtitle="Every setup, password, and MFA authentication attempt"
          >
            {attempts.length === 0 ? (
              <EmptyState title="No attempts logged" description="Authentication telemetry appears here." />
            ) : (
              <div className="overflow-x-auto -mx-5 -my-5">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">Time</th>
                      <th className="py-2.5 px-3 font-medium">Stage</th>
                      <th className="py-2.5 px-3 font-medium">Outcome</th>
                      <th className="py-2.5 px-3 font-medium">Email Attempted</th>
                      <th className="py-2.5 px-3 font-medium">IP</th>
                      <th className="py-2.5 px-4 font-medium">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {attempts.map((a) => (
                      <tr key={a.id}>
                        <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">{formatIsoDate(a.created_at)}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{a.stage}</td>
                        <td
                          className={`py-2.5 px-3 font-mono text-[11px] font-medium ${
                            a.outcome === 'success'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : a.outcome === 'challenge'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {a.outcome}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{a.email_attempted || '—'}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{a.ip_address || '—'}</td>
                        <td className="py-2.5 px-4 text-slate-500">{a.reason || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}

        {tab === 'audit' && (
          <Panel
            title="Platform Audit Trail"
            subtitle="Append-only administrative and security events"
          >
            {logs.length === 0 ? (
              <EmptyState title="No audit events yet" description="Actions are logged automatically." />
            ) : (
              <div className="overflow-x-auto -mx-5 -my-5">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">When</th>
                      <th className="py-2.5 px-3 font-medium">Action</th>
                      <th className="py-2.5 px-3 font-medium">Actor</th>
                      <th className="py-2.5 px-3 font-medium">IP</th>
                      <th className="py-2.5 px-4 font-medium">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {logs.map((l) => (
                      <tr key={l.id}>
                        <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">{formatIsoDate(l.created_at)}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{l.action}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{l.actor_email || 'system'}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{l.ip_address || '—'}</td>
                        <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{l.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}
      </main>
    </div>
  );
}
