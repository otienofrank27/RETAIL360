import React, { useMemo, useState } from 'react';
import {
  Download,
  Eye,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  ShoppingCart,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMoney } from '../../../shared/money.ts';
import { INDUSTRY_LABELS, ROLE_LABELS, ROLE_PERMISSIONS } from '../../../shared/permissions.ts';
import type {
  AuditLogRecord,
  BranchRecord,
  ExpenseRecord,
  IntegrationStatus,
  ManagerOverrideRecord,
  ProductRecord,
  RefundRecord,
  SaleRecord,
  StaffCredentialRecord,
  TenantRecord,
  TenantRole,
  TerminalRecord,
} from '../../../shared/types.ts';
import { downloadCsv } from '../../lib/csvExport.ts';
import {
  btnDangerClass,
  btnPrimaryClass,
  btnSecondaryClass,
  EmptyState,
  formatIsoDate,
  inputClass,
  KpiStat,
  Panel,
} from '../UiPrimitives.tsx';
import {
  computeStockTotals,
  type SettingsTabKey,
  toTimestampMs,
} from './BackOfficeTypes.ts';
import { ReceiptModal } from '../receipts/ReceiptModal.tsx';
import { ReceiptDesignerView } from '../receipts/ReceiptDesignerView.tsx';

const CHART_COLORS = ['#14263D', '#E87935', '#2F6690', '#4A7C59', '#64748B'];

