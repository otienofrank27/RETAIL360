import React, { useMemo, useState } from 'react';
import {
  Archive,
  Download,
  Edit2,
  PackagePlus,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { calculateGrossMarginPct, formatMoney } from '../../../shared/money.ts';
import type {
  BranchRecord,
  CustomerRecord,
  ProductRecord,
  SaleRecord,
  StockMovementRecord,
  SupplierRecord,
  TenantRecord,
} from '../../../shared/types.ts';
import { downloadCsv } from '../../lib/csvExport.ts';
import {
  btnDangerClass,
  btnPrimaryClass,
  btnSecondaryClass,
  EmptyState,
  formatIsoDate,
  inputClass,
  Modal,
  Panel,
} from '../UiPrimitives.tsx';
import { computeStockTotals } from './BackOfficeTypes.ts';

export function ProductsView({
  tenant,
  products,
  branches,
  onAddProduct,
  onEditProduct,
  onArchiveProduct,
  onAdjustStock,
  onLoadStarter,
  loadingStarter,
}: {
  tenant: TenantRecord;
  products: ProductRecord[];
  branches: BranchRecord[];
  onAddProduct: (presetCategory?: string) => void;
  onEditProduct: (product: ProductRecord) => void;
  onArchiveProduct: (product: ProductRecord) => Promise<void>;
  onAdjustStock: (product: ProductRecord) => void;
  onLoadStarter: () => Promise<void>;
  loadingStarter: boolean;
}) {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [sortBy, setSortBy] = useState<'name' | 'price' | 'stock'>('name');
  const [confirmArchive, setConfirmArchive] = useState<ProductRecord | null>(null);
  const [archiving, setArchiving] = useState(false);

  const activeProducts = useMemo(() => products.filter((p) => p.active !== false), [products]);
  const categories = useMemo(() => {
    const s = new Set<string>();
    activeProducts.forEach((p) => s.add(p.category));
    return ['All', ...Array.from(s).sort()];
  }, [activeProducts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeProducts
      .filter((p) => {
        if (categoryFilter !== 'All' && p.category !== categoryFilter) return false;
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.barcode || '').toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'price') return b.unitPriceCents - a.unitPriceCents;
        if (sortBy === 'stock') return a.stockQty - b.stockQty;
        return a.name.localeCompare(b.name);
      });
  }, [activeProducts, search, categoryFilter, sortBy]);

  const branchName = (id: string) => branches.find((b) => b.id === id)?.name || '—';

  const handleExportCsv = () => {
    downloadCsv(
      `retail360-products-${new Date().toISOString().slice(0, 10)}.csv`,
      ['SKU', 'Barcode', 'Name', 'Category', 'Branch', 'Cost', 'Price', 'Margin %', 'VAT %', 'Stock', 'Unit', 'Threshold', 'Expiry'],
      filtered.map((p) => [
        p.sku,
        p.barcode || '',
        p.name,
        p.category,
        branchName(p.branchId),
        (p.costPriceCents / 100).toFixed(2),
        (p.unitPriceCents / 100).toFixed(2),
        calculateGrossMarginPct(p.unitPriceCents, p.costPriceCents),
        p.taxRatePct,
        p.stockQty,
        p.unit,
        p.lowStockThreshold,
        p.expiryDate || '',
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
              placeholder="Search name, SKU, barcode..."
            />
          </div>
          <select
            className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            {categories.map((c) => (
              <option key={c} value={c}>{c === 'All' ? 'All Categories' : c}</option>
            ))}
          </select>
          <select
            className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'name' | 'price' | 'stock')}
          >
            <option value="name">Sort: Name</option>
            <option value="price">Sort: Highest Price</option>
            <option value="stock">Sort: Lowest Stock</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          {activeProducts.length > 0 && (
            <button type="button" onClick={handleExportCsv} className={btnSecondaryClass}>
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          )}
          <button type="button" onClick={() => onAddProduct()} className={btnPrimaryClass}>
            <Plus className="w-3.5 h-3.5" />
            Add Product
          </button>
        </div>
      </div>

      <Panel className="overflow-hidden">
        {activeProducts.length === 0 ? (
          <EmptyState
            title="No products in catalog"
            description="Create your first SKU or load a starter Kenyan retail catalog to begin ringing sales in the POS terminal."
            action={
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={loadingStarter}
                  onClick={() => void onLoadStarter()}
                  className={btnSecondaryClass}
                >
                  {loadingStarter ? 'Loading...' : 'Load Starter Catalog'}
                </button>
                <button type="button" onClick={() => onAddProduct()} className={btnPrimaryClass}>
                  <Plus className="w-3.5 h-3.5" />
                  Add Product
                </button>
              </div>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState title="No matching products" description="Adjust your search term or category filter." />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Product</th>
                  <th className="py-3 px-3 font-medium">Category</th>
                  <th className="py-3 px-3 font-medium text-right">Cost</th>
                  <th className="py-3 px-3 font-medium text-right">Price</th>
                  <th className="py-3 px-3 font-medium text-right">Margin</th>
                  <th className="py-3 px-3 font-medium text-right">Stock</th>
                  <th className="py-3 px-3 font-medium">Expiry</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((p) => {
                  const margin = calculateGrossMarginPct(p.unitPriceCents, p.costPriceCents);
                  const low = p.stockQty <= p.lowStockThreshold;
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {p.sku}
                          {p.barcode ? ` · ${p.barcode}` : ''}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300">{p.category}</td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-500">
                        {formatMoney(p.costPriceCents, tenant.currency)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                        {formatMoney(p.unitPriceCents, tenant.currency)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {margin}%
                      </td>
                      <td
                        className={`py-3 px-3 text-right font-mono tabular-nums font-medium ${
                          p.stockQty <= 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : low
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {p.stockQty} {p.unit}
                      </td>
                      <td className="py-3 px-3 text-slate-500 font-mono text-[11px]">
                        {p.expiryDate || '—'}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onAdjustStock(p)}
                            title="Adjust Stock"
                            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onEditProduct(p)}
                            title="Edit Product"
                            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmArchive(p)}
                            title="Archive Product"
                            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                          >
                            <Archive className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Modal
        open={Boolean(confirmArchive)}
        onClose={() => setConfirmArchive(null)}
        title="Archive Product"
        subtitle="Historical sales receipts remain intact and immutable."
        maxWidth="max-w-sm"
      >
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Archive <span className="font-semibold text-slate-900 dark:text-white">{confirmArchive?.name}</span>{' '}
          (<span className="font-mono">{confirmArchive?.sku}</span>)? It will be hidden from the active POS catalogue.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => setConfirmArchive(null)} className={btnSecondaryClass}>
            Cancel
          </button>
          <button
            type="button"
            disabled={archiving}
            onClick={async () => {
              if (!confirmArchive) return;
              setArchiving(true);
              try {
                await onArchiveProduct(confirmArchive);
                setConfirmArchive(null);
              } finally {
                setArchiving(false);
              }
            }}
            className={btnDangerClass}
          >
            {archiving ? 'Archiving...' : 'Confirm Archive'}
          </button>
        </div>
      </Modal>
    </div>
  );
}

export function CategoriesView({
  tenant,
  products,
  onAddProductInCategory,
}: {
  tenant: TenantRecord;
  products: ProductRecord[];
  onAddProductInCategory: (category: string) => void;
}) {
  const summary = useMemo(() => {
    const map = new Map<string, { skuCount: number; stockUnits: number; costValue: number; retailValue: number }>();
    for (const p of products) {
      if (p.active === false) continue;
      const cur = map.get(p.category) || { skuCount: 0, stockUnits: 0, costValue: 0, retailValue: 0 };
      const qty = Math.max(0, p.stockQty);
      map.set(p.category, {
        skuCount: cur.skuCount + 1,
        stockUnits: cur.stockUnits + qty,
        costValue: cur.costValue + qty * p.costPriceCents,
        retailValue: cur.retailValue + qty * p.unitPriceCents,
      });
    }
    return Array.from(map.entries())
      .map(([name, stats]) => ({ name, ...stats }))
      .sort((a, b) => b.retailValue - a.retailValue);
  }, [products]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-slate-500">
          Categories are derived live from your active product catalog ({summary.length} categories).
        </p>
        <button type="button" onClick={() => onAddProductInCategory('')} className={btnPrimaryClass}>
          <Plus className="w-3.5 h-3.5" />
          New Product / Category
        </button>
      </div>

      {summary.length === 0 ? (
        <Panel>
          <EmptyState
            title="No categories yet"
            description="Add products with category labels to organize your POS catalogue and valuation reports."
          />
        </Panel>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {summary.map((cat) => (
            <Panel key={cat.name} className="flex flex-col justify-between">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#14263D] dark:text-slate-100">{cat.name}</h3>
                  <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                    {cat.skuCount} SKUs · {cat.stockUnits} units
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onAddProductInCategory(cat.name)}
                  className="text-xs font-medium text-[#E87935] hover:underline shrink-0"
                >
                  + Add SKU
                </button>
              </div>
              <dl className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2 text-xs">
                <div>
                  <dt className="text-slate-500">Cost Value</dt>
                  <dd className="font-mono tabular-nums font-medium mt-0.5">
                    {formatMoney(cat.costValue, tenant.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Retail Value</dt>
                  <dd className="font-mono tabular-nums font-semibold mt-0.5">
                    {formatMoney(cat.retailValue, tenant.currency)}
                  </dd>
                </div>
              </dl>
            </Panel>
          ))}
        </div>
      )}
    </div>
  );
}

export function InventoryView({
  tenant,
  products,
  stockMovements,
  onAdjustStock,
}: {
  tenant: TenantRecord;
  products: ProductRecord[];
  stockMovements: StockMovementRecord[];
  onAdjustStock: (product: ProductRecord) => void;
}) {
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [search, setSearch] = useState('');

  const totals = useMemo(() => computeStockTotals(products), [products]);
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => p.active !== false)
      .filter((p) => (!lowStockOnly ? true : p.stockQty <= p.lowStockThreshold))
      .filter((p) => (!q ? true : p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)))
      .sort((a, b) => a.stockQty - b.stockQty);
  }, [products, lowStockOnly, search]);

  const handleExport = () => {
    downloadCsv(
      `retail360-inventory-${new Date().toISOString().slice(0, 10)}.csv`,
      ['SKU', 'Name', 'Stock Qty', 'Threshold', 'Unit Cost', 'Unit Price', 'Cost Valuation', 'Retail Valuation'],
      rows.map((p) => [
        p.sku,
        p.name,
        p.stockQty,
        p.lowStockThreshold,
        (p.costPriceCents / 100).toFixed(2),
        (p.unitPriceCents / 100).toFixed(2),
        ((Math.max(0, p.stockQty) * p.costPriceCents) / 100).toFixed(2),
        ((Math.max(0, p.stockQty) * p.unitPriceCents) / 100).toFixed(2),
      ]),
    );
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Panel>
          <p className="text-xs text-slate-500">Inventory Cost Value</p>
          <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-[#14263D] dark:text-slate-100">
            {formatMoney(totals.costValueCents, tenant.currency)}
          </p>
        </Panel>
        <Panel>
          <p className="text-xs text-slate-500">Potential Retail Value</p>
          <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {formatMoney(totals.retailValueCents, tenant.currency)}
          </p>
        </Panel>
        <Panel>
          <p className="text-xs text-slate-500">Low Stock SKUs</p>
          <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-amber-700 dark:text-amber-400">
            {totals.lowStockCount}
          </p>
        </Panel>
        <Panel>
          <p className="text-xs text-slate-500">Out of Stock</p>
          <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-rose-700 dark:text-rose-400">
            {totals.outOfStockCount}
          </p>
        </Panel>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              className={`${inputClass} pl-9`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter stock balances..."
            />
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={lowStockOnly}
              onChange={(e) => setLowStockOnly(e.target.checked)}
              className="rounded border-slate-300"
            />
            Low stock only
          </label>
        </div>
        <button type="button" onClick={handleExport} className={btnSecondaryClass}>
          <Download className="w-3.5 h-3.5" />
          Export Valuation CSV
        </button>
      </div>

      <Panel title="Current Stock Balances">
        {rows.length === 0 ? (
          <EmptyState title="No items match this filter" description="Clear filters to view all active inventory." />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">SKU / Product</th>
                  <th className="py-3 px-3 font-medium text-right">On Hand</th>
                  <th className="py-3 px-3 font-medium text-right">Threshold</th>
                  <th className="py-3 px-3 font-medium text-right">Cost Value</th>
                  <th className="py-3 px-3 font-medium text-right">Retail Value</th>
                  <th className="py-3 px-4 font-medium text-right">Adjust</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((p) => {
                  const qty = Math.max(0, p.stockQty);
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</p>
                        <p className="font-mono text-[11px] text-slate-500">{p.sku}</p>
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono tabular-nums font-medium ${
                          p.stockQty <= 0
                            ? 'text-rose-600'
                            : p.stockQty <= p.lowStockThreshold
                              ? 'text-amber-700 dark:text-amber-400'
                              : ''
                        }`}
                      >
                        {p.stockQty} {p.unit}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">
                        {p.lowStockThreshold}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {formatMoney(qty * p.costPriceCents, tenant.currency)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {formatMoney(qty * p.unitPriceCents, tenant.currency)}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button type="button" onClick={() => onAdjustStock(p)} className={btnSecondaryClass}>
                          Adjust
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Immutable Stock Movement Ledger" subtitle="Every sale, adjustment, and purchase receipt">
        {stockMovements.length === 0 ? (
          <EmptyState title="No stock movements recorded yet" description="Stock changes appear here automatically." />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-2.5 px-4 font-medium">When</th>
                  <th className="py-2.5 px-3 font-medium">Product</th>
                  <th className="py-2.5 px-3 font-medium">Type</th>
                  <th className="py-2.5 px-3 font-medium text-right">Delta</th>
                  <th className="py-2.5 px-4 font-medium">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {stockMovements.slice(0, 40).map((m) => (
                  <tr key={m.id}>
                    <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">{formatIsoDate(m.createdAt)}</td>
                    <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">
                      {productById.get(m.productId)?.name || m.productId}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                      {m.type}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                        m.quantityDelta >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {m.quantityDelta >= 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                    </td>
                    <td className="py-2.5 px-4 text-slate-500">{m.reason}</td>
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

export function CustomersView({
  tenant,
  customers,
  sales,
  onAddCustomer,
}: {
  tenant: TenantRecord;
  customers: CustomerRecord[];
  sales: SaleRecord[];
  onAddCustomer: () => void;
}) {
  const [search, setSearch] = useState('');
  const [inspectCustomer, setInspectCustomer] = useState<CustomerRecord | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter(
      (c) =>
        !q ||
        c.name.toLowerCase().includes(q) ||
        (c.phone || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q),
    );
  }, [customers, search]);

  const customerSales = useMemo(() => {
    if (!inspectCustomer) return [];
    return sales.filter((s) => s.customerId === inspectCustomer.id);
  }, [inspectCustomer, sales]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            className={`${inputClass} pl-9`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search customer name, phone, email..."
          />
        </div>
        <button type="button" onClick={onAddCustomer} className={btnPrimaryClass}>
          <Plus className="w-3.5 h-3.5" />
          Add Customer
        </button>
      </div>

      <Panel>
        {customers.length === 0 ? (
          <EmptyState
            title="No customers registered"
            description="Track credit accounts, loyalty points, and repeat purchase history."
            action={
              <button type="button" onClick={onAddCustomer} className={btnPrimaryClass}>
                Add First Customer
              </button>
            }
          />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Customer</th>
                  <th className="py-3 px-3 font-medium">Contact</th>
                  <th className="py-3 px-3 font-medium text-right">Credit Limit</th>
                  <th className="py-3 px-3 font-medium text-right">Balance</th>
                  <th className="py-3 px-3 font-medium text-right">Loyalty Pts</th>
                  <th className="py-3 px-4 font-medium text-right">History</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((c) => {
                  const orderCount = sales.filter((s) => s.customerId === c.id).length;
                  return (
                    <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">{c.name}</td>
                      <td className="py-3 px-3 text-slate-500">
                        {c.phone || '—'} {c.email ? `· ${c.email}` : ''}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        {formatMoney(c.creditLimitCents, tenant.currency)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        {formatMoney(c.balanceCents, tenant.currency)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">{c.loyaltyPoints}</td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => setInspectCustomer(c)}
                          className={btnSecondaryClass}
                        >
                          Orders ({orderCount})
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Modal
        open={Boolean(inspectCustomer)}
        onClose={() => setInspectCustomer(null)}
        title={inspectCustomer?.name || 'Customer History'}
        subtitle="Purchases linked to this customer profile"
        maxWidth="max-w-xl"
      >
        {customerSales.length === 0 ? (
          <EmptyState
            title="No linked transactions"
            description="Select this customer during checkout in the POS Terminal to link future receipts."
          />
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {customerSales.map((s) => (
              <div key={s.id} className="py-3 flex items-center justify-between gap-4">
                <div>
                  <p className="font-mono font-semibold text-slate-900 dark:text-slate-100">{s.receiptNo}</p>
                  <p className="text-slate-500">
                    {formatIsoDate(s.createdAt)} · {s.itemCount} item(s) · {s.paymentMethod.replace('_', ' ')}
                  </p>
                </div>
                <span className="font-mono tabular-nums font-semibold">
                  {formatMoney(s.totalCents, tenant.currency)}
                </span>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}

export function SuppliersView({
  suppliers,
  onAddSupplier,
}: {
  suppliers: SupplierRecord[];
  onAddSupplier: () => void;
}) {
  const [search, setSearch] = useState('');
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return suppliers.filter(
      (s) =>
        !q ||
        s.name.toLowerCase().includes(q) ||
        (s.contactName || '').toLowerCase().includes(q) ||
        (s.kraPin || '').toLowerCase().includes(q),
    );
  }, [suppliers, search]);

  const handleExport = () => {
    downloadCsv(
      `retail360-suppliers-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Name', 'Contact', 'Phone', 'Email', 'KRA PIN', 'Payment Terms (Days)'],
      filtered.map((s) => [s.name, s.contactName || '', s.phone || '', s.email || '', s.kraPin || '', s.paymentTermsDays]),
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            className={`${inputClass} pl-9`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search supplier name, contact, KRA PIN..."
          />
        </div>
        <div className="flex items-center gap-2">
          {suppliers.length > 0 && (
            <button type="button" onClick={handleExport} className={btnSecondaryClass}>
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          )}
          <button type="button" onClick={onAddSupplier} className={btnPrimaryClass}>
            <Plus className="w-3.5 h-3.5" />
            Add Supplier
          </button>
        </div>
      </div>

      <Panel>
        {suppliers.length === 0 ? (
          <EmptyState
            title="No suppliers recorded"
            description="Maintain your vendor directory, KRA PINs, and payment terms for stock receiving."
            action={
              <button type="button" onClick={onAddSupplier} className={btnPrimaryClass}>
                Add First Supplier
              </button>
            }
          />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Supplier</th>
                  <th className="py-3 px-3 font-medium">Contact</th>
                  <th className="py-3 px-3 font-medium">KRA PIN</th>
                  <th className="py-3 px-4 font-medium text-right">Terms</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((s) => (
                  <tr key={s.id}>
                    <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">{s.name}</td>
                    <td className="py-3 px-3 text-slate-500">
                      {s.contactName || '—'} {s.phone ? `· ${s.phone}` : ''} {s.email ? `· ${s.email}` : ''}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-600 dark:text-slate-300">{s.kraPin || '—'}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{s.paymentTermsDays} days</td>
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

export function PurchasesView({
  tenant,
  products,
  suppliers,
  stockMovements,
  onReceivePurchase,
}: {
  tenant: TenantRecord;
  products: ProductRecord[];
  suppliers: SupplierRecord[];
  stockMovements: StockMovementRecord[];
  onReceivePurchase: () => void;
}) {
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const receipts = useMemo(
    () => stockMovements.filter((m) => m.type === 'purchase_receipt'),
    [stockMovements],
  );
  const totalReceivedValueCents = useMemo(
    () => receipts.reduce((sum, r) => sum + Math.max(0, r.quantityDelta) * r.unitCostCents, 0),
    [receipts],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">
            Total received goods value:{' '}
            <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
              {formatMoney(totalReceivedValueCents, tenant.currency)}
            </span>
          </p>
        </div>
        <button
          type="button"
          disabled={products.filter((p) => p.active !== false).length === 0}
          onClick={onReceivePurchase}
          className={btnPrimaryClass}
        >
          <PackagePlus className="w-3.5 h-3.5" />
          Receive Purchase Stock
        </button>
      </div>

      {suppliers.length === 0 && (
        <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200">
          Tip: Add supplier records first to link Goods Received Notes (GRN) to specific vendors.
        </div>
      )}

      <Panel title="Received Goods History (GRN)" subtitle="Atomic stock increments recorded in the movement ledger">
        {receipts.length === 0 ? (
          <EmptyState
            title="No purchase receipts recorded"
            description="Record incoming vendor deliveries to update stock levels and unit cost prices automatically."
            action={
              products.length > 0 ? (
                <button type="button" onClick={onReceivePurchase} className={btnPrimaryClass}>
                  Receive First Delivery
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="overflow-x-auto -mx-5 -my-5">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4 font-medium">Date</th>
                  <th className="py-3 px-3 font-medium">Reference</th>
                  <th className="py-3 px-3 font-medium">Product</th>
                  <th className="py-3 px-3 font-medium text-right">Qty Received</th>
                  <th className="py-3 px-3 font-medium text-right">Unit Cost</th>
                  <th className="py-3 px-3 font-medium text-right">Line Cost</th>
                  <th className="py-3 px-4 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {receipts.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">{formatIsoDate(r.createdAt)}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">{r.referenceId || '—'}</td>
                    <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">
                      {productById.get(r.productId)?.name || r.productId}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-semibold">
                      +{r.quantityDelta}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {formatMoney(r.unitCostCents, tenant.currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">
                      {formatMoney(Math.max(0, r.quantityDelta) * r.unitCostCents, tenant.currency)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-500">{r.reason}</td>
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
