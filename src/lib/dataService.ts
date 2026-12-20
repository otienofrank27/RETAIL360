import { authenticatedFetch } from './authService.ts';
import type {
  AuditLogRecord,
  BranchRecord,
  CashierActivityEventType,
  CashierActivityRecord,
  CustomerRecord,
  EmployeeShiftRecord,
  ExpenseRecord,
  IndustryType,
  IntegrationStatus,
  ManagerOverrideRecord,
  OverrideActionType,
  PaymentMethod,
  PaymentStatus,
  ProductRecord,
  RefundRecord,
  SaleLineItem,
  SaleRecord,
  StaffCredentialRecord,
  StockMovementRecord,
  SupplierRecord,
  TenantMemberRecord,
  TenantRecord,
  TenantRole,
  TerminalRecord,
} from '../../shared/types.ts';

async function apiJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await authenticatedFetch(url, init);
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
  }
  if (!res.ok) {
    throw new Error(String(data.error || `Request failed (${res.status}).`));
  }
  return data as T;
}

export async function hashPinOnServer(pin: string): Promise<{ salt: string; hash: string }> {
  const data = await apiJson<{ salt: string; hash: string }>('/api/security/hash-pin', {
    method: 'POST',
    body: JSON.stringify({ pin }),
  });
  return { salt: data.salt, hash: data.hash };
}

