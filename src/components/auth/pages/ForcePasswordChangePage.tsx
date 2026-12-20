import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { completeFirstLoginPassword } from '../../../lib/dataService.ts';
import {
  AuthButton,
  AuthCard,
  AuthHeader,
  AuthInput,
  FormError,
  PasswordInput,
  PasswordStrengthIndicator,
} from '../AuthControls.tsx';
import { AuthLayout } from '../AuthLayout.tsx';

interface ForcePasswordChangePageProps {
  email: string;
  onCompleted: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function ForcePasswordChangePage({
  email,
  onCompleted,
  onSignOut,
}: ForcePasswordChangePageProps) {
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 10) {
      setError('Choose a password with at least 10 characters, including upper/lowercase, a number, and a symbol.');
      return;
    }
    if (newPassword !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await completeFirstLoginPassword({
        newPassword,
        pin: pin.trim() || undefined,
      });
      await onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <AuthCard>
        <AuthHeader
          heading="Set your personal password"
          description={`Signed in as ${email}. Replace your temporary password before opening the POS workspace.`}
        />

        {error && (
          <div className="mb-4">
            <FormError message={error} />
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <PasswordInput
              label="New password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="At least 10 characters"
            />
            <PasswordStrengthIndicator password={newPassword} showChecklist={true} />
          </div>

          <PasswordInput
            label="Confirm new password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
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
          />

          <AuthButton type="submit" loading={busy} disabled={busy}>
            <Lock className="w-4 h-4" />
            Save password & continue
          </AuthButton>
        </form>

        <div className="mt-5 text-center">
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="text-xs font-medium text-slate-500 hover:underline"
          >
            Sign out
          </button>
        </div>
      </AuthCard>
    </AuthLayout>
  );
}
