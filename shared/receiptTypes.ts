import type { BranchRecord, SaleRecord, TenantRecord } from './types.ts';

export type ReceiptTemplatePresetId =
  | 'premium_retail'
  | 'modern_corporate'
  | 'minimal_professional'
  | 'luxury_business'
  | 'supermarket'
  | 'restaurant'
  | 'pharmacy'
  | 'wholesale'
  | 'tax_invoice';

export type ReceiptPaperSize = '58mm' | '80mm' | 'a4';
export type ReceiptFontFamily = 'sans' | 'serif' | 'mono';
export type ReceiptFontSize = 'compact' | 'standard' | 'large';
export type ReceiptAlignment = 'left' | 'center' | 'right';
export type ReceiptQrPosition = 'bottom_center' | 'bottom_split' | 'header_right' | 'hidden';
export type ReceiptLogoPosition = 'top_center' | 'top_left' | 'top_right';
export type ReceiptLanguage = 'en' | 'sw' | 'fr';

export type ReceiptSectionKey =
  | 'header'
  | 'meta'
  | 'customer'
  | 'items'
  | 'totals'
  | 'tax_breakdown'
  | 'payments'
  | 'fiscal'
  | 'qr_code'
  | 'policy'
  | 'footer';

export interface ReceiptTemplateConfig {
  // Branding & identity overrides (blank falls back to tenant / branch record)
  businessName: string;
  tagline: string;
  businessAddress: string;
  businessPhone: string;
  businessEmail: string;
  registrationDetails: string;
  receiptTitle: string;
  refundTitle: string;
  headerText: string;
  footerText: string;
  thankYouMessage: string;
  returnPolicy: string;
  customMessage: string;
  accentColor: string;

  // Numbering & localization
  numberingFormat: string; // e.g. "{BRANCH}-{YYYY}-{SEQ}"
  language: ReceiptLanguage;
  currencyDisplay: 'code' | 'symbol';
  dateFormat: 'dmy_24' | 'dmy_12' | 'iso' | 'mdy_12';

  // Typography & layout
  fontFamily: ReceiptFontFamily;
  fontSize: ReceiptFontSize;
  headerAlignment: ReceiptAlignment;
  lineSpacing: 'tight' | 'normal' | 'relaxed';
  logoPosition: ReceiptLogoPosition;
  logoWidthPx: number;
  qrPosition: ReceiptQrPosition;
  showLogo: boolean;

  // Printing behavior
  autoPrintOnSale: boolean;
  defaultCopies: number;
  cutPaper: boolean;

  // Section visibility & ordering
  sectionOrder: ReceiptSectionKey[];
  visibleSections: Record<ReceiptSectionKey, boolean>;
  showBranchInfo: boolean;
  showCashierInfo: boolean;
  showTerminalInfo: boolean;
  showCustomerInfo: boolean;
  showSku: boolean;
  showUnitPrice: boolean;
  showLineDiscount: boolean;
  showTaxRatePerItem: boolean;
  showPaymentReference: boolean;
  showBarcode: boolean;
  showKraEtims: boolean;
}

