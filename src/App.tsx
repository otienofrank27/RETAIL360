import React, { useCallback, useEffect, useState } from 'react';
import { Building2, Plus } from 'lucide-react';
import { INDUSTRY_LABELS } from '../shared/permissions.ts';
import type {
  AuthEnvironment,
  IndustryType,
  IntegrationStatus,
  TenantRecord,
} from '../shared/types.ts';
import {
  restoreSession,
  signOutSession,
  subscribeAuthState,
  type AuthUser,
} from './lib/authService.ts';
import {
  createBusinessAtomic,
  fetchIntegrationsStatus,
  fetchMyOwnedTenants,
  loadTenantWorkspace,
  syncUserProfile,
  type TenantWorkspaceData,
} from './lib/dataService.ts';
import { AuthFlow } from './components/auth/AuthFlow.tsx';
import { SplashScreen } from './components/SplashScreen.tsx';
import { ThemeProvider, useTheme } from './components/auth/ThemeContext.tsx';
import { BusinessBackOffice } from './components/BusinessBackOffice.tsx';
import { CashierDashboard } from './components/cashier/CashierDashboard.tsx';
import { ForcePasswordChangePage } from './components/auth/pages/ForcePasswordChangePage.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { PosTerminal } from './components/PosTerminal.tsx';
import { CustomerDisplayScreen } from './components/CustomerDisplayScreen.tsx';
import { ReceiptVerifyPage } from './components/receipts/ReceiptVerifyPage.tsx';
import { PlatformSetupPage } from './components/platform/PlatformSetupPage.tsx';
import { PlatformLoginPage } from './components/platform/PlatformLoginPage.tsx';
import { PlatformDashboardPage } from './components/platform/PlatformDashboardPage.tsx';
import {
  btnPrimaryClass,
  btnSecondaryClass,
  EmptyState,
  inputClass,
  labelClass,
  Panel,
} from './components/UiPrimitives.tsx';

