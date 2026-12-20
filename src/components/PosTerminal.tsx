import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Banknote,
  Barcode,
  CreditCard,
  FileText,
  LayoutGrid,
  List,
  Lock,
  Minus,
  Moon,
  Plus,
  Printer,
  RotateCcw,
  Search,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Split,
  Sun,
  Tag,
  Trash2,
  User,
  Wallet,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { Retail360Mark } from './auth/AuthControls.tsx';
import { calculateCartTotals, formatMoney, toMinorUnits } from '../../shared/money.ts';
import { ROLE_LABELS } from '../../shared/permissions.ts';
import { makeSafeId } from '../../shared/validation.ts';
import type {
  CartItem,
  EmployeeShiftRecord,
  ManagerOverrideRecord,
  OverrideActionType,
  PaymentMethod,
  PaymentStatus,
  SaleRecord,
  StaffCredentialRecord,
  TenantRecord,
} from '../../shared/types.ts';
import {
  closeRegisterShift,
  commitSaleAtomic,
  logCashierActivityEvent,
  openRegisterShift,
  recordRefundReversal,
  requestOfflineEnvelope,
  triggerMpesaStkPush,
  verifyStaffPinOnServer,
  type TenantWorkspaceData,
} from '../lib/dataService.ts';
import {
  enqueueOfflineSale,
  getQueuedSales,
  removeQueuedSale,
  type QueuedOfflineSale,
} from '../lib/offlineQueue.ts';
import { useBarcodeScanner } from '../lib/barcodeScanner.ts';
import { publishCustomerDisplay } from '../lib/customerDisplay.ts';
import { encodeEscPosReceipt } from '../../shared/escpos.ts';
import {
  getAssignedPrinter,
  loadRegisteredDevices,
  sendPoleDisplayMessage,
  sendRawBytesToDevice,
  triggerCashDrawerPulse,
} from '../lib/hardwareManager.ts';
import { fetchReceiptTemplates } from '../lib/receiptClient.ts';
import { ReceiptModal } from './receipts/ReceiptModal.tsx';
import { ManagerOverrideModal } from './ManagerOverrideModal.tsx';
import {
  btnDangerClass,
  btnPrimaryClass,
  btnSecondaryClass,
  EmptyState,
  inputClass,
  labelClass,
  Modal,
  Panel,
} from './UiPrimitives.tsx';

interface PosTerminalProps {
  tenant: TenantRecord;
  workspace: TenantWorkspaceData;
  darkMode: boolean;
  onToggleDark: () => void;
  onRefresh: () => Promise<void>;
  onBack: () => void;
  onOpenBackOffice: () => void;
  lockedStaff?: StaffCredentialRecord;
}

function generateDraftOrderNo(): string {
  return `R360-${Date.now().toString().slice(-6)}`;
}

