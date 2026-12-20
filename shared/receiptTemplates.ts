import type {
  BranchLike,
  BuiltInSaleInput,
  ReceiptLanguage,
  ReceiptPaperSize,
  ReceiptPaymentSplit,
  ReceiptRenderData,
  ReceiptSectionKey,
  ReceiptTaxBreakdownLine,
  ReceiptTemplateConfig,
  ReceiptTemplatePresetId,
  ReceiptTemplateRecord,
  TenantLike,
} from './receiptTypes.ts';

export const DEFAULT_SECTION_ORDER: ReceiptSectionKey[] = [
  'header',
  'meta',
  'customer',
  'items',
  'totals',
  'tax_breakdown',
  'payments',
  'fiscal',
  'qr_code',
  'policy',
  'footer',
];

export const SECTION_LABELS: Record<ReceiptSectionKey, string> = {
  header: 'Brand Header & Logo',
  meta: 'Receipt & Cashier Details',
  customer: 'Customer Details',
  items: 'Purchased Items',
  totals: 'Subtotal & Grand Total',
  tax_breakdown: 'Tax Breakdown',
  payments: 'Payment & Change',
  fiscal: 'Tax / eTIMS Fiscal Block',
  qr_code: 'QR Verification Code',
  policy: 'Return & Exchange Policy',
  footer: 'Footer & Thank You',
};

export interface ReceiptPresetDefinition {
  id: ReceiptTemplatePresetId;
  name: string;
  category: string;
  description: string;
  recommendedPaper: ReceiptPaperSize;
  config: ReceiptTemplateConfig;
}

function makeBaseConfig(overrides: Partial<ReceiptTemplateConfig> = {}): ReceiptTemplateConfig {
  const baseVisible: Record<ReceiptSectionKey, boolean> = {
    header: true,
    meta: true,
    customer: true,
    items: true,
    totals: true,
    tax_breakdown: true,
    payments: true,
    fiscal: true,
    qr_code: true,
    policy: true,
    footer: true,
  };
  return {
    businessName: '',
    tagline: '',
    businessAddress: '',
    businessPhone: '',
    businessEmail: '',
    registrationDetails: '',
    receiptTitle: 'Sales Receipt',
    refundTitle: 'Refund Receipt',
    headerText: '',
    footerText: 'Goods sold remain verifiable using the QR code above.',
    thankYouMessage: 'Thank you for shopping with us.',
    returnPolicy: 'Unopened items may be exchanged within 14 days with this original receipt.',
    customMessage: '',
    accentColor: '#14263D',

    numberingFormat: '{BRANCH}-{YYYY}-{SEQ}',
    language: 'en',
    currencyDisplay: 'code',
    dateFormat: 'dmy_12',

    fontFamily: 'sans',
    fontSize: 'standard',
    headerAlignment: 'center',
    lineSpacing: 'normal',
    logoPosition: 'top_center',
    logoWidthPx: 88,
    qrPosition: 'bottom_center',
    showLogo: true,

    autoPrintOnSale: false,
    defaultCopies: 1,
    cutPaper: true,

    sectionOrder: [...DEFAULT_SECTION_ORDER],
    visibleSections: { ...baseVisible, ...overrides.visibleSections },
    showBranchInfo: true,
    showCashierInfo: true,
    showTerminalInfo: true,
    showCustomerInfo: true,
    showSku: false,
    showUnitPrice: true,
    showLineDiscount: true,
    showTaxRatePerItem: false,
    showPaymentReference: true,
    showBarcode: true,
    showKraEtims: true,
    ...overrides,
  };
}