function Retail360App() {
  const { resolvedDark, cycleTheme } = useTheme();
  const [authReady, setAuthReady] = useState(false);
  const [supabaseConfigured, setSupabaseConfigured] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [env, setEnv] = useState<AuthEnvironment | null>(null);

  const [myTenants, setMyTenants] = useState<TenantRecord[]>([]);
  const [activeTenant, setActiveTenant] = useState<TenantRecord | null>(null);
  const [workspace, setWorkspace] = useState<TenantWorkspaceData | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationStatus[]>([]);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [newBiz, setNewBiz] = useState({
    name: '',
    industry: 'supermarket' as IndustryType,
    taxRatePercent: 16,
    kraPin: '',
    initialBranchName: 'Main Branch',
    initialBranchCode: 'NBI-001',
    initialBranchCity: 'Nairobi',
  });
  const [creatingBiz, setCreatingBiz] = useState(false);

  const loadUserTenants = useCallback(async () => {
    try {
      await syncUserProfile();
      const [owned, integ] = await Promise.all([
        fetchMyOwnedTenants(),
        fetchIntegrationsStatus(),
      ]);
      setMyTenants(owned);
      setIntegrations(integ);
      if (owned.length > 0) {
        setActiveTenant((prev) => (prev && owned.some((t) => t.id === prev.id) ? prev : owned[0]));
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to initialize session.');
    }
  }, []);

  useEffect(() => {
    let active = true;
    const unsub = subscribeAuthState((nextUser) => {
      if (!active) return;
      setUser(nextUser);
      if (nextUser) {
        void loadUserTenants();
      } else {
        setMyTenants([]);
        setActiveTenant(null);
        setWorkspace(null);
        setWorkspaceError(null);
        setEnv(null);
      }
    });

    restoreSession().then(({ user: restored, configured }) => {
      if (!active) return;
      setSupabaseConfigured(configured);
      setUser(restored);
      setAuthReady(true);
      if (restored) {
        void loadUserTenants();
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [loadUserTenants]);

  const refreshWorkspace = useCallback(
    async (tenantId?: string) => {
      const id = tenantId || activeTenant?.id;
      if (!id) return;
      setLoadingWorkspace(true);
      setWorkspaceError(null);
      try {
        const [ws, owned, integ] = await Promise.all([
          loadTenantWorkspace(id),
          fetchMyOwnedTenants(),
          fetchIntegrationsStatus(),
        ]);
        setWorkspace(ws);
        setMyTenants(owned);
        setIntegrations(integ);
      } catch (err) {
        setWorkspaceError(
          err instanceof Error
            ? err.message
            : 'Could not reach the Supabase database right now. Check your connection and retry.',
        );
      } finally {
        setLoadingWorkspace(false);
      }
    },
    [activeTenant?.id],
  );

  useEffect(() => {
    if (user && activeTenant && (env === 'business_backoffice' || env === 'pos_terminal')) {
      void refreshWorkspace(activeTenant.id);
    }
  }, [user, activeTenant?.id, env, refreshWorkspace]);

  const handleSignOut = async () => {
    await signOutSession();
    setEnv(null);
    setActiveTenant(null);
    setWorkspace(null);
    setMyTenants([]);
  };

  const handleCreateFirstBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingBiz(true);
    setAuthError(null);
    try {
      const { tenant } = await createBusinessAtomic({
        ...newBiz,
        subscriptionTier: 'growth',
      });
      setMyTenants((prev) => [tenant, ...prev]);
      setActiveTenant(tenant);
      await refreshWorkspace(tenant.id);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to register business.');
    } finally {
      setCreatingBiz(false);
    }
  };

  const needsEmailVerification = Boolean(user && !user.emailVerified);

  let content: React.ReactNode;
  if (!authReady) {
    content = null;
  } else if (!user || !env || needsEmailVerification) {
    content = (
      <AuthFlow
        signedInEmail={user?.email || null}
        supabaseConfigured={supabaseConfigured}
        initialEnv="business_backoffice"
        forceVerifyEmail={needsEmailVerification}
        onCompleteAuth={() => {
          setEnv('business_backoffice');
        }}
        onSignOut={handleSignOut}
      />
    );
  } else if (!activeTenant) {
    content = (
      <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] text-[#14263D] dark:text-slate-100 flex items-center justify-center p-6">
        <Panel
          className="max-w-xl w-full"
          title="Register Your First Business"
          subtitle={`Signed in as ${user.email} · Creates an isolated multi-tenant workspace and initial branch`}
        >
          <form onSubmit={handleCreateFirstBusiness} className="space-y-4">
            {authError && <p className="text-xs text-rose-700 dark:text-rose-400">{authError}</p>}
            <div>
              <label className={labelClass}>Business Name</label>
              <input
                required
                minLength={2}
                className={inputClass}
                value={newBiz.name}
                onChange={(e) => setNewBiz({ ...newBiz, name: e.target.value })}
                placeholder="e.g. Rift Valley Supermarket"
              />
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className={labelClass}>Industry Type</label>
                <select
                  className={inputClass}
                  value={newBiz.industry}
                  onChange={(e) => setNewBiz({ ...newBiz, industry: e.target.value as IndustryType })}
                >
                  {Object.entries(INDUSTRY_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass}>Default VAT (%)</label>
                <input
                  type="number"
                  min={0}
                  max={50}
                  step="0.5"
                  className={inputClass}
                  value={newBiz.taxRatePercent}
                  onChange={(e) => setNewBiz({ ...newBiz, taxRatePercent: Number(e.target.value) })}
                />
              </div>
            </div>
            <div className="grid sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <label className={labelClass}>Initial Branch</label>
                <input
                  required
                  className={inputClass}
                  value={newBiz.initialBranchName}
                  onChange={(e) => setNewBiz({ ...newBiz, initialBranchName: e.target.value })}
                />
              </div>
              <div>
                <label className={labelClass}>Code</label>
                <input
                  required
                  className={inputClass}
                  value={newBiz.initialBranchCode}
                  onChange={(e) => setNewBiz({ ...newBiz, initialBranchCode: e.target.value.toUpperCase() })}
                />
              </div>
              <div>
                <label className={labelClass}>City</label>
                <input
                  required
                  className={inputClass}
                  value={newBiz.initialBranchCity}
                  onChange={(e) => setNewBiz({ ...newBiz, initialBranchCity: e.target.value })}
                />
              </div>
            </div>
            <div className="flex items-center justify-between pt-3">
              <button type="button" onClick={() => void handleSignOut()} className={btnSecondaryClass}>
                Sign Out
              </button>
              <button type="submit" disabled={creatingBiz} className={btnPrimaryClass}>
                <Plus className="w-3.5 h-3.5" />
                {creatingBiz ? 'Provisioning...' : 'Create Business Workspace'}
              </button>
            </div>
          </form>
        </Panel>
      </div>
    );
  } else if (activeTenant.status === 'suspended') {
    content = (
      <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] flex items-center justify-center p-6">
        <Panel className="max-w-md w-full">
          <EmptyState
            title="Business Account Suspended"
            description={`${activeTenant.name} is currently suspended. Contact support to restore operations.`}
            action={
              <button type="button" onClick={() => void handleSignOut()} className={btnSecondaryClass}>
                Return to Sign In
              </button>
            }
          />
        </Panel>
      </div>
    );
  } else if (loadingWorkspace && !workspace) {
    content = (
      <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] flex items-center justify-center">
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Building2 className="w-4 h-4" />
          Loading {activeTenant.name}...
        </div>
      </div>
    );
  } else if (!workspace && workspaceError) {
    content = (
      <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] flex items-center justify-center p-6">
        <Panel className="max-w-md w-full">
          <EmptyState
            title="Unable to load workspace"
            description={workspaceError}
            action={
              <div className="flex items-center justify-center gap-2">
                <button type="button" onClick={() => void handleSignOut()} className={btnSecondaryClass}>
                  Sign Out
                </button>
                <button type="button" onClick={() => void refreshWorkspace(activeTenant.id)} className={btnPrimaryClass}>
                  Retry Connection
                </button>
              </div>
            }
          />
        </Panel>
      </div>
    );
  } else if (!workspace) {
    content = null;
  } else if (workspace.mustChangePassword) {
    content = (
      <ForcePasswordChangePage
        email={user.email || ''}
        onCompleted={async () => {
          await refreshWorkspace(activeTenant.id);
        }}
        onSignOut={handleSignOut}
      />
    );
  } else if (env === 'pos_terminal') {
    const currentStaff = workspace.staff.find(
      (s) => s.id === workspace.myStaffId || (s.userId && s.userId === user.id),
    );
    content = (
      <PosTerminal
        tenant={activeTenant}
        workspace={workspace}
        darkMode={resolvedDark}
        onToggleDark={cycleTheme}
        onRefresh={() => refreshWorkspace(activeTenant.id)}
        onBack={() => setEnv('business_backoffice')}
        onOpenBackOffice={() => setEnv('business_backoffice')}
        lockedStaff={workspace.myRole === 'cashier' ? currentStaff : undefined}
      />
    );
  } else if (workspace.myRole === 'cashier') {
    const currentStaff = workspace.staff.find(
      (s) => s.id === workspace.myStaffId || (s.userId && s.userId === user.id),
    );
    if (!currentStaff) {
      content = (
        <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] flex items-center justify-center p-6">
          <Panel className="max-w-md w-full">
            <EmptyState
              title="Cashier Profile Unavailable"
              description="Your login is not linked to an active cashier record for this business. Contact your administrator."
              action={
                <button type="button" onClick={() => void handleSignOut()} className={btnSecondaryClass}>
                  Sign Out
                </button>
              }
            />
          </Panel>
        </div>
      );
    } else {
      content = (
        <CashierDashboard
          tenant={activeTenant}
          workspace={workspace}
          currentStaff={currentStaff}
          userEmail={user.email || ''}
          darkMode={resolvedDark}
          onToggleDark={cycleTheme}
          onOpenPos={() => setEnv('pos_terminal')}
          onRefresh={() => refreshWorkspace(activeTenant.id)}
          onSignOut={handleSignOut}
        />
      );
    }
  } else {
    content = (
      <BusinessBackOffice
        tenant={activeTenant}
        workspace={workspace}
        integrations={integrations}
        userEmail={user.email || ''}
        darkMode={resolvedDark}
        onToggleDark={cycleTheme}
        onRefresh={() => refreshWorkspace(activeTenant.id)}
        onOpenPos={() => setEnv('pos_terminal')}
        onBack={() => setEnv(null)}
        onSignOut={handleSignOut}
      />
    );
  }

  return (
    <>
      {content}
      <SplashScreen ready={authReady} />
    </>
  );
}

export default function App() {
  const [pathname, setPathname] = useState(() =>
    typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') || '/' : '/',
  );

  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname.replace(/\/+$/, '') || '/');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (pathname === '/platform-setup') {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <PlatformSetupPage />
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  if (pathname === '/platform-control/login') {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <PlatformLoginPage />
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  if (pathname === '/platform-control/dashboard' || pathname === '/platform-control') {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <PlatformDashboardPage />
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const verifyToken = params?.get('verify');
  if (verifyToken) {
    return (
      <ErrorBoundary>
        <ThemeProvider>
          <ReceiptVerifyPage token={verifyToken} />
        </ThemeProvider>
      </ErrorBoundary>
    );
  }

  const displayMode = params?.get('display');
  const displayTenant = params?.get('tenant');
  if (displayMode === 'customer' && displayTenant) {
    return (
      <ErrorBoundary>
        <CustomerDisplayScreen tenantId={displayTenant} />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <ThemeProvider>
        <Retail360App />
      </ThemeProvider>
    </ErrorBoundary>
  );
}