export function PosTerminal({
  tenant,
  workspace,
  darkMode,
  onToggleDark,
  onRefresh,
  onBack,
  onOpenBackOffice,
  lockedStaff,
}: PosTerminalProps) {
  const activeTerminals = workspace.terminals.filter((t) => t.status === 'active');
  const activeStaff = workspace.staff.filter((s) => s.active);

  const defaultTerminalId =
    (lockedStaff
      ? activeTerminals.find((t) => t.branchId === lockedStaff.branchId)?.id
      : undefined) ||
    activeTerminals[0]?.id ||
    '';

  const [selectedTerminalId, setSelectedTerminalId] = useState(defaultTerminalId);
  const [selectedStaffId, setSelectedStaffId] = useState(lockedStaff?.id || activeStaff[0]?.id || '');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [verifyingPin, setVerifyingPin] = useState(false);

  const [authenticatedStaff, setAuthenticatedStaff] = useState<StaffCredentialRecord | null>(
    lockedStaff || null,
  );
  const [offlineEnvelopeExpiry, setOfflineEnvelopeExpiry] = useState<string | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [queuedSales, setQueuedSales] = useState<QueuedOfflineSale[]>(() => getQueuedSales(tenant.id));

  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('All');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const [draftOrderNo, setDraftOrderNo] = useState<string>(() => generateDraftOrderNo());
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [orderNote, setOrderNote] = useState('');
  const [mobileTab, setMobileTab] = useState<'catalog' | 'cart' | 'checkout'>('catalog');

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [cashTenderedStr, setCashTenderedStr] = useState('');
  const [splitCashStr, setSplitCashStr] = useState('');
  const [mpesaPhone, setMpesaPhone] = useState('2547');
  const [checkoutMessage, setCheckoutMessage] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [processingSale, setProcessingSale] = useState(false);
  const [receiptSale, setReceiptSale] = useState<SaleRecord | null>(null);
  const [receiptNoteSnapshot, setReceiptNoteSnapshot] = useState('');
  const [receiptCustomerSnapshot, setReceiptCustomerSnapshot] = useState('');
  const [receiptCustomerEmailSnapshot, setReceiptCustomerEmailSnapshot] = useState<string | undefined>(undefined);
  const [receiptCustomerPhoneSnapshot, setReceiptCustomerPhoneSnapshot] = useState<string | undefined>(undefined);
  const [syncingQueue, setSyncingQueue] = useState(false);

  useEffect(() => {
    void fetchReceiptTemplates(tenant.id).catch(() => undefined);
  }, [tenant.id]);

  const [priceEditItem, setPriceEditItem] = useState<CartItem | null>(null);
  const [priceEditStr, setPriceEditStr] = useState('');

  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [floatInput, setFloatInput] = useState('5000');
  const [countedInput, setCountedInput] = useState('');

  const [refundOpen, setRefundOpen] = useState(false);
  const [refundSaleId, setRefundSaleId] = useState('');
  const [refundReason, setRefundReason] = useState('');

  const [overrideReq, setOverrideReq] = useState<{
    actionType: OverrideActionType;
    actionLabel: string;
    amountCents: number;
    discountPct?: number;
    targetRef?: string;
    onSuccess: (ovr: ManagerOverrideRecord) => void;
  } | null>(null);
  const [pendingOverrideId, setPendingOverrideId] = useState<string | undefined>(undefined);

  const terminal = workspace.terminals.find((t) => t.id === selectedTerminalId);
  const branch = workspace.branches.find((b) => b.id === terminal?.branchId);

  const branchBaseProducts = useMemo(() => {
    return workspace.products.filter((p) => {
      if (p.active === false) return false;
      if (terminal && p.branchId !== terminal.branchId && workspace.branches.length > 1) {
        return false;
      }
      return true;
    });
  }, [workspace.products, workspace.branches.length, terminal]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    branchBaseProducts.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    return ['All', ...Array.from(set).sort()];
  }, [branchBaseProducts]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return branchBaseProducts.filter((p) => {
      if (activeCategory !== 'All' && p.category !== activeCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcode || '').toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [branchBaseProducts, activeCategory, search]);

  const activeShift: EmployeeShiftRecord | undefined = useMemo(() => {
    if (!authenticatedStaff || !terminal) return undefined;
    return workspace.shifts.find(
      (s) => s.status === 'open' && s.staffId === authenticatedStaff.id && s.terminalId === terminal.id,
    );
  }, [workspace.shifts, authenticatedStaff, terminal]);

  const totals = useMemo(() => calculateCartTotals(cart), [cart]);

  const cashTenderedCents = useMemo(() => {
    if (paymentMethod === 'cash') {
      try {
        return cashTenderedStr.trim() ? toMinorUnits(cashTenderedStr) : totals.totalCents;
      } catch {
        return 0;
      }
    }
    if (paymentMethod === 'split') {
      try {
        return splitCashStr.trim() ? Math.max(0, toMinorUnits(splitCashStr)) : 0;
      } catch {
        return 0;
      }
    }
    return 0;
  }, [paymentMethod, cashTenderedStr, splitCashStr, totals.totalCents]);

  const splitMpesaDueCents =
    paymentMethod === 'split' ? Math.max(0, totals.totalCents - cashTenderedCents) : 0;

  const remainingBalanceCents = useMemo(() => {
    if (paymentMethod === 'cash') return Math.max(0, totals.totalCents - cashTenderedCents);
    if (paymentMethod === 'split') return splitMpesaDueCents;
    return totals.totalCents;
  }, [paymentMethod, totals.totalCents, cashTenderedCents, splitMpesaDueCents]);

  const changeDueCents =
    paymentMethod === 'cash' ? Math.max(0, cashTenderedCents - totals.totalCents) : 0;

  const shiftCashSalesCents = useMemo(() => {
    if (!activeShift) return 0;
    return workspace.sales
      .filter(
        (s) =>
          s.cashierStaffId === activeShift.staffId &&
          s.terminalId === activeShift.terminalId &&
          s.paymentMethod === 'cash',
      )
      .reduce((acc, s) => acc + s.totalCents, 0);
  }, [workspace.sales, activeShift]);

  const selectedCustomer = workspace.customers.find((c) => c.id === selectedCustomerId);

  // Global USB / Bluetooth / 2.4GHz HID barcode & QR scanner capture
  useBarcodeScanner({
    enabled: Boolean(
      authenticatedStaff &&
        !overrideReq &&
        !priceEditItem &&
        !refundOpen &&
        !shiftModalOpen &&
        !receiptSale,
    ),
    onScan: (evt) => {
      const term = evt.value.trim().toLowerCase();
      if (!term) return;
      const exact = branchBaseProducts.find(
        (p) => (p.barcode || '').toLowerCase() === term || p.sku.toLowerCase() === term,
      );
      if (exact) {
        addToCart(exact.id);
        setCheckoutMessage({
          tone: 'ok',
          text: `Scanned ${exact.name} (${evt.format}: ${evt.value}) — quantity updated.`,
        });
      } else {
        setCheckoutMessage({
          tone: 'warn',
          text: `Unknown barcode (${evt.format}): ${evt.value}. Register it on a product before scanning.`,
        });
      }
    },
  });

  // Live sync cart state to customer-facing secondary screen & connected serial pole display
  useEffect(() => {
    if (!authenticatedStaff) return;
    if (cart.length > 0) {
      publishCustomerDisplay({
        tenantId: tenant.id,
        businessName: tenant.name,
        branchName: branch?.name,
        currency: tenant.currency,
        state: 'checkout',
        items: totals.lineItems.map((li) => ({
          name: li.name,
          quantity: li.quantity,
          unitPriceCents: li.unitPriceCents,
          discountCents: li.discountCents,
          lineTotalCents: li.lineTotalCents,
        })),
        subtotalCents: totals.subtotalCents,
        discountCents: totals.discountCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
        message: `${totals.itemCount} item(s)`,
        updatedAtIso: new Date().toISOString(),
      });
      const lastItem = cart[cart.length - 1];
      if (lastItem) {
        void sendPoleDisplayMessage(
          tenant.id,
          `${lastItem.quantity}x ${lastItem.product.name}`,
          `TOTAL ${formatMoney(totals.totalCents, tenant.currency)}`,
        );
      }
    } else if (!receiptSale) {
      publishCustomerDisplay({
        tenantId: tenant.id,
        businessName: tenant.name,
        branchName: branch?.name,
        currency: tenant.currency,
        state: 'idle',
        items: [],
        subtotalCents: 0,
        discountCents: 0,
        taxCents: 0,
        totalCents: 0,
        message: 'Welcome! Ready to serve you.',
        updatedAtIso: new Date().toISOString(),
      });
      void sendPoleDisplayMessage(tenant.id, tenant.name, 'READY TO SERVE');
    }
  }, [
    authenticatedStaff,
    tenant.id,
    tenant.name,
    tenant.currency,
    branch?.name,
    cart,
    totals,
    receiptSale,
  ]);

  const handleStaffLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosen = activeStaff.find((s) => s.id === selectedStaffId);
    if (!terminal || terminal.status !== 'active') {
      setPinError('This POS terminal is revoked or not registered.');
      return;
    }
    if (!chosen) {
      setPinError('Select an active employee profile.');
      return;
    }
    if (!/^\d{4,6}$/.test(pinInput)) {
      setPinError('Enter your 4–6 digit employee PIN.');
      return;
    }

    setVerifyingPin(true);
    setPinError(null);
    try {
      const check = await verifyStaffPinOnServer(tenant.id, chosen.id, pinInput);
      if (!check.valid) {
        setPinError(check.error || 'Incorrect PIN. Contact your supervisor if locked out.');
        setVerifyingPin(false);
        return;
      }
      const env = await requestOfflineEnvelope({
        tenantId: tenant.id,
        branchId: terminal.branchId,
        terminalId: terminal.id,
        staffId: chosen.id,
        role: chosen.role,
        ttlHours: 12,
      });
      setAuthenticatedStaff(chosen);
      setOfflineEnvelopeExpiry(env.expiresAtIso);
      setPinInput('');
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Unable to verify employee PIN.');
    } finally {
      setVerifyingPin(false);
    }
  };

  const addToCart = (productId: string) => {
    const product = workspace.products.find((p) => p.id === productId);
    if (!product) return;
    setCart((prev) => {
      const idx = prev.findIndex((i) => i.product.id === productId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], quantity: copy[idx].quantity + 1 };
        return copy;
      }
      return [...prev, { product, quantity: 1, discountPct: 0 }];
    });
  };

  const handleBarcodeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const term = search.trim().toLowerCase();
    if (!term) return;
    const exact = branchBaseProducts.find(
      (p) => (p.barcode || '').toLowerCase() === term || p.sku.toLowerCase() === term,
    );
    if (exact) {
      addToCart(exact.id);
      setSearch('');
      setCheckoutMessage({ tone: 'ok', text: `Added ${exact.name} (${exact.sku}) to cart.` });
    } else if (filteredProducts.length === 1) {
      addToCart(filteredProducts[0].id);
      setSearch('');
      setCheckoutMessage({ tone: 'ok', text: `Added ${filteredProducts[0].name} to cart.` });
    }
  };

  const updateCartQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((i) => (i.product.id === productId ? { ...i, quantity: i.quantity + delta } : i))
        .filter((i) => i.quantity > 0),
    );
  };

  const removeCartItem = (productId: string) => {
    setCart((prev) => prev.filter((i) => i.product.id !== productId));
  };

  const requestLineDiscount = (item: CartItem, pct: number) => {
    if (!authenticatedStaff) return;
    if (pct > authenticatedStaff.maxDiscountPct) {
      const baseUnit = item.overrideUnitPriceCents ?? item.product.unitPriceCents;
      const discountedCents = Math.round((baseUnit * item.quantity * pct) / 100);
      setOverrideReq({
        actionType: 'custom_discount',
        actionLabel: `${pct}% discount on ${item.product.name}`,
        amountCents: discountedCents,
        discountPct: pct,
        targetRef: item.product.sku,
        onSuccess: (ovr) => {
          setPendingOverrideId(ovr.id);
          setCart((prev) =>
            prev.map((c) => (c.product.id === item.product.id ? { ...c, discountPct: pct } : c)),
          );
          setOverrideReq(null);
        },
      });
      return;
    }
    setCart((prev) =>
      prev.map((c) => (c.product.id === item.product.id ? { ...c, discountPct: pct } : c)),
    );
  };

  const submitPriceOverride = (e: React.FormEvent) => {
    e.preventDefault();
    if (!priceEditItem || !authenticatedStaff) return;
    let newPriceCents = 0;
    try {
      newPriceCents = Math.max(0, toMinorUnits(priceEditStr));
    } catch {
      return;
    }
    const targetItem = priceEditItem;
    setPriceEditItem(null);
    setPriceEditStr('');
    if (newPriceCents === targetItem.product.unitPriceCents) {
      setCart((prev) =>
        prev.map((c) =>
          c.product.id === targetItem.product.id ? { ...c, overrideUnitPriceCents: undefined } : c,
        ),
      );
      return;
    }
    setOverrideReq({
      actionType: 'price_override',
      actionLabel: `Price override for ${targetItem.product.name} to ${formatMoney(newPriceCents, tenant.currency)}`,
      amountCents: Math.abs(targetItem.product.unitPriceCents - newPriceCents) * targetItem.quantity,
      targetRef: targetItem.product.sku,
      onSuccess: (ovr) => {
        setPendingOverrideId(ovr.id);
        setCart((prev) =>
          prev.map((c) =>
            c.product.id === targetItem.product.id
              ? { ...c, overrideUnitPriceCents: newPriceCents }
              : c,
          ),
        );
        setOverrideReq(null);
      },
    });
  };

  const handleCancelCart = () => {
    if (cart.length === 0 || !authenticatedStaff) return;
    setOverrideReq({
      actionType: 'cancel_sale',
      actionLabel: `Cancel order ${draftOrderNo} (${totals.itemCount} items, ${formatMoney(totals.totalCents, tenant.currency)})`,
      amountCents: totals.totalCents,
      onSuccess: () => {
        const cancelledOrderNo = draftOrderNo;
        const cancelledTotal = totals.totalCents;
        const cancelledCount = totals.itemCount;
        void logCashierActivityEvent(tenant.id, {
          branchId: terminal?.branchId || authenticatedStaff.branchId,
          eventType: 'sale_cancelled',
          referenceId: cancelledOrderNo,
          amountCents: cancelledTotal,
          summary: `Cancelled order ${cancelledOrderNo} (${cancelledCount} items).`,
        }).catch(() => {});
        setCart([]);
        setOrderNote('');
        setSelectedCustomerId('');
        setCashTenderedStr('');
        setSplitCashStr('');
        setPendingOverrideId(undefined);
        setDraftOrderNo(generateDraftOrderNo());
        setOverrideReq(null);
      },
    });
  };

  const handleDrawerOpen = () => {
    if (!authenticatedStaff) return;
    setOverrideReq({
      actionType: 'drawer_open',
      actionLabel: 'Open cash drawer without sale',
      amountCents: 0,
      onSuccess: async (ovr) => {
        setOverrideReq(null);
        const devices = loadRegisteredDevices(tenant.id);
        const drawerDev =
          devices.find(
            (d) =>
              d.kind === 'cash_drawer' &&
              (d.assignedTerminalId === terminal?.id || d.branchId === terminal?.branchId),
          ) || getAssignedPrinter(tenant.id, 'receipt_printer', terminal?.branchId, terminal?.id);
        if (!drawerDev || drawerDev.connectionType === 'system_print') {
          setCheckoutMessage({
            tone: 'warn',
            text: 'Drawer open authorized and logged, but no USB/Serial/Bluetooth/LAN printer or cash drawer is connected.',
          });
          return;
        }
        const res = await triggerCashDrawerPulse(drawerDev, {
          reason: 'manual_authorized',
          overrideId: ovr.id,
        });
        setCheckoutMessage({
          tone: res.ok ? 'ok' : 'err',
          text: res.ok
            ? `${res.message || 'Cash drawer pulse sent.'}`
            : `Cash drawer open failed: ${res.error}`,
        });
      },
    });
  };

  const handleCompleteSale = async () => {
    if (!authenticatedStaff || !terminal || cart.length === 0) return;
    setCheckoutMessage(null);
    if (paymentMethod === 'cash' && cashTenderedCents < totals.totalCents) {
      setCheckoutMessage({ tone: 'err', text: 'Cash received is less than the amount payable.' });
      return;
    }
    if (paymentMethod === 'split' && cashTenderedCents >= totals.totalCents) {
      setCheckoutMessage({
        tone: 'warn',
        text: 'Cash covers the full total. Switch to Cash or enter a lower cash leg for Split Payment.',
      });
      return;
    }
    if (paymentMethod === 'credit' && !selectedCustomerId) {
      setCheckoutMessage({ tone: 'err', text: 'Select a customer account before posting a credit sale.' });
      return;
    }

    setProcessingSale(true);
    const idempotencyKey = makeSafeId('idem');
    const saleId = makeSafeId('sale');
    const receiptNo = draftOrderNo;

    let paymentStatus: PaymentStatus = 'paid_cash';
    if (paymentMethod === 'mpesa_stk' || paymentMethod === 'card') {
      paymentStatus = 'pending_verification';
    } else if (paymentMethod === 'split') {
      paymentStatus = splitMpesaDueCents > 0 ? 'pending_verification' : 'paid_cash';
    } else if (paymentMethod === 'credit') {
      paymentStatus = 'credit_posted';
    }

    try {
      if (offlineMode) {
        if (paymentMethod !== 'cash') {
          setCheckoutMessage({
            tone: 'warn',
            text: 'Online payments (M-Pesa / Card / Split) require connectivity and cannot be settled offline.',
          });
          setProcessingSale(false);
          return;
        }
        const queued: QueuedOfflineSale = {
          id: saleId,
          tenantId: tenant.id,
          receiptNo,
          branchId: terminal.branchId,
          terminalId: terminal.id,
          cashierStaffId: authenticatedStaff.id,
          cashierName: authenticatedStaff.fullName,
          customerId: selectedCustomerId || undefined,
          subtotalCents: totals.subtotalCents,
          discountCents: totals.discountCents,
          taxCents: totals.taxCents,
          totalCents: totals.totalCents,
          paymentMethod,
          paymentStatus: 'paid_cash',
          cashTenderedCents,
          changeDueCents,
          overrideId: pendingOverrideId,
          idempotencyKey,
          items: totals.lineItems,
          itemCount: totals.itemCount,
          queuedAtIso: new Date().toISOString(),
        };
        setQueuedSales(enqueueOfflineSale(queued));
        setReceiptNoteSnapshot(orderNote);
        setReceiptCustomerSnapshot(selectedCustomer?.name || '');
        setReceiptCustomerEmailSnapshot(selectedCustomer?.email);
        setReceiptCustomerPhoneSnapshot(selectedCustomer?.phone);
        setReceiptSale({
          ...queued,
          syncStatus: 'offline_queued',
          createdAt: queued.queuedAtIso,
          createdBy: 'offline-local',
        });
        setCart([]);
        setOrderNote('');
        setCashTenderedStr('');
        setSplitCashStr('');
        setPendingOverrideId(undefined);
        setDraftOrderNo(generateDraftOrderNo());
        setCheckoutMessage({
          tone: 'warn',
          text: `Saved ${receiptNo} to local outbox queue. Sync when online to post to ledger.`,
        });
        setProcessingSale(false);
        return;
      }

      if (paymentMethod === 'mpesa_stk' || (paymentMethod === 'split' && splitMpesaDueCents > 0)) {
        const stkAmountCents = paymentMethod === 'split' ? splitMpesaDueCents : totals.totalCents;
        const stk = await triggerMpesaStkPush({
          tenantId: tenant.id,
          saleId,
          phoneNumber: mpesaPhone.trim(),
          amountKes: stkAmountCents / 100,
          accountReference: receiptNo,
        });
        if (!stk.ok) {
          setCheckoutMessage({
            tone: 'warn',
            text: `${stk.error || 'M-Pesa credentials missing.'} Recorded as pending_verification.`,
          });
        }
      }

      const map = new Map(workspace.products.map((p) => [p.id, p]));
      const saved = await commitSaleAtomic(
        tenant.id,
        {
          saleId,
          receiptNo,
          branchId: terminal.branchId,
          terminalId: terminal.id,
          cashierStaffId: authenticatedStaff.id,
          cashierName: authenticatedStaff.fullName,
          customerId: selectedCustomerId || undefined,
          subtotalCents: totals.subtotalCents,
          discountCents: totals.discountCents,
          taxCents: totals.taxCents,
          totalCents: totals.totalCents,
          paymentMethod,
          paymentStatus,
          cashTenderedCents: paymentMethod === 'cash' || paymentMethod === 'split' ? cashTenderedCents : 0,
          changeDueCents,
          overrideId: pendingOverrideId,
          syncStatus: 'synced',
          idempotencyKey,
          items: totals.lineItems,
          itemCount: totals.itemCount,
        },
        map,
      );

      setReceiptNoteSnapshot(orderNote);
      setReceiptCustomerSnapshot(selectedCustomer?.name || '');
      setReceiptCustomerEmailSnapshot(selectedCustomer?.email);
      setReceiptCustomerPhoneSnapshot(selectedCustomer?.phone);
      setReceiptSale(saved);
      setCart([]);
      setOrderNote('');
      setCashTenderedStr('');
      setSplitCashStr('');
      setPendingOverrideId(undefined);
      setDraftOrderNo(generateDraftOrderNo());
      setMobileTab('catalog');
      let drawerNote = '';
      if (paymentMethod === 'cash') {
        const assignedPrinter = getAssignedPrinter(tenant.id, 'receipt_printer', terminal.branchId, terminal.id);
        if (assignedPrinter && assignedPrinter.autoOpenDrawerOnCash && assignedPrinter.connectionType !== 'system_print') {
          const pulse = await triggerCashDrawerPulse(assignedPrinter, {
            reason: 'cash_sale',
            saleId: saved.id,
          });
          drawerNote = pulse.ok
            ? ' Cash drawer pulse sent.'
            : ` Drawer pulse failed: ${pulse.error}.`;
        }
      }

      publishCustomerDisplay({
        tenantId: tenant.id,
        businessName: tenant.name,
        branchName: branch?.name,
        currency: tenant.currency,
        state: 'paid',
        items: saved.items.map((li) => ({
          name: li.name,
          quantity: li.quantity,
          unitPriceCents: li.unitPriceCents,
          discountCents: li.discountCents,
          lineTotalCents: li.lineTotalCents,
        })),
        subtotalCents: saved.subtotalCents,
        discountCents: saved.discountCents,
        taxCents: saved.taxCents,
        totalCents: saved.totalCents,
        paymentMethod: saved.paymentMethod,
        receiptNo: saved.receiptNo,
        cashTenderedCents: saved.cashTenderedCents,
        changeDueCents: saved.changeDueCents,
        message: 'Thank you for your purchase!',
        updatedAtIso: new Date().toISOString(),
      });
      void sendPoleDisplayMessage(
        tenant.id,
        `PAID ${formatMoney(saved.totalCents, tenant.currency)}`,
        saved.changeDueCents > 0
          ? `CHANGE ${formatMoney(saved.changeDueCents, tenant.currency)}`
          : 'THANK YOU!',
      );

      setCheckoutMessage({
        tone: paymentStatus === 'pending_verification' ? 'warn' : 'ok',
        text:
          paymentStatus === 'pending_verification'
            ? `Receipt ${receiptNo} saved as pending payment verification.`
            : `Completed sale ${receiptNo} (${formatMoney(saved.totalCents, tenant.currency)}).${drawerNote}`,
      });
      await onRefresh();
    } catch (err) {
      setCheckoutMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Transaction failed. Cart preserved.',
      });
    } finally {
      setProcessingSale(false);
    }
  };

  const handleSyncOfflineOutbox = async () => {
    if (queuedSales.length === 0 || offlineMode) return;
    setSyncingQueue(true);
    setCheckoutMessage(null);
    let synced = 0;
    const map = new Map(workspace.products.map((p) => [p.id, p]));
    try {
      for (const qSale of queuedSales) {
        await commitSaleAtomic(
          tenant.id,
          {
            saleId: qSale.id,
            receiptNo: qSale.receiptNo,
            branchId: qSale.branchId,
            terminalId: qSale.terminalId,
            cashierStaffId: qSale.cashierStaffId,
            cashierName: qSale.cashierName,
            customerId: qSale.customerId,
            subtotalCents: qSale.subtotalCents,
            discountCents: qSale.discountCents,
            taxCents: qSale.taxCents,
            totalCents: qSale.totalCents,
            paymentMethod: qSale.paymentMethod,
            paymentStatus: qSale.paymentStatus,
            cashTenderedCents: qSale.cashTenderedCents,
            changeDueCents: qSale.changeDueCents,
            overrideId: qSale.overrideId,
            syncStatus: 'synced',
            idempotencyKey: qSale.idempotencyKey,
            items: qSale.items,
            itemCount: qSale.itemCount,
          },
          map,
        );
        setQueuedSales(removeQueuedSale(tenant.id, qSale.idempotencyKey));
        synced += 1;
      }
      await onRefresh();
      setCheckoutMessage({ tone: 'ok', text: `Synchronized ${synced} offline transaction(s) idempotently.` });
    } catch (err) {
      setCheckoutMessage({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Sync paused; remaining transactions stay queued.',
      });
    } finally {
      setSyncingQueue(false);
    }
  };

  const handleShiftSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authenticatedStaff || !terminal) return;
    try {
      if (!activeShift) {
        await openRegisterShift(tenant.id, {
          branchId: terminal.branchId,
          terminalId: terminal.id,
          staffId: authenticatedStaff.id,
          staffName: authenticatedStaff.fullName,
          openingFloatCents: toMinorUnits(floatInput || '0'),
        });
      } else {
        const expected = activeShift.openingFloatCents + shiftCashSalesCents;
        await closeRegisterShift(tenant.id, activeShift, toMinorUnits(countedInput || '0'), expected);
      }
      setShiftModalOpen(false);
      await onRefresh();
    } catch (err) {
      setCheckoutMessage({ tone: 'err', text: err instanceof Error ? err.message : 'Shift operation failed.' });
    }
  };

  const handleStartRefund = (e: React.FormEvent) => {
    e.preventDefault();
    const sale = workspace.sales.find((s) => s.id === refundSaleId);
    if (!sale || !authenticatedStaff || !terminal) return;
    setRefundOpen(false);
    setOverrideReq({
      actionType: 'refund',
      actionLabel: `Refund ${sale.receiptNo} (${formatMoney(sale.totalCents, tenant.currency)})`,
      amountCents: sale.totalCents,
      targetRef: sale.receiptNo,
      onSuccess: async (ovr) => {
        try {
          await recordRefundReversal(tenant.id, {
            saleId: sale.id,
            receiptNo: sale.receiptNo,
            branchId: sale.branchId,
            amountCents: sale.totalCents,
            reason: refundReason.trim() || 'Authorized customer refund',
            requestedByStaffId: authenticatedStaff.id,
            approvedByStaffId: ovr.managerStaffId,
            overrideId: ovr.id,
          });
          const appliedReason = refundReason.trim() || 'Authorized customer refund';
          const printer = getAssignedPrinter(tenant.id, 'receipt_printer', sale.branchId, terminal.id);
          let printNote = '';
          if (printer && printer.connectionType !== 'system_print') {
            const bytes = encodeEscPosReceipt(
              {
                businessName: tenant.name,
                branchName: branch?.name,
                terminalName: terminal.name,
                kraPin: tenant.kraPin,
                currency: tenant.currency,
                receiptNo: sale.receiptNo,
                dateText: new Date().toLocaleString('en-KE', { timeZone: 'Africa/Nairobi' }),
                cashierName: authenticatedStaff.fullName,
                paymentMethod: sale.paymentMethod,
                paymentStatus: 'refunded',
                items: sale.items.map((i) => ({
                  name: i.name,
                  quantity: i.quantity,
                  unitPriceCents: i.unitPriceCents,
                  discountCents: i.discountCents,
                  lineTotalCents: i.lineTotalCents,
                })),
                subtotalCents: sale.subtotalCents,
                discountCents: sale.discountCents,
                taxCents: sale.taxCents,
                totalCents: sale.totalCents,
                isRefund: true,
                refundReason: appliedReason,
              },
              { paperWidthMm: printer.paperWidthMm, cut: true },
            );
            const pr = await sendRawBytesToDevice(printer, bytes, {
              jobId: makeSafeId('refp'),
              kind: 'refund_receipt',
              receiptNo: sale.receiptNo,
              queueOnFailure: true,
            });
            printNote = pr.ok
              ? ` Refund receipt sent to ${printer.name}.`
              : pr.queued
                ? ` Refund receipt queued offline (${pr.error}).`
                : ` Print failed: ${pr.error}.`;
          }
          setRefundSaleId('');
          setRefundReason('');
          setCheckoutMessage({ tone: 'ok', text: `Refund reversal recorded for ${sale.receiptNo}.${printNote}` });
          await onRefresh();
        } catch (err) {
          setCheckoutMessage({ tone: 'err', text: err instanceof Error ? err.message : 'Refund failed.' });
        } finally {
          setOverrideReq(null);
        }
      },
    });
  };

  if (activeTerminals.length === 0 || activeStaff.length === 0) {
    return (
      <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] flex items-center justify-center p-6">
        <Panel className="max-w-lg w-full">
          <EmptyState
            title="POS Terminal Setup Required"
            description={
              activeTerminals.length === 0
                ? 'Register at least one active POS terminal inside the Business Back Office before launching checkout.'
                : 'Register at least one employee with an individual 4–6 digit PIN in the Business Back Office.'
            }
            action={
              <div className="flex items-center justify-center gap-3">
                <button type="button" onClick={onOpenBackOffice} className={btnPrimaryClass}>
                  Open Back Office
                </button>
              </div>
            }
          />
        </Panel>
      </div>
    );
  }

  if (!authenticatedStaff) {
    return (
      <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111B29] flex flex-col">
        <header className="h-14 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1C2A3B] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button type="button" onClick={onOpenBackOffice} className={btnSecondaryClass}>
              <ArrowLeft className="w-3.5 h-3.5" />
              Back Office
            </button>
            <div className="h-4 w-px bg-slate-200 dark:bg-slate-700" />
            <span className="text-sm font-semibold text-[#14263D] dark:text-slate-100">
              {tenant.name} · Sales Terminal
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleDark}
            aria-label="Toggle theme"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </header>

        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white dark:bg-[#1C2A3B] border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden">
            <div className="px-6 py-5 bg-[#14263D] text-white flex items-center gap-3.5">
              <Retail360Mark className="h-14 rounded-xl ring-white/20" />
              <div className="min-w-0">
                <p className="text-[11px] font-medium uppercase tracking-wider text-slate-300">
                  Retail360 Terminal Auth
                </p>
                <h1 className="mt-0.5 text-lg font-semibold tracking-tight">Employee POS Sign-In</h1>
                <p className="mt-0.5 text-xs text-slate-300">
                  Individual staff PIN verification backed by server scrypt hashing.
                </p>
              </div>
            </div>
            <form onSubmit={handleStaffLogin} className="p-6 space-y-4">
              <div>
                <label className={labelClass}>Registered Terminal</label>
                <select
                  className={inputClass}
                  value={selectedTerminalId}
                  onChange={(e) => setSelectedTerminalId(e.target.value)}
                >
                  {activeTerminals.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.deviceCode})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass}>Employee Identity</label>
                <select
                  className={inputClass}
                  value={selectedStaffId}
                  onChange={(e) => setSelectedStaffId(e.target.value)}
                >
                  {activeStaff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName} — {ROLE_LABELS[s.role]} ({s.employeeCode})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass}>Personal PIN (4–6 digits)</label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  autoFocus
                  className={`${inputClass} font-mono text-lg tracking-[0.35em] text-center`}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
                  placeholder="••••"
                />
              </div>

              {pinError && (
                <div className="p-2.5 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300">
                  {pinError}
                </div>
              )}

              <button
                type="submit"
                disabled={verifyingPin}
                className="w-full py-2.5 px-4 rounded-lg bg-[#14263D] hover:bg-[#1e3757] dark:bg-[#E87935] dark:hover:bg-[#d66c2b] text-white text-sm font-medium transition-colors disabled:opacity-60"
              >
                {verifyingPin ? 'Verifying PIN...' : 'Unlock Terminal Session'}
              </button>
              <button
                type="button"
                onClick={onOpenBackOffice}
                className={`${btnSecondaryClass} w-full py-2`}
              >
                Return to Back Office
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen overflow-hidden bg-[#F5F6F8] dark:bg-[#111B29] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="no-print h-14 px-3 lg:px-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1C2A3B] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenBackOffice}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{lockedStaff ? 'Dashboard' : 'Back Office'}</span>
          </button>
          <Retail360Mark className="h-8 rounded-md hidden sm:block" />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#14263D] dark:text-slate-100 truncate">
              {terminal?.name}
              {branch ? ` · ${branch.name}` : ''}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {authenticatedStaff.fullName} · {ROLE_LABELS[authenticatedStaff.role]}
              {activeShift ? ' · Shift Open' : ' · Shift Closed'}
              {offlineEnvelopeExpiry ? ' · Token Ready' : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setOfflineMode((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            title="Toggle simulated offline cash mode"
          >
            {offlineMode ? (
              <WifiOff className="w-3.5 h-3.5 text-amber-600" />
            ) : (
              <Wifi className="w-3.5 h-3.5 text-emerald-600" />
            )}
            <span className="hidden md:inline">{offlineMode ? 'Offline' : 'Online'}</span>
          </button>
          {queuedSales.length > 0 && !offlineMode && (
            <button
              type="button"
              disabled={syncingQueue}
              onClick={() => void handleSyncOfflineOutbox()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#E87935] text-white text-xs font-medium hover:bg-[#d66c2b] transition-colors"
            >
              {syncingQueue ? 'Syncing...' : `Sync (${queuedSales.length})`}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShiftModalOpen(true)}
            className="hidden sm:inline-flex items-center px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            {activeShift ? 'Close Shift' : 'Open Shift'}
          </button>
          <button
            type="button"
            onClick={() => setRefundOpen(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Refund</span>
          </button>
          <button
            type="button"
            onClick={handleDrawerOpen}
            className="hidden sm:inline-flex items-center px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            Drawer
          </button>
          <button
            type="button"
            onClick={() => {
              if (lockedStaff) {
                onOpenBackOffice();
                return;
              }
              setAuthenticatedStaff(null);
              setCart([]);
              setPendingOverrideId(undefined);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            <Lock className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{lockedStaff ? 'Exit POS' : 'Lock'}</span>
          </button>
          <button
            type="button"
            onClick={onToggleDark}
            aria-label="Toggle theme"
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <div className="no-print lg:hidden grid grid-cols-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1C2A3B] shrink-0">
        {([
          ['catalog', 'Catalogue'],
          ['cart', `Cart (${totals.itemCount})`],
          ['checkout', 'Checkout'],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setMobileTab(key)}
            className={`py-2.5 text-xs font-semibold border-b-2 transition-colors ${
              mobileTab === key
                ? 'border-[#14263D] dark:border-[#E87935] text-[#14263D] dark:text-white'
                : 'border-transparent text-slate-500'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <main className="no-print flex-1 grid lg:grid-cols-12 min-h-0 overflow-hidden">
        <section
          className={`${
            mobileTab === 'catalog' ? 'flex' : 'hidden'
          } lg:flex lg:col-span-5 xl:col-span-6 flex-col min-h-0 bg-[#F5F6F8] dark:bg-[#111B29]`}
        >
          <div className="p-3 lg:p-4 bg-white dark:bg-[#1C2A3B] border-b border-slate-200 dark:border-slate-800 space-y-3 shrink-0">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  className={`${inputClass} pl-9 pr-9`}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={handleBarcodeKeyDown}
                  placeholder="Search product, SKU, or scan barcode + Enter"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="hidden xl:flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-500 dark:text-slate-400 shrink-0">
                <Barcode className="w-3.5 h-3.5" />
                Scan Ready
              </div>
              <div className="flex items-center rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-900 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  aria-label="Grid view"
                  className={`p-1.5 rounded-md transition-colors ${
                    viewMode === 'grid'
                      ? 'bg-white dark:bg-slate-700 text-[#14263D] dark:text-white shadow-xs'
                      : 'text-slate-400 hover:text-slate-600'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-label="List view"
                  className={`p-1.5 rounded-md transition-colors ${
                    viewMode === 'list'
                      ? 'bg-white dark:bg-slate-700 text-[#14263D] dark:text-white shadow-xs'
                      : 'text-slate-400 hover:text-slate-600'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setActiveCategory(cat)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors border ${
                    activeCategory === cat
                      ? 'bg-[#14263D] text-white border-[#14263D] dark:bg-slate-100 dark:text-[#14263D] dark:border-slate-100'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-400'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {checkoutMessage && (
            <div className="px-4 pt-3 shrink-0">
              <div
                className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-xs ${
                  checkoutMessage.tone === 'ok'
                    ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                    : checkoutMessage.tone === 'warn'
                      ? 'border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
                      : 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
                }`}
              >
                <span>{checkoutMessage.text}</span>
                <button
                  type="button"
                  onClick={() => setCheckoutMessage(null)}
                  className="opacity-70 hover:opacity-100"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-3 lg:p-4">
            {filteredProducts.length === 0 ? (
              <Panel>
                <EmptyState
                  title="No matching products"
                  description="Try clearing your search filter or add products inside the Back Office."
                />
              </Panel>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-2 xl:grid-cols-3 gap-2.5">
                {filteredProducts.map((p) => {
                  const low = p.stockQty <= p.lowStockThreshold;
                  const out = p.stockQty <= 0;
                  const inCart = cart.find((c) => c.product.id === p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addToCart(p.id)}
                      className={`group text-left p-3.5 rounded-xl border bg-white dark:bg-[#1C2A3B] hover:border-[#14263D] dark:hover:border-slate-500 transition-all flex flex-col justify-between min-h-[124px] ${
                        inCart
                          ? 'border-[#14263D] dark:border-[#E87935] ring-1 ring-[#14263D]/10'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                            {p.category}
                          </span>
                          {inCart && (
                            <span className="font-mono tabular-nums text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[#14263D] text-white dark:bg-[#E87935]">
                              {inCart.quantity}
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 line-clamp-2 leading-snug">
                          {p.name}
                        </p>
                        <p className="text-[11px] font-mono text-slate-400 truncate">{p.sku}</p>
                      </div>
                      <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-baseline justify-between gap-2">
                        <span className="font-mono tabular-nums text-xs font-semibold text-[#14263D] dark:text-slate-100">
                          {formatMoney(p.unitPriceCents, tenant.currency)}
                        </span>
                        <span
                          className={`font-mono tabular-nums text-[11px] font-medium ${
                            out
                              ? 'text-rose-600 dark:text-rose-400'
                              : low
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {out ? 'Out' : `${p.stockQty} ${p.unit}`}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="bg-white dark:bg-[#1C2A3B] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800">
                {filteredProducts.map((p) => {
                  const low = p.stockQty <= p.lowStockThreshold;
                  const out = p.stockQty <= 0;
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {p.name}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                          {p.sku}
                          {p.barcode ? ` · ${p.barcode}` : ''} · {p.category}
                        </p>
                      </div>
                      <span
                        className={`font-mono tabular-nums text-[11px] w-20 text-right ${
                          out
                            ? 'text-rose-600 dark:text-rose-400 font-medium'
                            : low
                              ? 'text-amber-700 dark:text-amber-400 font-medium'
                              : 'text-slate-500'
                        }`}
                      >
                        {out ? 'Out' : `${p.stockQty} ${p.unit}`}
                      </span>
                      <span className="font-mono tabular-nums text-xs font-semibold w-28 text-right text-[#14263D] dark:text-slate-100">
                        {formatMoney(p.unitPriceCents, tenant.currency)}
                      </span>
                      <button
                        type="button"
                        onClick={() => addToCart(p.id)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#14263D] hover:bg-[#1e3757] dark:bg-slate-100 dark:text-[#14263D] text-white text-xs font-medium shrink-0 transition-colors"
                      >
                        Add
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <section
          className={`${
            mobileTab === 'cart' ? 'flex' : 'hidden'
          } lg:flex lg:col-span-4 xl:col-span-3 flex-col min-h-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1C2A3B]`}
        >
          <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5 shrink-0">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-[#14263D] dark:text-slate-300" />
                <div>
                  <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Order <span className="font-mono">{draftOrderNo}</span>
                  </h2>
                  <p className="text-[11px] text-slate-500">{totals.itemCount} item(s) selected</p>
                </div>
              </div>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={handleCancelCart}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
                >
                  <Trash2 className="w-3 h-3" />
                  Void
                </button>
              )}
            </div>

            <div className="relative">
              <User className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#14263D]"
              >
                <option value="">Walk-in Customer</option>
                {workspace.customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.phone ? `(${c.phone})` : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-3.5 py-2">
            {cart.length === 0 ? (
              <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center p-4">
                <ShoppingCart className="w-7 h-7 text-slate-300 dark:text-slate-600 mb-2" />
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">Cart is empty</p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Select items or scan a barcode to begin.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {cart.map((item) => {
                  const unitPrice = item.overrideUnitPriceCents ?? item.product.unitPriceCents;
                  const lineSub = unitPrice * item.quantity;
                  const lineDisc = Math.round((lineSub * item.discountPct) / 100);
                  const lineNet = lineSub - lineDisc;
                  return (
                    <div key={item.product.id} className="py-3 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 leading-snug line-clamp-1">
                            {item.product.name}
                          </p>
                          <p className="text-[11px] font-mono tabular-nums text-slate-500">
                            {formatMoney(unitPrice, tenant.currency)}
                            {item.overrideUnitPriceCents !== undefined && ' (ovrd)'}
                            {' · '}VAT {item.product.taxRatePct}%
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeCartItem(item.product.id)}
                          aria-label={`Remove ${item.product.name}`}
                          className="p-1 text-slate-400 hover:text-rose-600 transition-colors"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => updateCartQty(item.product.id, -1)}
                            className="w-6 h-6 flex items-center justify-center rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                            aria-label="Decrease quantity"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="w-7 text-center text-xs font-mono tabular-nums font-semibold">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateCartQty(item.product.id, 1)}
                            className="w-6 h-6 flex items-center justify-center rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                            aria-label="Increase quantity"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                        <span className="font-mono tabular-nums text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {formatMoney(lineNet, tenant.currency)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-1 pt-0.5">
                        <div className="flex items-center gap-1">
                          {[0, 5, 10, 20].map((pct) => (
                            <button
                              key={pct}
                              type="button"
                              onClick={() => requestLineDiscount(item, pct)}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono border transition-colors ${
                                item.discountPct === pct
                                  ? 'bg-[#14263D] text-white border-[#14263D] dark:bg-slate-100 dark:text-[#14263D]'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:border-slate-400'
                              }`}
                            >
                              {pct}%
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setPriceEditItem(item);
                            setPriceEditStr((unitPrice / 100).toFixed(2));
                          }}
                          className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-500 hover:text-[#14263D] dark:hover:text-slate-200"
                        >
                          <Tag className="w-2.5 h-2.5" />
                          Price
                        </button>
                      </div>
                      {item.discountPct > authenticatedStaff.maxDiscountPct && (
                        <p className="inline-flex items-center gap-1 text-[10px] text-emerald-700 dark:text-emerald-400">
                          <ShieldCheck className="w-3 h-3" />
                          Manager override verified
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="p-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-3 shrink-0">
            <div className="relative">
              <FileText className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
              <input
                type="text"
                maxLength={140}
                value={orderNote}
                onChange={(e) => setOrderNote(e.target.value)}
                placeholder="Order / receipt note (optional)"
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#14263D]"
              />
            </div>

            <dl className="space-y-1 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-500">Subtotal</dt>
                <dd className="font-mono tabular-nums">{formatMoney(totals.subtotalCents, tenant.currency)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Discounts</dt>
                <dd className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                  -{formatMoney(totals.discountCents, tenant.currency)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">VAT / Tax</dt>
                <dd className="font-mono tabular-nums">{formatMoney(totals.taxCents, tenant.currency)}</dd>
              </div>
              <div className="flex justify-between text-sm font-bold pt-1.5 border-t border-slate-200 dark:border-slate-700 text-[#14263D] dark:text-slate-100">
                <dt>Total</dt>
                <dd className="font-mono tabular-nums">{formatMoney(totals.totalCents, tenant.currency)}</dd>
              </div>
            </dl>

            <button
              type="button"
              onClick={() => setMobileTab('checkout')}
              disabled={cart.length === 0}
              className="lg:hidden w-full py-2.5 rounded-lg bg-[#14263D] text-white text-xs font-semibold disabled:opacity-50"
            >
              Proceed to Checkout
            </button>
          </div>
        </section>

        <section
          className={`${
            mobileTab === 'checkout' ? 'flex' : 'hidden'
          } lg:flex lg:col-span-3 xl:col-span-3 flex-col justify-between min-h-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1C2A3B] p-4 overflow-y-auto`}
        >
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-[#14263D] text-white space-y-1">
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-300">
                Amount Payable
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums tracking-tight">
                {formatMoney(totals.totalCents, tenant.currency)}
              </p>
              <div className="flex items-center justify-between pt-1.5 text-[11px] text-slate-300 border-t border-white/10">
                <span>Remaining</span>
                <span className="font-mono tabular-nums">
                  {formatMoney(remainingBalanceCents, tenant.currency)}
                </span>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                Payment Method
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {([
                  ['cash', 'Cash', Banknote],
                  ['mpesa_stk', 'M-Pesa STK', Smartphone],
                  ['card', 'Card POS', CreditCard],
                  ['split', 'Split Pay', Split],
                  ['credit', 'Customer Credit', Wallet],
                ] as const).map(([key, label, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPaymentMethod(key)}
                    className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border text-xs font-medium transition-colors ${
                      key === 'credit' ? 'col-span-2' : ''
                    } ${
                      paymentMethod === key
                        ? 'bg-[#14263D] text-white border-[#14263D] dark:bg-[#E87935] dark:border-[#E87935]'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-slate-400'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                ))}
              </div>
            </div>

            {paymentMethod === 'cash' && (
              <div className="space-y-3">
                <div>
                  <label className={labelClass}>Amount Received ({tenant.currency})</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    className={`${inputClass} font-mono tabular-nums text-base`}
                    value={cashTenderedStr}
                    onChange={(e) => setCashTenderedStr(e.target.value)}
                    placeholder={(totals.totalCents / 100).toFixed(2)}
                  />
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCashTenderedStr((totals.totalCents / 100).toFixed(2))}
                    className="py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Exact
                  </button>
                  {[500, 1000, 2000, 5000].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setCashTenderedStr(String(amt))}
                      className="py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-mono hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      {amt}
                    </button>
                  ))}
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">Change Due</span>
                  <span className="font-mono tabular-nums text-sm font-bold text-emerald-700 dark:text-emerald-400">
                    {formatMoney(changeDueCents, tenant.currency)}
                  </span>
                </div>
              </div>
            )}

            {paymentMethod === 'mpesa_stk' && (
              <div className="space-y-2.5">
                <div>
                  <label className={labelClass}>M-Pesa Phone (2547XXXXXXXX)</label>
                  <input
                    className={`${inputClass} font-mono`}
                    value={mpesaPhone}
                    onChange={(e) => setMpesaPhone(e.target.value.replace(/\D/g, '').slice(0, 12))}
                    placeholder="254712345678"
                  />
                </div>
                <p className="p-2.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-200">
                  M-Pesa sales are saved as <span className="font-mono">pending_verification</span> until confirmed by Daraja callback.
                </p>
              </div>
            )}

            {paymentMethod === 'card' && (
              <p className="p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-200">
                Process on your external PDQ / card terminal. Sales remain{' '}
                <span className="font-mono">pending_verification</span> until batch settlement is reconciled.
              </p>
            )}

            {paymentMethod === 'split' && (
              <div className="space-y-2.5">
                <div>
                  <label className={labelClass}>Cash Portion ({tenant.currency})</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    className={`${inputClass} font-mono tabular-nums`}
                    value={splitCashStr}
                    onChange={(e) => setSplitCashStr(e.target.value)}
                    placeholder="0.00"
                  />
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
                  <span className="text-slate-500">M-Pesa Balance</span>
                  <span className="font-mono tabular-nums font-semibold">
                    {formatMoney(splitMpesaDueCents, tenant.currency)}
                  </span>
                </div>
                <div>
                  <label className={labelClass}>M-Pesa Phone</label>
                  <input
                    className={`${inputClass} font-mono`}
                    value={mpesaPhone}
                    onChange={(e) => setMpesaPhone(e.target.value.replace(/\D/g, '').slice(0, 12))}
                    placeholder="254712345678"
                  />
                </div>
                <p className="text-[11px] text-amber-700 dark:text-amber-400">
                  Split receipts with an M-Pesa balance stay pending verification.
                </p>
              </div>
            )}

            {paymentMethod === 'credit' && (
              <div className="space-y-2.5">
                <label className={labelClass}>Customer Account</label>
                <select
                  className={inputClass}
                  value={selectedCustomerId}
                  onChange={(e) => setSelectedCustomerId(e.target.value)}
                >
                  <option value="">Select customer...</option>
                  {workspace.customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} (Limit {formatMoney(c.creditLimitCents, tenant.currency)})
                    </option>
                  ))}
                </select>
                {selectedCustomer && (
                  <p className="text-[11px] text-slate-500">
                    Current balance:{' '}
                    <span className="font-mono tabular-nums">
                      {formatMoney(selectedCustomer.balanceCents, tenant.currency)}
                    </span>
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="pt-4 mt-4 border-t border-slate-200 dark:border-slate-800 space-y-2 shrink-0">
            <button
              type="button"
              disabled={cart.length === 0 || processingSale}
              onClick={() => void handleCompleteSale()}
              className="w-full py-3.5 px-4 rounded-xl bg-[#E87935] hover:bg-[#d66c2b] text-white text-sm font-semibold shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {processingSale
                ? 'Processing Sale...'
                : offlineMode
                  ? 'Queue Offline Cash Sale'
                  : 'Complete Sale'}
            </button>
            <p className="text-center text-[11px] text-slate-400">
              {offlineMode ? 'Local outbox queue active' : 'Atomic stock & ledger commit'}
            </p>
          </div>
        </section>
      </main>

      <Modal
        open={Boolean(priceEditItem)}
        onClose={() => setPriceEditItem(null)}
        title="Override Unit Price"
        subtitle={priceEditItem?.product.name}
        maxWidth="max-w-sm"
      >
        <form onSubmit={submitPriceOverride} className="space-y-4">
          <div>
            <label className={labelClass}>New Unit Price ({tenant.currency})</label>
            <input
              type="number"
              min={0}
              step="0.01"
              required
              autoFocus
              className={`${inputClass} font-mono tabular-nums`}
              value={priceEditStr}
              onChange={(e) => setPriceEditStr(e.target.value)}
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Standard price:{' '}
              {priceEditItem
                ? formatMoney(priceEditItem.product.unitPriceCents, tenant.currency)
                : '—'}
              . Manager PIN override required.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setPriceEditItem(null)} className={btnSecondaryClass}>
              Cancel
            </button>
            <button type="submit" className={btnPrimaryClass}>
              Request Override
            </button>
          </div>
        </form>
      </Modal>

      {receiptSale && (
        <ReceiptModal
          open={true}
          onClose={() => setReceiptSale(null)}
          tenant={tenant}
          sale={receiptSale}
          branch={branch}
          terminalName={terminal?.name}
          customerName={receiptCustomerSnapshot || undefined}
          customerEmail={receiptCustomerEmailSnapshot}
          customerPhone={receiptCustomerPhoneSnapshot}
          note={receiptNoteSnapshot || undefined}
          autoPrintOnOpen={true}
        />
      )}

      <Modal
        open={shiftModalOpen}
        onClose={() => setShiftModalOpen(false)}
        title={activeShift ? 'Close Register Shift & Reconcile' : 'Open Register Shift'}
      >
        <form onSubmit={handleShiftSubmit} className="space-y-4">
          {!activeShift ? (
            <div>
              <label className={labelClass}>Opening Cash Float ({tenant.currency})</label>
              <input
                type="number"
                min={0}
                step="0.01"
                required
                className={`${inputClass} font-mono tabular-nums`}
                value={floatInput}
                onChange={(e) => setFloatInput(e.target.value)}
              />
            </div>
          ) : (
            <>
              <dl className="text-xs space-y-1.5 bg-slate-50 dark:bg-slate-900 p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                <div className="flex justify-between">
                  <dt>Opening Float</dt>
                  <dd className="font-mono tabular-nums">{formatMoney(activeShift.openingFloatCents, tenant.currency)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt>Cash Sales</dt>
                  <dd className="font-mono tabular-nums">{formatMoney(shiftCashSalesCents, tenant.currency)}</dd>
                </div>
                <div className="flex justify-between font-semibold">
                  <dt>Expected Drawer Cash</dt>
                  <dd className="font-mono tabular-nums">
                    {formatMoney(activeShift.openingFloatCents + shiftCashSalesCents, tenant.currency)}
                  </dd>
                </div>
              </dl>
              <div>
                <label className={labelClass}>Counted Cash ({tenant.currency})</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  className={`${inputClass} font-mono tabular-nums`}
                  value={countedInput}
                  onChange={(e) => setCountedInput(e.target.value)}
                />
              </div>
            </>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShiftModalOpen(false)} className={btnSecondaryClass}>
              Cancel
            </button>
            <button type="submit" className={activeShift ? btnDangerClass : btnPrimaryClass}>
              {activeShift ? 'Close & Reconcile' : 'Start Shift'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={refundOpen}
        onClose={() => setRefundOpen(false)}
        title="Request Refund Reversal"
        subtitle="Manager override required for all reversals. Original sale remains immutable."
      >
        <form onSubmit={handleStartRefund} className="space-y-4">
          <div>
            <label className={labelClass}>Select Completed Receipt</label>
            <select
              required
              className={inputClass}
              value={refundSaleId}
              onChange={(e) => setRefundSaleId(e.target.value)}
            >
              <option value="">Choose receipt...</option>
              {workspace.sales.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.receiptNo} — {formatMoney(s.totalCents, tenant.currency)} ({s.cashierName})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass}>Refund Reason</label>
            <input
              required
              minLength={3}
              maxLength={240}
              className={inputClass}
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              placeholder="e.g. Damaged item returned by customer"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRefundOpen(false)} className={btnSecondaryClass}>
              Cancel
            </button>
            <button type="submit" className={btnDangerClass}>
              Request Manager Approval
            </button>
          </div>
        </form>
      </Modal>

      {overrideReq && terminal && (
        <ManagerOverrideModal
          open={true}
          onClose={() => setOverrideReq(null)}
          tenantId={tenant.id}
          branchId={terminal.branchId}
          terminalId={terminal.id}
          actionType={overrideReq.actionType}
          actionLabel={overrideReq.actionLabel}
          requestedBy={authenticatedStaff}
          staffList={workspace.staff}
          amountCents={overrideReq.amountCents}
          discountPct={overrideReq.discountPct}
          targetRef={overrideReq.targetRef}
          onApproved={overrideReq.onSuccess}
        />
      )}
    </div>
  );
}
