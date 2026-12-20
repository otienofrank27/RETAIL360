import React, { useState } from 'react';
import { INDUSTRY_LABELS } from '../../../../shared/permissions.ts';
import type { IndustryType } from '../../../../shared/types.ts';
import {
  evaluatePasswordStrength,
  logAuthEvent,
  mapAuthError,
  registerWithEmail,
} from '../../../lib/authService.ts';
import {
  AuthButton,
  AuthCard,
  AuthHeader,
  AuthInput,
  FormError,
  PasswordInput,
  PasswordStrengthIndicator,
} from '../AuthControls.tsx';

interface BusinessSignupPageProps {
  supabaseConfigured?: boolean;
  onRegisteredNeedsVerify: (email: string, expiresInSeconds: number, resendCooldownSeconds: number) => void;
  onBackToLogin: () => void;
}

const COUNTRIES = ['Kenya', 'Uganda', 'Tanzania', 'Rwanda', 'Nigeria', 'South Africa', 'United Kingdom', 'United States'];

export function BusinessSignupPage({
  supabaseConfigured = true,
  onRegisteredNeedsVerify,
  onBackToLogin,
}: BusinessSignupPageProps) {
  const [form, setForm] = useState({
    businessName: '',
    ownerName: '',
    email: '',
    phone: '',
    country: 'Kenya',
    industry: 'supermarket' as IndustryType,
    password: '',
    confirmPassword: '',
    acceptTerms: false,
    acceptPrivacy: false,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const validate = () => {
    const e: Record<string, string> = {};
    if (form.businessName.trim().length < 2) e.businessName = 'Enter your business name.';
    if (form.ownerName.trim().length < 2) e.ownerName = 'Enter the owner’s full name.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim())) e.email = 'Enter a valid business email.';
    if (form.phone.trim().length < 7) e.phone = 'Enter a valid business phone number.';
    const strength = evaluatePasswordStrength(form.password);
    if (strength.score < 4) e.password = 'Use at least 10 characters with mixed case, number, and symbol.';
    if (form.password !== form.confirmPassword) e.confirmPassword = 'Passwords do not match.';
    if (!form.acceptTerms) e.acceptTerms = 'Accept the Terms of Service to continue.';
    if (!form.acceptPrivacy) e.acceptPrivacy = 'Accept the Privacy Policy to continue.';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;
    setBusy(true);
    setFormError(null);
    try {
      const res = await registerWithEmail({
        email: form.email,
        password: form.password,
        fullName: form.ownerName,
      });
      await logAuthEvent('business_signup', 'success', 'business_backoffice');
      onRegisteredNeedsVerify(form.email.trim(), res.expiresInSeconds, res.resendCooldownSeconds);
    } catch (err) {
      await logAuthEvent('business_signup', 'failure', 'business_backoffice');
      const mapped = mapAuthError(err);
      setFormError(`${mapped.message} ${mapped.actionHint}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard className="max-w-[540px]">
      <AuthHeader
        heading="Create your business account"
        description="Your account is only created after you verify the 6-digit code sent to your email."
      />

      {!supabaseConfigured && (
        <div className="mb-5 p-3.5 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 space-y-1">
          <p className="font-semibold">Connect Supabase and Resend to register</p>
          <p>
            Configure <span className="font-mono">SUPABASE_URL</span>,{' '}
            <span className="font-mono">SUPABASE_ANON_KEY</span>,{' '}
            <span className="font-mono">SUPABASE_SERVICE_ROLE_KEY</span>,{' '}
            <span className="font-mono">RESEND_API_KEY</span>, and{' '}
            <span className="font-mono">RESEND_FROM_EMAIL</span> in Secrets.
          </p>
        </div>
      )}

      {formError && (
        <div className="mb-5">
          <FormError message={formError} />
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <div className="grid sm:grid-cols-2 gap-3.5">
          <AuthInput
            label="Business name"
            value={form.businessName}
            onChange={(e) => setForm({ ...form, businessName: e.target.value })}
            error={errors.businessName}
            placeholder="Savanna Mart Ltd"
          />
          <AuthInput
            label="Owner’s full name"
            value={form.ownerName}
            onChange={(e) => setForm({ ...form, ownerName: e.target.value })}
            error={errors.ownerName}
            placeholder="Wanjiku Kamau"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-3.5">
          <AuthInput
            label="Business email"
            type="email"
            autoComplete="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            error={errors.email}
            placeholder="owner@business.co.ke"
          />
          <AuthInput
            label="Business phone number"
            type="tel"
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
            error={errors.phone}
            placeholder="+254 712 345 678"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-3.5">
          <div>
            <label htmlFor="signup-country" className="block text-xs font-medium text-[#14263D] dark:text-slate-200 mb-1.5">
              Country
            </label>
            <select
              id="signup-country"
              value={form.country}
              onChange={(e) => setForm({ ...form, country: e.target.value })}
              className="w-full h-11 px-3 text-sm rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#111B29] text-[#14263D] dark:text-white focus:outline-none focus:border-[#E87935] focus:ring-2 focus:ring-[#E87935]/20"
            >
              {COUNTRIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="signup-industry" className="block text-xs font-medium text-[#14263D] dark:text-slate-200 mb-1.5">
              Business type
            </label>
            <select
              id="signup-industry"
              value={form.industry}
              onChange={(e) => setForm({ ...form, industry: e.target.value as IndustryType })}
              className="w-full h-11 px-3 text-sm rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#111B29] text-[#14263D] dark:text-white focus:outline-none focus:border-[#E87935] focus:ring-2 focus:ring-[#E87935]/20"
            >
              {Object.entries(INDUSTRY_LABELS).map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-3">
          <PasswordInput
            label="Password"
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            error={errors.password}
            placeholder="Create a strong password"
          />
          <PasswordStrengthIndicator password={form.password} />
        </div>

        <PasswordInput
          label="Confirm password"
          autoComplete="new-password"
          value={form.confirmPassword}
          onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })}
          error={errors.confirmPassword}
          placeholder="Re-enter your password"
        />

        <div className="space-y-2 pt-1 text-xs text-slate-600 dark:text-slate-300">
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.acceptTerms}
              onChange={(e) => setForm({ ...form, acceptTerms: e.target.checked })}
              className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#E87935] focus:ring-[#E87935]"
            />
            <span>I agree to the Retail360 Terms of Service.</span>
          </label>
          {errors.acceptTerms && <p className="text-rose-600 dark:text-rose-400 pl-6">{errors.acceptTerms}</p>}

          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.acceptPrivacy}
              onChange={(e) => setForm({ ...form, acceptPrivacy: e.target.checked })}
              className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[#E87935] focus:ring-[#E87935]"
            />
            <span>I accept the Privacy Policy and data protection terms.</span>
          </label>
          {errors.acceptPrivacy && <p className="text-rose-600 dark:text-rose-400 pl-6">{errors.acceptPrivacy}</p>}
        </div>

        <AuthButton type="submit" loading={busy} disabled={busy}>
          Create business account
        </AuthButton>
      </form>

      <p className="mt-5 text-center text-xs text-slate-600 dark:text-slate-400">
        Already have an account?{' '}
        <button
          type="button"
          onClick={onBackToLogin}
          className="font-semibold text-[#14263D] dark:text-white hover:text-[#E87935] hover:underline"
        >
          Return to sign in
        </button>
      </p>
    </AuthCard>
  );
}
