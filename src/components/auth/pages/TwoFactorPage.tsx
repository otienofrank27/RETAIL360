import React, { useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, ShieldCheck } from 'lucide-react';
import {
  logAuthEvent,
  setupTotp2FA,
  verifyTotp2FA,
} from '../../../lib/authService.ts';
import {
  AuthButton,
  AuthCard,
  AuthHeader,
  AuthInput,
  FormError,
  LoadingIndicator,
  OTPInput,
  SecurityNotice,
  SuccessNotification,
} from '../AuthControls.tsx';

interface TwoFactorPageProps {
  email: string;
  mandatoryForAdmin?: boolean;
  onVerified: () => void;
  onBack: () => void;
}

interface EnrolledState {
  secretBase32: string;
  otpauthUri: string;
  backupCodes: string[];
}

export function TwoFactorPage({
  email,
  mandatoryForAdmin = true,
  onVerified,
  onBack,
}: TwoFactorPageProps) {
  const [mode, setMode] = useState<'totp' | 'backup'>('totp');
  const [code, setCode] = useState('');
  const [backupInput, setBackupInput] = useState('');
  const [enrollment, setEnrollment] = useState<EnrolledState | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  const [loadingSetup, setLoadingSetup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadingSetup(true);
    setupTotp2FA(email || undefined)
      .then((res) => {
        if (cancelled) return;
        setEnrollment(res);
        setShowSetup(true);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to start 2FA enrollment.');
      })
      .finally(() => {
        if (!cancelled) setLoadingSetup(false);
      });
    return () => {
      cancelled = true;
    };
  }, [email]);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollment) return;
    const submitted = mode === 'totp' ? code.replace(/\D/g, '') : backupInput.trim();
    if (mode === 'totp' && submitted.length !== 6) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    if (mode === 'backup' && submitted.length < 6) {
      setError('Enter one of your 8-character recovery codes.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const result = await verifyTotp2FA({ code: submitted });

      if (!result.verified) {
        await logAuthEvent('2fa_challenge', 'failure', mandatoryForAdmin ? 'platform_admin' : 'business_backoffice');
        setError(result.error || 'Verification code is invalid or expired.');
        return;
      }

      await logAuthEvent('2fa_challenge', 'success', mandatoryForAdmin ? 'platform_admin' : 'business_backoffice');
      setSavedNotice('Two-factor authentication verified.');
      onVerified();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify authentication code.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard>
      <AuthHeader
        heading="Additional security verification"
        description={
          mandatoryForAdmin
            ? 'System administrators must complete two-factor authentication before accessing platform controls.'
            : 'Confirm your identity with your authenticator app or a recovery code.'
        }
      />

      {loadingSetup && <LoadingIndicator label="Preparing RFC 6238 authenticator key..." />}

      {error && (
        <div className="mb-4">
          <FormError message={error} />
        </div>
      )}
      {savedNotice && (
        <div className="mb-4">
          <SuccessNotification message={savedNotice} />
        </div>
      )}

      {enrollment && showSetup && mode === 'totp' && (
        <div className="mb-5 p-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-[#F5F6F8] dark:bg-[#111B29] space-y-3 text-xs">
          <div className="flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-[#E87935] shrink-0 mt-0.5" />
            <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
              Add this setup key to Google Authenticator, 1Password, or Authy, then enter the live 6-digit code below.
            </p>
          </div>
          <div className="p-2.5 rounded bg-white dark:bg-[#1C2A3B] border border-slate-200 dark:border-slate-700 font-mono text-[11px] break-all select-all text-[#14263D] dark:text-white">
            {enrollment.secretBase32}
          </div>
          {enrollment.backupCodes && enrollment.backupCodes.length > 0 && (
            <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
              <p className="font-medium text-[#14263D] dark:text-slate-200 mb-1.5">
                One-time backup recovery codes (save safely):
              </p>
              <div className="grid grid-cols-2 gap-1 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                {enrollment.backupCodes.map((c) => (
                  <span key={c}>{c}</span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <form onSubmit={handleVerify} className="space-y-5">
        {mode === 'totp' ? (
          <div>
            <p className="text-xs font-medium text-[#14263D] dark:text-slate-200 mb-2">
              Six-digit authenticator code
            </p>
            <OTPInput value={code} onChange={setCode} disabled={busy || loadingSetup} />
          </div>
        ) : (
          <AuthInput
            label="Backup recovery code"
            value={backupInput}
            onChange={(e) => setBackupInput(e.target.value.toUpperCase())}
            placeholder="ABCD-1234"
            className="font-mono tracking-wider uppercase"
          />
        )}

        <AuthButton type="submit" loading={busy} disabled={busy || loadingSetup || !enrollment}>
          Verify
        </AuthButton>
      </form>

      <div className="mt-5 flex items-center justify-between gap-3 text-xs">
        <button
          type="button"
          onClick={() => {
            setMode((m) => (m === 'totp' ? 'backup' : 'totp'));
            setError(null);
          }}
          className="inline-flex items-center gap-1.5 font-medium text-[#E87935] hover:underline"
        >
          <KeyRound className="w-3.5 h-3.5" />
          {mode === 'totp' ? 'Use a backup recovery code' : 'Use authenticator app'}
        </button>

        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 hover:text-[#14263D] dark:hover:text-white hover:underline"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back
        </button>
      </div>

      <SecurityNotice text="Password login alone does not complete administrator authentication. Codes are validated on the server using RFC 6238 TOTP." />
    </AuthCard>
  );
}
