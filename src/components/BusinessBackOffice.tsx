import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Building2,
  ClipboardList,
  FolderTree,
  LayoutDashboard,
  LogOut,
  Menu,
  Monitor,
  MonitorSmartphone,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShoppingCart,
  Sun,
  TrendingUp,
  Truck,
  UserCheck,
  Users,
  Warehouse,
  X,
} from 'lucide-react';
import { Retail360Mark } from './auth/AuthControls.tsx';
import { formatMoney, toMinorUnits } from '../../shared/money.ts';
import { hasPermission } from '../../shared/permissions.ts';
import type {
  IntegrationStatus,
  ProductRecord,
  TenantRecord,
  TenantRole,
} from '../../shared/types.ts';
import {
  adjustProductStock,
  archiveProduct,
  createBranch,
  createCustomer,
  createProduct,
  createSupplier,
  initializeStarterCatalog,
  receivePurchaseStock,
  recordExpense,
  registerTerminal,
  updateProductDetails,
  updateTerminalStatus,
  type TenantWorkspaceData,
} from '../lib/dataService.ts';
import { useTheme } from './auth/ThemeContext.tsx';
import {
  btnPrimaryClass,
  btnSecondaryClass,
  inputClass,
  labelClass,
  Modal,
} from './UiPrimitives.tsx';
import {
  type BackOfficeNavKey,
  type SettingsTabKey,
} from './backoffice/BackOfficeTypes.ts';
import {
  CategoriesView,
  CustomersView,
  InventoryView,
  ProductsView,
  PurchasesView,
  SuppliersView,
} from './backoffice/BackOfficeOperationsViews.tsx';
import {
  BranchesView,
  DashboardView,
  RefundsView,
  ReportsView,
  SettingsView,
  TransactionsView,
} from './backoffice/BackOfficeFinanceAdminViews.tsx';
import { EmployeesManagementView } from './backoffice/EmployeesManagementView.tsx';
import { HardwareDevicesView } from './backoffice/HardwareDevicesView.tsx';
import { fetchReceiptTemplates } from '../lib/receiptClient.ts';

interface BusinessBackOfficeProps {
  tenant: TenantRecord;
  workspace: TenantWorkspaceData;
  integrations: IntegrationStatus[];
  userEmail: string;
  darkMode: boolean;
  onToggleDark: () => void;
  onRefresh: () => Promise<void>;
  onOpenPos: () => void;
  onBack: () => void;
  onSignOut: () => Promise<void>;
}

const NAV_ITEMS: { key: BackOfficeNavKey; label: string; icon: React.FC<{ className?: string }> }[] = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'pos', label: 'POS Terminal', icon: ShoppingCart },
  { key: 'products', label: 'Products', icon: Package },
  { key: 'categories', label: 'Categories', icon: FolderTree },
  { key: 'inventory', label: 'Inventory', icon: Warehouse },
  { key: 'customers', label: 'Customers', icon: Users },
  { key: 'suppliers', label: 'Suppliers', icon: Truck },
  { key: 'purchases', label: 'Purchases', icon: ClipboardList },
  { key: 'transactions', label: 'Transactions', icon: Receipt },
  { key: 'refunds', label: 'Returns & Refunds', icon: RotateCcw },
  { key: 'reports', label: 'Reports & Analytics', icon: TrendingUp },
  { key: 'employees', label: 'Employees', icon: UserCheck },
  { key: 'branches', label: 'Branches', icon: Building2 },
  { key: 'hardware', label: 'Hardware & Devices', icon: Printer },
  { key: 'settings', label: 'Settings', icon: Settings },
];