export async function verifyStaffPinOnServer(
  tenantId: string,
  staffId: string,
  pin: string,
): Promise<{ valid: boolean; error?: string }> {
  const res = await authenticatedFetch(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/staff/verify-pin`,
    {
      method: 'POST',
      body: JSON.stringify({ staffId, pin }),
    },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { valid: false, error: String(data.error || 'Unable to verify employee PIN.') };
  }
  return { valid: Boolean(data.valid) };
}

export async function issueTerminalCredential(): Promise<{
  provisioningTokenPreview: string;
  credentialHash: string;
  issuedAtIso: string;
}> {
  return apiJson('/api/security/issue-terminal-credential', { method: 'POST' });
}

export async function requestOfflineEnvelope(input: {
  tenantId: string;
  branchId: string;
  terminalId: string;
  staffId: string;
  role: string;
  ttlHours?: number;
}): Promise<{ envelope: string; expiresAtIso: string }> {
  return apiJson('/api/security/offline-envelope', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function fetchIntegrationsStatus(): Promise<IntegrationStatus[]> {
  const res = await fetch('/api/integrations/status');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to load integration status.');
  return data.integrations as IntegrationStatus[];
}

export async function triggerMpesaStkPush(payload: {
  tenantId: string;
  saleId: string;
  phoneNumber: string;
  amountKes: number;
  accountReference: string;
}): Promise<{ ok: boolean; error?: string; code?: string; missingKeys?: string[] }> {
  const res = await authenticatedFetch('/api/integrations/mpesa/stk-push', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data.error, code: data.code, missingKeys: data.missingKeys };
  }
  return { ok: true };
}

export async function submitKraEtimsInvoice(payload: {
  tenantId: string;
  saleId: string;
  receiptNo: string;
  totalCents: number;
  taxCents: number;
  customerKraPin?: string;
}): Promise<{ ok: boolean; error?: string; missingKeys?: string[] }> {
  const res = await authenticatedFetch('/api/integrations/kra-etims/submit', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data.error, missingKeys: data.missingKeys };
  }
  return { ok: true };
}

export async function sendReceiptEmailApi(payload: {
  tenantId: string;
  to: string;
  businessName: string;
  receiptNo: string;
  currency: string;
  paymentMethod: string;
  cashierName: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  items: Array<{ name: string; quantity: number; lineTotalCents: number }>;
  note?: string;
}): Promise<{ ok: boolean; id?: string; error?: string; code?: string; missingKeys?: string[] }> {
  const res = await authenticatedFetch('/api/email/send-receipt', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      error: data.error || 'Could not send receipt email.',
      code: data.code,
      missingKeys: data.missingKeys,
    };
  }
  return { ok: true, id: data.id };
}

export async function sendStaffInviteEmailApi(payload: {
  to: string;
  businessName: string;
  role: string;
  inviteToken: string;
  expiresAtIso: string;
}): Promise<{ ok: boolean; id?: string; error?: string; code?: string; missingKeys?: string[] }> {
  const res = await authenticatedFetch('/api/email/send-invite', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      error: data.error || 'Could not send invitation email.',
      code: data.code,
      missingKeys: data.missingKeys,
    };
  }
  return { ok: true, id: data.id };
}

export async function syncUserProfile(): Promise<void> {
  await apiJson('/api/db/profile/sync', { method: 'POST' });
}

export async function fetchMyOwnedTenants(): Promise<TenantRecord[]> {
  const data = await apiJson<{ tenants: TenantRecord[] }>('/api/db/tenants/mine');
  return data.tenants;
}

export async function createBusinessAtomic(input: {
  name: string;
  industry: IndustryType;
  taxRatePercent: number;
  kraPin?: string;
  subscriptionTier: 'starter' | 'growth' | 'enterprise';
  initialBranchName: string;
  initialBranchCity: string;
  initialBranchCode: string;
}): Promise<{ tenant: TenantRecord; branch: BranchRecord }> {
  return apiJson('/api/db/tenants', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export interface TenantWorkspaceData {
  myRole?: TenantRole;
  myBranchIds?: string[];
  myStaffId?: string | null;
  mustChangePassword?: boolean;
  branches: BranchRecord[];
  members: TenantMemberRecord[];
  staff: StaffCredentialRecord[];
  terminals: TerminalRecord[];
  products: ProductRecord[];
  customers: CustomerRecord[];
  suppliers: SupplierRecord[];
  sales: SaleRecord[];
  refunds: RefundRecord[];
  expenses: ExpenseRecord[];
  shifts: EmployeeShiftRecord[];
  overrides: ManagerOverrideRecord[];
  auditLogs: AuditLogRecord[];
  stockMovements: StockMovementRecord[];
  cashierActivity?: CashierActivityRecord[];
}

export async function loadTenantWorkspace(tenantId: string): Promise<TenantWorkspaceData> {
  return apiJson<TenantWorkspaceData>(`/api/db/tenants/${encodeURIComponent(tenantId)}/workspace`);
}

export async function appendTenantAuditLog(
  tenantId: string,
  input: {
    actorRole: string;
    action: string;
    resourceType: string;
    resourceId?: string;
    branchId?: string;
    summary: string;
    severity?: 'info' | 'warning' | 'critical';
  },
): Promise<void> {
  try {
    await apiJson(`/api/db/tenants/${encodeURIComponent(tenantId)}/audit`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  } catch {
  }
}

export async function createBranch(
  tenantId: string,
  input: { name: string; code: string; city: string; location?: string; phone?: string },
): Promise<BranchRecord> {
  const data = await apiJson<{ branch: BranchRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/branches`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.branch;
}

export async function createStaffEmployee(
  tenantId: string,
  input: {
    employeeCode: string;
    fullName: string;
    role: TenantRole;
    branchId: string;
    pin: string;
    rfidEnabled: boolean;
    maxDiscountPct: number;
    maxRefundCents: number;
  },
): Promise<StaffCredentialRecord> {
  const data = await apiJson<{ staff: StaffCredentialRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/staff`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.staff;
}

export interface CashierCreateResponse {
  staff: StaffCredentialRecord;
  onboardingMode: 'invite' | 'temp_password';
  emailSent: boolean;
  emailNote?: string;
  inviteLink?: string;
  tempPassword?: string;
}

export async function createCashierAccount(
  tenantId: string,
  input: {
    fullName: string;
    email: string;
    phone?: string;
    employeeCode: string;
    branchId: string;
    role: TenantRole;
    onboardingMode: 'invite' | 'temp_password';
    pin?: string;
    maxDiscountPct: number;
    maxRefundCents: number;
  },
): Promise<CashierCreateResponse> {
  return apiJson(`/api/db/tenants/${encodeURIComponent(tenantId)}/cashiers`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateCashierAccount(
  tenantId: string,
  staffId: string,
  input: {
    fullName?: string;
    phone?: string | null;
    branchId?: string;
    role?: TenantRole;
    maxDiscountPct?: number;
    maxRefundCents?: number;
    customPermissions?: string[];
    pin?: string;
  },
): Promise<StaffCredentialRecord> {
  const data = await apiJson<{ staff: StaffCredentialRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/cashiers/${encodeURIComponent(staffId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
  return data.staff;
}

export async function setCashierAccountStatus(
  tenantId: string,
  staffId: string,
  status: 'active' | 'suspended' | 'deactivated',
  reason?: string,
): Promise<StaffCredentialRecord> {
  const data = await apiJson<{ staff: StaffCredentialRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/cashiers/${encodeURIComponent(staffId)}/status`,
    { method: 'POST', body: JSON.stringify({ status, reason }) },
  );
  return data.staff;
}

export async function resetCashierAccess(
  tenantId: string,
  staffId: string,
  mode: 'invite' | 'temp_password',
): Promise<{
  reset: boolean;
  emailSent: boolean;
  emailNote?: string;
  inviteLink?: string;
  tempPassword?: string;
}> {
  return apiJson(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/cashiers/${encodeURIComponent(staffId)}/reset-access`,
    { method: 'POST', body: JSON.stringify({ mode }) },
  );
}

export interface CashierActivityDetailResponse {
  staff: StaffCredentialRecord;
  stats: {
    transactionCount: number;
    totalSalesCents: number;
    totalDiscountsCents: number;
    refundCount: number;
    totalRefundsCents: number;
    shiftCount: number;
  };
  sales: Array<{
    id: string;
    receiptNo: string;
    totalCents: number;
    discountCents: number;
    paymentMethod: string;
    paymentStatus: string;
    createdAt: string;
  }>;
  refunds: Array<{
    id: string;
    receiptNo: string;
    amountCents: number;
    reason: string;
    createdAt: string;
  }>;
  shifts: Array<{
    id: string;
    status: string;
    openingFloatCents: number;
    totalCashSalesCents: number;
    totalDigitalSalesCents: number;
    expectedCashCents: number;
    closingCountedCents?: number;
    varianceCents?: number;
    openedAtIso: string;
    closedAtIso?: string;
  }>;
  activity: CashierActivityRecord[];
}

export async function fetchCashierActivity(
  tenantId: string,
  staffId: string,
): Promise<CashierActivityDetailResponse> {
  return apiJson(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/cashiers/${encodeURIComponent(staffId)}/activity`,
  );
}

export async function logCashierActivityEvent(
  tenantId: string,
  input: {
    branchId: string;
    eventType: Extract<
      CashierActivityEventType,
      'discount_applied' | 'sale_cancelled' | 'sale_voided' | 'drawer_opened' | 'payment_recorded'
    >;
    referenceId?: string;
    amountCents?: number;
    summary: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await apiJson(`/api/db/tenants/${encodeURIComponent(tenantId)}/activity/log`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  } catch {
  }
}

export interface ShiftReportResponse {
  shift: {
    id: string;
    staffId: string;
    staffName: string;
    branchId: string;
    terminalId: string;
    status: 'open' | 'closed';
    openedAtIso: string;
    closedAtIso?: string;
    openingFloatCents: number;
    closingCountedCents: number | null;
  };
  report: {
    totalCashSalesCents: number;
    totalDigitalSalesCents: number;
    totalCreditSalesCents: number;
    totalRefundsCents: number;
    transactionCount: number;
    expectedCashCents: number;
    varianceCents: number | null;
  };
}

export async function fetchShiftReport(
  tenantId: string,
  shiftId: string,
): Promise<ShiftReportResponse> {
  return apiJson(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/shifts/${encodeURIComponent(shiftId)}/report`,
  );
}

export async function completeFirstLoginPassword(input: {
  newPassword: string;
  pin?: string;
}): Promise<{ updated: boolean }> {
  return apiJson('/api/auth/first-login-password', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function registerTerminal(
  tenantId: string,
  input: { branchId: string; deviceCode: string; name: string; platform: 'windows_10_11' | 'linux' | 'macos' | 'web_pos' },
): Promise<{ terminal: TerminalRecord; provisioningTokenPreview: string }> {
  return apiJson(`/api/db/tenants/${encodeURIComponent(tenantId)}/terminals`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateTerminalStatus(
  tenantId: string,
  terminalId: string,
  status: 'active' | 'revoked',
): Promise<void> {
  await apiJson(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/terminals/${encodeURIComponent(terminalId)}`,
    { method: 'PATCH', body: JSON.stringify({ status }) },
  );
}

export async function createProduct(
  tenantId: string,
  input: {
    branchId: string;
    sku: string;
    barcode?: string;
    name: string;
    category: string;
    unitPriceCents: number;
    costPriceCents: number;
    taxRatePct: number;
    unit: string;
    stockQty: number;
    lowStockThreshold: number;
    batchNumber?: string;
    expiryDate?: string;
  },
): Promise<ProductRecord> {
  const data = await apiJson<{ product: ProductRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/products`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.product;
}

export async function adjustProductStock(
  tenantId: string,
  product: ProductRecord,
  quantityDelta: number,
  reason: string,
): Promise<void> {
  if (quantityDelta === 0) return;
  await apiJson(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/products/${encodeURIComponent(product.id)}/adjust`,
    { method: 'POST', body: JSON.stringify({ quantityDelta: Math.round(quantityDelta), reason }) },
  );
}

export async function updateProductDetails(
  tenantId: string,
  product: ProductRecord,
  updates: {
    name: string;
    category: string;
    sku: string;
    barcode?: string;
    unitPriceCents: number;
    costPriceCents: number;
    taxRatePct: number;
    unit: string;
    lowStockThreshold: number;
    batchNumber?: string;
    expiryDate?: string;
  },
): Promise<void> {
  await apiJson(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/products/${encodeURIComponent(product.id)}`,
    { method: 'PATCH', body: JSON.stringify(updates) },
  );
}

export async function archiveProduct(tenantId: string, product: ProductRecord): Promise<void> {
  await apiJson(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/products/${encodeURIComponent(product.id)}/archive`,
    { method: 'POST' },
  );
}

export async function receivePurchaseStock(
  tenantId: string,
  product: ProductRecord,
  supplierName: string,
  quantityReceived: number,
  unitCostCents: number,
  referenceNo: string,
): Promise<void> {
  await apiJson(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/products/${encodeURIComponent(product.id)}/receive`,
    {
      method: 'POST',
      body: JSON.stringify({
        supplierName,
        quantityReceived: Math.round(quantityReceived),
        unitCostCents: Math.max(0, Math.round(unitCostCents)),
        referenceNo,
      }),
    },
  );
}

export async function createCustomer(
  tenantId: string,
  input: { branchId: string; name: string; phone?: string; email?: string; creditLimitCents: number },
): Promise<CustomerRecord> {
  const data = await apiJson<{ customer: CustomerRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/customers`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.customer;
}

export async function createSupplier(
  tenantId: string,
  input: { name: string; contactName?: string; phone?: string; email?: string; kraPin?: string; paymentTermsDays: number },
): Promise<SupplierRecord> {
  const data = await apiJson<{ supplier: SupplierRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/suppliers`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.supplier;
}

export async function recordExpense(
  tenantId: string,
  input: { branchId: string; category: string; description: string; amountCents: number; payee: string; reference?: string },
): Promise<ExpenseRecord> {
  const data = await apiJson<{ expense: ExpenseRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/expenses`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.expense;
}

export async function commitSaleAtomic(
  tenantId: string,
  input: {
    saleId?: string;
    receiptNo: string;
    branchId: string;
    terminalId: string;
    cashierStaffId: string;
    cashierName: string;
    customerId?: string;
    subtotalCents: number;
    discountCents: number;
    taxCents: number;
    totalCents: number;
    paymentMethod: PaymentMethod;
    paymentStatus: PaymentStatus;
    cashTenderedCents: number;
    changeDueCents: number;
    overrideId?: string;
    syncStatus: 'synced' | 'offline_queued';
    idempotencyKey: string;
    items: SaleLineItem[];
    itemCount: number;
  },
  _productsById: Map<string, ProductRecord>,
): Promise<SaleRecord> {
  const data = await apiJson<{ sale: SaleRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/sales`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.sale;
}

export async function recordManagerOverrideDecision(
  tenantId: string,
  input: {
    branchId: string;
    terminalId: string;
    actionType: OverrideActionType;
    requestedByStaffId: string;
    requestedByName: string;
    managerStaffId: string;
    managerName: string;
    managerPin: string;
    decision: 'approved' | 'rejected';
    reason: string;
    amountCents: number;
    discountPct?: number;
    targetRef?: string;
    ttlMinutes?: number;
  },
): Promise<ManagerOverrideRecord> {
  const data = await apiJson<{ override: ManagerOverrideRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/overrides`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.override;
}

export async function recordRefundReversal(
  tenantId: string,
  input: {
    saleId: string;
    receiptNo: string;
    branchId: string;
    amountCents: number;
    reason: string;
    requestedByStaffId: string;
    approvedByStaffId: string;
    overrideId?: string;
  },
): Promise<RefundRecord> {
  const data = await apiJson<{ refund: RefundRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/refunds`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.refund;
}

export async function openRegisterShift(
  tenantId: string,
  input: { branchId: string; terminalId: string; staffId: string; staffName: string; openingFloatCents: number },
): Promise<EmployeeShiftRecord> {
  const data = await apiJson<{ shift: EmployeeShiftRecord }>(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/shifts`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return data.shift;
}

export async function closeRegisterShift(
  tenantId: string,
  shift: EmployeeShiftRecord,
  closingCountedCents: number,
  expectedCashCents: number,
): Promise<void> {
  await apiJson(
    `/api/db/tenants/${encodeURIComponent(tenantId)}/shifts/${encodeURIComponent(shift.id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        closingCountedCents: Math.round(closingCountedCents),
        expectedCashCents: Math.round(expectedCashCents),
      }),
    },
  );
}

export async function initializeStarterCatalog(tenantId: string, branchId: string): Promise<void> {
  const starterItems = [
    { sku: 'R360-1001', barcode: '6161100100011', name: 'Jogoo Maize Meal 2kg', category: 'Staples', unitPriceCents: 21500, costPriceCents: 17500, taxRatePct: 0, unit: 'pkt', stockQty: 84, lowStockThreshold: 15 },
    { sku: 'R360-1002', barcode: '6161100100028', name: 'Brookside Fresh Milk 500ml', category: 'Dairy', unitPriceCents: 7000, costPriceCents: 5600, taxRatePct: 0, unit: 'pkt', stockQty: 120, lowStockThreshold: 25 },
    { sku: 'R360-1003', barcode: '6161100100035', name: 'Kabras Sugar 2kg', category: 'Staples', unitPriceCents: 38000, costPriceCents: 32000, taxRatePct: 16, unit: 'bag', stockQty: 42, lowStockThreshold: 10 },
    { sku: 'R360-1004', barcode: '6161100100042', name: 'Elianto Cooking Oil 2L', category: 'Pantry', unitPriceCents: 74000, costPriceCents: 63500, taxRatePct: 16, unit: 'btl', stockQty: 11, lowStockThreshold: 12 },
    { sku: 'R360-1005', barcode: '6161100100059', name: 'Ketepa Pride Tea 250g', category: 'Beverages', unitPriceCents: 19500, costPriceCents: 15200, taxRatePct: 16, unit: 'box', stockQty: 56, lowStockThreshold: 10 },
    { sku: 'R360-1006', barcode: '6161100100066', name: 'Geisha Bath Soap 125g', category: 'Household', unitPriceCents: 9500, costPriceCents: 7200, taxRatePct: 16, unit: 'bar', stockQty: 8, lowStockThreshold: 15 },
  ];

  for (const item of starterItems) {
    await createProduct(tenantId, { branchId, ...item });
  }
}
