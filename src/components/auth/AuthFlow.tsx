import React, { useEffect, useState } from 'react';
import type { AuthEnvironment } from '../../../shared/types.ts';
import type { FriendlyAuthError } from '../../lib/authService.ts';
import { AuthLayout } from './AuthLayout.tsx';
import { AuthErrorPage } from './pages/AuthErrorPage.tsx';
import { BusinessSignupPage } from './pages/BusinessSignupPage.tsx';
import { EmailVerificationPage } from './pages/EmailVerificationPage.tsx';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { ResetPasswordPage } from './pages/ResetPasswordPage.tsx';
import { StaffInvitationPage } from './pages/StaffInvitationPage.tsx';
import { TwoFactorPage } from './pages/TwoFactorPage.tsx';

export type AuthPageKey =
  | 'login'
  | 'signup'
  | 'forgot'
  | 'verify'
  | 'twofactor'
  | 'reset'
  | 'invite'
  | 'error';

interface AuthFlowProps {
  signedInEmail: string | null;
  supabaseConfigured?: boolean;
  initialEnv?: AuthEnvironment;
  forceTwoFactor?: boolean;
  forceVerifyEmail?: boolean;
  onCompleteAuth: (env: AuthEnvironment, twoFactorPassed: boolean) => void;
  onSignOut: () => Promise<void>;
}

const DEFAULT_ERROR: FriendlyAuthError = {
  code: 'unauthorized',
  title: 'Unauthorized access',
  message: 'You do not have permission to open that workspace area with your current account.',
  actionHint: 'Sign in with an authorized account or contact your business administrator.',
};

export function AuthFlow({
  signedInEmail,
  supabaseConfigured = true,
  initialEnv = 'business_backoffice',
  forceTwoFactor = false,
  forceVerifyEmail = false,
  onCompleteAuth,
  onSignOut,
}: AuthFlowProps) {
  const [page, setPage] = useState<AuthPageKey>(() => {
    if (forceTwoFactor) return 'twofactor';
    if (forceVerifyEmail) return 'verify';
    const params = new URLSearchParams(window.location.search);
    if (params.get('invite')) return 'invite';
    if (params.get('auth') === 'signup') return 'signup';
    if (params.get('auth') === 'forgot') return 'forgot';
    return 'login';
  });

  const [targetEnv] = useState<AuthEnvironment>(initialEnv);
  const [verifyEmailAddr, setVerifyEmailAddr] = useState(signedInEmail || '');
  const [resetEmailAddr, setResetEmailAddr] = useState('');
  const [otpTimers, setOtpTimers] = useState({ expiresIn: 600, cooldown: 60 });
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [prefillLoginEmail, setPrefillLoginEmail] = useState('');
  const [activeError, setActiveError] = useState<FriendlyAuthError>(DEFAULT_ERROR);

  const params = new URLSearchParams(window.location.search);
  const inviteToken = params.get('invite') || '';

  useEffect(() => {
    if (forceTwoFactor) setPage('twofactor');
    else if (forceVerifyEmail) setPage('verify');
  }, [forceTwoFactor, forceVerifyEmail]);

  const handleAuthenticatedFromLogin = () => {
    onCompleteAuth('business_backoffice', false);
  };

  return (
    <AuthLayout>
      {page === 'login' && (
        <LoginPage
          defaultEnv="business_backoffice"
          signedInEmail={signedInEmail}
          initialEmail={prefillLoginEmail}
          successNotice={loginNotice}
          supabaseConfigured={supabaseConfigured}
          onAuthenticated={handleAuthenticatedFromLogin}
          onNeedsVerification={(email) => {
            setLoginNotice(null);
            setVerifyEmailAddr(email);
            setOtpTimers({ expiresIn: 600, cooldown: 0 });
            setPage('verify');
          }}
          onNavigate={(nextPage, err) => {
            setLoginNotice(null);
            if (err) setActiveError(err);
            setPage(nextPage);
          }}
          onSignOut={onSignOut}
        />
      )}

      {page === 'signup' && (
        <BusinessSignupPage
          supabaseConfigured={supabaseConfigured}
          onRegisteredNeedsVerify={(email, expiresIn, cooldown) => {
            setVerifyEmailAddr(email);
            setOtpTimers({ expiresIn, cooldown });
            setLoginNotice(null);
            setPage('verify');
          }}
          onBackToLogin={() => setPage('login')}
        />
      )}

      {page === 'forgot' && (
        <ForgotPasswordPage
          onOtpSent={(email, expiresIn, cooldown) => {
            setResetEmailAddr(email);
            setOtpTimers({ expiresIn, cooldown });
            setPage('reset');
          }}
          onBackToLogin={() => setPage('login')}
        />
      )}

      {page === 'verify' && (
        <EmailVerificationPage
          email={verifyEmailAddr || signedInEmail || ''}
          initialExpiresSeconds={otpTimers.expiresIn}
          initialCooldownSeconds={otpTimers.cooldown}
          onVerified={(verifiedEmail) => {
            setPrefillLoginEmail(verifiedEmail);
            setLoginNotice('Email verified successfully. Sign in with your password to open your workspace.');
            if (signedInEmail) void onSignOut();
            setPage('login');
          }}
          onChangeEmail={() => {
            if (signedInEmail) void onSignOut();
            setPage('signup');
          }}
        />
      )}

      {page === 'twofactor' && (
        <TwoFactorPage
          email={signedInEmail || verifyEmailAddr || ''}
          mandatoryForAdmin={targetEnv === 'platform_admin'}
          onVerified={() => onCompleteAuth(targetEnv, true)}
          onBack={() => setPage('login')}
        />
      )}

      {page === 'reset' && (
        <ResetPasswordPage
          email={resetEmailAddr}
          initialExpiresSeconds={otpTimers.expiresIn}
          initialCooldownSeconds={otpTimers.cooldown}
          onSuccessToLogin={() => {
            setPrefillLoginEmail(resetEmailAddr);
            setLoginNotice('Password updated. Sign in with your new password.');
            setPage('login');
          }}
          onChangeEmail={() => setPage('forgot')}
        />
      )}

      {page === 'invite' && (
        <StaffInvitationPage
          initialToken={inviteToken}
          onAccepted={(email) => {
            setPrefillLoginEmail(email);
            setLoginNotice('Your account is active. Sign in with the password you just created.');
            setPage('login');
          }}
          onBackToLogin={() => setPage('login')}
          onExpiredOrInvalid={(code, msg) => {
            setActiveError({
              code,
              title: code === 'expired_invitation' ? 'Expired invitation' : 'Invalid invitation link',
              message: msg,
              actionHint: 'Ask your business owner or administrator to issue a fresh staff invitation.',
            });
            setPage('error');
          }}
        />
      )}

      {page === 'error' && (
        <AuthErrorPage
          error={activeError}
          onRetryLogin={() => setPage('login')}
          onForgotPassword={() => setPage('forgot')}
        />
      )}
    </AuthLayout>
  );
}