export function DashboardView({
  tenant,
  sales,
  refunds,
  products,
  branches,
  expenses,
  onOpenPos,
  onNavigateTransactions,
}: {
  tenant: TenantRecord;
  sales: SaleRecord[];
  refunds: RefundRecord[];
  products: ProductRecord[];
  branches: BranchRecord[];
  expenses: ExpenseRecord[];
  onOpenPos: () => void;
  onNavigateTransactions: () => void;
}) {
  const stockTotals = useMemo(() => computeStockTotals(products), [products]);
  const productCostMap = useMemo(
    () => new Map(products.map((p) => [p.id, p.costPriceCents])),
    [products],
  );

  const metrics = useMemo(() => {
    const grossSales = sales.reduce((sum, s) => sum + s.totalCents, 0);
    const totalRefunds = refunds.reduce((sum, r) => sum + r.amountCents, 0);
    const totalExpenses = expenses.reduce((sum, e) => sum + e.amountCents, 0);
    let cogs = 0;
    for (const s of sales) {
      for (const item of s.items) {
        cogs += (productCostMap.get(item.productId) || 0) * item.quantity;
      }
    }
    const netSales = grossSales - totalRefunds;
    const avgTicket = sales.length > 0 ? Math.round(grossSales / sales.length) : 0;
    const grossProfit = netSales - cogs;
    const pendingCount = sales.filter((s) => s.paymentStatus === 'pending_verification').length;
    return { grossSales, totalRefunds, totalExpenses, netSales, avgTicket, grossProfit, pendingCount };
  }, [sales, refunds, expenses, productCostMap]);

  const paymentData = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sales) {
      const label =
        s.paymentMethod === 'mpesa_stk'
          ? 'M-Pesa'
          : s.paymentMethod === 'cash'
            ? 'Cash'
            : s.paymentMethod === 'card'
              ? 'Card'
              : s.paymentMethod === 'split'
                ? 'Split'
                : 'Credit';
      map.set(label, (map.get(label) || 0) + s.totalCents / 100);
    }
    return Array.from(map.entries()).map(([method, amount]) => ({ method, amount: Number(amount.toFixed(2)) }));
  }, [sales]);

  const dailySalesData = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sales) {
      const ms = toTimestampMs(s.createdAt);
      const key = ms
        ? new Date(ms).toLocaleDateString('en-KE', { month: 'short', day: 'numeric', timeZone: 'Africa/Nairobi' })
        : 'Recent';
      map.set(key, (map.get(key) || 0) + s.totalCents / 100);
    }
    return Array.from(map.entries())
      .map(([day, revenue]) => ({ day, revenue: Number(revenue.toFixed(2)) }))
      .slice(-10);
  }, [sales]);

  const topProducts = useMemo(() => {
    const map = new Map<string, { name: string; sku: string; qty: number; revenueCents: number }>();
    for (const s of sales) {
      for (const item of s.items) {
        const cur = map.get(item.productId) || { name: item.name, sku: item.sku, qty: 0, revenueCents: 0 };
        map.set(item.productId, {
          ...cur,
          qty: cur.qty + item.quantity,
          revenueCents: cur.revenueCents + item.lineTotalCents,
        });
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.revenueCents - a.revenueCents)
      .slice(0, 6);
  }, [sales]);

  const branchPerf = useMemo(() => {
    return branches.map((b) => {
      const bSales = sales.filter((s) => s.branchId === b.id);
      return {
        id: b.id,
        name: b.name,
        code: b.code,
        count: bSales.length,
        revenueCents: bSales.reduce((sum, s) => sum + s.totalCents, 0),
      };
    });
  }, [branches, sales]);

  return (
    <div className="space-y-5">
      <Panel>
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-6 divide-y lg:divide-y-0 lg:divide-x divide-slate-100 dark:divide-slate-800">
          <KpiStat
            label="Gross Sales"
            value={formatMoney(metrics.grossSales, tenant.currency)}
            meta={`${sales.length} receipt(s) recorded`}
          />
          <div className="pt-4 lg:pt-0 lg:pl-6">
            <KpiStat
              label="Est. Gross Profit"
              value={formatMoney(metrics.grossProfit, tenant.currency)}
              meta={`Net after refunds & COGS`}
              tone={metrics.grossProfit >= 0 ? 'positive' : 'danger'}
            />
          </div>
          <div className="pt-4 lg:pt-0 lg:pl-6">
            <KpiStat
              label="Avg Ticket"
              value={formatMoney(metrics.avgTicket, tenant.currency)}
              meta="Per completed order"
            />
          </div>
          <div className="pt-4 lg:pt-0 lg:pl-6">
            <KpiStat
              label="Low Stock SKUs"
              value={String(stockTotals.lowStockCount + stockTotals.outOfStockCount)}
              meta={`${stockTotals.activeCount} active products`}
              tone={stockTotals.lowStockCount + stockTotals.outOfStockCount > 0 ? 'warning' : 'neutral'}
            />
          </div>
          <div className="pt-4 lg:pt-0 lg:pl-6">
            <KpiStat
              label="Pending Verification"
              value={String(metrics.pendingCount)}
              meta="M-Pesa / Card / Split"
              tone={metrics.pendingCount > 0 ? 'warning' : 'neutral'}
            />
          </div>
        </div>
      </Panel>

      <div className="grid lg:grid-cols-12 gap-5">
        <Panel
          title="Revenue Trend"
          subtitle={`Daily totals (${tenant.currency})`}
          className="lg:col-span-8"
          action={
            <button type="button" onClick={onOpenPos} className={btnPrimaryClass}>
              <ShoppingCart className="w-3.5 h-3.5" />
              Open POS
            </button>
          }
        >
          {dailySalesData.length === 0 ? (
            <EmptyState
              title="No sales data yet"
              description="Complete sales in the POS Terminal to populate live revenue analytics."
            />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailySalesData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={58} />
                  <Tooltip
                    formatter={(val) => [`${tenant.currency} ${Number(val).toLocaleString()}`, 'Revenue']}
                    contentStyle={{
                      borderRadius: 8,
                      border: '1px solid #cbd5e1',
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="revenue" fill="#14263D" radius={[4, 4, 0, 0]} maxBarSize={44} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel title="Payment Mix" subtitle="By settlement method" className="lg:col-span-4">
          {paymentData.length === 0 ? (
            <EmptyState title="No payments yet" description="Payment channel totals appear after checkout." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={paymentData} layout="vertical" margin={{ top: 8, right: 16, left: 8, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis
                    type="category"
                    dataKey="method"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                    width={54}
                  />
                  <Tooltip
                    formatter={(val) => [`${tenant.currency} ${Number(val).toLocaleString()}`, 'Total']}
                    contentStyle={{ borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12 }}
                  />
                  <Bar dataKey="amount" radius={[0, 4, 4, 0]} maxBarSize={28}>
                    {paymentData.map((entry, idx) => (
                      <Cell key={entry.method} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>

      <div className="grid lg:grid-cols-12 gap-5">
        <Panel title="Top-Selling Products" subtitle="Ranked by line revenue" className="lg:col-span-6">
          {topProducts.length === 0 ? (
            <EmptyState title="No product sales yet" description="Completed receipts automatically rank top SKUs." />
          ) : (
            <div className="overflow-x-auto -mx-5 -my-5">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Product</th>
                    <th className="py-2.5 px-3 font-medium text-right">Units Sold</th>
                    <th className="py-2.5 px-4 font-medium text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {topProducts.map((tp) => (
                    <tr key={tp.sku}>
                      <td className="py-2.5 px-4">
                        <p className="font-medium text-slate-900 dark:text-slate-100">{tp.name}</p>
                        <p className="font-mono text-[11px] text-slate-500">{tp.sku}</p>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{tp.qty}</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatMoney(tp.revenueCents, tenant.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel
          title="Recent Transactions"
          subtitle="Latest receipts across selected scope"
          className="lg:col-span-6"
          action={
            <button type="button" onClick={onNavigateTransactions} className="text-xs font-medium text-[#E87935] hover:underline">
              View all
            </button>
          }
        >
          {sales.length === 0 ? (
            <EmptyState title="No receipts recorded" description="Sales posted from the terminal appear here immediately." />
          ) : (
            <div className="overflow-x-auto -mx-5 -my-5">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Receipt</th>
                    <th className="py-2.5 px-3 font-medium">Cashier</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {sales.slice(0, 6).map((s) => (
                    <tr key={s.id}>
                      <td className="py-2.5 px-4 font-mono font-medium text-slate-900 dark:text-slate-100">
                        {s.receiptNo}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">{s.cashierName}</td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">{s.paymentStatus}</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatMoney(s.totalCents, tenant.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      {branches.length > 1 && (
        <Panel title="Branch Performance" subtitle="Live sales comparison by location">
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {branchPerf.map((b) => (
              <div key={b.id} className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800">
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">{b.name}</p>
                <p className="text-[11px] font-mono text-slate-500">{b.code}</p>
                <p className="mt-2 font-mono tabular-nums text-base font-semibold text-[#14263D] dark:text-slate-100">
                  {formatMoney(b.revenueCents, tenant.currency)}
                </p>
                <p className="text-[11px] text-slate-500">{b.count} receipt(s)</p>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}

export function TransactionsView({
  tenant,
  sales,
  branches,
}: {
  tenant: TenantRecord;
  sales: SaleRecord[];
  branches: BranchRecord[];
}) {
  const [search, setSearch] = useState('');
  const [methodFilter, setMethodFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedSale, setSelectedSale] = useState<SaleRecord | null>(null);

  const branchName = (id: string) => branches.find((b) => b.id === id)?.name || '—';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sales.filter((s) => {
      if (methodFilter !== 'all' && s.paymentMethod !== methodFilter) return false;
      if (statusFilter !== 'all' && s.paymentStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        s.receiptNo.toLowerCase().includes(q) ||
        s.cashierName.toLowerCase().includes(q) ||
        s.items.some((i) => i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q))
      );
    });
  }, [sales, search, methodFilter, statusFilter]);

  const handleExport = () => {
    downloadCsv(
      `retail360-transactions-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Receipt No', 'Date', 'Branch', 'Cashier', 'Items', 'Method', 'Status', 'Subtotal', 'Discount', 'VAT', 'Total'],
      filtered.map((s) => [
        s.receiptNo,
        formatIsoDate(s.createdAt),
        branchName(s.branchId),
        s.cashierName,
        s.itemCount,
        s.paymentMethod,
        s.paymentStatus,
        (s.subtotalCents / 100).toFixed(2),
        (s.discountCents / 100).toFixed(2),
        (s.taxCents / 100).toFixed(2),
        (s.totalCents / 100).toFixed(2),
      ]),
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              className={`${inputClass} pl-9`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search receipt #, cashier, item..."
            />
          </div>
          <select
            className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value)}
          >
            <option value="all">All Methods</option>
            <option value="cash">Cash</option>
            <option value="mpesa_stk">M-Pesa STK</option>
            <option value="card">Card</option>
            <option value="split">Split</option>
            <option value="credit">Credit</option>
          </select>
          <select
            className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All Statuses</option>
            <option value="paid_cash">Paid Cash</option>
            <option value="pending_verification">Pending Verification</option>
            <option value="credit_posted">Credit Posted</option>
            <option value="verified">Verified</option>
          </select>
        </div>
        <button type="button" onClick={handleExport} className={btnSecondaryClass}>
          <Download className="w-3.5 h-3.5" />
          Export CSV
        </button>
      </div>

      <Panel>
        {filtered.length === 0 ? (
          <EmptyState title="No transactions found" description="Try broadening your search or payment filters." />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Receipt</th>
                  <th className="py-3 px-3 font-medium">Date</th>
                  <th className="py-3 px-3 font-medium">Cashier</th>
                  <th className="py-3 px-3 font-medium">Method</th>
                  <th className="py-3 px-3 font-medium">Status</th>
                  <th className="py-3 px-3 font-medium text-right">Items</th>
                  <th className="py-3 px-3 font-medium text-right">Total</th>
                  <th className="py-3 px-4 font-medium text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {s.receiptNo}
                    </td>
                    <td className="py-2.5 px-3 text-slate-500 whitespace-nowrap">{formatIsoDate(s.createdAt)}</td>
                    <td className="py-2.5 px-3">{s.cashierName}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">{s.paymentMethod}</td>
                    <td
                      className={`py-2.5 px-3 font-mono text-[11px] ${
                        s.paymentStatus === 'pending_verification'
                          ? 'text-amber-700 dark:text-amber-400 font-medium'
                          : 'text-slate-500'
                      }`}
                    >
                      {s.paymentStatus}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{s.itemCount}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                      {formatMoney(s.totalCents, tenant.currency)}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedSale(s)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {selectedSale && (
        <ReceiptModal
          open={true}
          onClose={() => setSelectedSale(null)}
          tenant={tenant}
          sale={selectedSale}
          branch={branches.find((b) => b.id === selectedSale.branchId)}
          isReprint={true}
        />
      )}
    </div>
  );
}

export function RefundsView({
  tenant,
  refunds,
  onOpenPos,
}: {
  tenant: TenantRecord;
  refunds: RefundRecord[];
  onOpenPos: () => void;
}) {
  const totalRefundsCents = useMemo(() => refunds.reduce((s, r) => s + r.amountCents, 0), [refunds]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-500">
          Cumulative reversals:{' '}
          <span className="font-mono tabular-nums font-semibold text-rose-700 dark:text-rose-400">
            {formatMoney(totalRefundsCents, tenant.currency)}
          </span>{' '}
          ({refunds.length} record(s))
        </p>
        <button type="button" onClick={onOpenPos} className={btnPrimaryClass}>
          <RotateCcw className="w-3.5 h-3.5" />
          Process Refund in POS
        </button>
      </div>

      <Panel title="Immutable Refund Reversal Ledger" subtitle="All refunds require single-use manager PIN override">
        {refunds.length === 0 ? (
          <EmptyState
            title="No refund reversals recorded"
            description="Refunds processed with manager approval inside the POS terminal appear here permanently."
          />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Date</th>
                  <th className="py-3 px-3 font-medium">Receipt</th>
                  <th className="py-3 px-3 font-medium">Reason</th>
                  <th className="py-3 px-3 font-medium">Override Ref</th>
                  <th className="py-3 px-4 font-medium text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {refunds.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">{formatIsoDate(r.createdAt)}</td>
                    <td className="py-2.5 px-3 font-mono font-medium">{r.receiptNo}</td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">{r.reason}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">{r.overrideId || '—'}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-rose-700 dark:text-rose-400">
                      -{formatMoney(r.amountCents, tenant.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

export function ReportsView({
  tenant,
  sales,
  refunds,
  expenses,
  products,
  onAddExpense,
}: {
  tenant: TenantRecord;
  sales: SaleRecord[];
  refunds: RefundRecord[];
  expenses: ExpenseRecord[];
  products: ProductRecord[];
  onAddExpense: () => void;
}) {
  const [period, setPeriod] = useState<'all' | 'today' | '7d' | '30d'>('all');

  const cutoffMs = useMemo(() => {
    const now = Date.now();
    if (period === 'today') return new Date().setHours(0, 0, 0, 0);
    if (period === '7d') return now - 7 * 86400_000;
    if (period === '30d') return now - 30 * 86400_000;
    return 0;
  }, [period]);

  const scopedSales = useMemo(
    () => (cutoffMs === 0 ? sales : sales.filter((s) => toTimestampMs(s.createdAt) >= cutoffMs)),
    [sales, cutoffMs],
  );
  const scopedRefunds = useMemo(
    () => (cutoffMs === 0 ? refunds : refunds.filter((r) => toTimestampMs(r.createdAt) >= cutoffMs)),
    [refunds, cutoffMs],
  );
  const scopedExpenses = useMemo(
    () => (cutoffMs === 0 ? expenses : expenses.filter((e) => toTimestampMs(e.createdAt) >= cutoffMs)),
    [expenses, cutoffMs],
  );

  const productCostMap = useMemo(() => new Map(products.map((p) => [p.id, p.costPriceCents])), [products]);

  const pnl = useMemo(() => {
    const revenue = scopedSales.reduce((s, x) => s + x.totalCents, 0);
    const vat = scopedSales.reduce((s, x) => s + x.taxCents, 0);
    const discounts = scopedSales.reduce((s, x) => s + x.discountCents, 0);
    const refundTotal = scopedRefunds.reduce((s, x) => s + x.amountCents, 0);
    const expenseTotal = scopedExpenses.reduce((s, x) => s + x.amountCents, 0);
    let cogs = 0;
    for (const s of scopedSales) {
      for (const item of s.items) {
        cogs += (productCostMap.get(item.productId) || 0) * item.quantity;
      }
    }
    const netRevenue = revenue - refundTotal;
    const grossProfit = netRevenue - cogs;
    const netOperating = grossProfit - expenseTotal;
    return { revenue, vat, discounts, refundTotal, expenseTotal, cogs, netRevenue, grossProfit, netOperating };
  }, [scopedSales, scopedRefunds, scopedExpenses, productCostMap]);

  const cashierPerf = useMemo(() => {
    const map = new Map<string, { name: string; count: number; totalCents: number; discountsCents: number }>();
    for (const s of scopedSales) {
      const cur = map.get(s.cashierStaffId) || { name: s.cashierName, count: 0, totalCents: 0, discountsCents: 0 };
      map.set(s.cashierStaffId, {
        ...cur,
        count: cur.count + 1,
        totalCents: cur.totalCents + s.totalCents,
        discountsCents: cur.discountsCents + s.discountCents,
      });
    }
    return Array.from(map.values()).sort((a, b) => b.totalCents - a.totalCents);
  }, [scopedSales]);

  const exportSalesCsv = () => {
    downloadCsv(
      `retail360-sales-${period}.csv`,
      ['Receipt', 'Cashier', 'Method', 'Status', 'Subtotal', 'Discount', 'VAT', 'Total'],
      scopedSales.map((s) => [
        s.receiptNo,
        s.cashierName,
        s.paymentMethod,
        s.paymentStatus,
        (s.subtotalCents / 100).toFixed(2),
        (s.discountCents / 100).toFixed(2),
        (s.taxCents / 100).toFixed(2),
        (s.totalCents / 100).toFixed(2),
      ]),
    );
  };

  const exportTaxCsv = () => {
    downloadCsv(
      `retail360-tax-${period}.csv`,
      ['Receipt', 'Taxable Subtotal', 'Discount', 'VAT Collected', 'Gross Total'],
      scopedSales.map((s) => [
        s.receiptNo,
        ((s.subtotalCents - s.discountCents) / 100).toFixed(2),
        (s.discountCents / 100).toFixed(2),
        (s.taxCents / 100).toFixed(2),
        (s.totalCents / 100).toFixed(2),
      ]),
    );
  };

  const exportInventoryCsv = () => {
    downloadCsv(
      `retail360-inventory-valuation.csv`,
      ['SKU', 'Name', 'Stock', 'Cost', 'Cost Valuation', 'Retail Price', 'Retail Valuation'],
      products
        .filter((p) => p.active !== false)
        .map((p) => {
          const q = Math.max(0, p.stockQty);
          return [
            p.sku,
            p.name,
            p.stockQty,
            (p.costPriceCents / 100).toFixed(2),
            ((q * p.costPriceCents) / 100).toFixed(2),
            (p.unitPriceCents / 100).toFixed(2),
            ((q * p.unitPriceCents) / 100).toFixed(2),
          ];
        }),
    );
  };

  const exportCashierCsv = () => {
    downloadCsv(
      `retail360-cashier-performance-${period}.csv`,
      ['Cashier', 'Receipts', 'Discounts Given', 'Gross Sales'],
      cashierPerf.map((c) => [c.name, c.count, (c.discountsCents / 100).toFixed(2), (c.totalCents / 100).toFixed(2)]),
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-white dark:bg-slate-900">
          {([
            ['all', 'All Time'],
            ['today', 'Today'],
            ['7d', 'Last 7d'],
            ['30d', 'Last 30d'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setPeriod(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                period === key
                  ? 'bg-[#14263D] text-white dark:bg-slate-100 dark:text-[#14263D]'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={exportSalesCsv} className={btnSecondaryClass}>
            <Download className="w-3.5 h-3.5" />
            Sales CSV
          </button>
          <button type="button" onClick={exportTaxCsv} className={btnSecondaryClass}>
            <Download className="w-3.5 h-3.5" />
            Tax CSV
          </button>
          <button type="button" onClick={exportInventoryCsv} className={btnSecondaryClass}>
            <Download className="w-3.5 h-3.5" />
            Valuation CSV
          </button>
          <button type="button" onClick={exportCashierCsv} className={btnSecondaryClass}>
            <Download className="w-3.5 h-3.5" />
            Cashiers CSV
          </button>
        </div>
      </div>

      <Panel title="Profit & Loss Summary" subtitle={`Reporting window: ${period.toUpperCase()}`}>
        <dl className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          {[
            ['Gross Revenue', pnl.revenue, 'neutral'],
            ['Refunds Reversed', -pnl.refundTotal, 'danger'],
            ['Net Sales', pnl.netRevenue, 'neutral'],
            ['Estimated COGS', -pnl.cogs, 'neutral'],
            ['Gross Profit', pnl.grossProfit, pnl.grossProfit >= 0 ? 'positive' : 'danger'],
            ['VAT Collected', pnl.vat, 'neutral'],
            ['Operating Expenses', -pnl.expenseTotal, 'danger'],
            ['Net Operating Profit', pnl.netOperating, pnl.netOperating >= 0 ? 'positive' : 'danger'],
          ].map(([label, cents, tone]) => (
            <div key={String(label)} className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800">
              <dt className="text-slate-500">{label}</dt>
              <dd
                className={`mt-1 text-base font-mono tabular-nums font-semibold ${
                  tone === 'positive'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : tone === 'danger'
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-[#14263D] dark:text-slate-100'
                }`}
              >
                {formatMoney(Number(cents), tenant.currency)}
              </dd>
            </div>
          ))}
        </dl>
      </Panel>

      <div className="grid lg:grid-cols-12 gap-5">
        <Panel title="Cashier Performance" className="lg:col-span-6">
          {cashierPerf.length === 0 ? (
            <EmptyState title="No cashier activity" description="Sales by employee appear here." />
          ) : (
            <div className="overflow-x-auto -mx-5 -my-5">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Employee</th>
                    <th className="py-2.5 px-3 font-medium text-right">Orders</th>
                    <th className="py-2.5 px-3 font-medium text-right">Discounts</th>
                    <th className="py-2.5 px-4 font-medium text-right">Sales</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {cashierPerf.map((c) => (
                    <tr key={c.name}>
                      <td className="py-2.5 px-4 font-medium">{c.name}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{c.count}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">
                        {formatMoney(c.discountsCents, tenant.currency)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatMoney(c.totalCents, tenant.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel
          title="Operating Expenses"
          className="lg:col-span-6"
          action={
            <button type="button" onClick={onAddExpense} className={btnPrimaryClass}>
              <Plus className="w-3.5 h-3.5" />
              Record Expense
            </button>
          }
        >
          {scopedExpenses.length === 0 ? (
            <EmptyState title="No expenses recorded" description="Log rent, utilities, and petty cash outlays." />
          ) : (
            <div className="overflow-x-auto -mx-5 -my-5">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Category / Payee</th>
                    <th className="py-2.5 px-3 font-medium">Date</th>
                    <th className="py-2.5 px-4 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {scopedExpenses.map((e) => (
                    <tr key={e.id}>
                      <td className="py-2.5 px-4">
                        <p className="font-medium text-slate-900 dark:text-slate-100">{e.description}</p>
                        <p className="text-[11px] text-slate-500">{e.category} · {e.payee}</p>
                      </td>
                      <td className="py-2.5 px-3 text-slate-500 whitespace-nowrap">{formatIsoDate(e.createdAt)}</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatMoney(e.amountCents, tenant.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

export function EmployeesView({
  tenant,
  staff,
  branches,
  onAddEmployee,
}: {
  tenant: TenantRecord;
  staff: StaffCredentialRecord[];
  branches: BranchRecord[];
  onAddEmployee: () => void;
}) {
  const branchName = (id: string) => branches.find((b) => b.id === id)?.name || '—';
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-slate-500">
          Employee PINs are hashed server-side using <span className="font-mono">scrypt</span> and never stored in plaintext.
        </p>
        <button type="button" onClick={onAddEmployee} className={btnPrimaryClass}>
          <Plus className="w-3.5 h-3.5" />
          Register Employee
        </button>
      </div>
      <Panel>
        {staff.length === 0 ? (
          <EmptyState
            title="No POS employees registered"
            description="Add cashiers, supervisors, and managers with individual 4–6 digit PINs."
            action={
              <button type="button" onClick={onAddEmployee} className={btnPrimaryClass}>
                Register First Employee
              </button>
            }
          />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Employee</th>
                  <th className="py-3 px-3 font-medium">Role</th>
                  <th className="py-3 px-3 font-medium">Branch</th>
                  <th className="py-3 px-3 font-medium text-right">Max Discount</th>
                  <th className="py-3 px-3 font-medium text-right">Max Refund</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {staff.map((s) => (
                  <tr key={s.id}>
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{s.fullName}</p>
                      <p className="font-mono text-[11px] text-slate-500">{s.employeeCode}</p>
                    </td>
                    <td className="py-3 px-3">{ROLE_LABELS[s.role]}</td>
                    <td className="py-3 px-3 text-slate-500">{branchName(s.branchId)}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">{s.maxDiscountPct}%</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      {formatMoney(s.maxRefundCents, tenant.currency)}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                      {s.active ? 'active' : 'inactive'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

export function BranchesView({
  tenant,
  branches,
  sales,
  products,
  terminals,
  onAddBranch,
}: {
  tenant: TenantRecord;
  branches: BranchRecord[];
  sales: SaleRecord[];
  products: ProductRecord[];
  terminals: TerminalRecord[];
  onAddBranch: () => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-slate-500">{branches.length} location(s) configured under {tenant.name}.</p>
        <button type="button" onClick={onAddBranch} className={btnPrimaryClass}>
          <Plus className="w-3.5 h-3.5" />
          Add Branch
        </button>
      </div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {branches.map((b) => {
          const bSales = sales.filter((s) => s.branchId === b.id);
          const bRev = bSales.reduce((sum, s) => sum + s.totalCents, 0);
          const bSkus = products.filter((p) => p.branchId === b.id && p.active !== false).length;
          const bTerms = terminals.filter((t) => t.branchId === b.id && t.status === 'active').length;
          return (
            <Panel key={b.id}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#14263D] dark:text-slate-100">{b.name}</h3>
                  <p className="font-mono text-[11px] text-slate-500">{b.code} · {b.city}</p>
                </div>
                <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">{b.status}</span>
              </div>
              {b.location && <p className="mt-2 text-xs text-slate-500">{b.location}</p>}
              <dl className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-3 gap-2 text-xs">
                <div>
                  <dt className="text-slate-500">Revenue</dt>
                  <dd className="font-mono tabular-nums font-semibold mt-0.5 truncate">
                    {formatMoney(bRev, tenant.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">SKUs</dt>
                  <dd className="font-mono tabular-nums font-medium mt-0.5">{bSkus}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Registers</dt>
                  <dd className="font-mono tabular-nums font-medium mt-0.5">{bTerms}</dd>
                </div>
              </dl>
            </Panel>
          );
        })}
      </div>
    </div>
  );
}

export function SettingsView({
  tenant,
  branches,
  terminals,
  integrations,
  auditLogs,
  overrides,
  activeTab,
  onTabChange,
  onAddTerminal,
  onToggleTerminalStatus,
  canManageReceipts = true,
}: {
  tenant: TenantRecord;
  branches: BranchRecord[];
  terminals: TerminalRecord[];
  integrations: IntegrationStatus[];
  auditLogs: AuditLogRecord[];
  overrides: ManagerOverrideRecord[];
  activeTab: SettingsTabKey;
  onTabChange: (tab: SettingsTabKey) => void;
  onAddTerminal: () => void;
  onToggleTerminalStatus: (terminalId: string, nextStatus: 'active' | 'revoked') => Promise<void>;
  canManageReceipts?: boolean;
}) {
  const branchName = (id: string) => branches.find((b) => b.id === id)?.name || '—';

  const tabs: { key: SettingsTabKey; label: string }[] = [
    { key: 'profile', label: 'Business Profile' },
    { key: 'terminals', label: 'Registers & Terminals' },
    { key: 'tax', label: 'Tax & Compliance' },
    { key: 'receipts', label: 'Receipt Management' },
    { key: 'integrations', label: 'Integrations' },
    { key: 'audit', label: 'Audit Logs' },
    { key: 'roles', label: 'Roles & Permissions' },
  ];

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => onTabChange(t.key)}
            className={`px-3.5 py-2.5 text-xs font-medium whitespace-nowrap border-b-2 transition-colors ${
              activeTab === t.key
                ? 'border-[#14263D] dark:border-[#E87935] text-[#14263D] dark:text-slate-100'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeTab === 'profile' && (
        <Panel title="Business Profile" subtitle="Tenant metadata managed in Firestore">
          <dl className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5 text-xs">
            <div>
              <dt className="text-slate-500">Business Name</dt>
              <dd className="mt-1 font-semibold text-sm text-[#14263D] dark:text-slate-100">{tenant.name}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Industry</dt>
              <dd className="mt-1 font-medium">{INDUSTRY_LABELS[tenant.industry]}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Currency & Timezone</dt>
              <dd className="mt-1 font-mono">{tenant.currency} · {tenant.timezone}</dd>
            </div>
            <div>
              <dt className="text-slate-500">KRA PIN</dt>
              <dd className="mt-1 font-mono">{tenant.kraPin || 'Not set'}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Subscription Tier</dt>
              <dd className="mt-1 capitalize font-medium">{tenant.subscriptionTier}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Owner Account</dt>
              <dd className="mt-1 font-mono">{tenant.ownerEmail}</dd>
            </div>
          </dl>
        </Panel>
      )}

      {activeTab === 'terminals' && (
        <Panel
          title="Registered POS Terminals"
          subtitle="Device provisioning credentials & instant remote revocation"
          action={
            <button type="button" onClick={onAddTerminal} className={btnPrimaryClass}>
              <Plus className="w-3.5 h-3.5" />
              Register Terminal
            </button>
          }
        >
          {terminals.length === 0 ? (
            <EmptyState
              title="No terminals registered"
              description="Register your desktop or browser POS terminals before staff PIN login."
            />
          ) : (
            <div className="overflow-x-auto -mx-5 -my-5">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-3 px-4 font-medium">Terminal</th>
                    <th className="py-3 px-3 font-medium">Branch</th>
                    <th className="py-3 px-3 font-medium">Platform</th>
                    <th className="py-3 px-3 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {terminals.map((t) => (
                    <tr key={t.id}>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">{t.name}</p>
                        <p className="font-mono text-[11px] text-slate-500">{t.deviceCode}</p>
                      </td>
                      <td className="py-3 px-3 text-slate-500">{branchName(t.branchId)}</td>
                      <td className="py-3 px-3 font-mono text-[11px]">{t.platform}</td>
                      <td
                        className={`py-3 px-3 font-mono text-[11px] font-medium ${
                          t.status === 'active'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {t.status}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            void onToggleTerminalStatus(t.id, t.status === 'active' ? 'revoked' : 'active')
                          }
                          className={t.status === 'active' ? btnDangerClass : btnSecondaryClass}
                        >
                          {t.status === 'active' ? 'Revoke' : 'Reactivate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {activeTab === 'tax' && (
        <div className="grid lg:grid-cols-2 gap-5">
          <Panel title="Tax Configuration" subtitle="Default tax rates applied at SKU creation">
            <dl className="space-y-3 text-xs">
              <div className="flex justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                <dt className="text-slate-500">Default VAT Rate</dt>
                <dd className="font-mono font-semibold">{tenant.taxRatePercent}%</dd>
              </div>
              <div className="flex justify-between py-2 border-b border-slate-100 dark:border-slate-800">
                <dt className="text-slate-500">Tax ID / KRA PIN</dt>
                <dd className="font-mono">{tenant.kraPin || 'Not configured'}</dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-slate-500">Rounding Policy</dt>
                <dd className="font-mono">Minor-unit integer (HALF_UP)</dd>
              </div>
            </dl>
          </Panel>

          <Panel
            title="Receipt Templates & Designer"
            subtitle="Customize branding, layouts, QR verification, and thermal/A4 output"
            action={
              <button
                type="button"
                onClick={() => onTabChange('receipts')}
                className={btnPrimaryClass}
              >
                Open Receipt Designer
              </button>
            }
          >
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Manage 9 distinct receipt layout presets, business logo placement, branch-specific
              overrides, 58mm/80mm ESC/POS printing, A4 invoices, and cryptographic QR verification
              from the Receipt Management tab.
            </p>
          </Panel>
        </div>
      )}

      {activeTab === 'receipts' && (
        <ReceiptDesignerView
          tenant={tenant}
          branches={branches}
          canManage={canManageReceipts}
        />
      )}

      {activeTab === 'integrations' && (
        <div className="grid md:grid-cols-2 gap-5">
          {integrations.map((intg) => (
            <Panel key={intg.id} title={intg.label} subtitle={intg.description}>
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Configuration Status</span>
                  <span
                    className={`font-mono font-semibold ${
                      intg.configured ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {intg.configured ? `configured (${intg.mode})` : 'unconfigured'}
                  </span>
                </div>
                {intg.missingKeys.length > 0 && (
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-1">
                    <p className="font-medium text-slate-700 dark:text-slate-300">Required server env secrets:</p>
                    <p className="font-mono text-[11px] text-slate-500 break-all">{intg.missingKeys.join(', ')}</p>
                  </div>
                )}
              </div>
            </Panel>
          ))}
        </div>
      )}

      {activeTab === 'audit' && (
        <div className="space-y-5">
          <Panel title="Manager Override Decisions" subtitle="Every PIN override request (approved or rejected)">
            {overrides.length === 0 ? (
              <EmptyState title="No manager overrides logged" description="Discount, refund, and price overrides appear here." />
            ) : (
              <div className="overflow-x-auto -mx-5 -my-5">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">When</th>
                      <th className="py-2.5 px-3 font-medium">Action</th>
                      <th className="py-2.5 px-3 font-medium">Approver</th>
                      <th className="py-2.5 px-3 font-medium">Decision</th>
                      <th className="py-2.5 px-4 font-medium">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {overrides.map((o) => (
                      <tr key={o.id}>
                        <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">{formatIsoDate(o.createdAt)}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{o.actionType}</td>
                        <td className="py-2.5 px-3">{o.managerName}</td>
                        <td
                          className={`py-2.5 px-3 font-mono text-[11px] font-medium ${
                            o.decision === 'approved' ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {o.decision}
                        </td>
                        <td className="py-2.5 px-4 text-slate-500">{o.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel title="Tenant Audit Trail" subtitle="Append-only operational & security events">
            {auditLogs.length === 0 ? (
              <EmptyState title="No audit events yet" description="Actions are logged automatically." />
            ) : (
              <div className="overflow-x-auto -mx-5 -my-5">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4 font-medium">When</th>
                      <th className="py-2.5 px-3 font-medium">Action</th>
                      <th className="py-2.5 px-3 font-medium">Actor</th>
                      <th className="py-2.5 px-4 font-medium">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {auditLogs.slice(0, 40).map((log) => (
                      <tr key={log.id}>
                        <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">{formatIsoDate(log.createdAt)}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{log.action}</td>
                        <td className="py-2.5 px-3 text-slate-500">{log.actorEmail || log.actorRole}</td>
                        <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{log.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}

      {activeTab === 'roles' && (
        <Panel title="Roles & Permissions Matrix" subtitle="Live RBAC grants enforced across Retail360">
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {(Object.keys(ROLE_PERMISSIONS) as TenantRole[]).map((role) => (
              <div key={role} className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#14263D] dark:text-[#E87935]" />
                  <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">{ROLE_LABELS[role]}</h4>
                </div>
                <p className="text-[11px] text-slate-500 font-mono">
                  {ROLE_PERMISSIONS[role].length} permissions granted
                </p>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  {ROLE_PERMISSIONS[role].slice(0, 6).join(', ')}
                  {ROLE_PERMISSIONS[role].length > 6 ? '…' : ''}
                </p>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
