import React, { useState } from 'react';
import { Retail360Logo } from './AuthControls.tsx';

const HERO_IMAGE = '/src/assets/images/retail360_pos_workspace_1797716091575.jpg';

export function AuthBrandingPanel() {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <aside className="relative hidden lg:flex lg:w-[50%] xl:w-[54%] min-h-screen overflow-hidden bg-[#14263D] text-white flex-col justify-between p-10 xl:p-14">
      <div className="absolute inset-0">
        {!imageFailed && (
          <img
            src={HERO_IMAGE}
            alt="Modern Retail360 checkout counter with desktop POS terminal, barcode scanner, and receipt printer"
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
            className="w-full h-full object-cover object-center"
          />
        )}
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(16,28,45,0.62) 0%, rgba(16,28,45,0.18) 42%, rgba(16,28,45,0.88) 100%)',
          }}
        />
      </div>

      <div className="relative z-10">
        <Retail360Logo light />
      </div>

      <div className="relative z-10 max-w-md space-y-3">
        <h2
          className="text-3xl xl:text-[40px] font-semibold tracking-tight leading-[1.12] text-white"
          style={{ textWrap: 'balance' }}
        >
          Run every counter with clarity.
        </h2>
        <p className="text-sm xl:text-[15px] text-slate-200 leading-relaxed">
          Point of sale, inventory, and reporting across every branch.
        </p>
      </div>
    </aside>
  );
}