export const RECEIPT_PRESETS: ReceiptPresetDefinition[] = [
  {
    id: 'premium_retail',
    name: 'Premium Retail',
    category: 'Default',
    description: 'Balanced flagship layout with crisp typography, generous spacing, tax summary, and centered verification QR.',
    recommendedPaper: '80mm',
    config: makeBaseConfig({
      accentColor: '#14263D',
      receiptTitle: 'Sales Receipt',
      fontFamily: 'sans',
      headerAlignment: 'center',
      logoPosition: 'top_center',
      qrPosition: 'bottom_center',
    }),
  },
  {
    id: 'modern_corporate',
    name: 'Modern Corporate',
    category: 'Enterprise / B2B',
    description: 'Two-column executive letterhead with bordered line-item grid, structured payment ledger, and header-right QR.',
    recommendedPaper: 'a4',
    config: makeBaseConfig({
      accentColor: '#0F2A44',
      receiptTitle: 'Official Sales Statement',
      fontFamily: 'sans',
      headerAlignment: 'left',
      logoPosition: 'top_left',
      qrPosition: 'header_right',
      showSku: true,
      showTaxRatePerItem: true,
      lineSpacing: 'relaxed',
    }),
  },
  {
    id: 'minimal_professional',
    name: 'Minimal Professional',
    category: 'Boutique / Studio',
    description: 'Ultra-clean Swiss whitespace layout with hairline separators, tabular monospace prices, and compact footer QR.',
    recommendedPaper: '80mm',
    config: makeBaseConfig({
      accentColor: '#18181B',
      receiptTitle: 'Receipt',
      fontFamily: 'mono',
      fontSize: 'compact',
      headerAlignment: 'left',
      logoPosition: 'top_left',
      qrPosition: 'bottom_split',
      showBarcode: false,
      lineSpacing: 'normal',
      footerText: '',
      returnPolicy: 'Returns accepted within 7 days with original receipt.',
    }),
  },
  {
    id: 'luxury_business',
    name: 'Luxury Business',
    category: 'Hospitality / Apparel',
    description: 'Double-framed editorial serif layout with crest logo placement, refined spacing, and discreet authenticity seal.',
    recommendedPaper: '80mm',
    config: makeBaseConfig({
      accentColor: '#2B2118',
      receiptTitle: 'Purchase Record',
      fontFamily: 'serif',
      fontSize: 'standard',
      headerAlignment: 'center',
      logoPosition: 'top_center',
      qrPosition: 'bottom_center',
      lineSpacing: 'relaxed',
      showBarcode: false,
      thankYouMessage: 'We appreciate your patronage.',
      returnPolicy: 'Complimentary exchanges within 30 days in unworn condition with receipt.',
    }),
  },
  {
    id: 'supermarket',
    name: 'Supermarket',
    category: 'High-Volume Grocery',
    description: 'Compact 4-column high-density item table, savings highlight, item count bar, and side-by-side QR & barcode.',
    recommendedPaper: '80mm',
    config: makeBaseConfig({
      accentColor: '#14532D',
      receiptTitle: 'Cash Sale Receipt',
      fontFamily: 'mono',
      fontSize: 'compact',
      headerAlignment: 'center',
      lineSpacing: 'tight',
      showSku: true,
      showUnitPrice: true,
      showLineDiscount: true,
      qrPosition: 'bottom_split',
      showBarcode: true,
      thankYouMessage: 'Thank you for shopping with us. Come again!',
    }),
  },
  {
    id: 'restaurant',
    name: 'Restaurant',
    category: 'Dining / Café',
    description: 'Warm hospitality bill with guest/order note focus, service-friendly spacing, tip/feedback message, and easy split summary.',
    recommendedPaper: '80mm',
    config: makeBaseConfig({
      accentColor: '#7C2D12',
      receiptTitle: 'Guest Check',
      fontFamily: 'sans',
      headerAlignment: 'center',
      qrPosition: 'bottom_center',
      showBarcode: false,
      returnPolicy: '',
      customMessage: 'Gratuity is optional and greatly appreciated.',
      thankYouMessage: 'We hope you enjoyed your meal!',
      visibleSections: {
        header: true,
        meta: true,
        customer: true,
        items: true,
        totals: true,
        tax_breakdown: true,
        payments: true,
        fiscal: true,
        qr_code: true,
        policy: false,
        footer: true,
      },
    }),
  },
  {
    id: 'pharmacy',
    name: 'Pharmacy',
    category: 'Healthcare / Rx',
    description: 'Clinical bordered receipt with license details, patient/customer slot, VAT exemption lines, and medication return advisory.',
    recommendedPaper: '80mm',
    config: makeBaseConfig({
      accentColor: '#0F4C5C',
      receiptTitle: 'Pharmacy Dispensing Receipt',
      fontFamily: 'sans',
      headerAlignment: 'left',
      logoPosition: 'top_left',
      showSku: true,
      showTaxRatePerItem: true,
      qrPosition: 'bottom_split',
      returnPolicy: 'For patient safety, dispensed medicines cannot be returned or exchanged once they leave the counter.',
      customMessage: 'Follow dosage instructions printed on your medication label.',
    }),
  },
  {
    id: 'wholesale',
    name: 'Wholesale',
    category: 'Distribution / Bulk',
    description: 'Structured B2B dispatch receipt with SKU column, bulk quantities, buyer tax ID, credit balance, and delivery note.',
    recommendedPaper: 'a4',
    config: makeBaseConfig({
      accentColor: '#1E3A5F',
      receiptTitle: 'Wholesale Dispatch Invoice',
      fontFamily: 'sans',
      headerAlignment: 'left',
      logoPosition: 'top_left',
      qrPosition: 'header_right',
      showSku: true,
      showUnitPrice: true,
      showTaxRatePerItem: true,
      showLineDiscount: true,
      lineSpacing: 'normal',
      returnPolicy: 'Claims for short delivery or damaged cartons must be lodged within 48 hours of dispatch.',
    }),
  },
  {
    id: 'tax_invoice',
    name: 'Tax Invoice',
    category: 'KRA eTIMS / Fiscal',
    description: 'Compliance-first fiscal invoice with prominent PIN/control serial block, detailed tax-rate breakdown, and official QR slot.',
    recommendedPaper: 'a4',
    config: makeBaseConfig({
      accentColor: '#14263D',
      receiptTitle: 'TAX INVOICE',
      fontFamily: 'mono',
      headerAlignment: 'left',
      logoPosition: 'top_left',
      qrPosition: 'bottom_split',
      showSku: true,
      showTaxRatePerItem: true,
      showKraEtims: true,
      showPaymentReference: true,
      footerText: 'Official electronic tax invoice. Retain for statutory tax records.',
      returnPolicy: 'Adjustments require an authorized Credit Note referencing this Tax Invoice number.',
    }),
  },
];