export interface ReceiptTemplateRecord {
  id: string;
  tenantId: string;
  branchId: string | null;
  name: string;
  presetId: ReceiptTemplatePresetId;
  paperSize: ReceiptPaperSize;
  config: ReceiptTemplateConfig;
  logoDataUrl?: string | null;
  isDefault: boolean;
  isPublished: boolean;
  version: number;
  updatedBy?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ReceiptTaxBreakdownLine {
  ratePct: number;
  taxableAmountCents: number;
  taxAmountCents: number;
}

export interface ReceiptPaymentSplit {
  method: string;
  label: string;
  amountCents: number;
  reference?: string;
  status?: string;
}

export interface ReceiptRenderData {
  businessName: string;
  branchName?: string;
  branchCode?: string;
  branchAddress?: string;
  branchPhone?: string;
  terminalName?: string;
  kraPin?: string;
  currency: string;
  receiptNo: string;
  transactionRef: string;
  dateIso: string;
  cashierName: string;
  customerName?: string;
  customerPhone?: string;
  customerTaxPin?: string;
  paymentMethod: string;
  paymentStatus: string;
  paymentRef?: string;
  paymentSplits: ReceiptPaymentSplit[];
  items: Array<{
    sku?: string;
    name: string;
    quantity: number;
    unitPriceCents: number;
    discountCents: number;
    taxRatePct: number;
    lineTotalCents: number;
  }>;
  itemCount: number;
  subtotalCents: number;
  discountCents: number;
  taxableCents: number;
  taxCents: number;
  taxBreakdown: ReceiptTaxBreakdownLine[];
  totalCents: number;
  cashTenderedCents: number;
  changeDueCents: number;
  balanceDueCents: number;
  note?: string;
  isReprint?: boolean;
  reprintCount?: number;
  isRefund?: boolean;
  refundReason?: string;
  verificationUrl?: string;
  kraInvoiceNo?: string;
  kraControlCode?: string;
}

export interface ReceiptVerificationSummary {
  verified: boolean;
  authentic: boolean;
  receiptNo: string;
  businessName: string;
  branchName?: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  paymentMethod: string;
  paymentStatus: string;
  isRefund: boolean;
  kraInvoiceNo?: string;
  issuedAtIso: string;
  source: 'database' | 'signed_token';
}

export interface ReceiptPrintLogRecord {
  id: string;
  tenantId: string;
  branchId: string;
  saleId: string;
  receiptNo: string;
  printJobKey: string;
  copyNumber: number;
  isReprint: boolean;
  paperSize: ReceiptPaperSize;
  printerName?: string;
  status: 'queued' | 'sent' | 'failed' | 'reprinted';
  errorMessage?: string;
  printedByName?: string;
  printedByRole?: string;
  createdAt?: string;
}

export interface ReceiptDeliveryRecord {
  id: string;
  tenantId: string;
  branchId?: string;
  saleId: string;
  receiptNo: string;
  channel: 'email' | 'sms' | 'whatsapp' | 'pdf' | 'link';
  recipient: string;
  status: 'sent' | 'queued' | 'failed' | 'unavailable';
  providerRef?: string;
  errorMessage?: string;
  createdAt?: string;
}

export const RECEIPT_LABELS_BY_LANG: Record<
  ReceiptLanguage,
  {
    receiptNo: string;
    txRef: string;
    date: string;
    branch: string;
    cashier: string;
    terminal: string;
    customer: string;
    item: string;
    qty: string;
    price: string;
    total: string;
    subtotal: string;
    discount: string;
    taxable: string;
    tax: string;
    grandTotal: string;
    payment: string;
    received: string;
    change: string;
    balance: string;
    verifyPrompt: string;
    reprintBanner: string;
    refundBanner: string;
    returnPolicyHeading: string;
  }
> = {
  en: {
    receiptNo: 'Receipt No',
    txRef: 'Transaction Ref',
    date: 'Date & Time',
    branch: 'Branch',
    cashier: 'Cashier',
    terminal: 'Terminal',
    customer: 'Customer',
    item: 'Item Description',
    qty: 'Qty',
    price: 'Unit',
    total: 'Amount',
    subtotal: 'Subtotal',
    discount: 'Discounts',
    taxable: 'Taxable Amount',
    tax: 'Tax (VAT)',
    grandTotal: 'Grand Total',
    payment: 'Payment',
    received: 'Amount Received',
    change: 'Change Given',
    balance: 'Balance Due',
    verifyPrompt: 'Scan to verify authenticity',
    reprintBanner: 'Reprint Copy',
    refundBanner: 'Refund Receipt',
    returnPolicyHeading: 'Returns & Exchanges',
  },
  sw: {
    receiptNo: 'Namba ya Risiti',
    txRef: 'Kumbukumbu',
    date: 'Tarehe na Saa',
    branch: 'Tawi',
    cashier: 'Mhudumu',
    terminal: 'Kituo',
    customer: 'Mteja',
    item: 'Bidhaa',
    qty: 'Idadi',
    price: 'Bei',
    total: 'Jumla',
    subtotal: 'Jumla Ndogo',
    discount: 'Punguzo',
    taxable: 'Kiasi cha Ushuru',
    tax: 'Kodi (VAT)',
    grandTotal: 'Jumla Kuu',
    payment: 'Malipo',
    received: 'Kiasi Kilichopokelewa',
    change: 'Chenji',
    balance: 'Salio',
    verifyPrompt: 'Changanua kuthibitisha risiti',
    reprintBanner: 'Nakala Iliyochapishwa Tena',
    refundBanner: 'Risiti ya Marejesho',
    returnPolicyHeading: 'Sera ya Marejesho',
  },
  fr: {
    receiptNo: 'N° de Reçu',
    txRef: 'Référence',
    date: 'Date et Heure',
    branch: 'Succursale',
    cashier: 'Caissier',
    terminal: 'Terminal',
    customer: 'Client',
    item: 'Article',
    qty: 'Qté',
    price: 'P.U.',
    total: 'Montant',
    subtotal: 'Sous-total',
    discount: 'Remises',
    taxable: 'Montant Taxable',
    tax: 'TVA',
    grandTotal: 'Total TTC',
    payment: 'Paiement',
    received: 'Montant Reçu',
    change: 'Monnaie Rendue',
    balance: 'Solde Dû',
    verifyPrompt: 'Scanner pour vérifier',
    reprintBanner: 'Duplicata',
    refundBanner: 'Avoir / Remboursement',
    returnPolicyHeading: 'Politique de Retour',
  },
};

export type BuiltInSaleInput = Pick<
  SaleRecord,
  | 'id'
  | 'receiptNo'
  | 'branchId'
  | 'terminalId'
  | 'cashierName'
  | 'subtotalCents'
  | 'discountCents'
  | 'taxCents'
  | 'totalCents'
  | 'paymentMethod'
  | 'paymentStatus'
  | 'cashTenderedCents'
  | 'changeDueCents'
  | 'idempotencyKey'
  | 'items'
  | 'itemCount'
  | 'createdAt'
>;

export type TenantLike = Pick<TenantRecord, 'name' | 'currency' | 'kraPin' | 'timezone'>;
export type BranchLike = Pick<BranchRecord, 'name' | 'code' | 'location' | 'phone'>;
