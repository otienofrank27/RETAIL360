import React, { useEffect, useState } from 'react';
import { ArrowLeft, UserPlus } from 'lucide-react';
import { ROLE_LABELS } from '../../../../shared/permissions.ts';
import type { AllRole } from '../../../../shared/types.ts';
import {
  acceptStaffInvitation,
  inspectStaffInvitation,
  type InspectedInvitation,
} from '../../../lib/authService.ts';
import {
  AuthButton,
  AuthCard,
  AuthHeader,
  AuthInput,
  FormError,
  LoadingIndicator,
  PasswordInput,
  PasswordStrengthIndicator,
} from '../AuthControls.tsx';

interface StaffInvitationPageProps {
  initialToken: string;
  onAccepted: (email: string) => void;
  onBackToLogin: () => void;
  onExpiredOrInvalid: (reason: 'expired_invitation' | 'invalid_reset_link', msg: string) => void;
}

export function StaffInvitationPage({
  initialToken,
  onAccepted,
  onBackToLogin,
  onExpiredOrInvalid,
}: StaffInvitationPageProps) {
  const [tokenInput, setTokenInput] = useState(initialToken);
  const [activeToken, setActiveToken] = useState(initialToken);
  const [inspecting, setInspecting] = useState(Boolean(initialToken));
  const [invite, setInvite] = useState<InspectedInvitation | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const verifyToken = async (rawTok: string) => {
    const tok = rawTok.trim();
    setInspecting(true);
    setError(null);
    try {
      const res = await inspectStaffInvitation(tok);
      if (!res.valid) {
        if (res.reason === 'expired_invitation') {
          onExpiredOrInvalid('expired_invitation', res.error);
        } else {
          setError(res.error);
        }
        setInvite(null);
      } else {
        setActiveToken(tok);
        setInvite(res.invitation);
      }
    } catch {
      setError('Could not verify the invitation token. Check your connection and retry.');
    } finally {
      setInspecting(false);
    }
  };

  useEffect(() => {
    if (initialToken) {
      void verifyToken(initialToken);
    }
  }, [initialToken]);

  const handleAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invite || !activeToken) return;
    if (password.length < 10) {
      setError('Create a strong password of at least 10 characters with mixed case, a number, and a symbol.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (pin.trim() && !/^\d{4,6}$/.test(pin.trim())) {
      setError('Optional quick-switch PIN must be 4 to 6 digits.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await acceptStaffInvitation({
        token: activeToken,
        password,
        pin: pin.trim() || undefined,
      });
      onAccepted(res.email || invite.email);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to activate your staff account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard>
      <AuthHeader
        heading="Activate your staff account"
        description="Verify your signed invitation and create your own password before accessing Retail360."
      />

      {error && (
        <div className="mb-4">
          <FormError message={error} />
        </div>
      )}

      {inspecting ? (
        <LoadingIndicator label="Verifying invitation signature..." />
      ) : !invite ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (tokenInput.trim()) void verifyToken(tokenInput);
          }}
          className="space-y-4"
        >
          <AuthInput
            label="Invitation token"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="Paste your signed invitation token"
            className="font-mono text-xs"
          />
          <AuthButton type="submit" disabled={!tokenInput.trim()}>
            <UserPlus className="w-4 h-4" />
            Validate invitation
          </AuthButton>
        </form>
      ) : (
        <form onSubmit={handleAccept} className="space-y-4">
          <dl className="p-4 rounded-lg bg-[#F5F6F8] dark:bg-[#111B29] border border-slate-200 dark:border-slate-700 text-xs space-y-2">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Business</dt>
              <dd className="font-semibold text-[#14263D] dark:text-white">{invite.businessName}</dd>
            </div>
            {invite.branchName && (
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Assigned branch</dt>
                <dd className="font-medium">{invite.branchName}</dd>
              </div>
            )}
            {invite.employeeCode && (
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Employee ID</dt>
                <dd className="font-mono font-medium">{invite.employeeCode}</dd>
              </div>
            )}
            {invite.fullName && (
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Name</dt>
                <dd className="font-medium">{invite.fullName}</dd>
              </div>
            )}
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Assigned role</dt>
              <dd className="font-medium">
                {ROLE_LABELS[invite.role as AllRole] || invite.role}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Invited email</dt>
              <dd className="font-mono">{invite.email}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Expires</dt>
              <dd className="font-mono tabular-nums">
                {new Date(invite.expiresAtIso).toLocaleString('en-KE', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                  timeZone: 'Africa/Nairobi',
                })}
              </dd>
            </div>
          </dl>

          <div className="space-y-2.5">
            <PasswordInput
              label="Create your password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters"
            />
            <PasswordStrengthIndicator password={password} showChecklist={true} />
          </div>

          <PasswordInput
            label="Confirm password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter your password"
          />

          <AuthInput
            label="Optional 4–6 digit POS quick-switch PIN"
            type="password"
            inputMode="numeric"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="Leave blank if not needed"
            className="font-mono tracking-[0.25em]"
          />

          <AuthButton type="submit" loading={busy} disabled={busy}>
            Activate account
          </AuthButton>
        </form>
      )}

      <div className="mt-5 text-center">
        <button
          type="button"
          onClick={onBackToLogin}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-[#14263D] dark:hover:text-white hover:underline"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Return to login
        </button>
      </div>
    </AuthCard>
  );
}
