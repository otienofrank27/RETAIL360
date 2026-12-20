import React, { useEffect, useState } from 'react';
import { CheckCircle2, Clock } from 'lucide-react';
import {
  AuthClientError,
  mapAuthError,
  resendVerification,
  verifyEmailOtp,
} from '../../../lib/authService.ts';
import {
  AuthButton,
  AuthCard,
  AuthHeader,
  FormError,
  OTPInput,
  SuccessNotification,
} from '../AuthControls.tsx';

interface EmailVerificationPageProps {
  email: string;
  initialExpiresSeconds?: number;
  initialCooldownSeconds?: number;
  onVerified: (email: string) => void;
  onChangeEmail: () => void;
}

function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function EmailVerificationPage({
  email,
  initialExpiresSeconds = 600,
  initialCooldownSeconds = 60,
  onVerified,
  onChangeEmail,
}: EmailVerificationPageProps) {
  const [code, setCode] = useState('');
  const [expiresIn, setExpiresIn] = useState(initialExpiresSeconds);
  const [cooldown, setCooldown] = useState(initialCooldownSeconds);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [verifiedMessage, setVerifiedMessage] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => {
      setExpiresIn((prev) => Math.max(0, prev - 1));
      setCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const isExpired = expiresIn <= 0;

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = code.replace(/\D/g, '');
    if (cleaned.length !== 6) {
      setError('Enter all 6 digits from your verification email.');
      return;
    }
    if (isExpired) {
      setError('This verification code has expired. Click Resend code to get a new one.');
      return;
    }
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await verifyEmailOtp(email, cleaned);
      setVerifiedMessage(res.message || 'Your email has been verified and your account is now active.');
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
      const res = await resendVerification(email);
      setCode('');
      setExpiresIn(res.expiresInSeconds);
      setCooldown(res.resendCooldownSeconds);
      setStatusMsg('A new 6-digit verification code has been sent to your email. Previous codes are now invalid.');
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

  if (verifiedMessage) {
    return (
      <AuthCard>
        <div className="space-y-5">
          <div className="w-11 h-11 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <AuthHeader
            heading="Email verified & account created"
            description="Your Retail360 account has been created and is ready to use."
          />
          <SuccessNotification message={verifiedMessage} />
          <AuthButton type="button" variant="navy" onClick={() => onVerified(email)}>
            Continue to sign in
          </AuthButton>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <AuthHeader
        heading="Enter verification code"
        description="We sent a 6-digit code via Resend to:"
      />

      <div className="mb-5 px-3.5 py-2.5 rounded-lg bg-[#F5F6F8] dark:bg-[#1C2A3B] border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[#14263D] dark:text-white truncate">
          {email || 'No email selected'}
        </span>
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

      <form onSubmit={handleVerify} className="space-y-5">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[#14263D] dark:text-slate-200">
              6-digit verification code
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
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Enter or paste the 6-digit code from your inbox.
          </p>
        </div>

        <AuthButton type="submit" variant="navy" loading={busy} disabled={busy || resending || code.replace(/\D/g, '').length !== 6}>
          Verify email &amp; create account
        </AuthButton>
      </form>

      <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
        <span>Did not receive the code?</span>
        <button
          type="button"
          onClick={() => void handleResend()}
          disabled={cooldown > 0 || resending || !email}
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
