import React, { useEffect, useState } from 'react';
import { RETAIL360_LOGO_SRC } from './auth/AuthControls.tsx';

type SplashPhase = 'showing' | 'fade_logo' | 'fade_backdrop' | 'done';

const MIN_VISIBLE_MS = 1400;
const LOGO_FADE_MS = 450;
const BACKDROP_FADE_MS = 400;

export function SplashScreen({ ready }: { ready: boolean }) {
  const [minHoldDone, setMinHoldDone] = useState(false);
  const [phase, setPhase] = useState<SplashPhase>('showing');

  useEffect(() => {
    const timer = window.setTimeout(() => setMinHoldDone(true), MIN_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!ready || !minHoldDone || phase !== 'showing') return;
    setPhase('fade_logo');
  }, [ready, minHoldDone, phase]);

  useEffect(() => {
    if (phase === 'fade_logo') {
      const t = window.setTimeout(() => setPhase('fade_backdrop'), LOGO_FADE_MS);
      return () => window.clearTimeout(t);
    }
    if (phase === 'fade_backdrop') {
      const t = window.setTimeout(() => setPhase('done'), BACKDROP_FADE_MS);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [phase]);

  if (phase === 'done') return null;

  const isLogoHidden = phase === 'fade_logo' || phase === 'fade_backdrop';
  const isBackdropHidden = phase === 'fade_backdrop';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading Retail360"
      className={`fixed inset-0 z-[100] flex items-center justify-center p-6 sm:p-10 min-h-[100dvh] h-[100dvh] w-full overflow-hidden select-none bg-[radial-gradient(circle_at_50%_45%,#0f274a_0%,#06142b_58%,#030d1e_100%)] transition-opacity duration-[400ms] ease-out ${
        isBackdropHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div
        className={`flex items-center justify-center w-full h-full max-w-full max-h-full transition-opacity duration-[450ms] ease-out ${
          isLogoHidden ? 'opacity-0' : 'opacity-100'
        }`}
      >
        <img
          src={RETAIL360_LOGO_SRC}
          alt="Retail360 Point of Sale"
          width={1200}
          height={1040}
          className="block w-auto h-auto max-w-[min(86vw,440px)] max-h-[68dvh] sm:max-w-[min(70vw,480px)] sm:max-h-[70dvh] object-contain rounded-2xl animate-[retail360-splash-in_850ms_cubic-bezier(0.22,1,0.36,1)_both]"
        />
      </div>
    </div>
  );
}
