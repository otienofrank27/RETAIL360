import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Monitor,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { evaluatePasswordStrength } from '../../lib/authService.ts';
import { useTheme, type ThemePreference } from './ThemeContext.tsx';

export const RETAIL360_LOGO_SRC = '/assets/aistudio/retail360_6cc7ede2.jpg';

export function Retail360Mark({
  className = 'h-9 rounded-lg',
  alt = 'Retail360 Point of Sale logo',
}: {
  className?: string;
  alt?: string;
}) {
  return (
    <div
      className={`relative overflow-hidden bg-[#06142b] ring-1 ring-slate-900/10 dark:ring-white/15 shrink-0 aspect-[1200/1040] ${className}`}
    >
      <img
        src={RETAIL360_LOGO_SRC}
        alt={alt}
        width={1200}
        height={1040}
        className="w-full h-full object-contain block"
      />
    </div>
  );
}

export function Retail360Logo({ light = false }: { light?: boolean }) {
  return (
    <div className="inline-flex items-center select-none shrink-0">
      <Retail360Mark
        className={
          light
            ? 'h-12 sm:h-14 rounded-xl ring-white/15 shadow-sm'
            : 'h-10 sm:h-11 rounded-lg shadow-sm'
        }
      />
    </div>
  );
}

export function ThemeSwitcher() {
  const { preference, setPreference } = useTheme();
  const options: { value: ThemePreference; label: string; icon: React.FC<{ className?: string }> }[] = [
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'system', label: 'System', icon: Monitor },
  ];

  return (
    <div
      role="group"
      aria-label="Color theme preference"
      className="inline-flex items-center gap-0.5 p-1 rounded-lg border border-slate-200 dark:border-slate-700/80 bg-[#F5F6F8] dark:bg-[#1C2A3B]"
    >
      {options.map(({ value, label, icon: Icon }) => {
        const active = preference === value;
        return (
          <button
            key={value}
            type="button"
            onClick={() => setPreference(value)}
            aria-pressed={active}
            title={`${label} theme`}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E87935] ${
              active
                ? 'bg-white dark:bg-[#111B29] text-[#14263D] dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-[#14263D] dark:hover:text-white'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function AuthCard({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`w-full max-w-[400px] ${className}`}>
      {children}
    </div>
  );
}

export function AuthHeader({
  heading,
  description,
}: {
  heading: string;
  description: string;
}) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold tracking-tight text-[#14263D] dark:text-white">
        {heading}
      </h1>
      <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
        {description}
      </p>
    </div>
  );
}

export interface AuthInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  helper?: string;
}

export function AuthInput({ label, error, helper, id, className = '', ...props }: AuthInputProps) {
  const generatedId = id || `input-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <div>
      <label
        htmlFor={generatedId}
        className="block text-xs font-medium text-[#14263D] dark:text-slate-200 mb-1.5"
      >
        {label}
      </label>
      <input
        id={generatedId}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${generatedId}-err` : undefined}
        className={`w-full h-11 px-3.5 text-sm rounded-lg border bg-white dark:bg-[#111B29] text-[#14263D] dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 transition-colors focus:outline-none focus:ring-2 ${
          error
            ? 'border-rose-500 focus:border-rose-500 focus:ring-rose-500/20'
            : 'border-slate-300 dark:border-slate-600 focus:border-[#E87935] focus:ring-[#E87935]/20'
        } ${className}`}
        {...props}
      />
      {error ? (
        <p id={`${generatedId}-err`} role="alert" className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </p>
      ) : helper ? (
        <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">{helper}</p>
      ) : null}
    </div>
  );
}

