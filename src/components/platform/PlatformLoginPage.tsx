import React, { useState } from 'react';
import { ArrowRight, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import {
  navigatePlatform,
  platformLoginPassword,
  platformVerifyMfa,
} from '../../lib/platformClient.ts';
import { AuthLayout } from '../auth/AuthLayout.tsx';
import {
  btnPrimaryClass,
  btnSecondaryClass,
  inputClass,
  labelClass,
} from '../UiPrimitives.tsx';

export function PlatformLoginPage() {
  const [step, setStep] = useState<'password' | 'mfa'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const res = await platformLoginPassword(email.trim(), password);
    setSubmitting(false);
    if (!res.ok || !res.data?.mfaRequired) {
      setError(res.error || 'Invalid credentials or account not authorized.');
      return;
    }
    setPassword('');
    setStep('mfa');
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    const res = await platformVerifyMfa(mfaCode.trim());
    setSubmitting(false);
    if (!res.ok || !res.data?.authenticated) {
      setError(res.error || 'Verification code is invalid or expired.');
      return;
    }
    navigatePlatform('/platform-control/dashboard', true);
  };

  return (
    <AuthLayout>
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#E87935]">
            Platform Control · Restricted Portal
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-[#14263D] dark:text-white">
            {step === 'password' ? 'Super Admin Sign In' : 'Two-Factor Verification'}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            {step === 'password'
              ? 'Authorized system developer access only. Business owner, manager, cashier, and customer accounts cannot sign in here.'
              : 'Enter the 6-digit code from your authenticator app or a single-use recovery code.'}
          </p>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-800 dark:text-rose-200">
            {error}
          </div>
        )}

        {step === 'password' ? (
          <form onSubmit={handlePasswordSubmit} className="space-y-4">
            <div>
              <label className={labelClass}>Super Admin Email</label>
              <input
                type="email"
                required
                autoComplete="username"
                autoFocus
                className={inputClass}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="developer@yourcompany.com"
              />
            </div>

            <div>
              <label className={labelClass}>Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  className={`${inputClass} pl-9`}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className={`${btnPrimaryClass} w-full justify-center py-2.5`}
            >
              {submitting ? 'Verifying...' : 'Continue to MFA'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        ) : (
          <form onSubmit={handleMfaSubmit} className="space-y-4">
            <div>
              <label className={labelClass}>Authenticator or Recovery Code</label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  autoFocus
                  autoComplete="one-time-code"
                  className={`${inputClass} pl-9 font-mono tracking-widest uppercase`}
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value.slice(0, 16))}
                  placeholder="123456 or XXXX-XXXX"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || mfaCode.trim().length < 6}
              className={`${btnPrimaryClass} w-full justify-center py-2.5`}
            >
              <ShieldCheck className="w-4 h-4" />
              {submitting ? 'Authenticating...' : 'Verify & Open Dashboard'}
            </button>

            <button
              type="button"
              onClick={() => {
                setStep('password');
                setMfaCode('');
                setError(null);
              }}
              className={`${btnSecondaryClass} w-full justify-center`}
            >
              Back to Password
            </button>
          </form>
        )}

        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 flex items-center justify-between">
          <span>Business portal?</span>
          <button
            type="button"
            onClick={() => navigatePlatform('/')}
            className="font-medium text-[#14263D] dark:text-[#E87935] hover:underline"
          >
            Go to Retail360 Login
          </button>
        </div>
      </div>
    </AuthLayout>
  );
}
