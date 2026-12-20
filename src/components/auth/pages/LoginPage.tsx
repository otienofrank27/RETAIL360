import React, { useEffect, useState } from 'react';
import type { AuthEnvironment } from '../../../../shared/types.ts';
import {
  AuthClientError,
  logAuthEvent,
  mapAuthError,
  signInWithEmail,
  type FriendlyAuthError,
} from '../../../lib/authService.ts';
import {
  AuthButton,
  AuthCard,
  AuthHeader,
  AuthInput,
  FormError,
  PasswordInput,
  SuccessNotification,
} from '../AuthControls.tsx';

interface LoginPageProps {
  defaultEnv: AuthEnvironment;
  signedInEmail: string | null;
  initialEmail?: string;
  successNotice?: string | null;
  supabaseConfigured?: boolean;
  onAuthenticated: (env: AuthEnvironment) => void;
  onNeedsVerification: (email: string) => void;
  onNavigate: (page: 'signup' | 'forgot' | 'invite' | 'error', err?: FriendlyAuthError) => void;
  onSignOut: () => Promise<void>;
}

export function LoginPage({
  defaultEnv,
  signedInEmail,
  initialEmail = '',
  successNotice = null,
  supabaseConfigured = true,
  onAuthenticated,
  onNeedsVerification,
  onNavigate,
  onSignOut,
}: LoginPageProps) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initialEmail) setEmail(initialEmail);
  }, [initialEmail]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: { email?: string; password?: string } = {};
    if (!email.trim()) errs.email = 'Enter your email address.';
    else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      errs.email = 'Enter a valid email address.';
    }
    if (!password) errs.password = 'Enter your password.';
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setBusy(true);
    setFormError(null);
    try {
      await signInWithEmail(email, password, rememberMe);
      await logAuthEvent('password_login', 'success', defaultEnv);
      onAuthenticated(defaultEnv);
    } catch (err) {
      await logAuthEvent('password_login', 'failure', defaultEnv);
      if (err instanceof AuthClientError && err.code === 'email_not_confirmed') {
        onNeedsVerification(err.email || email.trim());
        return;
      }
      const mapped = mapAuthError(err);
      if (mapped.code === 'account_locked' || mapped.code === 'account_disabled') {
        onNavigate('error', mapped);
      } else {
        setFormError(`${mapped.message} ${mapped.actionHint}`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard>
      <AuthHeader heading="Sign in" description="Access your business workspace." />

      {!supabaseConfigured && (
        <div className="mb-5 p-3.5 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 space-y-1">
          <p className="font-semibold">Connect Supabase and Resend</p>
          <p>
            Configure <span className="font-mono">SUPABASE_URL</span>,{' '}
            <span className="font-mono">SUPABASE_ANON_KEY</span>,{' '}
            <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span>,{' '}
            <span className="font-mono">RESEND_API_KEY</span>, and{' '}
            <span className="font-mono">RESEND_FROM_EMAIL</span> in Secrets, then run the migrations in{' '}
            <span className="font-mono">supabase/migrations/</span>.
          </p>
        </div>
      )}

      {successNotice && (
        <div className="mb-5">
          <SuccessNotification message={successNotice} />
        </div>
      )}

      {signedInEmail && (
        <div className="mb-5 p-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-[#F5F6F8] dark:bg-[#1C2A3B] space-y-2.5">
          <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
            Signed in as <span className="font-semibold text-[#14263D] dark:text-white">{signedInEmail}</span>
          </p>
          <div className="flex gap-2">
            <AuthButton
              type="button"
              variant="navy"
              className="h-9 text-xs"
              onClick={() => onAuthenticated(defaultEnv)}
            >
              Continue
            </AuthButton>
            <AuthButton
              type="button"
              variant="secondary"
              className="h-9 text-xs w-auto px-3.5"
              onClick={() => void onSignOut()}
            >
              Switch
            </AuthButton>
          </div>
        </div>
      )}

      {formError && (
        <div className="mb-5">
          <FormError message={formError} />
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <AuthInput
          label="Email"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fieldErrors.email}
          placeholder="you@company.com"
        />

        <PasswordInput
          label="Password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fieldErrors.password}
          placeholder="Enter password"
        />

        <div className="flex items-center justify-between gap-4 pt-0.5">
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-[#14263D] focus:ring-[#E87935]"
            />
            Remember me
          </label>
          <button
            type="button"
            onClick={() => onNavigate('forgot')}
            className="text-xs font-medium text-[#E87935] hover:text-[#D56724] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E87935] rounded"
          >
            Forgot password?
          </button>
        </div>

        <AuthButton type="submit" variant="navy" loading={busy} disabled={busy}>
          Sign in
        </AuthButton>
      </form>

      <div className="mt-7 pt-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <button
          type="button"
          onClick={() => onNavigate('signup')}
          className="font-semibold text-[#14263D] dark:text-white hover:text-[#E87935] dark:hover:text-[#E87935] transition-colors"
        >
          Create account
        </button>
        <button
          type="button"
          onClick={() => onNavigate('invite')}
          className="font-medium text-slate-500 dark:text-slate-400 hover:text-[#14263D] dark:hover:text-white transition-colors"
        >
          Staff invite
        </button>
      </div>
    </AuthCard>
  );
}