export function BusinessBackOffice({
  tenant,
  workspace,
  integrations,
  userEmail,
  onRefresh,
  onOpenPos,
  onBack,
  onSignOut,
}: BusinessBackOfficeProps) {
  const { preference, setPreference } = useTheme();

  const actorRole: TenantRole = workspace.myRole || 'owner';
  const visibleNavItems = useMemo(() => {
    return NAV_ITEMS.filter(({ key }) => {
      switch (key) {
        case 'employees':
          return hasPermission(actorRole, 'employees.manage');
        case 'branches':
          return hasPermission(actorRole, 'branches.manage');
        case 'settings':
          return hasPermission(actorRole, 'settings.manage') || hasPermission(actorRole, 'terminals.manage');
        case 'reports':
          return hasPermission(actorRole, 'reports.financial');
        case 'suppliers':
        case 'purchases':
          return hasPermission(actorRole, 'suppliers.manage') || hasPermission(actorRole, 'suppliers.view');
        case 'inventory':
          return hasPermission(actorRole, 'inventory.adjust') || hasPermission(actorRole, 'products.view');
        case 'refunds':
          return hasPermission(actorRole, 'refunds.approve') || hasPermission(actorRole, 'sales.create');
        case 'hardware':
          return hasPermission(actorRole, 'terminals.manage') || hasPermission(actorRole, 'settings.manage') || hasPermission(actorRole, 'sales.create');
        default:
          return true;
      }
    });
  }, [actorRole]);

  const [activeNav, setActiveNav] = useState<BackOfficeNavKey>('dashboard');
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>('profile');

  useEffect(() => {
    void fetchReceiptTemplates(tenant.id).catch(() => undefined);
  }, [tenant.id]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedBranchId, setSelectedBranchId] = useState<string>('all');
  const [globalSearch, setGlobalSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingStarter, setLoadingStarter] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductRecord | null>(null);
  const [prodBranchId, setProdBranchId] = useState('');
  const [prodSku, setProdSku] = useState('');
  const [prodBarcode, setProdBarcode] = useState('');
  const [prodName, setProdName] = useState('');
  const [prodCategory, setProdCategory] = useState('');
  const [prodPrice, setProdPrice] = useState('');
  const [prodCost, setProdCost] = useState('');
  const [prodTax, setProdTax] = useState(String(tenant.taxRatePercent ?? 16));
  const [prodUnit, setProdUnit] = useState('pcs');
  const [prodStock, setProdStock] = useState('0');
  const [prodThreshold, setProdThreshold] = useState('10');
  const [prodExpiry, setProdExpiry] = useState('');

  const [adjustTarget, setAdjustTarget] = useState<ProductRecord | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustReason, setAdjustReason] = useState('');

  const [purchaseModalOpen, setPurchaseModalOpen] = useState(false);
  const [purchProductId, setPurchProductId] = useState('');
  const [purchSupplierName, setPurchSupplierName] = useState('');
  const [purchQty, setPurchQty] = useState('');
  const [purchUnitCost, setPurchUnitCost] = useState('');
  const [purchRef, setPurchRef] = useState('');

  const [custModalOpen, setCustModalOpen] = useState(false);
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custEmail, setCustEmail] = useState('');
  const [custLimit, setCustLimit] = useState('0');

  const [supModalOpen, setSupModalOpen] = useState(false);
  const [supName, setSupName] = useState('');
  const [supContact, setSupContact] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supEmail, setSupEmail] = useState('');
  const [supKra, setSupKra] = useState('');
  const [supTerms, setSupTerms] = useState('30');

  const [expModalOpen, setExpModalOpen] = useState(false);
  const [expCategory, setExpCategory] = useState('Utilities');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expPayee, setExpPayee] = useState('');
  const [expRef, setExpRef] = useState('');

  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [branchCity, setBranchCity] = useState('');
  const [branchLocation, setBranchLocation] = useState('');

  const [termModalOpen, setTermModalOpen] = useState(false);
  const [termName, setTermName] = useState('');
  const [termCode, setTermCode] = useState('');
  const [termBranchId, setTermBranchId] = useState('');
  const [termPlatform, setTermPlatform] = useState<'web_pos' | 'windows_10_11' | 'linux' | 'macos'>('windows_10_11');
  const [provisionToken, setProvisionToken] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);

  const scopedProducts = useMemo(
    () =>
      selectedBranchId === 'all'
        ? workspace.products
        : workspace.products.filter((p) => p.branchId === selectedBranchId),
    [workspace.products, selectedBranchId],
  );
  const scopedSales = useMemo(
    () =>
      selectedBranchId === 'all'
        ? workspace.sales
        : workspace.sales.filter((s) => s.branchId === selectedBranchId),
    [workspace.sales, selectedBranchId],
  );
  const scopedRefunds = useMemo(
    () =>
      selectedBranchId === 'all'
        ? workspace.refunds
        : workspace.refunds.filter((r) => r.branchId === selectedBranchId),
    [workspace.refunds, selectedBranchId],
  );
  const scopedExpenses = useMemo(
    () =>
      selectedBranchId === 'all'
        ? workspace.expenses
        : workspace.expenses.filter((e) => e.branchId === selectedBranchId),
    [workspace.expenses, selectedBranchId],
  );
  const scopedCustomers = useMemo(
    () =>
      selectedBranchId === 'all'
        ? workspace.customers
        : workspace.customers.filter((c) => c.branchId === selectedBranchId),
    [workspace.customers, selectedBranchId],
  );
  const scopedMovements = useMemo(
    () =>
      selectedBranchId === 'all'
        ? workspace.stockMovements
        : workspace.stockMovements.filter((m) => m.branchId === selectedBranchId),
    [workspace.stockMovements, selectedBranchId],
  );

  const activeTerminalsCount = workspace.terminals.filter((t) => t.status === 'active').length;

  const notifications = useMemo(() => {
    const list: { id: string; title: string; detail: string; target: BackOfficeNavKey; tab?: SettingsTabKey }[] = [];
    const lowStock = workspace.products.filter((p) => p.active !== false && p.stockQty <= p.lowStockThreshold);
    if (lowStock.length > 0) {
      list.push({
        id: 'low-stock',
        title: `${lowStock.length} low-stock product(s)`,
        detail: lowStock.slice(0, 2).map((p) => p.name).join(', '),
        target: 'inventory',
      });
    }
    const pendingSales = workspace.sales.filter((s) => s.paymentStatus === 'pending_verification');
    if (pendingSales.length > 0) {
      list.push({
        id: 'pending-pay',
        title: `${pendingSales.length} payment(s) pending verification`,
        detail: 'Verify M-Pesa, card, or split settlements before reconciliation.',
        target: 'transactions',
      });
    }
    const revokedTerms = workspace.terminals.filter((t) => t.status === 'revoked');
    if (revokedTerms.length > 0) {
      list.push({
        id: 'revoked-term',
        title: `${revokedTerms.length} revoked POS terminal(s)`,
        detail: 'Review device security status under Settings.',
        target: 'settings',
        tab: 'terminals',
      });
    }
    const unconfigured = integrations.filter((i) => !i.configured);
    if (unconfigured.length > 0) {
      list.push({
        id: 'intg-missing',
        title: `${unconfigured.length} integration(s) need API keys`,
        detail: unconfigured.map((i) => i.label).join(', '),
        target: 'settings',
        tab: 'integrations',
      });
    }
    return list;
  }, [workspace.products, workspace.sales, workspace.terminals, integrations]);

  const searchResults = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return null;
    return {
      products: workspace.products
        .filter((p) => p.active !== false && (p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)))
        .slice(0, 4),
      sales: workspace.sales
        .filter((s) => s.receiptNo.toLowerCase().includes(q) || s.cashierName.toLowerCase().includes(q))
        .slice(0, 4),
      customers: workspace.customers
        .filter((c) => c.name.toLowerCase().includes(q) || (c.phone || '').toLowerCase().includes(q))
        .slice(0, 4),
    };
  }, [globalSearch, workspace.products, workspace.sales, workspace.customers]);

  const notify = (tone: 'ok' | 'err', text: string) => {
    setFeedback({ tone, text });
    if (tone === 'ok') {
      setTimeout(() => setFeedback(null), 3500);
    }
  };

  const handleNavClick = (key: BackOfficeNavKey) => {
    if (key === 'pos') {
      onOpenPos();
      return;
    }
    setActiveNav(key);
    setMobileMenuOpen(false);
  };

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const openAddProductModal = (presetCategory?: string) => {
    setEditingProduct(null);
    setProdBranchId(selectedBranchId !== 'all' ? selectedBranchId : workspace.branches[0]?.id || '');
    setProdSku(`SKU-${Math.floor(1000 + Math.random() * 9000)}`);
    setProdBarcode('');
    setProdName('');
    setProdCategory(presetCategory || '');
    setProdPrice('');
    setProdCost('');
    setProdTax(String(tenant.taxRatePercent ?? 16));
    setProdUnit('pcs');
    setProdStock('0');
    setProdThreshold('10');
    setProdExpiry('');
    setProductModalOpen(true);
  };

  const openEditProductModal = (p: ProductRecord) => {
    setEditingProduct(p);
    setProdBranchId(p.branchId);
    setProdSku(p.sku);
    setProdBarcode(p.barcode || '');
    setProdName(p.name);
    setProdCategory(p.category);
    setProdPrice((p.unitPriceCents / 100).toFixed(2));
    setProdCost((p.costPriceCents / 100).toFixed(2));
    setProdTax(String(p.taxRatePct));
    setProdUnit(p.unit);
    setProdStock(String(p.stockQty));
    setProdThreshold(String(p.lowStockThreshold));
    setProdExpiry(p.expiryDate || '');
    setProductModalOpen(true);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingProduct) {
        await updateProductDetails(tenant.id, editingProduct, {
          name: prodName,
          category: prodCategory || 'General',
          sku: prodSku,
          barcode: prodBarcode,
          unitPriceCents: toMinorUnits(prodPrice || '0'),
          costPriceCents: toMinorUnits(prodCost || '0'),
          taxRatePct: Number(prodTax) || 0,
          unit: prodUnit || 'pcs',
          lowStockThreshold: Number(prodThreshold) || 0,
          expiryDate: prodExpiry,
        });
        notify('ok', `Updated ${prodName}.`);
      } else {
        const targetBranch = prodBranchId || workspace.branches[0]?.id;
        if (!targetBranch) throw new Error('Create a branch first.');
        await createProduct(tenant.id, {
          branchId: targetBranch,
          sku: prodSku,
          barcode: prodBarcode || undefined,
          name: prodName,
          category: prodCategory || 'General',
          unitPriceCents: toMinorUnits(prodPrice || '0'),
          costPriceCents: toMinorUnits(prodCost || '0'),
          taxRatePct: Number(prodTax) || 0,
          unit: prodUnit || 'pcs',
          stockQty: Number(prodStock) || 0,
          lowStockThreshold: Number(prodThreshold) || 0,
          expiryDate: prodExpiry || undefined,
        });
        notify('ok', `Added product ${prodName}.`);
      }
      setProductModalOpen(false);
      await onRefresh();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to save product.');
    } finally {
      setSaving(false);
    }
  };

  const handleAdjustStockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    setSaving(true);
    try {
      await adjustProductStock(tenant.id, adjustTarget, Number(adjustDelta), adjustReason || 'Manual adjustment');
      setAdjustTarget(null);
      setAdjustDelta('');
      setAdjustReason('');
      notify('ok', `Stock adjusted for ${adjustTarget.name}.`);
      await onRefresh();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to adjust stock.');
    } finally {
      setSaving(false);
    }
  };

  const handleReceivePurchaseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const product = workspace.products.find((p) => p.id === purchProductId);
    if (!product) return;
    setSaving(true);
    try {
      await receivePurchaseStock(
        tenant.id,
        product,
        purchSupplierName.trim() || 'Direct Supplier',
        Number(purchQty),
        toMinorUnits(purchUnitCost || '0'),
        purchRef.trim() || `GRN-${Date.now().toString().slice(-5)}`,
      );
      setPurchaseModalOpen(false);
      setPurchQty('');
      setPurchRef('');
      notify('ok', `Received stock for ${product.name}.`);
      await onRefresh();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to receive stock.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddCustomerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await createCustomer(tenant.id, {
        branchId: selectedBranchId !== 'all' ? selectedBranchId : workspace.branches[0]?.id || '',
        name: custName,
        phone: custPhone || undefined,
        email: custEmail || undefined,
        creditLimitCents: toMinorUnits(custLimit || '0'),
      });
      setCustModalOpen(false);
      setCustName('');
      setCustPhone('');
      setCustEmail('');
      setCustLimit('0');
      notify('ok', 'Customer added.');
      await onRefresh();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to add customer.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddSupplierSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await createSupplier(tenant.id, {
        name: supName,
        contactName: supContact || undefined,
        phone: supPhone || undefined,
        email: supEmail || undefined,
        kraPin: supKra || undefined,
        paymentTermsDays: Number(supTerms) || 30,
      });
      setSupModalOpen(false);
      setSupName('');
      setSupContact('');
      setSupPhone('');
      setSupEmail('');
      setSupKra('');
      notify('ok', 'Supplier added.');
      await onRefresh();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to add supplier.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddExpenseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await recordExpense(tenant.id, {
        branchId: selectedBranchId !== 'all' ? selectedBranchId : workspace.branches[0]?.id || '',
        category: expCategory,
        description: expDesc,
        amountCents: toMinorUnits(expAmount || '0'),
        payee: expPayee,
        reference: expRef || undefined,
      });
      setExpModalOpen(false);
      setExpDesc('');
      setExpAmount('');
      setExpPayee('');
      setExpRef('');
      notify('ok', 'Expense recorded.');
      await onRefresh();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to record expense.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddBranchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await createBranch(tenant.id, {
        name: branchName,
        code: branchCode,
        city: branchCity,
        location: branchLocation || undefined,
      });
      setBranchModalOpen(false);
      setBranchName('');
      setBranchCode('');
      setBranchCity('');
      setBranchLocation('');
      notify('ok', `Created branch ${branchName}.`);
      await onRefresh();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to create branch.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddTerminalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await registerTerminal(tenant.id, {
        branchId: termBranchId || workspace.branches[0]?.id || '',
        deviceCode: termCode,
        name: termName,
        platform: termPlatform,
      });
      setProvisionToken(res.provisioningTokenPreview);
      setTermName('');
      setTermCode('');
      notify('ok', `Registered terminal ${res.terminal.name}.`);
      await onRefresh();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to register terminal.');
    } finally {
      setSaving(false);
    }
  };

  const currentNavLabel = NAV_ITEMS.find((n) => n.key === activeNav)?.label || 'Dashboard';

  const SidebarContent = (
    <div className="flex flex-col h-full">
      <div className="h-14 px-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2.5 shrink-0">
        <Retail360Mark className={sidebarCollapsed ? 'w-9 rounded-lg' : 'h-9 rounded-lg'} />
        {!sidebarCollapsed && (
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-[#14263D] dark:text-white truncate">{tenant.name}</p>
            <p className="text-[10px] text-slate-500 uppercase tracking-wider truncate">Retail360 Back Office</p>
          </div>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-0.5">
        {visibleNavItems.map(({ key, label, icon: Icon }) => {
          const active = activeNav === key;
          const isPos = key === 'pos';
          return (
            <button
              key={key}
              type="button"
              onClick={() => handleNavClick(key)}
              title={sidebarCollapsed ? label : undefined}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                active
                  ? 'bg-[#14263D] text-white dark:bg-[#E87935]'
                  : isPos
                    ? 'bg-[#E87935]/10 text-[#c96223] dark:text-[#f29b63] hover:bg-[#E87935]/20 my-1'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              } ${sidebarCollapsed ? 'justify-center px-0' : ''}`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {!sidebarCollapsed && <span className="truncate">{label}</span>}
            </button>
          );
        })}
      </nav>

      <div className="p-2 border-t border-slate-200 dark:border-slate-800 shrink-0">
        <button
          type="button"
          onClick={() => void onSignOut()}
          title={sidebarCollapsed ? 'Sign Out' : undefined}
          className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors ${
            sidebarCollapsed ? 'justify-center px-0' : ''
          }`}
        >
          <LogOut className="w-4 h-4 shrink-0" />
          {!sidebarCollapsed && <span>Sign Out</span>}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] text-slate-900 dark:text-slate-100 flex">
      <aside
        className={`hidden lg:flex flex-col shrink-0 bg-white dark:bg-[#1C2A3B] border-r border-slate-200 dark:border-slate-800 sticky top-0 h-screen transition-[width] duration-200 ${
          sidebarCollapsed ? 'w-[68px]' : 'w-60'
        }`}
      >
        {SidebarContent}
      </aside>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/50" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-[82vw] bg-white dark:bg-[#1C2A3B] h-full shadow-xl flex flex-col">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close menu"
              className="absolute top-3 right-3 p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
            {SidebarContent}
          </aside>
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 h-14 px-4 lg:px-6 bg-white dark:bg-[#1C2A3B] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="lg:hidden p-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
            >
              <Menu className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              aria-label="Toggle sidebar"
              className="hidden lg:inline-flex p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
            </button>
            <h1 className="text-sm font-semibold text-[#14263D] dark:text-white truncate">
              {currentNavLabel}
            </h1>
          </div>

          <div className="hidden md:block relative flex-1 max-w-sm mx-2">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
              placeholder="Search products, receipts, customers..."
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:bg-white dark:focus:bg-slate-950 focus:border-[#14263D]"
            />
            {searchFocused && searchResults && (
              <div className="absolute left-0 right-0 mt-1.5 bg-white dark:bg-[#1C2A3B] border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg p-2 space-y-2 max-h-80 overflow-y-auto z-50">
                {searchResults.products.length === 0 &&
                searchResults.sales.length === 0 &&
                searchResults.customers.length === 0 ? (
                  <p className="text-xs text-slate-500 p-2">No matching records.</p>
                ) : (
                  <>
                    {searchResults.products.length > 0 && (
                      <div>
                        <p className="text-[10px] font-semibold uppercase text-slate-400 px-2 pb-1">Products</p>
                        {searchResults.products.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onMouseDown={() => {
                              setActiveNav('products');
                              setGlobalSearch('');
                            }}
                            className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex justify-between text-xs"
                          >
                            <span className="truncate font-medium">{p.name}</span>
                            <span className="font-mono text-slate-500">{p.sku}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {searchResults.sales.length > 0 && (
                      <div>
                        <p className="text-[10px] font-semibold uppercase text-slate-400 px-2 pb-1">Transactions</p>
                        {searchResults.sales.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onMouseDown={() => {
                              setActiveNav('transactions');
                              setGlobalSearch('');
                            }}
                            className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex justify-between text-xs"
                          >
                            <span className="font-mono font-medium">{s.receiptNo}</span>
                            <span className="font-mono text-slate-500">{formatMoney(s.totalCents, tenant.currency)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {searchResults.customers.length > 0 && (
                      <div>
                        <p className="text-[10px] font-semibold uppercase text-slate-400 px-2 pb-1">Customers</p>
                        {searchResults.customers.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onMouseDown={() => {
                              setActiveNav('customers');
                              setGlobalSearch('');
                            }}
                            className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex justify-between text-xs"
                          >
                            <span className="font-medium truncate">{c.name}</span>
                            <span className="text-slate-500">{c.phone || '—'}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <select
              aria-label="Filter by branch"
              value={selectedBranchId}
              onChange={(e) => setSelectedBranchId(e.target.value)}
              className="hidden sm:block px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 max-w-[150px]"
            >
              <option value="all">All Branches</option>
              {workspace.branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={onOpenPos}
              className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              title="Open POS Terminal"
            >
              <MonitorSmartphone className="w-3.5 h-3.5 text-emerald-600" />
              <span className="font-mono tabular-nums">{activeTerminalsCount} active</span>
            </button>

            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleManualRefresh()}
              aria-label="Refresh workspace"
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((v) => !v);
                  setProfileOpen(false);
                }}
                aria-label="Notifications"
                className="relative p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Bell className="w-4 h-4" />
                {notifications.length > 0 && (
                  <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-[#E87935] text-white text-[10px] font-bold flex items-center justify-center">
                    {notifications.length}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-[#1C2A3B] border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg p-3 z-50 space-y-2">
                  <div className="flex items-center justify-between pb-1.5 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-xs font-semibold">Alerts</span>
                    <button type="button" onClick={() => setNotifOpen(false)} className="text-slate-400 hover:text-slate-600">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {notifications.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">All systems clear.</p>
                  ) : (
                    notifications.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          setActiveNav(n.target);
                          if (n.tab) setSettingsTab(n.tab);
                          setNotifOpen(false);
                        }}
                        className="w-full text-left p-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                      >
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">{n.title}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">{n.detail}</p>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((v) => !v);
                  setNotifOpen(false);
                }}
                className="flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span className="w-6 h-6 rounded-md bg-[#14263D] dark:bg-slate-100 text-white dark:text-[#14263D] text-[11px] font-bold flex items-center justify-center">
                  {(userEmail[0] || 'U').toUpperCase()}
                </span>
                <span className="hidden md:inline text-xs font-medium max-w-[120px] truncate">{userEmail}</span>
              </button>
              {profileOpen && (
                <div className="absolute right-0 mt-2 w-60 bg-white dark:bg-[#1C2A3B] border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg p-2 z-50 space-y-2">
                  <div className="px-2 py-1.5 border-b border-slate-100 dark:border-slate-800">
                    <p className="text-xs font-semibold truncate">{userEmail}</p>
                    <p className="text-[11px] text-slate-500 truncate">{tenant.name}</p>
                  </div>
                  <div className="px-2 py-1">
                    <p className="text-[10px] font-semibold uppercase text-slate-400 mb-1.5">Theme</p>
                    <div className="grid grid-cols-3 gap-1">
                      {([
                        ['light', 'Light', Sun],
                        ['dark', 'Dark', Moon],
                        ['system', 'Sys', Monitor],
                      ] as const).map(([key, label, Icon]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setPreference(key)}
                          className={`flex items-center justify-center gap-1 py-1.5 rounded-md text-[11px] font-medium border ${
                            preference === key
                              ? 'bg-[#14263D] text-white border-[#14263D] dark:bg-[#E87935] dark:border-[#E87935]'
                              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          <Icon className="w-3 h-3" />
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="border-t border-slate-100 dark:border-slate-800 pt-1">
                    <button
                      type="button"
                      onClick={() => void onSignOut()}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign Out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto space-y-4">
          {feedback && (
            <div
              className={`flex items-center justify-between px-4 py-2.5 rounded-lg border text-xs ${
                feedback.tone === 'ok'
                  ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                  : 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200'
              }`}
            >
              <span>{feedback.text}</span>
              <button type="button" onClick={() => setFeedback(null)}>
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {activeNav === 'dashboard' && (
            <DashboardView
              tenant={tenant}
              sales={scopedSales}
              refunds={scopedRefunds}
              products={scopedProducts}
              branches={workspace.branches}
              expenses={scopedExpenses}
              onOpenPos={onOpenPos}
              onNavigateTransactions={() => setActiveNav('transactions')}
            />
          )}

          {activeNav === 'products' && (
            <ProductsView
              tenant={tenant}
              products={scopedProducts}
              branches={workspace.branches}
              onAddProduct={openAddProductModal}
              onEditProduct={openEditProductModal}
              onArchiveProduct={async (p) => {
                try {
                  await archiveProduct(tenant.id, p);
                  notify('ok', `Archived ${p.name}.`);
                  await onRefresh();
                } catch (err) {
                  notify('err', err instanceof Error ? err.message : 'Unable to archive product.');
                }
              }}
              onAdjustStock={(p) => {
                setAdjustTarget(p);
                setAdjustDelta('');
                setAdjustReason('');
              }}
              onLoadStarter={async () => {
                const branchId = selectedBranchId !== 'all' ? selectedBranchId : workspace.branches[0]?.id;
                if (!branchId) return;
                setLoadingStarter(true);
                try {
                  await initializeStarterCatalog(tenant.id, branchId);
                  notify('ok', 'Starter retail catalog added.');
                  await onRefresh();
                } catch (err) {
                  notify('err', err instanceof Error ? err.message : 'Failed to load starter catalog.');
                } finally {
                  setLoadingStarter(false);
                }
              }}
              loadingStarter={loadingStarter}
            />
          )}

          {activeNav === 'categories' && (
            <CategoriesView
              tenant={tenant}
              products={scopedProducts}
              onAddProductInCategory={(cat) => openAddProductModal(cat)}
            />
          )}

          {activeNav === 'inventory' && (
            <InventoryView
              tenant={tenant}
              products={scopedProducts}
              stockMovements={scopedMovements}
              onAdjustStock={(p) => {
                setAdjustTarget(p);
                setAdjustDelta('');
                setAdjustReason('');
              }}
            />
          )}

          {activeNav === 'customers' && (
            <CustomersView
              tenant={tenant}
              customers={scopedCustomers}
              sales={scopedSales}
              onAddCustomer={() => setCustModalOpen(true)}
            />
          )}

          {activeNav === 'suppliers' && (
            <SuppliersView
              suppliers={workspace.suppliers}
              onAddSupplier={() => setSupModalOpen(true)}
            />
          )}

          {activeNav === 'purchases' && (
            <PurchasesView
              tenant={tenant}
              products={scopedProducts}
              suppliers={workspace.suppliers}
              stockMovements={scopedMovements}
              onReceivePurchase={() => {
                const firstActive = scopedProducts.find((p) => p.active !== false);
                setPurchProductId(firstActive?.id || '');
                setPurchSupplierName(workspace.suppliers[0]?.name || '');
                setPurchUnitCost(firstActive ? (firstActive.costPriceCents / 100).toFixed(2) : '');
                setPurchQty('');
                setPurchRef('');
                setPurchaseModalOpen(true);
              }}
            />
          )}

          {activeNav === 'transactions' && (
            <TransactionsView
              tenant={tenant}
              sales={scopedSales}
              branches={workspace.branches}
            />
          )}

          {activeNav === 'refunds' && (
            <RefundsView
              tenant={tenant}
              refunds={scopedRefunds}
              onOpenPos={onOpenPos}
            />
          )}

          {activeNav === 'reports' && (
            <ReportsView
              tenant={tenant}
              sales={scopedSales}
              refunds={scopedRefunds}
              expenses={scopedExpenses}
              products={scopedProducts}
              onAddExpense={() => setExpModalOpen(true)}
            />
          )}

          {activeNav === 'employees' && hasPermission(actorRole, 'employees.manage') && (
            <EmployeesManagementView
              tenant={tenant}
              actorRole={actorRole}
              staff={workspace.staff}
              branches={workspace.branches}
              sales={workspace.sales}
              onRefresh={onRefresh}
            />
          )}

          {activeNav === 'branches' && (
            <BranchesView
              tenant={tenant}
              branches={workspace.branches}
              sales={workspace.sales}
              products={workspace.products}
              terminals={workspace.terminals}
              onAddBranch={() => setBranchModalOpen(true)}
            />
          )}

          {activeNav === 'hardware' && (
            <HardwareDevicesView
              tenant={tenant}
              workspace={workspace}
            />
          )}

          {activeNav === 'settings' && (
            <SettingsView
              tenant={tenant}
              branches={workspace.branches}
              terminals={workspace.terminals}
              integrations={integrations}
              auditLogs={workspace.auditLogs}
              overrides={workspace.overrides}
              activeTab={settingsTab}
              onTabChange={setSettingsTab}
              onAddTerminal={() => {
                setTermBranchId(workspace.branches[0]?.id || '');
                setProvisionToken(null);
                setTermModalOpen(true);
              }}
              onToggleTerminalStatus={async (id, next) => {
                try {
                  await updateTerminalStatus(tenant.id, id, next);
                  notify('ok', `Terminal marked ${next}.`);
                  await onRefresh();
                } catch (err) {
                  notify('err', err instanceof Error ? err.message : 'Unable to update terminal.');
                }
              }}
              canManageReceipts={
                hasPermission(actorRole, 'settings.manage') ||
                hasPermission(actorRole, 'tax.configure')
              }
            />
          )}
        </main>
      </div>

      <Modal
        open={productModalOpen}
        onClose={() => setProductModalOpen(false)}
        title={editingProduct ? 'Edit Product' : 'Add Product'}
        subtitle={editingProduct ? editingProduct.sku : 'Create a new SKU in your catalog'}
      >
        <form onSubmit={handleSaveProduct} className="space-y-3.5">
          <div className="grid sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className={labelClass}>Product Name</label>
              <input required className={inputClass} value={prodName} onChange={(e) => setProdName(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>SKU</label>
              <input required className={`${inputClass} font-mono`} value={prodSku} onChange={(e) => setProdSku(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Barcode (optional)</label>
              <input className={`${inputClass} font-mono`} value={prodBarcode} onChange={(e) => setProdBarcode(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Category</label>
              <input required className={inputClass} value={prodCategory} onChange={(e) => setProdCategory(e.target.value)} placeholder="e.g. Beverages" />
            </div>
            <div>
              <label className={labelClass}>Unit</label>
              <input required className={inputClass} value={prodUnit} onChange={(e) => setProdUnit(e.target.value)} placeholder="pcs / kg / btl" />
            </div>
            <div>
              <label className={labelClass}>Selling Price ({tenant.currency})</label>
              <input type="number" step="0.01" min={0} required className={`${inputClass} font-mono tabular-nums`} value={prodPrice} onChange={(e) => setProdPrice(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Cost Price ({tenant.currency})</label>
              <input type="number" step="0.01" min={0} required className={`${inputClass} font-mono tabular-nums`} value={prodCost} onChange={(e) => setProdCost(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>VAT %</label>
              <input type="number" step="0.5" min={0} max={50} className={`${inputClass} font-mono tabular-nums`} value={prodTax} onChange={(e) => setProdTax(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Low Stock Threshold</label>
              <input type="number" min={0} className={`${inputClass} font-mono tabular-nums`} value={prodThreshold} onChange={(e) => setProdThreshold(e.target.value)} />
            </div>
            {!editingProduct && (
              <>
                <div>
                  <label className={labelClass}>Opening Stock Qty</label>
                  <input type="number" className={`${inputClass} font-mono tabular-nums`} value={prodStock} onChange={(e) => setProdStock(e.target.value)} />
                </div>
                <div>
                  <label className={labelClass}>Branch</label>
                  <select className={inputClass} value={prodBranchId} onChange={(e) => setProdBranchId(e.target.value)}>
                    {workspace.branches.map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>
              </>
            )}
            <div className={editingProduct ? 'sm:col-span-2' : 'sm:col-span-2'}>
              <label className={labelClass}>Expiry Date (optional)</label>
              <input type="date" className={inputClass} value={prodExpiry} onChange={(e) => setProdExpiry(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setProductModalOpen(false)} className={btnSecondaryClass}>Cancel</button>
            <button type="submit" disabled={saving} className={btnPrimaryClass}>
              {saving ? 'Saving...' : editingProduct ? 'Save Changes' : 'Create Product'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(adjustTarget)}
        onClose={() => setAdjustTarget(null)}
        title="Adjust Stock Level"
        subtitle={adjustTarget ? `${adjustTarget.name} (current: ${adjustTarget.stockQty} ${adjustTarget.unit})` : undefined}
        maxWidth="max-w-sm"
      >
        <form onSubmit={handleAdjustStockSubmit} className="space-y-4">
          <div>
            <label className={labelClass}>Quantity Delta (+ to add, - to deduct)</label>
            <input type="number" required className={`${inputClass} font-mono tabular-nums`} value={adjustDelta} onChange={(e) => setAdjustDelta(e.target.value)} placeholder="e.g. -2 or +10" />
          </div>
          <div>
            <label className={labelClass}>Audit Reason</label>
            <input required minLength={2} className={inputClass} value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} placeholder="Cycle count correction / shrinkage" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdjustTarget(null)} className={btnSecondaryClass}>Cancel</button>
            <button type="submit" disabled={saving} className={btnPrimaryClass}>Post Adjustment</button>
          </div>
        </form>
      </Modal>

      <Modal
        open={purchaseModalOpen}
        onClose={() => setPurchaseModalOpen(false)}
        title="Receive Purchase Stock (GRN)"
        subtitle="Atomically increments on-hand stock and updates unit cost"
      >
        <form onSubmit={handleReceivePurchaseSubmit} className="space-y-4">
          <div>
            <label className={labelClass}>Product</label>
            <select
              required
              className={inputClass}
              value={purchProductId}
              onChange={(e) => {
                setPurchProductId(e.target.value);
                const p = workspace.products.find((x) => x.id === e.target.value);
                if (p) setPurchUnitCost((p.costPriceCents / 100).toFixed(2));
              }}
            >
              {scopedProducts.filter((p) => p.active !== false).map((p) => (
                <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass}>Supplier</label>
            <input list="supplier-list" required className={inputClass} value={purchSupplierName} onChange={(e) => setPurchSupplierName(e.target.value)} placeholder="Select or type vendor name" />
            <datalist id="supplier-list">
              {workspace.suppliers.map((s) => (
                <option key={s.id} value={s.name} />
              ))}
            </datalist>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Quantity Received</label>
              <input type="number" min={1} required className={`${inputClass} font-mono tabular-nums`} value={purchQty} onChange={(e) => setPurchQty(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Unit Cost ({tenant.currency})</label>
              <input type="number" min={0} step="0.01" required className={`${inputClass} font-mono tabular-nums`} value={purchUnitCost} onChange={(e) => setPurchUnitCost(e.target.value)} />
            </div>
          </div>
          <div>
            <label className={labelClass}>PO / GRN Reference</label>
            <input className={`${inputClass} font-mono`} value={purchRef} onChange={(e) => setPurchRef(e.target.value)} placeholder="GRN-2026-001" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setPurchaseModalOpen(false)} className={btnSecondaryClass}>Cancel</button>
            <button type="submit" disabled={saving} className={btnPrimaryClass}>Receive Stock</button>
          </div>
        </form>
      </Modal>

      <Modal open={custModalOpen} onClose={() => setCustModalOpen(false)} title="Add Customer" maxWidth="max-w-md">
        <form onSubmit={handleAddCustomerSubmit} className="space-y-3">
          <div>
            <label className={labelClass}>Full Name / Business</label>
            <input required className={inputClass} value={custName} onChange={(e) => setCustName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Phone</label>
              <input className={inputClass} value={custPhone} onChange={(e) => setCustPhone(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Credit Limit ({tenant.currency})</label>
              <input type="number" min={0} step="0.01" className={`${inputClass} font-mono`} value={custLimit} onChange={(e) => setCustLimit(e.target.value)} />
            </div>
          </div>
          <div>
            <label className={labelClass}>Email (optional)</label>
            <input type="email" className={inputClass} value={custEmail} onChange={(e) => setCustEmail(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCustModalOpen(false)} className={btnSecondaryClass}>Cancel</button>
            <button type="submit" disabled={saving} className={btnPrimaryClass}>Save Customer</button>
          </div>
        </form>
      </Modal>

      <Modal open={supModalOpen} onClose={() => setSupModalOpen(false)} title="Add Supplier" maxWidth="max-w-md">
        <form onSubmit={handleAddSupplierSubmit} className="space-y-3">
          <div>
            <label className={labelClass}>Supplier Name</label>
            <input required className={inputClass} value={supName} onChange={(e) => setSupName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Contact Person</label>
              <input className={inputClass} value={supContact} onChange={(e) => setSupContact(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Phone</label>
              <input className={inputClass} value={supPhone} onChange={(e) => setSupPhone(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>KRA PIN</label>
              <input className={`${inputClass} font-mono`} value={supKra} onChange={(e) => setSupKra(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Payment Terms (days)</label>
              <input type="number" min={0} max={365} className={`${inputClass} font-mono`} value={supTerms} onChange={(e) => setSupTerms(e.target.value)} />
            </div>
          </div>
          <div>
            <label className={labelClass}>Email (optional)</label>
            <input type="email" className={inputClass} value={supEmail} onChange={(e) => setSupEmail(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setSupModalOpen(false)} className={btnSecondaryClass}>Cancel</button>
            <button type="submit" disabled={saving} className={btnPrimaryClass}>Save Supplier</button>
          </div>
        </form>
      </Modal>

      <Modal open={expModalOpen} onClose={() => setExpModalOpen(false)} title="Record Operating Expense" maxWidth="max-w-md">
        <form onSubmit={handleAddExpenseSubmit} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Category</label>
              <select className={inputClass} value={expCategory} onChange={(e) => setExpCategory(e.target.value)}>
                {['Rent', 'Utilities', 'Salaries', 'Logistics', 'Supplies', 'Maintenance', 'Other'].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Amount ({tenant.currency})</label>
              <input type="number" min={0.01} step="0.01" required className={`${inputClass} font-mono`} value={expAmount} onChange={(e) => setExpAmount(e.target.value)} />
            </div>
          </div>
          <div>
            <label className={labelClass}>Description</label>
            <input required className={inputClass} value={expDesc} onChange={(e) => setExpDesc(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Payee</label>
              <input required className={inputClass} value={expPayee} onChange={(e) => setExpPayee(e.target.value)} />
            </div>
            <div>
              <label className={labelClass}>Reference (optional)</label>
              <input className={`${inputClass} font-mono`} value={expRef} onChange={(e) => setExpRef(e.target.value)} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setExpModalOpen(false)} className={btnSecondaryClass}>Cancel</button>
            <button type="submit" disabled={saving} className={btnPrimaryClass}>Record Expense</button>
          </div>
        </form>
      </Modal>

      <Modal open={branchModalOpen} onClose={() => setBranchModalOpen(false)} title="Add Branch" maxWidth="max-w-md">
        <form onSubmit={handleAddBranchSubmit} className="space-y-3">
          <div>
            <label className={labelClass}>Branch Name</label>
            <input required className={inputClass} value={branchName} onChange={(e) => setBranchName(e.target.value)} placeholder="Westlands Outlet" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Code</label>
              <input required className={`${inputClass} font-mono uppercase`} value={branchCode} onChange={(e) => setBranchCode(e.target.value)} placeholder="WST-02" />
            </div>
            <div>
              <label className={labelClass}>City</label>
              <input required className={inputClass} value={branchCity} onChange={(e) => setBranchCity(e.target.value)} placeholder="Nairobi" />
            </div>
          </div>
          <div>
            <label className={labelClass}>Street Address (optional)</label>
            <input className={inputClass} value={branchLocation} onChange={(e) => setBranchLocation(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setBranchModalOpen(false)} className={btnSecondaryClass}>Cancel</button>
            <button type="submit" disabled={saving} className={btnPrimaryClass}>Create Branch</button>
          </div>
        </form>
      </Modal>

      <Modal open={termModalOpen} onClose={() => setTermModalOpen(false)} title="Register POS Terminal" maxWidth="max-w-md">
        <form onSubmit={handleAddTerminalSubmit} className="space-y-3">
          <div>
            <label className={labelClass}>Terminal Name</label>
            <input required className={inputClass} value={termName} onChange={(e) => setTermName(e.target.value)} placeholder="Front Till 1" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Device Code</label>
              <input required className={`${inputClass} font-mono uppercase`} value={termCode} onChange={(e) => setTermCode(e.target.value)} placeholder="POS-TILL-01" />
            </div>
            <div>
              <label className={labelClass}>Platform</label>
              <select className={inputClass} value={termPlatform} onChange={(e) => setTermPlatform(e.target.value as 'web_pos' | 'windows_10_11' | 'linux' | 'macos')}>
                <option value="windows_10_11">Windows 10/11</option>
                <option value="web_pos">Web POS</option>
                <option value="linux">Linux</option>
                <option value="macos">macOS</option>
              </select>
            </div>
          </div>
          <div>
            <label className={labelClass}>Branch</label>
            <select className={inputClass} value={termBranchId} onChange={(e) => setTermBranchId(e.target.value)}>
              {workspace.branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </div>
          {provisionToken && (
            <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-xs">
              <p className="font-semibold text-emerald-800 dark:text-emerald-200">Device provisioning token issued:</p>
              <p className="mt-1 font-mono break-all">{provisionToken}</p>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setTermModalOpen(false)} className={btnSecondaryClass}>Close</button>
            <button type="submit" disabled={saving} className={btnPrimaryClass}>Register Device</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
