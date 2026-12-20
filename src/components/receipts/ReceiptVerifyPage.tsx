import React, { useEffect, useState } from 'react';
import { CheckCircle2, ShieldAlert } from 'lucide-react';
import { formatReceiptDate, formatReceiptMoney } from '../../../shared/receiptTemplates.ts';
import type { ReceiptVerificationSummary } from '../../../shared/receiptTypes.ts';
import { verifyReceiptTokenPublic } from '../../lib/receiptClient.ts';
import { Retail360Mark } from '../auth/AuthControls.tsx';

interface ReceiptVerifyPageProps {
  token: string;
}

export function ReceiptVerifyPage({ token }: ReceiptVerifyPageProps) {
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<ReceiptVerificationSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    verifyReceiptTokenPublic(token).then((res) => {
      if (!active) return;
      if (res.ok) {
        setResult(res);
      } else {
        setError(res.error);
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [token]);

  return (
    <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] text-slate-900 dark:text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white dark:bg-[#1C2A3B] border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm p-6 space-y-5">
        <div className="flex items-center gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
          <Retail360Mark className="h-9 rounded-lg" />
          <div>
            <h1 className="text-base font-semibold">Receipt Verification</h1>
            <p className="text-xs text-slate-500">Independent authenticity check</p>
          </div>
        </div>

        {loading ? (
          <p className="text-sm text-slate-500 py-8 text-center">Checking digital signature…</p>
        ) : error ? (
          <div className="space-y-3 text-center py-4">
            <ShieldAlert className="w-10 h-10 text-rose-600 mx-auto" />
            <h2 className="text-base font-semibold text-rose-700 dark:text-rose-400">
              Receipt Could Not Be Verified
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{error}</p>
          </div>
        ) : result ? (
          <div className="space-y-4">
            <div className="flex items-start gap-3 p-3.5 rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/30">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="text-xs">
                <p className="font-semibold text-emerald-900 dark:text-emerald-200">
                  {result.isRefund ? 'Authentic Refund Receipt' : 'Authentic Sales Receipt'}
                </p>
                <p className="text-emerald-800 dark:text-emerald-300 mt-0.5">
                  Digitally signed and confirmed against {result.source === 'database' ? 'the ledger record' : 'the issuing signature'}.
                </p>
              </div>
            </div>

            <dl className="text-xs space-y-2.5 divide-y divide-slate-100 dark:divide-slate-800">
              <div className="flex justify-between pt-1">
                <dt className="text-slate-500">Business</dt>
                <dd className="font-semibold text-right">{result.businessName}</dd>
              </div>
              {result.branchName && (
                <div className="flex justify-between pt-2.5">
                  <dt className="text-slate-500">Branch</dt>
                  <dd className="font-medium text-right">{result.branchName}</dd>
                </div>
              )}
              <div className="flex justify-between pt-2.5">
                <dt className="text-slate-500">Receipt Number</dt>
                <dd className="font-mono font-semibold">{result.receiptNo}</dd>
              </div>
              <div className="flex justify-between pt-2.5">
                <dt className="text-slate-500">Transaction Date</dt>
                <dd className="tabular-nums">{formatReceiptDate(result.issuedAtIso, 'dmy_12')}</dd>
              </div>
              <div className="flex justify-between pt-2.5">
                <dt className="text-slate-500">Payment Method</dt>
                <dd className="uppercase font-medium">{result.paymentMethod.replace(/_/g, ' ')}</dd>
              </div>
              <div className="flex justify-between pt-2.5">
                <dt className="text-slate-500">Payment Status</dt>
                <dd className="uppercase font-medium">{result.paymentStatus.replace(/_/g, ' ')}</dd>
              </div>
              {result.kraInvoiceNo && (
                <div className="flex justify-between pt-2.5">
                  <dt className="text-slate-500">Fiscal Invoice</dt>
                  <dd className="font-mono">{result.kraInvoiceNo}</dd>
                </div>
              )}
              <div className="flex justify-between pt-2.5">
                <dt className="text-slate-500">Tax (VAT)</dt>
                <dd className="font-mono tabular-nums">{formatReceiptMoney(result.taxCents, result.currency)}</dd>
              </div>
              <div className="flex justify-between pt-3 text-sm font-bold">
                <dt>Total Amount</dt>
                <dd className="font-mono tabular-nums">{formatReceiptMoney(result.totalCents, result.currency)}</dd>
              </div>
            </dl>
          </div>
        ) : null}

        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 text-center">
          <a href="/" className="text-xs font-medium text-[#14263D] dark:text-[#E87935] hover:underline">
            Return to Retail360
          </a>
        </div>
      </div>
    </div>
  );
}