export function PasswordInput({
  label,
  error,
  id,
  className = '',
  ...props
}: AuthInputProps) {
  const [visible, setVisible] = useState(false);
  const generatedId = id || `pw-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

  return (
    <div>
      <label
        htmlFor={generatedId}
        className="block text-xs font-medium text-[#14263D] dark:text-slate-200 mb-1.5"
      >
        {label}
      </label>
      <div className="relative">
        <input
          id={generatedId}
          type={visible ? 'text' : 'password'}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${generatedId}-err` : undefined}
          className={`w-full h-11 pl-3.5 pr-11 text-sm rounded-lg border bg-white dark:bg-[#111B29] text-[#14263D] dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 transition-colors focus:outline-none focus:ring-2 ${
            error
              ? 'border-rose-500 focus:border-rose-500 focus:ring-rose-500/20'
              : 'border-slate-300 dark:border-slate-600 focus:border-[#E87935] focus:ring-[#E87935]/20'
          } ${className}`}
          {...props}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-slate-500 hover:text-[#14263D] dark:text-slate-400 dark:hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E87935]"
        >
          {visible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
        </button>
      </div>
      {error && (
        <p id={`${generatedId}-err`} role="alert" className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}
    </div>
  );
}

export function PasswordStrengthIndicator({
  password,
  showChecklist = true,
}: {
  password: string;
  showChecklist?: boolean;
}) {
  const { score, label, checks } = evaluatePasswordStrength(password);
  const barColor =
    score <= 2
      ? 'bg-rose-500'
      : score === 3
        ? 'bg-amber-500'
        : score === 4
          ? 'bg-[#E87935]'
          : 'bg-emerald-600';

  if (!password) return null;

  return (
    <div className="space-y-2.5 pt-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-500 dark:text-slate-400">Password strength</span>
        <span className="font-medium text-[#14263D] dark:text-slate-200">{label}</span>
      </div>
      <div className="grid grid-cols-5 gap-1">
        {[1, 2, 3, 4, 5].map((segment) => (
          <div
            key={segment}
            className={`h-1.5 rounded-full transition-colors ${
              score >= segment ? barColor : 'bg-slate-200 dark:bg-slate-700'
            }`}
          />
        ))}
      </div>
      {showChecklist && (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
          {[
            ['10+ characters', checks.length],
            ['Uppercase letter', checks.upper],
            ['Lowercase letter', checks.lower],
            ['Number (0–9)', checks.number],
            ['Symbol (!@#...)', checks.symbol],
          ].map(([text, ok]) => (
            <li
              key={String(text)}
              className={`flex items-center gap-1.5 ${
                ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Check className={`w-3 h-3 shrink-0 ${ok ? 'opacity-100' : 'opacity-30'}`} />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AuthButton({
  children,
  variant = 'primary',
  loading = false,
  className = '',
  disabled,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'navy' | 'ghost';
  loading?: boolean;
}) {
  const styles =
    variant === 'primary'
      ? 'bg-[#E87935] hover:bg-[#D56724] text-white border border-transparent shadow-sm'
      : variant === 'navy'
        ? 'bg-[#14263D] hover:bg-[#1E3654] text-white dark:bg-white dark:text-[#14263D] dark:hover:bg-slate-100 border border-transparent'
        : variant === 'secondary'
          ? 'bg-white dark:bg-[#111B29] hover:bg-[#F5F6F8] dark:hover:bg-[#243449] text-[#14263D] dark:text-slate-100 border border-slate-300 dark:border-slate-600'
          : 'bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-[#14263D] dark:text-slate-200 border border-transparent';

  return (
    <button
      disabled={disabled || loading}
      className={`w-full h-11 px-4 rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E87935] focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#1C2A3B] ${styles} ${className}`}
      {...props}
    >
      {loading && <Loader2 className="w-4 h-4 animate-spin" />}
      {children}
    </button>
  );
}

export function OTPInput({
  value,
  onChange,
  length = 6,
  disabled = false,
  autoFocus = false,
}: {
  value: string;
  onChange: (val: string) => void;
  length?: number;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length }, (_, idx) => value[idx] || '');

  const applyPastedText = (raw: string) => {
    const cleaned = raw.replace(/\D/g, '').slice(0, length);
    if (!cleaned) return;
    onChange(cleaned);
    const focusIdx = Math.min(cleaned.length - 1, length - 1);
    refs.current[focusIdx]?.focus();
  };

  const handleDigitChange = (idx: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      const next = digits.slice();
      next[idx] = '';
      onChange(next.join(''));
      return;
    }
    if (cleaned.length > 1) {
      applyPastedText(cleaned);
      return;
    }
    const next = digits.slice();
    next[idx] = cleaned;
    onChange(next.join(''));
    if (idx < length - 1) refs.current[idx + 1]?.focus();
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    if (!pasted) return;
    e.preventDefault();
    applyPastedText(pasted);
  };

  const handleKeyDown = (idx: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      refs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && idx > 0) {
      refs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowRight' && idx < length - 1) {
      refs.current[idx + 1]?.focus();
    }
  };

  return (
    <div className="flex items-center justify-between gap-2" role="group" aria-label="6-digit verification code">
      {digits.map((digit, idx) => (
        <input
          key={idx}
          ref={(el) => {
            refs.current[idx] = el;
          }}
          type="text"
          inputMode="numeric"
          autoComplete={idx === 0 ? 'one-time-code' : 'off'}
          autoFocus={autoFocus && idx === 0}
          maxLength={length}
          disabled={disabled}
          aria-label={`Digit ${idx + 1}`}
          value={digit}
          onChange={(e) => handleDigitChange(idx, e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => handleKeyDown(idx, e)}
          onFocus={(e) => e.currentTarget.select()}
          className="w-12 h-13 text-center text-lg font-mono font-semibold tabular-nums rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#111B29] text-[#14263D] dark:text-white focus:outline-none focus:border-[#E87935] focus:ring-2 focus:ring-[#E87935]/20 transition-colors disabled:opacity-50"
        />
      ))}
    </div>
  );
}

export function FormError({ title, message }: { title?: string; message: string }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 p-3.5 rounded-lg border border-rose-200 dark:border-rose-900/70 bg-rose-50 dark:bg-rose-950/35 text-xs text-rose-800 dark:text-rose-200"
    >
      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
      <div className="min-w-0">
        {title && <p className="font-semibold mb-0.5">{title}</p>}
        <p className="leading-relaxed">{message}</p>
      </div>
    </div>
  );
}

export function SuccessNotification({ title, message }: { title?: string; message: string }) {
  return (
    <div
      role="status"
      className="flex items-start gap-2.5 p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/35 text-xs text-emerald-800 dark:text-emerald-200"
    >
      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
      <div className="min-w-0">
        {title && <p className="font-semibold mb-0.5">{title}</p>}
        <p className="leading-relaxed">{message}</p>
      </div>
    </div>
  );
}

export function LoadingIndicator({ label = 'Authenticating...' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-2 text-xs text-slate-500 dark:text-slate-400">
      <Loader2 className="w-4 h-4 animate-spin text-[#E87935]" />
      <span>{label}</span>
    </div>
  );
}

export function SecurityNotice({ text }: { text?: string }) {
  return (
    <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-700/60 flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
      <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#14263D] dark:text-[#E87935]" />
      <span>
        {text ||
          'Protected by role-based tenant isolation, server-verified credentials, and immutable audit logging.'}
      </span>
    </div>
  );
}