export function getReceiptPreset(presetId: ReceiptTemplatePresetId): ReceiptPresetDefinition {
  return RECEIPT_PRESETS.find((p) => p.id === presetId) || RECEIPT_PRESETS[0];
}

export function buildDefaultTemplateRecord(
  tenantId: string,
  presetId: ReceiptTemplatePresetId = 'premium_retail',
): ReceiptTemplateRecord {
  const preset = getReceiptPreset(presetId);
  return {
    id: `default_${preset.id}`,
    tenantId,
    branchId: null,
    name: `${preset.name} (Default)`,
    presetId: preset.id,
    paperSize: preset.recommendedPaper,
    config: {
      ...preset.config,
      sectionOrder: [...preset.config.sectionOrder],
      visibleSections: { ...preset.config.visibleSections },
    },
    logoDataUrl: null,
    isDefault: true,
    isPublished: true,
    version: 1,
  };
}

export function isValidLogoDataUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.length > 350_000) return false;
  return /^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(trimmed);
}

export function formatReceiptNumber(
  format: string,
  ctx: { branchCode?: string; sequence?: number | string; date?: Date },
): string {
  const d = ctx.date || new Date();
  const yyyy = String(d.getFullYear());
  const yy = yyyy.slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const branch = (ctx.branchCode || 'MAIN').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'MAIN';
  const seq = String(ctx.sequence ?? '0001').padStart(4, '0');
  const tpl = (format || '{BRANCH}-{YYYY}-{SEQ}').trim().slice(0, 48);
  return tpl
    .replace(/\{BRANCH\}/g, branch)
    .replace(/\{YYYY\}/g, yyyy)
    .replace(/\{YY\}/g, yy)
    .replace(/\{MM\}/g, mm)
    .replace(/\{DD\}/g, dd)
    .replace(/\{SEQ\}/g, seq);
}

