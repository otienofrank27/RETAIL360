import React, { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { logAuthEvent, mapAuthError, sendPasswordRecovery } from '../../../lib/authService.ts';
import {
  AuthButton,
  AuthCard,
  AuthHeader,
  AuthInput,
  FormError,
} from '../AuthControls.tsx';

interface ForgotPasswordPageProps {
  onOtpSent: (email: string, expiresInSeconds: number, resendCooldownSeconds: number) => void;
  onBackToLogin: () => void;
}

export function ForgotPasswordPage({ onOtpSent, onBackToLogin }: ForgotPasswordPageProps) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleaned)) {
      setError('Enter the valid email address linked to your account.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await sendPasswordRecovery(cleaned);
      await logAuthEvent('password_reset_otp_requested', 'success', 'auth');
      onOtpSent(cleaned, res.expiresInSeconds, res.resendCooldownSeconds);
    } catch (err) {
      const mapped = mapAuthError(err);
      setError(mapped.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard>
      <AuthHeader
        heading="Forgot your password?"
        description="Enter your registered email address and we will send you a 6-digit reset code."
      />

      {error && (
        <div className="mb-5">
          <FormError message={error} />
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <AuthInput
          label="Registered email address"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="name@business.co.ke"
        />

        <AuthButton type="submit" variant="navy" loading={busy} disabled={busy}>
          Send 6-digit code
        </AuthButton>
      </form>

      <div className="mt-5 text-center">
        <button
          type="button"
          onClick={onBackToLogin}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#14263D] dark:text-slate-200 hover:text-[#E87935] hover:underline"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Return to login
        </button>
      </div>
    </AuthCard>
  );
}
