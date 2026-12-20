import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  beginPlatformSetup,
  completePlatformSetup,
  fetchPlatformStatus,
  navigatePlatform,
  type PlatformStatusResponse,
} from '../../lib/platformClient.ts';
import { AuthLayout } from '../auth/AuthLayout.tsx';
import { ReceiptQrCode } from '../receipts/ReceiptQrCode.tsx';
import {
  btnPrimaryClass,
  btnSecondaryClass,
  inputClass,
  labelClass,
} from '../UiPrimitives.tsx';

export function PlatformSetupPage() {
  const [status, setStatus] = useState<PlatformStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState<'credentials' | 'mfa'>('credentials');

  const [setupToken, setSetupToken] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [mfaSecret, setMfaSecret] = useState('');
  const [otpauthUri, setOtpauthUri] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [savedCodesAck, setSavedCodesAck] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchPlatformStatus().then((res) => {
      if (!active) return;
      setStatus(
        res.data || {
          ready: false,
          initialized: true,
          setupTokenConfigured: false,
        },
      );
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const checks = useMemo(
    () => [
      { label: 'At least 12 characters', ok: password.length >= 12 },
      { label: 'Uppercase letter', ok: /[A-Z]/.test(password) },
      { label: 'Lowercase letter', ok: /[a-z]/.test(password) },
      { label: 'Number', ok: /\d/.test(password) },
      { label: 'Special symbol', ok: /[^A-Za-z0-9]/.test(password) },
    ],
    [password],
  );
  const allPasswordOk = checks.every((c) => c.ok);

  const handleBegin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!allPasswordOk) {
      setError('Password does not meet all Super Admin security requirements.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    const res = await beginPlatformSetup({
      setupToken: setupToken.trim(),
      email: email.trim(),
      displayName: displayName.trim(),
      password,
    });
    setSubmitting(false);
    if (!res.ok || !res.data) {
      setError(res.error || 'Unable to begin initialization.');
      if (res.code === 'ALREADY_INITIALIZED') {
        setStatus((prev) => ({
          ready: true,
          initialized: true,
          setupTokenConfigured: false,
          ...(prev ? { migrationRequired: prev.migrationRequired } : {}),
        }));
      }
      return;
    }
    setMfaSecret(res.data.secretBase32);
    setOtpauthUri(res.data.otpauthUri);
    setBackupCodes(res.data.backupCodes);
    setSetupToken('');
    setPassword('');
    setConfirmPassword('');
    setStep('mfa');
  };

  const handleComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!savedCodesAck) {
      setError('Confirm that you have saved your single-use recovery codes before continuing.');
      return;
    }
    setSubmitting(true);
    const res = await completePlatformSetup(totpCode.replace(/\D/g, ''));
    setSubmitting(false);
    if (!res.ok || !res.data?.initialized) {
      setError(res.error || 'Unable to complete Super Admin initialization.');
      if (res.code === 'ALREADY_INITIALIZED') {
        setStatus({ ready: true, initialized: true, setupTokenConfigured: false });
      }
      return;
    }
    navigatePlatform('/platform-control/dashboard', true);
  };

  return (
    <AuthLayout>
      <div className="w-full max-w-md space-y-6">
        {loading ? (
          <div className="py-16 text-center text-sm text-slate-500">
            Checking initialization status...
          </div>
        ) : !status?.ready ? (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h1 className="text-base font-semibold text-[#14263D] dark:text-white">
                  Platform Setup Prerequisites Required
                </h1>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {status?.migrationRequired
                    ? 'Apply supabase/migrations/006_platform_super_admin.sql in your Supabase SQL Editor before initializing the Super Admin account.'
                    : 'Configure SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY in server Secrets to enable database-locked initialization.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigatePlatform('/')}
              className={btnSecondaryClass}
            >
              Return to Retail360
            </button>
          </div>
        ) : status.initialized ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1C2A3B] p-6 space-y-4">
            <div className="flex items-start gap-3">
              <Lock className="w-5 h-5 text-[#14263D] dark:text-[#E87935] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h1 className="text-lg font-semibold text-[#14263D] dark:text-white">
                  Initialization Permanently Closed
                </h1>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  The initial Super Admin account has already been claimed and the one-time setup
                  credential has been permanently invalidated. Public account initialization is disabled.
                </p>
              </div>
            </div>
            <div className="pt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => navigatePlatform('/platform-control/login')}
                className={btnPrimaryClass}
              >
                Go to Platform Control Login
              </button>
              <button
                type="button"
                onClick={() => navigatePlatform('/')}
                className={btnSecondaryClass}
              >
                Business Sign In
              </button>
            </div>
          </div>
        ) : step === 'credentials' ? (
          <div className="space-y-5">
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#E87935]">
                One-Time Developer Initialization
              </p>
              <h1 className="text-2xl font-bold tracking-tight text-[#14263D] dark:text-white">
                Claim Super Admin Account
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                This route is permanently locked immediately after the first Super Admin account
                completes MFA enrollment.
              </p>
            </div>

            {!status.setupTokenConfigured && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3.5 text-xs text-amber-900 dark:text-amber-200">
                Set a unique server secret named <span className="font-mono font-semibold">PLATFORM_SETUP_TOKEN</span> (minimum 24 characters) in your server Secrets before submitting this form.
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-800 dark:text-rose-200">
                {error}
              </div>
            )}

            <form onSubmit={handleBegin} className="space-y-4">
              <div>
                <label className={labelClass}>One-Time Initialization Credential</label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    minLength={24}
                    autoComplete="off"
                    className={`${inputClass} pl-9 font-mono`}
                    value={setupToken}
                    onChange={(e) => setSetupToken(e.target.value)}
                    placeholder="Enter server-configured PLATFORM_SETUP_TOKEN"
                  />
                </div>
              </div>

              <div>
                <label className={labelClass}>Developer Full Name</label>
                <input
                  type="text"
                  required
                  minLength={2}
                  className={inputClass}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="System Administrator"
                />
              </div>

              <div>
                <label className={labelClass}>Super Admin Email</label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  className={inputClass}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="developer@yourcompany.com"
                />
              </div>

              <div>
                <label className={labelClass}>Password</label>
                <input
                  type="password"
                  required
                  autoComplete="new-password"
                  className={inputClass}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 12 characters"
                />
                <ul className="mt-2 grid grid-cols-2 gap-1 text-[11px]">
                  {checks.map((c) => (
                    <li
                      key={c.label}
                      className={
                        c.ok
                          ? 'text-emerald-700 dark:text-emerald-400 flex items-center gap-1'
                          : 'text-slate-400 flex items-center gap-1'
                      }
                    >
                      <Check className="w-3 h-3 shrink-0" />
                      {c.label}
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <label className={labelClass}>Confirm Password</label>
                <input
                  type="password"
                  required
                  autoComplete="new-password"
                  className={inputClass}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || !status.setupTokenConfigured}
                className={`${btnPrimaryClass} w-full justify-center py-2.5`}
              >
                <ShieldCheck className="w-4 h-4" />
                {submitting ? 'Validating Credential...' : 'Continue to Mandatory MFA Setup'}
              </button>
            </form>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#E87935]">
                Step 2 of 2 · Mandatory MFA Enrollment
              </p>
              <h1 className="text-xl font-bold tracking-tight text-[#14263D] dark:text-white">
                Enroll Authenticator App
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Scan this QR code in Google Authenticator, 1Password, or Authy, then save your
                recovery codes and verify a live 6-digit code to finalize initialization.
              </p>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-800 dark:text-rose-200">
                {error}
              </div>
            )}

            <div className="flex flex-col items-center p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white">
              <ReceiptQrCode value={otpauthUri} size={172} />
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-slate-500">Manual setup key</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-xs break-all select-all">
                  {mfaSecret}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(mfaSecret);
                    setCopiedSecret(true);
                    setTimeout(() => setCopiedSecret(false), 1800);
                  }}
                  className={btnSecondaryClass}
                >
                  {copiedSecret ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div className="space-y-2 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Single-Use Recovery Codes
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(backupCodes.join('\n'));
                    setCopiedCodes(true);
                    setTimeout(() => setCopiedCodes(false), 1800);
                  }}
                  className="text-[11px] font-medium text-[#14263D] dark:text-[#E87935] hover:underline"
                >
                  {copiedCodes ? 'Copied' : 'Copy all'}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5 font-mono text-xs text-slate-700 dark:text-slate-300">
                {backupCodes.map((code) => (
                  <span
                    key={code}
                    className="px-2 py-1 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-center"
                  >
                    {code}
                  </span>
                ))}
              </div>
              <label className="flex items-start gap-2 pt-1 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={savedCodesAck}
                  onChange={(e) => setSavedCodesAck(e.target.checked)}
                  className="mt-0.5"
                />
                <span>I have stored these recovery codes securely offline.</span>
              </label>
            </div>

            <form onSubmit={handleComplete} className="space-y-4">
              <div>
                <label className={labelClass}>6-Digit Authenticator Code</label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={6}
                  pattern="\d{6}"
                  autoFocus
                  className={`${inputClass} font-mono text-center tracking-[0.35em] text-lg`}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                />
              </div>
              <button
                type="submit"
                disabled={submitting || totpCode.length !== 6 || !savedCodesAck}
                className={`${btnPrimaryClass} w-full justify-center py-2.5`}
              >
                <Lock className="w-4 h-4" />
                {submitting ? 'Claiming Account...' : 'Verify MFA & Permanently Lock Setup'}
              </button>
            </form>
          </div>
        )}
      </div>
    </AuthLayout>
  );
}