export function formatReceiptMoney(
  cents: number,
  currency: string,
  display: 'code' | 'symbol' = 'code',
): string {
  const num = (Number(cents || 0) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const code = (currency || 'KES').toUpperCase();
  if (display === 'symbol') {
    const map: Record<string, string> = {
      KES: 'KSh',
      USD: '$',
      EUR: '€',
      GBP: '£',
      UGX: 'USh',
      TZS: 'TSh',
    };
    return `${map[code] || code} ${num}`;
  }
  return `${code} ${num}`;
}

export function formatReceiptDate(
  isoOrValue: unknown,
  dateFormat: ReceiptTemplateConfig['dateFormat'] = 'dmy_12',
  timeZone = 'Africa/Nairobi',
): string {
  const date =
    isoOrValue instanceof Date
      ? isoOrValue
      : typeof isoOrValue === 'string' || typeof isoOrValue === 'number'
        ? new Date(isoOrValue)
        : new Date();
  if (Number.isNaN(date.getTime())) return '';

  if (dateFormat === 'iso') {
    return `${date.toISOString().slice(0, 10)} ${date.toTimeString().slice(0, 5)}`;
  }

  const locale = dateFormat === 'mdy_12' ? 'en-US' : 'en-GB';
  const hour12 = dateFormat === 'dmy_12' || dateFormat === 'mdy_12';
  try {
    return date.toLocaleString(locale, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12,
      timeZone,
    });
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function computeTaxBreakdownFromItems(
  items: Array<{ lineTotalCents: number; taxRatePct: number }>,
  authoritativeTaxCents: number,
  authoritativeTotalCents: number,
): ReceiptTaxBreakdownLine[] {
  const buckets = new Map<number, { grossCents: number }>();
  for (const item of items) {
    const rate = Number.isFinite(item.taxRatePct) ? Math.max(0, Number(item.taxRatePct)) : 0;
    const prev = buckets.get(rate) || { grossCents: 0 };
    prev.grossCents += Math.max(0, Math.round(Number(item.lineTotalCents || 0)));
    buckets.set(rate, prev);
  }

  if (buckets.size <= 1) {
    const onlyRate = buckets.size === 1 ? Array.from(buckets.keys())[0] : 0;
    const taxable = Math.max(0, Math.round(authoritativeTotalCents) - Math.round(authoritativeTaxCents));
    return [
      {
        ratePct: onlyRate,
        taxableAmountCents: taxable,
        taxAmountCents: Math.max(0, Math.round(authoritativeTaxCents)),
      },
    ];
  }

  const out: ReceiptTaxBreakdownLine[] = [];
  let allocatedTax = 0;
  const entries = Array.from(buckets.entries()).sort((a, b) => a[0] - b[0]);

  entries.forEach(([ratePct, bucket], idx) => {
    const isLast = idx === entries.length - 1;
    if (ratePct <= 0) {
      out.push({ ratePct: 0, taxableAmountCents: bucket.grossCents, taxAmountCents: 0 });
      return;
    }
    const rawTax = Math.round(bucket.grossCents - bucket.grossCents / (1 + ratePct / 100));
    const taxAmountCents = isLast
      ? Math.max(0, Math.round(authoritativeTaxCents) - allocatedTax)
      : Math.max(0, rawTax);
    allocatedTax += taxAmountCents;
    out.push({
      ratePct,
      taxableAmountCents: Math.max(0, bucket.grossCents - taxAmountCents),
      taxAmountCents,
    });
  });

  return out;
}

export function buildPaymentSplitsFromSale(sale: Pick<BuiltInSaleInput, 'paymentMethod' | 'totalCents' | 'cashTenderedCents' | 'changeDueCents' | 'paymentStatus' | 'idempotencyKey'>): ReceiptPaymentSplit[] {
  const ref = sale.idempotencyKey ? sale.idempotencyKey.slice(0, 14).toUpperCase() : undefined;
  if (sale.paymentMethod === 'split') {
    const netCash = Math.max(
      0,
      Math.min(sale.totalCents, Math.round(sale.cashTenderedCents || 0) - Math.round(sale.changeDueCents || 0)),
    );
    const digitalLeg = Math.max(0, sale.totalCents - netCash);
    const splits: ReceiptPaymentSplit[] = [];
    if (netCash > 0) {
      splits.push({ method: 'cash', label: 'Cash', amountCents: netCash, status: 'paid_cash' });
    }
    if (digitalLeg > 0) {
      splits.push({
        method: 'mpesa_stk',
        label: 'M-Pesa / Digital',
        amountCents: digitalLeg,
        reference: ref,
        status: sale.paymentStatus,
      });
    }
    return splits;
  }

  const labelMap: Record<string, string> = {
    cash: 'Cash',
    mpesa_stk: 'M-Pesa',
    card: 'Card',
    credit: 'Customer Credit',
  };
  return [
    {
      method: sale.paymentMethod,
      label: labelMap[sale.paymentMethod] || sale.paymentMethod.replace(/_/g, ' ').toUpperCase(),
      amountCents: Math.round(sale.totalCents),
      reference: ref,
      status: sale.paymentStatus,
    },
  ];
}

/**
 * Builds receipt rendering data strictly from authoritative SaleRecord values.
 * Never re-derives subtotal, discount, tax, or grand total independently.
 */
export function buildReceiptRenderDataFromSale(
  tenant: TenantLike,
  sale: BuiltInSaleInput,
  opts?: {
    branch?: BranchLike;
    terminalName?: string;
    customerName?: string;
    customerPhone?: string;
    customerTaxPin?: string;
    note?: string;
    isReprint?: boolean;
    reprintCount?: number;
    isRefund?: boolean;
    refundReason?: string;
    verificationUrl?: string;
    kraInvoiceNo?: string;
    kraControlCode?: string;
  },
): ReceiptRenderData {
  const dateIso =
    typeof sale.createdAt === 'string'
      ? sale.createdAt
      : typeof sale.createdAt === 'number'
        ? new Date(sale.createdAt).toISOString()
        : new Date().toISOString();

  const taxBreakdown = computeTaxBreakdownFromItems(
    sale.items.map((i) => ({ lineTotalCents: i.lineTotalCents, taxRatePct: i.taxRatePct })),
    sale.taxCents,
    sale.totalCents,
  );

  const taxableCents = Math.max(0, Math.round(sale.totalCents) - Math.round(sale.taxCents));
  const balanceDueCents =
    sale.paymentMethod === 'credit'
      ? Math.max(0, Math.round(sale.totalCents))
      : sale.paymentStatus === 'pending_verification'
        ? Math.max(
            0,
            sale.paymentMethod === 'split'
              ? Math.round(sale.totalCents) - Math.max(0, Math.round(sale.cashTenderedCents || 0))
              : Math.round(sale.totalCents),
          )
        : 0;

  return {
    businessName: tenant.name,
    branchName: opts?.branch?.name,
    branchCode: opts?.branch?.code,
    branchAddress: opts?.branch?.location,
    branchPhone: opts?.branch?.phone,
    terminalName: opts?.terminalName,
    kraPin: tenant.kraPin,
    currency: tenant.currency,
    receiptNo: sale.receiptNo,
    transactionRef: (sale.idempotencyKey || sale.id).slice(0, 18).toUpperCase(),
    dateIso,
    cashierName: sale.cashierName,
    customerName: opts?.customerName,
    customerPhone: opts?.customerPhone,
    customerTaxPin: opts?.customerTaxPin,
    paymentMethod: sale.paymentMethod,
    paymentStatus: sale.paymentStatus,
    paymentRef: (sale.idempotencyKey || sale.id).slice(0, 14).toUpperCase(),
    paymentSplits: buildPaymentSplitsFromSale(sale),
    items: sale.items.map((i) => ({
      sku: i.sku,
      name: i.name,
      quantity: i.quantity,
      unitPriceCents: i.unitPriceCents,
      discountCents: i.discountCents,
      taxRatePct: i.taxRatePct,
      lineTotalCents: i.lineTotalCents,
    })),
    itemCount: sale.itemCount,
    subtotalCents: Math.round(sale.subtotalCents),
    discountCents: Math.round(sale.discountCents),
    taxableCents,
    taxCents: Math.round(sale.taxCents),
    taxBreakdown,
    totalCents: Math.round(sale.totalCents),
    cashTenderedCents: Math.round(sale.cashTenderedCents || 0),
    changeDueCents: Math.round(sale.changeDueCents || 0),
    balanceDueCents,
    note: opts?.note,
    isReprint: opts?.isReprint,
    reprintCount: opts?.reprintCount,
    isRefund: opts?.isRefund,
    refundReason: opts?.refundReason,
    verificationUrl: opts?.verificationUrl,
    kraInvoiceNo: opts?.kraInvoiceNo,
    kraControlCode: opts?.kraControlCode,
  };
}

export function buildSampleReceiptData(
  tenant: TenantLike,
  variant: 'standard' | 'long' | 'split_discount' | 'refund',
  branch?: BranchLike,
): ReceiptRenderData {
  const baseItems = [
    { sku: 'GRC-101', name: 'Artisan Arabica Coffee Beans 500g', quantity: 2, unitPriceCents: 85000, discountCents: 0, taxRatePct: 16, lineTotalCents: 170000 },
    { sku: 'GRC-204', name: 'Cold-Pressed Olive Oil 750ml', quantity: 1, unitPriceCents: 124000, discountCents: 0, taxRatePct: 16, lineTotalCents: 124000 },
    { sku: 'DRY-012', name: 'Fresh Whole Milk 1L', quantity: 3, unitPriceCents: 14500, discountCents: 0, taxRatePct: 0, lineTotalCents: 43500 },
    { sku: 'BKR-088', name: 'Sourdough Country Loaf', quantity: 1, unitPriceCents: 38000, discountCents: 0, taxRatePct: 16, lineTotalCents: 38000 },
  ];

  const items =
    variant === 'long'
      ? [
          ...baseItems,
          { sku: 'HHD-301', name: 'Natural Dish Soap Refill 1L', quantity: 2, unitPriceCents: 41000, discountCents: 0, taxRatePct: 16, lineTotalCents: 82000 },
          { sku: 'SNK-419', name: 'Roasted Macadamia Nuts 250g', quantity: 1, unitPriceCents: 69000, discountCents: 0, taxRatePct: 16, lineTotalCents: 69000 },
          { sku: 'BEV-112', name: 'Sparkling Mineral Water 6-Pack', quantity: 2, unitPriceCents: 52000, discountCents: 0, taxRatePct: 16, lineTotalCents: 104000 },
          { sku: 'PNT-045', name: 'Basmati Rice Premium 2kg', quantity: 1, unitPriceCents: 64000, discountCents: 0, taxRatePct: 0, lineTotalCents: 64000 },
          { sku: 'SPC-702', name: 'Smoked Sea Salt Grinder', quantity: 1, unitPriceCents: 29500, discountCents: 0, taxRatePct: 16, lineTotalCents: 29500 },
          { sku: 'FRT-091', name: 'Organic Honey Jar 450g', quantity: 1, unitPriceCents: 98000, discountCents: 0, taxRatePct: 16, lineTotalCents: 98000 },
          { sku: 'PPR-811', name: 'Recycled Kitchen Towels 4-Roll', quantity: 1, unitPriceCents: 36000, discountCents: 0, taxRatePct: 16, lineTotalCents: 36000 },
          { sku: 'TEA-550', name: 'Single-Estate Purple Tea 200g', quantity: 2, unitPriceCents: 47000, discountCents: 0, taxRatePct: 16, lineTotalCents: 94000 },
        ]
      : variant === 'split_discount'
        ? [
            { ...baseItems[0], discountCents: 17000, lineTotalCents: 153000 },
            { ...baseItems[1], discountCents: 12400, lineTotalCents: 111600 },
            baseItems[2],
          ]
        : baseItems;

  const subtotalCents = items.reduce((acc, i) => acc + i.unitPriceCents * i.quantity, 0);
  const discountCents = items.reduce((acc, i) => acc + i.discountCents, 0);
  const totalCents = Math.max(0, subtotalCents - discountCents);
  const vatableGross = items
    .filter((i) => i.taxRatePct > 0)
    .reduce((acc, i) => acc + i.lineTotalCents, 0);
  const taxCents = Math.round(vatableGross - vatableGross / 1.16);

  return buildReceiptRenderDataFromSale(
    tenant,
    {
      id: 'preview_sample_sale',
      receiptNo: variant === 'refund' ? 'RFD-2026-0042' : 'PREVIEW-2026-0042',
      branchId: 'br_sample',
      terminalId: 'term_sample',
      cashierName: 'Sample Cashier',
      subtotalCents,
      discountCents,
      taxCents,
      totalCents,
      paymentMethod: variant === 'split_discount' ? 'split' : 'cash',
      paymentStatus: variant === 'refund' ? 'completed' : 'paid_cash',
      cashTenderedCents: variant === 'split_discount' ? 150000 : totalCents + 24500,
      changeDueCents: variant === 'split_discount' ? 0 : 24500,
      idempotencyKey: 'SMP9A4F2C81E0B7',
      items: items.map((i, idx) => ({
        productId: `p_${idx}`,
        sku: i.sku,
        name: i.name,
        quantity: i.quantity,
        unitPriceCents: i.unitPriceCents,
        discountCents: i.discountCents,
        taxRatePct: i.taxRatePct,
        lineTotalCents: i.lineTotalCents,
      })),
      itemCount: items.reduce((acc, i) => acc + i.quantity, 0),
      createdAt: new Date().toISOString(),
    },
    {
      branch: branch || { name: 'Main Branch', code: 'MAIN', location: 'Kenyatta Avenue, Nairobi', phone: '+254 700 000 000' },
      terminalName: 'Register 01',
      customerName: variant === 'split_discount' ? 'Amina Ochieng' : undefined,
      isRefund: variant === 'refund',
      refundReason: variant === 'refund' ? 'Customer returned unopened item within policy window.' : undefined,
      verificationUrl: 'https://retail360.example/?verify=sample-preview',
      kraInvoiceNo: '0040129384000042',
      kraControlCode: 'CU-SAMPLE-9942',
    },
  );
}

export function resolveEffectiveTemplate(
  templates: ReceiptTemplateRecord[],
  tenantId: string,
  branchId?: string | null,
): ReceiptTemplateRecord {
  if (branchId) {
    const branchPublished = templates.find(
      (t) => t.branchId === branchId && t.isPublished,
    );
    if (branchPublished) return branchPublished;
  }
  const globalDefault = templates.find(
    (t) => !t.branchId && t.isPublished && t.isDefault,
  );
  if (globalDefault) return globalDefault;
  const anyPublished = templates.find((t) => !t.branchId && t.isPublished) || templates[0];
  if (anyPublished) return anyPublished;
  return buildDefaultTemplateRecord(tenantId, 'premium_retail');
}

export function mergeTemplateConfig(
  presetId: ReceiptTemplatePresetId,
  partial?: Partial<ReceiptTemplateConfig> | null,
): ReceiptTemplateConfig {
  const preset = getReceiptPreset(presetId);
  const p = partial || {};
  return {
    ...preset.config,
    ...p,
    language: (['en', 'sw', 'fr'].includes(String(p.language)) ? p.language : preset.config.language) as ReceiptLanguage,
    sectionOrder:
      Array.isArray(p.sectionOrder) && p.sectionOrder.length > 0
        ? Array.from(new Set([...p.sectionOrder, ...DEFAULT_SECTION_ORDER])).filter((k): k is ReceiptSectionKey =>
            DEFAULT_SECTION_ORDER.includes(k as ReceiptSectionKey),
          )
        : [...preset.config.sectionOrder],
    visibleSections: {
      ...preset.config.visibleSections,
      ...(p.visibleSections || {}),
    },
  };
}
