import React, { useMemo, useState } from 'react';
import {
  Barcode,
  Clock,
  LogOut,
  Moon,
  Receipt,
  RefreshCw,
  Search,
  ShoppingCart,
  Store,
  Sun,
  Wallet,
} from 'lucide-react';
import { Retail360Mark } from '../auth/AuthControls.tsx';
import { formatMoney, toMinorUnits } from '../../../shared/money.ts';
import type { EmployeeShiftRecord, StaffCredentialRecord, TenantRecord } from '../../../shared/types.ts';
import {
  closeRegisterShift,
  fetchShiftReport,
  openRegisterShift,
  type ShiftReportResponse,
  type TenantWorkspaceData,
} from '../../lib/dataService.ts';
import { useBarcodeScanner } from '../../lib/barcodeScanner.ts';
import {
  btnPrimaryClass,
  btnSecondaryClass,
  EmptyState,
  inputClass,
  labelClass,
  Modal,
  Panel,
} from '../UiPrimitives.tsx';

interface CashierDashboardProps {
  tenant: TenantRecord;
  workspace: TenantWorkspaceData;
  currentStaff: StaffCredentialRecord;
  userEmail: string;
  darkMode: boolean;
  onToggleDark: () => void;
  onOpenPos: () => void;
  onRefresh: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function CashierDashboard({
  tenant,
  workspace,
  currentStaff,
  userEmail,
  darkMode,
  onToggleDark,
  onOpenPos,
  onRefresh,
  onSignOut,
}: CashierDashboardProps) {
  const [search, setSearch] = useState('');
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [floatStr, setFloatStr] = useState('5000');
  const [countedStr, setCountedStr] = useState('');
  const [busyShift, setBusyShift] = useState(false);
  const [shiftReport, setShiftReport] = useState<ShiftReportResponse | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [lastScanned, setLastScanned] = useState<string | null>(null);

  const branch = workspace.branches.find((b) => b.id === currentStaff.branchId) || workspace.branches[0];
  const terminal =
    workspace.terminals.find((t) => t.branchId === branch?.id && t.status === 'active') ||
    workspace.terminals.find((t) => t.status === 'active');

  const activeShift: EmployeeShiftRecord | undefined = useMemo(
    () => workspace.shifts.find((s) => s.status === 'open' && s.staffId === currentStaff.id),
    [workspace.shifts, currentStaff.id],
  );

  // Global HID barcode scan lookup right from the cashier dashboard
  useBarcodeScanner({
    enabled: !shiftModalOpen && !shiftReport,
    onScan: (evt) => {
      setSearch(evt.value);
      setLastScanned(`${evt.format}: ${evt.value}`);
    },
  });

  const todayIso = new Date().toISOString().slice(0, 10);
  const mySales = workspace.sales.filter((s) => s.cashierStaffId === currentStaff.id);
  const todaysSales = mySales.filter((s) => String(s.createdAt || '').slice(0, 10) === todayIso);

  const todayStats = useMemo(() => {
    let grossCents = 0;
    let cashCents = 0;
    let digitalCents = 0;
    let discountCents = 0;
    for (const s of todaysSales) {
      grossCents += s.totalCents;
      discountCents += s.discountCents;
      if (s.paymentMethod === 'cash') cashCents += s.totalCents;
      else if (s.paymentMethod !== 'credit') digitalCents += s.totalCents;
    }
    return { count: todaysSales.length, grossCents, cashCents, digitalCents, discountCents };
  }, [todaysSales]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const active = workspace.products.filter((p) => p.active !== false);
    if (!q) return active.slice(0, 8);
    return active
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.barcode || '').toLowerCase().includes(q),
      )
      .slice(0, 20);
  }, [workspace.products, search]);

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branch || !terminal) {
      setFeedback({ tone: 'err', text: 'No active POS terminal is assigned to your branch yet.' });
      return;
    }
    setBusyShift(true);
    setFeedback(null);
    try {
      await openRegisterShift(tenant.id, {
        branchId: branch.id,
        terminalId: terminal.id,
        staffId: currentStaff.id,
        staffName: currentStaff.fullName,
        openingFloatCents: toMinorUnits(floatStr || '0'),
      });
      setShiftModalOpen(false);
      setFeedback({ tone: 'ok', text: 'Shift opened. You are ready to process sales.' });
      await onRefresh();
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to open shift.' });
    } finally {
      setBusyShift(false);
    }
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    setBusyShift(true);
    setFeedback(null);
    try {
      const countedCents = toMinorUnits(countedStr || '0');
      const liveExpected =
        (shiftReport?.report.expectedCashCents ?? activeShift.openingFloatCents + todayStats.cashCents);
      await closeRegisterShift(tenant.id, activeShift, countedCents, liveExpected);
      const finalReport = await fetchShiftReport(tenant.id, activeShift.id).catch(() => null);
      setShiftModalOpen(false);
      setCountedStr('');
      if (finalReport) setShiftReport(finalReport);
      setFeedback({ tone: 'ok', text: 'Shift closed and reconciled.' });
      await onRefresh();
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to close shift.' });
    } finally {
      setBusyShift(false);
    }
  };

  const openCloseShiftDialog = async () => {
    setShiftModalOpen(true);
    if (activeShift) {
      try {
        const rep = await fetchShiftReport(tenant.id, activeShift.id);
        setShiftReport(rep);
      } catch {
        setShiftReport(null);
      }
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] text-[#14263D] dark:text-slate-100">
      <header className="sticky top-0 z-20 h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1A2B] px-4 sm:px-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Retail360Mark className="w-7 h-7 shrink-0" />
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate">{tenant.name}</p>
            <p className="text-[11px] text-slate-500 truncate">
              Cashier Workspace · {branch?.name || 'Assigned Branch'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            title="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onToggleDark}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            title="Toggle theme"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button type="button" onClick={() => void onSignOut()} className={btnSecondaryClass}>
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4 sm:p-6 space-y-6">
        {/* Welcome & Primary CTA */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1A2B] p-5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold">Welcome, {currentStaff.fullName}</h1>
              <span className="font-mono text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                {currentStaff.employeeCode}
              </span>
            </div>
            <p className="text-xs text-slate-500 flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <Store className="w-3.5 h-3.5" /> {branch?.name || 'Unassigned'}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" />
                {activeShift
                  ? `Shift open since ${new Date(activeShift.openedAtIso).toLocaleTimeString()}`
                  : 'No open shift'}
              </span>
              <span>{userEmail}</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => (activeShift ? void openCloseShiftDialog() : setShiftModalOpen(true))}
              className={btnSecondaryClass}
            >
              <Wallet className="w-3.5 h-3.5" />
              {activeShift ? 'Close Shift' : 'Open Shift'}
            </button>
            <button type="button" onClick={onOpenPos} className={btnPrimaryClass}>
              <ShoppingCart className="w-3.5 h-3.5" />
              New Sale (POS)
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`rounded-lg border px-3.5 py-2.5 text-xs ${
              feedback.tone === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Today's Personal Sales */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {[
            { label: "Today's Sales", value: formatMoney(todayStats.grossCents, tenant.currency), sub: `${todayStats.count} transaction(s)` },
            { label: 'Cash Collected', value: formatMoney(todayStats.cashCents, tenant.currency), sub: 'Personal drawer' },
            { label: 'Digital / M-Pesa / Card', value: formatMoney(todayStats.digitalCents, tenant.currency), sub: 'Personal receipts' },
            { label: 'Discounts Applied', value: formatMoney(todayStats.discountCents, tenant.currency), sub: `Limit: ${currentStaff.maxDiscountPct}%` },
          ].map((card) => (
            <div
              key={card.label}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1A2B] p-4"
            >
              <p className="text-[11px] font-medium text-slate-500">{card.label}</p>
              <p className="text-lg font-bold font-mono tabular-nums mt-1">{card.value}</p>
              <p className="text-[11px] text-slate-400 mt-0.5">{card.sub}</p>
            </div>
          ))}
        </div>

        <div className="grid lg:grid-cols-2 gap-5">
          {/* Product Search & Barcode Scanner */}
          <Panel
            title="Product Lookup & Barcode Scanner"
            subtitle="Scan any barcode or type a product name/SKU to verify stock and price."
          >
            <div className="space-y-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  className={`${inputClass} pl-9`}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search product name, SKU, or scan barcode..."
                />
              </div>
              {lastScanned && (
                <p className="text-[11px] text-[#E87935] flex items-center gap-1 font-mono">
                  <Barcode className="w-3.5 h-3.5" /> Last scan: {lastScanned}
                </p>
              )}
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
                {filteredProducts.map((p) => (
                  <div key={p.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-medium truncate">{p.name}</p>
                      <p className="font-mono text-[10px] text-slate-400">
                        {p.sku}
                        {p.barcode ? ` · ${p.barcode}` : ''} · Stock: {p.stockQty}
                      </p>
                    </div>
                    <span className="font-mono font-semibold whitespace-nowrap">
                      {formatMoney(p.unitPriceCents, tenant.currency)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </Panel>

          {/* Personal Transaction History */}
          <Panel
            title="My Transaction History"
            subtitle="Only your own processed receipts are visible here."
          >
            {mySales.length === 0 ? (
              <EmptyState
                title="No sales yet"
                description="Open a shift and launch POS Terminal to ring up your first customer sale."
                action={
                  <button type="button" onClick={onOpenPos} className={btnPrimaryClass}>
                    <ShoppingCart className="w-3.5 h-3.5" />
                    Start New Sale
                  </button>
                }
              />
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
                {mySales.slice(0, 20).map((s) => (
                  <div key={s.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-mono font-semibold flex items-center gap-1.5">
                        <Receipt className="w-3.5 h-3.5 text-slate-400" />
                        {s.receiptNo}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {s.paymentMethod.replace(/_/g, ' ').toUpperCase()} · {s.itemCount} item(s) ·{' '}
                        {s.createdAt ? new Date(String(s.createdAt)).toLocaleString() : ''}
                      </p>
                    </div>
                    <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                      {formatMoney(s.totalCents, tenant.currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>

        {/* Recent Personal Activity */}
        <Panel title="My Shift & Activity Log" subtitle="Recent sales, discounts, drawer opens, and shift events logged under your account.">
          {(!workspace.cashierActivity || workspace.cashierActivity.length === 0) ? (
            <p className="text-xs text-slate-500">Activity will appear here as you process transactions and shifts.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {workspace.cashierActivity.slice(0, 15).map((a) => (
                <div key={a.id} className="py-2 flex items-start justify-between gap-3 text-xs">
                  <div>
                    <p className="font-medium">{a.summary}</p>
                    <p className="text-[10px] font-mono text-slate-400">
                      {a.eventType} {a.referenceId ? `· Ref ${a.referenceId}` : ''}
                    </p>
                  </div>
                  <span className="text-[10px] font-mono text-slate-400 whitespace-nowrap">
                    {a.createdAt ? new Date(String(a.createdAt)).toLocaleTimeString() : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </main>

      {/* Open / Close Shift Modal */}
      <Modal
        open={shiftModalOpen}
        onClose={() => setShiftModalOpen(false)}
        title={activeShift ? 'Close Shift & Reconcile Cash' : 'Open Shift'}
        subtitle={activeShift ? `Started ${new Date(activeShift.openedAtIso).toLocaleString()}` : `Branch: ${branch?.name || '—'}`}
      >
        {!activeShift ? (
          <form onSubmit={handleOpenShift} className="space-y-4">
            <div>
              <label className={labelClass}>Opening Cash Balance ({tenant.currency})</label>
              <input
                type="number"
                min={0}
                step="0.01"
                required
                className={`${inputClass} font-mono`}
                value={floatStr}
                onChange={(e) => setFloatStr(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShiftModalOpen(false)} className={btnSecondaryClass}>
                Cancel
              </button>
              <button type="submit" disabled={busyShift} className={btnPrimaryClass}>
                {busyShift ? 'Opening...' : 'Open Shift'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleCloseShift} className="space-y-4">
            <dl className="rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-1.5 font-mono">
              <div className="flex justify-between">
                <dt className="text-slate-500">Opening Balance</dt>
                <dd>{formatMoney(activeShift.openingFloatCents, tenant.currency)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Cash Sales</dt>
                <dd>{formatMoney(shiftReport?.report.totalCashSalesCents ?? todayStats.cashCents, tenant.currency)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Digital Payments</dt>
                <dd>{formatMoney(shiftReport?.report.totalDigitalSalesCents ?? todayStats.digitalCents, tenant.currency)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Refunds</dt>
                <dd className="text-rose-600">{formatMoney(shiftReport?.report.totalRefundsCents ?? 0, tenant.currency)}</dd>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-slate-200 dark:border-slate-700 font-semibold">
                <dt>Expected Closing Cash</dt>
                <dd>{formatMoney(shiftReport?.report.expectedCashCents ?? activeShift.openingFloatCents + todayStats.cashCents, tenant.currency)}</dd>
              </div>
            </dl>
            <div>
              <label className={labelClass}>Actual Closing Cash Counted ({tenant.currency})</label>
              <input
                type="number"
                min={0}
                step="0.01"
                required
                className={`${inputClass} font-mono`}
                value={countedStr}
                onChange={(e) => setCountedStr(e.target.value)}
                placeholder="Enter physical drawer total"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShiftModalOpen(false)} className={btnSecondaryClass}>
                Cancel
              </button>
              <button type="submit" disabled={busyShift} className={btnPrimaryClass}>
                {busyShift ? 'Closing...' : 'Close & Reconcile Shift'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Final Shift Report Modal */}
      {shiftReport && !shiftModalOpen && (
        <Modal
          open={true}
          onClose={() => setShiftReport(null)}
          title="Shift Reconciliation Report"
          subtitle={`${shiftReport.shift.staffName} · ${shiftReport.shift.status.toUpperCase()}`}
        >
          <dl className="text-xs font-mono space-y-2">
            <div className="flex justify-between"><dt className="text-slate-500">Transactions</dt><dd>{shiftReport.report.transactionCount}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Opening Cash</dt><dd>{formatMoney(shiftReport.shift.openingFloatCents, tenant.currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Total Cash Sales</dt><dd>{formatMoney(shiftReport.report.totalCashSalesCents, tenant.currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Total Digital Sales</dt><dd>{formatMoney(shiftReport.report.totalDigitalSalesCents, tenant.currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">Expected Cash</dt><dd>{formatMoney(shiftReport.report.expectedCashCents, tenant.currency)}</dd></div>
            {shiftReport.shift.closingCountedCents !== null && (
              <div className="flex justify-between"><dt className="text-slate-500">Actual Closing Cash</dt><dd>{formatMoney(shiftReport.shift.closingCountedCents, tenant.currency)}</dd></div>
            )}
            {shiftReport.report.varianceCents !== null && (
              <div className="flex justify-between pt-2 border-t border-slate-200 dark:border-slate-700 font-bold">
                <dt>Cash Difference</dt>
                <dd className={shiftReport.report.varianceCents === 0 ? 'text-emerald-600' : 'text-amber-600'}>
                  {formatMoney(shiftReport.report.varianceCents, tenant.currency)}
                </dd>
              </div>
            )}
          </dl>
          <div className="flex justify-end mt-4">
            <button type="button" onClick={() => setShiftReport(null)} className={btnPrimaryClass}>Done</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
