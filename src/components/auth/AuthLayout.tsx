import React from 'react';
import { AuthBrandingPanel } from './AuthBrandingPanel.tsx';
import { Retail360Logo, ThemeSwitcher } from './AuthControls.tsx';

export function AuthLayout({
  children,
}: {
  children: React.ReactNode;
  topLeftSlot?: React.ReactNode;
}) {
  return (
    <div className="min-h-screen w-full flex bg-white dark:bg-[#111B29] text-[#14263D] dark:text-slate-100 overflow-x-hidden transition-colors duration-200">
      <AuthBrandingPanel />

      <div className="flex-1 flex flex-col min-w-0 min-h-screen">
        <header className="w-full px-6 sm:px-10 h-16 flex items-center justify-between gap-4 shrink-0">
          <div className="lg:hidden">
            <Retail360Logo />
          </div>
          <div className="hidden lg:block" />
          <ThemeSwitcher />
        </header>

        <main className="flex-1 flex items-center justify-center px-6 sm:px-10 pb-12 pt-2">
          {children}
        </main>
      </div>
    </div>
  );
}
