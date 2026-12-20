import React from 'react';
import {
  AlertTriangle,
  Clock,
  Lock,
  ShieldOff,
  WifiOff,
} from 'lucide-react';
import type { AuthErrorCode, FriendlyAuthError } from '../../../lib/authService.ts';
import { AuthButton, AuthCard, AuthHeader, SecurityNotice } from '../AuthControls.tsx';

interface AuthErrorPageProps {
  error: FriendlyAuthError;
  onRetryLogin: () => void;
  onForgotPassword: () => void;
}

const ERROR_ICONS: Partial<Record<AuthErrorCode, React.FC<{ className?: string }>>> = {
  expired_invitation: Clock,
  expired_verification: Clock,
  session_expired: Clock,
  account_locked: Lock,
  account_disabled: ShieldOff,
  unauthorized: ShieldOff,
  network_error: WifiOff,
};

export function AuthErrorPage({
  error,
  onRetryLogin,
  onForgotPassword,
}: AuthErrorPageProps) {
  const Icon = ERROR_ICONS[error.code] || AlertTriangle;
  const showRecovery = [
    'invalid_credentials',
    'invalid_reset_link',
    'account_locked',
    'expired_verification',
  ].includes(error.code);

  return (
    <AuthCard>
      <div className="w-11 h-11 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 flex items-center justify-center mb-5">
        <Icon className="w-5 h-5 text-rose-600 dark:text-rose-400" />
      </div>

      <AuthHeader heading={error.title} description={error.message} />

      <div className="p-3.5 rounded-lg bg-[#F5F6F8] dark:bg-[#111B29] border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-6">
        {error.actionHint}
      </div>

      <div className="space-y-2.5">
        <AuthButton type="button" onClick={onRetryLogin}>
          Return to sign in
        </AuthButton>
        {showRecovery && (
          <AuthButton type="button" variant="secondary" onClick={onForgotPassword}>
            Reset password
          </AuthButton>
        )}
      </div>

      <SecurityNotice text="Authentication failures are recorded without exposing internal account or system details." />
    </AuthCard>
  );
}
