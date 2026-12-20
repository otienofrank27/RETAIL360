import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Clock } from 'lucide-react';
import {
  AuthClientError,
  completePasswordReset,
  evaluatePasswordStrength,
  mapAuthError,
  sendPasswordRecovery,
  verifyPasswordResetOtp,
} from '../../../lib/authService.ts';
import {
  AuthButton,
  AuthCard,
  AuthHeader,
  FormError,
  OTPInput,
  PasswordInput,
  PasswordStrengthIndicator,
  SuccessNotification,
} from '../AuthControls.tsx';

interface ResetPasswordPageProps {
  email: string;
  initialExpiresSeconds?: number;
  initialCooldownSeconds?: number;
  onSuccessToLogin: () => void;
  onChangeEmail: () => void;
}

function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function ResetPasswordPage({
  email,
  initialExpiresSeconds = 600,
  initialCooldownSeconds = 60,
  onSuccessToLogin,
  onChangeEmail,
}: ResetPasswordPageProps) {
  const [step, setStep] = useState<'otp' | 'password' | 'done'>('otp');
  const [code, setCode] = useState('');
  const [resetGrant, setResetGrant] = useState('');
  const [expiresIn, setExpiresIn] = useState(initialExpiresSeconds);
  const [cooldown, setCooldown] = useState(initialCooldownSeconds);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => {
      setExpiresIn((prev) => Math.max(0, prev - 1));
      setCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const isExpired = expiresIn <= 0;

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = code.replace(/\D/g, '');
    if (cleaned.length !== 6) {
      setError('Enter all 6 digits from your password reset email.');
      return;
    }
    if (isExpired) {
      setError('This reset code has expired. Click Resend code to receive a new one.');
      return;
    }
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await verifyPasswordResetOtp(email, cleaned);
      setResetGrant(res.resetGrant);
      setStep('password');
    } catch (err) {
      const mapped = mapAuthError(err);
      setError(`${mapped.message} ${mapped.actionHint}`);
      if (err instanceof AuthClientError && err.code === 'too_many_attempts') {
        setCode('');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || !email || resending) return;
    setResending(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await sendPasswordRecovery(email);
      setCode('');
      setExpiresIn(res.expiresInSeconds);
      setCooldown(res.resendCooldownSeconds);
      setStatusMsg('A new 6-digit password reset code has been sent. Previous codes are now invalid.');
    } catch (err) {
      if (err instanceof AuthClientError && err.retryAfterSeconds) {
        setCooldown(err.retryAfterSeconds);
      }
      const mapped = mapAuthError(err);
      setError(mapped.message);
    } finally {
      setResending(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const strength = evaluatePasswordStrength(password);
    if (strength.score < 4) {
      setError('Choose a stronger password meeting at least 4 checklist requirements.');
      return;
    }
    if (password !== confirm) {
      setError('New passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await completePasswordReset({ email, resetGrant }, password);
      setStep('done');
    } catch (err) {
      const mapped = mapAuthError(err);
      setError(mapped.message);
    } finally {
      setBusy(false);
    }
  };

  if (step === 'done') {
    return (
      <AuthCard>
        <div className="space-y-5">
          <div className="w-11 h-11 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <AuthHeader
            heading="Password updated"
            description="Your password has been changed securely."
          />
          <SuccessNotification message="Sign in using your email address and new password." />
          <AuthButton type="button" variant="navy" onClick={onSuccessToLogin}>
            Return to sign in
          </AuthButton>
        </div>
      </AuthCard>
    );
  }

  if (step === 'otp') {
    return (
      <AuthCard>
        <AuthHeader
          heading="Verify reset code"
          description="If an account exists for this address, we sent a 6-digit code via Resend to:"
        />

        <div className="mb-5 px-3.5 py-2.5 rounded-lg bg-[#F5F6F8] dark:bg-[#1C2A3B] border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#14263D] dark:text-white truncate">{email}</span>
          <button
            type="button"
            onClick={onChangeEmail}
            className="text-[11px] font-semibold text-[#E87935] hover:underline shrink-0"
          >
            Change
          </button>
        </div>

        {error && (
          <div className="mb-4">
            <FormError message={error} />
          </div>
        )}
        {statusMsg && (
          <div className="mb-4">
            <SuccessNotification message={statusMsg} />
          </div>
        )}

        <form onSubmit={handleVerifyOtp} className="space-y-5">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[#14263D] dark:text-slate-200">
                6-digit reset code
              </span>
              <span
                className={`inline-flex items-center gap-1 font-mono tabular-nums font-medium ${
                  isExpired
                    ? 'text-rose-600 dark:text-rose-400'
                    : expiresIn <= 120
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                {isExpired ? 'Expired' : `Expires in ${formatCountdown(expiresIn)}`}
              </span>
            </div>
            <OTPInput value={code} onChange={setCode} disabled={busy || resending} autoFocus />
          </div>

          <AuthButton type="submit" variant="navy" loading={busy} disabled={busy || resending || code.replace(/\D/g, '').length !== 6}>
            Verify code
          </AuthButton>
        </form>

        <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
          <button
            type="button"
            onClick={onSuccessToLogin}
            className="inline-flex items-center gap-1 font-medium hover:text-[#14263D] dark:hover:text-white"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Sign in
          </button>
          <button
            type="button"
            onClick={() => void handleResend()}
            disabled={cooldown > 0 || resending}
            className="font-semibold text-[#E87935] hover:underline disabled:text-slate-400 disabled:no-underline"
          >
            {resending
              ? 'Sending...'
              : cooldown > 0
                ? `Resend code (${cooldown}s)`
                : 'Resend code'}
          </button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <AuthHeader
        heading="Create a new password"
        description={`Code verified for ${email}. Choose a strong new password.`}
      />

      <form onSubmit={handleUpdatePassword} className="space-y-4">
        {error && <FormError message={error} />}

        <div className="space-y-3">
          <PasswordInput
            label="New password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter new password"
          />
          <PasswordStrengthIndicator password={password} />
        </div>

        <PasswordInput
          label="Confirm new password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="Re-enter new password"
        />

        <AuthButton type="submit" variant="navy" loading={busy} disabled={busy}>
          Update password
        </AuthButton>

        <button
          type="button"
          onClick={onSuccessToLogin}
          className="w-full pt-2 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-[#14263D] dark:hover:text-white"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Return to login
        </button>
      </form>
    </AuthCard>
  );
}
