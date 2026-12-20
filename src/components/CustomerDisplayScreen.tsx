import React, { useEffect, useState } from 'react';
import { CheckCircle2, ShoppingBag } from 'lucide-react';
import { formatMoney } from '../../shared/money.ts';
import {
  loadLastCustomerDisplay,
  subscribeCustomerDisplay,
  type CustomerDisplayPayload,
} from '../lib/customerDisplay.ts';

interface CustomerDisplayScreenProps {
  tenantId: string;
}

export function CustomerDisplayScreen({ tenantId }: CustomerDisplayScreenProps) {
  const [payload, setPayload] = useState<CustomerDisplayPayload | null>(() =>
    loadLastCustomerDisplay(tenantId),
  );

  useEffect(() => {
    const unsub = subscribeCustomerDisplay(tenantId, (next) => {
      setPayload(next);
    });
    return unsub;
  }, [tenantId]);

  const currency = payload?.currency || 'KES';

  if (!payload || payload.state === 'idle' || (payload.state === 'thank_you' && payload.items.length === 0)) {
    return (
      <div className="min-h-screen bg-[#14263D] text-white flex flex-col items-center justify-center p-10 text-center">
        <div className="w-16 h-16 rounded-2xl bg-[#E87935] flex items-center justify-center mb-6 shadow-lg">
          <ShoppingBag className="w-8 h-8 text-white" />
        </div>
        <h1 className="text-4xl font-bold tracking-tight">
          {payload?.businessName || 'Welcome'}
        </h1>
        {payload?.branchName && (
          <p className="mt-2 text-lg text-slate-300">{payload.branchName}</p>
        )}
        <p className="mt-6 text-xl text-slate-200 max-w-xl">
          {payload?.message || 'Ready for your next checkout. Thank you for shopping with us.'}
        </p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F6F8] text-[#14263D] flex flex-col">
      <header className="px-8 py-5 bg-[#14263D] text-white flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{payload.businessName}</h1>
          {payload.branchName && (
            <p className="text-sm text-slate-300">{payload.branchName}</p>
          )}
        </div>
        <div className="text-right">
          <p className="text-xs uppercase tracking-wider text-slate-300">
            {payload.state === 'paid' ? 'Payment Received' : 'Customer Checkout Display'}
          </p>
          {payload.receiptNo && (
            <p className="font-mono text-sm text-[#E87935]">{payload.receiptNo}</p>
          )}
        </div>
      </header>

      <main className="flex-1 grid lg:grid-cols-12 gap-6 p-8 max-w-[1440px] w-full mx-auto">
        <section className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-lg font-semibold">Your Items</h2>
            <span className="text-sm text-slate-500">
              {payload.items.reduce((acc, i) => acc + i.quantity, 0)} item(s)
            </span>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {payload.items.map((item, idx) => (
              <div key={`${item.name}-${idx}`} className="px-6 py-4 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-lg font-medium truncate">{item.name}</p>
                  <p className="text-sm text-slate-500">
                    {item.quantity} × {formatMoney(item.unitPriceCents, currency)}
                    {item.discountCents > 0 ? ` · Discount -${formatMoney(item.discountCents, currency)}` : ''}
                  </p>
                </div>
                <p className="text-xl font-mono font-semibold tabular-nums shrink-0">
                  {formatMoney(item.lineTotalCents, currency)}
                </p>
              </div>
            ))}
          </div>
        </section>

        <aside className="lg:col-span-4 flex flex-col gap-6">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
            <dl className="space-y-3 text-base">
              <div className="flex justify-between text-slate-600">
                <dt>Subtotal</dt>
                <dd className="font-mono tabular-nums">{formatMoney(payload.subtotalCents, currency)}</dd>
              </div>
              {payload.discountCents > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <dt>Discount</dt>
                  <dd className="font-mono tabular-nums">-{formatMoney(payload.discountCents, currency)}</dd>
                </div>
              )}
              <div className="flex justify-between text-slate-600">
                <dt>VAT</dt>
                <dd className="font-mono tabular-nums">{formatMoney(payload.taxCents, currency)}</dd>
              </div>
            </dl>
            <div className="pt-4 border-t-2 border-[#14263D]">
              <p className="text-xs uppercase tracking-wider text-slate-500">Total Payable</p>
              <p className="mt-1 text-4xl font-bold font-mono tabular-nums text-[#14263D]">
                {formatMoney(payload.totalCents, currency)}
              </p>
            </div>
            {payload.state === 'paid' && (
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2">
                <div className="flex items-center gap-2 text-emerald-800 font-semibold">
                  <CheckCircle2 className="w-5 h-5" />
                  Payment Confirmed
                </div>
                {payload.paymentMethod && (
                  <p className="text-sm text-emerald-700">
                    Method: {payload.paymentMethod.replace(/_/g, ' ').toUpperCase()}
                  </p>
                )}
                {typeof payload.changeDueCents === 'number' && payload.changeDueCents > 0 && (
                  <p className="text-lg font-mono font-semibold text-emerald-900 tabular-nums">
                    Change: {formatMoney(payload.changeDueCents, currency)}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="bg-[#14263D] text-white rounded-2xl p-6 text-center">
            <p className="text-base font-medium">{payload.message}</p>
          </div>
        </aside>
      </main>
    </div>
  );
}
