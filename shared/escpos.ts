import type { SaleRecord } from './types.ts';

export type HardwareDeviceKind =
  | 'receipt_printer'
  | 'label_printer'
  | 'cash_drawer'
  | 'barcode_scanner'
  | 'customer_display';

export type HardwareConnectionType =
  | 'webusb'
  | 'webserial'
  | 'webbluetooth'
  | 'network_tcp'
  | 'hid_keyboard'
  | 'secondary_screen'
  | 'system_print';

export type HardwareProtocol = 'escpos' | 'tspl' | 'zpl' | 'cd5220' | 'hid' | 'system';

export type HardwareStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'ready'
  | 'paper_near_end'
  | 'paper_out'
  | 'error'
  | 'unverified';

export interface EscPosReceiptData {
  businessName: string;
  branchName?: string;
  terminalName?: string;
  kraPin?: string;
  currency: string;
  receiptNo: string;
  dateText: string;
  cashierName: string;
  customerName?: string;
  paymentMethod: string;
  paymentStatus: string;
  paymentRef?: string;
  items: Array<{
    name: string;
    quantity: number;
    unitPriceCents: number;
    discountCents?: number;
    lineTotalCents: number;
  }>;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  cashTenderedCents?: number;
  changeDueCents?: number;
  note?: string;
  isReprint?: boolean;
  isRefund?: boolean;
  refundReason?: string;
  footerMessage?: string;
}

export interface EscPosPrintOptions {
  paperWidthMm: 58 | 80;
  cut?: boolean;
  openDrawer?: boolean;
  drawerPin?: 2 | 5;
  feedLines?: number;
  headerLines?: string[];
  logoRaster?: {
    widthBytes: number;
    height: number;
    data: Uint8Array;
  };
}

export interface LabelPrintData {
  businessName?: string;
  productName: string;
  sku: string;
  barcode: string;
  priceText: string;
  batchNumber?: string;
  expiryDate?: string;
  copies?: number;
  widthMm?: number;
  heightMm?: number;
  dpi?: 203 | 300;
}

const textEncoder = new TextEncoder();

export function sanitizeEscPosText(input: unknown): string {
  return String(input ?? '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeBarcodePayload(input: unknown): string {
  return String(input ?? '')
    .replace(/[^A-Za-z0-9\-._ $/+%]/g, '')
    .trim()
    .slice(0, 64);
}

function encodeAscii(str: string): Uint8Array {
  return textEncoder.encode(str);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export const ESCPOS_COMMANDS = {
  INIT: new Uint8Array([0x1b, 0x40]),
  ALIGN_LEFT: new Uint8Array([0x1b, 0x61, 0x00]),
  ALIGN_CENTER: new Uint8Array([0x1b, 0x61, 0x01]),
  ALIGN_RIGHT: new Uint8Array([0x1b, 0x61, 0x02]),
  BOLD_ON: new Uint8Array([0x1b, 0x45, 0x01]),
  BOLD_OFF: new Uint8Array([0x1b, 0x45, 0x00]),
  SIZE_NORMAL: new Uint8Array([0x1d, 0x21, 0x00]),
  SIZE_DOUBLE_H: new Uint8Array([0x1d, 0x21, 0x01]),
  SIZE_DOUBLE_WH: new Uint8Array([0x1d, 0x21, 0x11]),
  CUT_PARTIAL: new Uint8Array([0x1d, 0x56, 0x42, 0x00]),
  QUERY_PRINTER_STATUS: new Uint8Array([0x10, 0x04, 0x01]),
  QUERY_PAPER_STATUS: new Uint8Array([0x10, 0x04, 0x04]),
  LF: new Uint8Array([0x0a]),
};

export function encodeCashDrawerPulse(pin: 2 | 5 = 2, pulseOnMs = 50, pulseOffMs = 500): Uint8Array {
  const m = pin === 5 ? 0x01 : 0x00;
  const t1 = Math.max(1, Math.min(255, Math.round(pulseOnMs / 2)));
  const t2 = Math.max(1, Math.min(255, Math.round(pulseOffMs / 2)));
  return new Uint8Array([0x1b, 0x70, m, t1, t2]);
}

export function encodeCode128EscPos(rawValue: string): Uint8Array {
  const safe = sanitizeBarcodePayload(rawValue);
  if (!safe) return new Uint8Array(0);
  // Code128 subset B prefix: {B
  const content = `{B${safe}`;
  const contentBytes = encodeAscii(content);
  return concatBytes([
    new Uint8Array([0x1d, 0x68, 56]), // height 56 dots
    new Uint8Array([0x1d, 0x77, 2]), // bar width 2
    new Uint8Array([0x1d, 0x48, 2]), // HRI below barcode
    new Uint8Array([0x1d, 0x6b, 73, contentBytes.length]),
    contentBytes,
    ESCPOS_COMMANDS.LF,
  ]);
}

function formatLineLR(left: string, right: string, width: number): string {
  const l = sanitizeEscPosText(left);
  const r = sanitizeEscPosText(right);
  const maxLeft = Math.max(1, width - r.length - 1);
  const clippedLeft = l.length > maxLeft ? l.slice(0, maxLeft) : l;
  const spaces = Math.max(1, width - clippedLeft.length - r.length);
  return `${clippedLeft}${' '.repeat(spaces)}${r}`;
}

function wrapText(text: string, width: number): string[] {
  const clean = sanitizeEscPosText(text);
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word.slice(0, width);
    } else if (current.length + 1 + word.length <= width) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word.slice(0, width);
    }
  }
  if (current) lines.push(current);
  return lines;
}

function moneyShort(cents: number, currency: string): string {
  return `${sanitizeEscPosText(currency)} ${(cents / 100).toFixed(2)}`;
}

export function encodeEscPosReceipt(
  receipt: EscPosReceiptData,
  options: EscPosPrintOptions,
): Uint8Array {
  const width = options.paperWidthMm === 58 ? 32 : 48;
  const divider = '-'.repeat(width);
  const chunks: Uint8Array[] = [ESCPOS_COMMANDS.INIT];

  const line = (s = '') => {
    chunks.push(encodeAscii(`${s}\n`));
  };

  chunks.push(ESCPOS_COMMANDS.ALIGN_CENTER);

  if (options.logoRaster && options.logoRaster.data.length > 0) {
    const xL = options.logoRaster.widthBytes & 0xff;
    const xH = (options.logoRaster.widthBytes >> 8) & 0xff;
    const yL = options.logoRaster.height & 0xff;
    const yH = (options.logoRaster.height >> 8) & 0xff;
    chunks.push(new Uint8Array([0x1d, 0x76, 0x30, 0x00, xL, xH, yL, yH]));
    chunks.push(options.logoRaster.data);
    chunks.push(ESCPOS_COMMANDS.LF);
  }

  chunks.push(ESCPOS_COMMANDS.BOLD_ON, ESCPOS_COMMANDS.SIZE_DOUBLE_H);
  line(sanitizeEscPosText(receipt.businessName).toUpperCase().slice(0, width));
  chunks.push(ESCPOS_COMMANDS.SIZE_NORMAL, ESCPOS_COMMANDS.BOLD_OFF);

  if (receipt.branchName) line(sanitizeEscPosText(receipt.branchName));
  if (receipt.kraPin) line(`KRA PIN: ${sanitizeEscPosText(receipt.kraPin)}`);
  if (options.headerLines) {
    for (const h of options.headerLines) {
      if (h.trim()) line(sanitizeEscPosText(h));
    }
  }
  if (receipt.isRefund) {
    chunks.push(ESCPOS_COMMANDS.BOLD_ON);
    line('*** REFUND RECEIPT ***');
    chunks.push(ESCPOS_COMMANDS.BOLD_OFF);
  } else if (receipt.isReprint) {
    line('*** REPRINT COPY ***');
  }

  chunks.push(ESCPOS_COMMANDS.ALIGN_LEFT);
  line(divider);
  line(formatLineLR('Receipt:', receipt.receiptNo, width));
  line(formatLineLR('Date:', receipt.dateText, width));
  line(formatLineLR('Cashier:', receipt.cashierName, width));
  if (receipt.terminalName) line(formatLineLR('Terminal:', receipt.terminalName, width));
  if (receipt.customerName) line(formatLineLR('Customer:', receipt.customerName, width));
  line(formatLineLR('Payment:', receipt.paymentMethod.replace(/_/g, ' ').toUpperCase(), width));
  if (receipt.paymentRef) line(formatLineLR('Ref:', receipt.paymentRef, width));
  line(formatLineLR('Status:', receipt.paymentStatus, width));
  line(divider);

  for (const item of receipt.items) {
    const qtyLabel = `${item.quantity}x ${sanitizeEscPosText(item.name)}`;
    const wrapped = wrapText(qtyLabel, width);
    for (const wl of wrapped) line(wl);
    const detailLeft = `  @ ${(item.unitPriceCents / 100).toFixed(2)}${item.discountCents ? ` (-${(item.discountCents / 100).toFixed(2)})` : ''}`;
    line(formatLineLR(detailLeft, (item.lineTotalCents / 100).toFixed(2), width));
  }

  line(divider);
  line(formatLineLR('Subtotal', moneyShort(receipt.subtotalCents, receipt.currency), width));
  if (receipt.discountCents > 0) {
    line(formatLineLR('Discount', `-${moneyShort(receipt.discountCents, receipt.currency)}`, width));
  }
  line(formatLineLR('VAT', moneyShort(receipt.taxCents, receipt.currency), width));
  chunks.push(ESCPOS_COMMANDS.BOLD_ON, ESCPOS_COMMANDS.SIZE_DOUBLE_H);
  line(formatLineLR('TOTAL', moneyShort(receipt.totalCents, receipt.currency), width));
  chunks.push(ESCPOS_COMMANDS.SIZE_NORMAL, ESCPOS_COMMANDS.BOLD_OFF);

  if (typeof receipt.cashTenderedCents === 'number' && receipt.cashTenderedCents > 0) {
    line(formatLineLR('Tendered', moneyShort(receipt.cashTenderedCents, receipt.currency), width));
    line(formatLineLR('Change', moneyShort(receipt.changeDueCents ?? 0, receipt.currency), width));
  }

  if (receipt.isRefund && receipt.refundReason) {
    line(divider);
    for (const wl of wrapText(`Reason: ${receipt.refundReason}`, width)) line(wl);
  }
  if (receipt.note) {
    line(divider);
    for (const wl of wrapText(`Note: ${receipt.note}`, width)) line(wl);
  }

  line(divider);
  chunks.push(ESCPOS_COMMANDS.ALIGN_CENTER);
  if (sanitizeBarcodePayload(receipt.receiptNo)) {
    chunks.push(encodeCode128EscPos(receipt.receiptNo));
  }
  line(sanitizeEscPosText(receipt.footerMessage || 'Thank you for shopping with us.'));

  const feedLines = Math.max(2, Math.min(8, options.feedLines ?? 4));
  chunks.push(new Uint8Array([0x1b, 0x64, feedLines]));

  if (options.cut !== false) {
    chunks.push(ESCPOS_COMMANDS.CUT_PARTIAL);
  }
  if (options.openDrawer) {
    chunks.push(encodeCashDrawerPulse(options.drawerPin ?? 2));
  }

  return concatBytes(chunks);
}

export function encodeEscPosFromSale(
  sale: SaleRecord,
  meta: {
    businessName: string;
    branchName?: string;
    terminalName?: string;
    kraPin?: string;
    currency: string;
    customerName?: string;
    note?: string;
    isReprint?: boolean;
  },
  options: EscPosPrintOptions,
): Uint8Array {
  return encodeEscPosReceipt(
    {
      businessName: meta.businessName,
      branchName: meta.branchName,
      terminalName: meta.terminalName,
      kraPin: meta.kraPin,
      currency: meta.currency,
      receiptNo: sale.receiptNo,
      dateText: new Date(
        typeof sale.createdAt === 'string' || typeof sale.createdAt === 'number'
          ? sale.createdAt
          : Date.now(),
      ).toLocaleString('en-KE', {
        timeZone: 'Africa/Nairobi',
      }),
      cashierName: sale.cashierName,
      customerName: meta.customerName,
      paymentMethod: sale.paymentMethod,
      paymentStatus: sale.paymentStatus,
      paymentRef: sale.idempotencyKey?.slice(0, 16),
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
      cashTenderedCents: sale.cashTenderedCents,
      changeDueCents: sale.changeDueCents,
      note: meta.note,
      isReprint: meta.isReprint,
    },
    options,
  );
}

export function encodeEscPosTestPage(
  businessName: string,
  printerLabel: string,
  paperWidthMm: 58 | 80,
): Uint8Array {
  const width = paperWidthMm === 58 ? 32 : 48;
  const divider = '='.repeat(width);
  const ruler = Array.from({ length: width }, (_, i) => String((i + 1) % 10)).join('');
  return concatBytes([
    ESCPOS_COMMANDS.INIT,
    ESCPOS_COMMANDS.ALIGN_CENTER,
    ESCPOS_COMMANDS.BOLD_ON,
    ESCPOS_COMMANDS.SIZE_DOUBLE_H,
    encodeAscii('RETAIL360 PRINTER TEST\n'),
    ESCPOS_COMMANDS.SIZE_NORMAL,
    ESCPOS_COMMANDS.BOLD_OFF,
    encodeAscii(`${sanitizeEscPosText(businessName)}\n`),
    encodeAscii(`${divider}\n`),
    ESCPOS_COMMANDS.ALIGN_LEFT,
    encodeAscii(formatLineLR('Device:', printerLabel, width) + '\n'),
    encodeAscii(formatLineLR('Paper:', `${paperWidthMm}mm (${width} chars)`, width) + '\n'),
    encodeAscii(formatLineLR('Protocol:', 'ESC/POS', width) + '\n'),
    encodeAscii(formatLineLR('Time:', new Date().toLocaleTimeString('en-KE'), width) + '\n'),
    encodeAscii(`${ruler}\n`),
    ESCPOS_COMMANDS.ALIGN_CENTER,
    encodeCode128EscPos('R360TEST1'),
    encodeAscii('Barcode & alignment check OK\n'),
    new Uint8Array([0x1b, 0x64, 4]),
    ESCPOS_COMMANDS.CUT_PARTIAL,
  ]);
}

export function encodeTsplLabel(label: LabelPrintData): Uint8Array {
  const widthMm = Math.max(20, Math.min(120, Math.round(label.widthMm ?? 50)));
  const heightMm = Math.max(15, Math.min(120, Math.round(label.heightMm ?? 30)));
  const copies = Math.max(1, Math.min(500, Math.round(label.copies ?? 1)));
  const name = sanitizeEscPosText(label.productName).replace(/"/g, "'").slice(0, 28);
  const sku = sanitizeEscPosText(label.sku).replace(/"/g, "'").slice(0, 20);
  const price = sanitizeEscPosText(label.priceText).replace(/"/g, "'").slice(0, 20);
  const barcode = sanitizeBarcodePayload(label.barcode || label.sku);
  const lines = [
    `SIZE ${widthMm} mm,${heightMm} mm`,
    'GAP 2 mm,0 mm',
    'DIRECTION 1',
    'CLS',
    ...(label.businessName
      ? [`TEXT 16,12,"1",0,1,1,"${sanitizeEscPosText(label.businessName).replace(/"/g, "'").slice(0, 26)}"`]
      : []),
    `TEXT 16,32,"2",0,1,1,"${name}"`,
    `TEXT 16,60,"2",0,1,1,"${price}"`,
    ...(barcode ? [`BARCODE 16,92,"128",64,1,0,2,2,"${barcode}"`] : []),
    `TEXT 16,${Math.max(170, heightMm * 6)},"1",0,1,1,"SKU: ${sku}${label.batchNumber ? ` B:${sanitizeEscPosText(label.batchNumber)}` : ''}"`,
    `PRINT ${copies},1`,
    '',
  ];
  return encodeAscii(lines.join('\r\n'));
}

export function encodeZplLabel(label: LabelPrintData): Uint8Array {
  const dpi = label.dpi ?? 203;
  const dotsPerMm = dpi / 25.4;
  const pw = Math.round((label.widthMm ?? 50) * dotsPerMm);
  const ll = Math.round((label.heightMm ?? 30) * dotsPerMm);
  const copies = Math.max(1, Math.min(500, Math.round(label.copies ?? 1)));
  const safeZpl = (s: unknown, max: number) =>
    sanitizeEscPosText(s).replace(/[\^~]/g, ' ').slice(0, max);
  const name = safeZpl(label.productName, 32);
  const price = safeZpl(label.priceText, 24);
  const sku = safeZpl(label.sku, 24);
  const barcode = sanitizeBarcodePayload(label.barcode || label.sku).replace(/[\^~]/g, '');
  const cmds = [
    '^XA',
    `^PW${pw}`,
    `^LL${ll}`,
    '^CI28',
    `^FO18,14^A0N,26,26^FD${name}^FS`,
    `^FO18,46^A0N,28,28^FD${price}^FS`,
    `^FO18,82^BY2,2,62^BCN,62,Y,N,N^FD${barcode}^FS`,
    `^FO18,${Math.max(170, ll - 36)}^A0N,20,20^FDSKU: ${sku}${label.batchNumber ? ` LOT:${safeZpl(label.batchNumber, 14)}` : ''}^FS`,
    `^PQ${copies},0,1,Y`,
    '^XZ',
    '',
  ];
  return encodeAscii(cmds.join('\n'));
}

export function encodePoleDisplayText(line1: string, line2: string): Uint8Array {
  const pad = (s: string) => sanitizeEscPosText(s).slice(0, 20).padEnd(20, ' ');
  // 0x0C clears CD5220/ESC/POS 2x20 display, followed by 40 ASCII chars
  return concatBytes([
    new Uint8Array([0x0c]),
    encodeAscii(`${pad(line1)}${pad(line2)}`),
  ]);
}

export function parseEscPosPaperStatus(statusByte: number): 'ready' | 'paper_near_end' | 'paper_out' {
  // DLE EOT 4 response bit mapping (ESC/POS standard)
  // Bits 5 & 6 (0x60) indicate paper roll end sensor: 0x60 = paper out
  if ((statusByte & 0x60) === 0x60) return 'paper_out';
  // Bits 2 & 3 (0x0C) indicate paper near-end sensor
  if ((statusByte & 0x0c) === 0x0c) return 'paper_near_end';
  return 'ready';
}

export function parseEscPosPrinterStatus(statusByte: number): {
  online: boolean;
  drawerPin3High: boolean;
} {
  // DLE EOT 1 response: bit 3 (0x08) = offline when set, bit 2 (0x04) = drawer kick-out pin high
  return {
    online: (statusByte & 0x08) === 0,
    drawerPin3High: (statusByte & 0x04) !== 0,
  };
}

/**
 * Generates native ESC/POS Model 2 QR code commands (GS ( k).
 * Supported on Epson TM, Star ESC/POS, Bixolon, Xprinter, Rongta, and Sunmi thermal printers.
 */
export function encodeQrCodeEscPos(data: string, moduleSize = 5, errorCorrection: 'L' | 'M' | 'Q' | 'H' = 'M'): Uint8Array {
  const payload = String(data || '').trim().slice(0, 512);
  if (!payload) return new Uint8Array(0);
  const payloadBytes = encodeAscii(payload);
  const size = Math.max(2, Math.min(10, Math.round(moduleSize)));
  const ecMap: Record<'L' | 'M' | 'Q' | 'H', number> = { L: 48, M: 49, Q: 50, H: 51 };

  const storeLen = payloadBytes.length + 3;
  const pL = storeLen & 0xff;
  const pH = (storeLen >> 8) & 0xff;

  return concatBytes([
    // Select QR model 2
    new Uint8Array([0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]),
    // Set module size
    new Uint8Array([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, size]),
    // Set error correction level
    new Uint8Array([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, ecMap[errorCorrection]]),
    // Store QR data in symbol storage area
    new Uint8Array([0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30]),
    payloadBytes,
    // Print QR symbol
    new Uint8Array([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]),
    ESCPOS_COMMANDS.LF,
  ]);
}

export function encodeEscPosFromTemplate(
  data: {
    businessName: string;
    branchName?: string;
    branchAddress?: string;
    branchPhone?: string;
    terminalName?: string;
    kraPin?: string;
    currency: string;
    receiptNo: string;
    transactionRef?: string;
    dateText: string;
    cashierName: string;
    customerName?: string;
    customerTaxPin?: string;
    paymentMethod: string;
    paymentStatus: string;
    paymentRef?: string;
    paymentSplits?: Array<{ label: string; amountCents: number; reference?: string }>;
    items: Array<{
      sku?: string;
      name: string;
      quantity: number;
      unitPriceCents: number;
      discountCents?: number;
      taxRatePct?: number;
      lineTotalCents: number;
    }>;
    subtotalCents: number;
    discountCents: number;
    taxableCents?: number;
    taxCents: number;
    taxBreakdown?: Array<{ ratePct: number; taxableAmountCents: number; taxAmountCents: number }>;
    totalCents: number;
    cashTenderedCents?: number;
    changeDueCents?: number;
    balanceDueCents?: number;
    note?: string;
    isReprint?: boolean;
    reprintCount?: number;
    isRefund?: boolean;
    refundReason?: string;
    verificationUrl?: string;
    kraInvoiceNo?: string;
    kraControlCode?: string;
  },
  template: {
    paperWidthMm: 58 | 80;
    headerAlignment?: 'left' | 'center' | 'right';
    receiptTitle?: string;
    refundTitle?: string;
    businessNameOverride?: string;
    tagline?: string;
    businessAddress?: string;
    businessPhone?: string;
    businessEmail?: string;
    registrationDetails?: string;
    headerText?: string;
    footerText?: string;
    thankYouMessage?: string;
    returnPolicy?: string;
    customMessage?: string;
    qrPosition?: 'bottom_center' | 'bottom_split' | 'header_right' | 'hidden';
    showLogo?: boolean;
    showBranchInfo?: boolean;
    showCashierInfo?: boolean;
    showTerminalInfo?: boolean;
    showCustomerInfo?: boolean;
    showSku?: boolean;
    showUnitPrice?: boolean;
    showLineDiscount?: boolean;
    showPaymentReference?: boolean;
    showBarcode?: boolean;
    showKraEtims?: boolean;
    sectionOrder?: string[];
    visibleSections?: Record<string, boolean>;
    cut?: boolean;
    openDrawer?: boolean;
    drawerPin?: 2 | 5;
    logoRaster?: {
      widthBytes: number;
      height: number;
      data: Uint8Array;
    };
  },
): Uint8Array {
  const width = template.paperWidthMm === 58 ? 32 : 48;
  const divider = '-'.repeat(width);
  const dblDivider = '='.repeat(width);
  const chunks: Uint8Array[] = [ESCPOS_COMMANDS.INIT];

  const line = (s = '') => {
    chunks.push(encodeAscii(`${s}\n`));
  };

  const alignCmd =
    template.headerAlignment === 'left'
      ? ESCPOS_COMMANDS.ALIGN_LEFT
      : template.headerAlignment === 'right'
        ? ESCPOS_COMMANDS.ALIGN_RIGHT
        : ESCPOS_COMMANDS.ALIGN_CENTER;

  const isVisible = (key: string) => template.visibleSections?.[key] !== false;
  const order =
    template.sectionOrder && template.sectionOrder.length > 0
      ? template.sectionOrder
      : ['header', 'meta', 'customer', 'items', 'totals', 'tax_breakdown', 'payments', 'fiscal', 'qr_code', 'policy', 'footer'];

  const brandName = (template.businessNameOverride || data.businessName).trim();

  for (const section of order) {
    if (!isVisible(section)) continue;

    switch (section) {
      case 'header': {
        chunks.push(alignCmd);
        if (template.showLogo !== false && template.logoRaster && template.logoRaster.data.length > 0) {
          const xL = template.logoRaster.widthBytes & 0xff;
          const xH = (template.logoRaster.widthBytes >> 8) & 0xff;
          const yL = template.logoRaster.height & 0xff;
          const yH = (template.logoRaster.height >> 8) & 0xff;
          chunks.push(new Uint8Array([0x1d, 0x76, 0x30, 0x00, xL, xH, yL, yH]));
          chunks.push(template.logoRaster.data);
          chunks.push(ESCPOS_COMMANDS.LF);
        }
        chunks.push(ESCPOS_COMMANDS.BOLD_ON, ESCPOS_COMMANDS.SIZE_DOUBLE_H);
        for (const wl of wrapText(brandName.toUpperCase(), width)) line(wl);
        chunks.push(ESCPOS_COMMANDS.SIZE_NORMAL, ESCPOS_COMMANDS.BOLD_OFF);
        if (template.tagline) for (const wl of wrapText(template.tagline, width)) line(wl);
        const addr = template.businessAddress || data.branchAddress;
        if (addr) for (const wl of wrapText(addr, width)) line(wl);
        const phone = template.businessPhone || data.branchPhone;
        if (phone) line(sanitizeEscPosText(`Tel: ${phone}`));
        if (template.businessEmail) line(sanitizeEscPosText(template.businessEmail));
        if (template.registrationDetails) for (const wl of wrapText(template.registrationDetails, width)) line(wl);
        if (template.headerText) for (const wl of wrapText(template.headerText, width)) line(wl);
        chunks.push(ESCPOS_COMMANDS.BOLD_ON);
        line(sanitizeEscPosText(data.isRefund ? template.refundTitle || 'REFUND RECEIPT' : template.receiptTitle || 'SALES RECEIPT').toUpperCase());
        chunks.push(ESCPOS_COMMANDS.BOLD_OFF);
        if (data.isReprint) {
          line(`*** REPRINT COPY${data.reprintCount ? ` #${data.reprintCount}` : ''} ***`);
        }
        break;
      }
      case 'meta': {
        chunks.push(ESCPOS_COMMANDS.ALIGN_LEFT);
        line(divider);
        line(formatLineLR('Receipt:', data.receiptNo, width));
        if (data.transactionRef) line(formatLineLR('Ref:', data.transactionRef, width));
        line(formatLineLR('Date:', data.dateText, width));
        if (template.showBranchInfo !== false && data.branchName) line(formatLineLR('Branch:', data.branchName, width));
        if (template.showCashierInfo !== false && data.cashierName) line(formatLineLR('Cashier:', data.cashierName, width));
        if (template.showTerminalInfo !== false && data.terminalName) line(formatLineLR('Terminal:', data.terminalName, width));
        break;
      }
      case 'customer': {
        if (template.showCustomerInfo !== false && data.customerName) {
          chunks.push(ESCPOS_COMMANDS.ALIGN_LEFT);
          line(formatLineLR('Customer:', data.customerName, width));
          if (data.customerTaxPin) line(formatLineLR('Cust PIN:', data.customerTaxPin, width));
        }
        break;
      }
      case 'items': {
        chunks.push(ESCPOS_COMMANDS.ALIGN_LEFT);
        line(divider);
        chunks.push(ESCPOS_COMMANDS.BOLD_ON);
        line(formatLineLR('ITEM', 'AMOUNT', width));
        chunks.push(ESCPOS_COMMANDS.BOLD_OFF);
        line(divider);
        for (const item of data.items) {
          const skuPrefix = template.showSku && item.sku ? `[${sanitizeEscPosText(item.sku)}] ` : '';
          for (const wl of wrapText(`${skuPrefix}${item.name}`, width)) line(wl);
          const qtyUnit =
            template.showUnitPrice !== false
              ? `${item.quantity} x ${(item.unitPriceCents / 100).toFixed(2)}`
              : `Qty ${item.quantity}`;
          const discPart =
            template.showLineDiscount !== false && item.discountCents && item.discountCents > 0
              ? ` -${(item.discountCents / 100).toFixed(2)}`
              : '';
          line(formatLineLR(`  ${qtyUnit}${discPart}`, (item.lineTotalCents / 100).toFixed(2), width));
        }
        break;
      }
      case 'totals': {
        chunks.push(ESCPOS_COMMANDS.ALIGN_LEFT);
        line(divider);
        line(formatLineLR('Subtotal', moneyShort(data.subtotalCents, data.currency), width));
        if (data.discountCents > 0) {
          line(formatLineLR('Discounts', `-${moneyShort(data.discountCents, data.currency)}`, width));
        }
        if (typeof data.taxableCents === 'number') {
          line(formatLineLR('Taxable', moneyShort(data.taxableCents, data.currency), width));
        }
        line(formatLineLR('VAT', moneyShort(data.taxCents, data.currency), width));
        line(dblDivider);
        chunks.push(ESCPOS_COMMANDS.BOLD_ON, ESCPOS_COMMANDS.SIZE_DOUBLE_H);
        line(formatLineLR('TOTAL', moneyShort(data.totalCents, data.currency), width));
        chunks.push(ESCPOS_COMMANDS.SIZE_NORMAL, ESCPOS_COMMANDS.BOLD_OFF);
        line(dblDivider);
        break;
      }
      case 'tax_breakdown': {
        if (data.taxBreakdown && data.taxBreakdown.length > 0) {
          chunks.push(ESCPOS_COMMANDS.ALIGN_LEFT);
          line('TAX BREAKDOWN:');
          for (const t of data.taxBreakdown) {
            line(
              formatLineLR(
                `VAT ${t.ratePct}% on ${(t.taxableAmountCents / 100).toFixed(2)}`,
                (t.taxAmountCents / 100).toFixed(2),
                width,
              ),
            );
          }
          line(divider);
        }
        break;
      }
      case 'payments': {
        chunks.push(ESCPOS_COMMANDS.ALIGN_LEFT);
        if (data.paymentSplits && data.paymentSplits.length > 0) {
          for (const sp of data.paymentSplits) {
            line(formatLineLR(sp.label, moneyShort(sp.amountCents, data.currency), width));
            if (template.showPaymentReference !== false && sp.reference) {
              line(formatLineLR('  Ref', sp.reference, width));
            }
          }
        } else {
          line(formatLineLR('Payment', data.paymentMethod.replace(/_/g, ' ').toUpperCase(), width));
        }
        if (typeof data.cashTenderedCents === 'number' && data.cashTenderedCents > 0) {
          line(formatLineLR('Received', moneyShort(data.cashTenderedCents, data.currency), width));
          line(formatLineLR('Change', moneyShort(data.changeDueCents ?? 0, data.currency), width));
        }
        if (typeof data.balanceDueCents === 'number' && data.balanceDueCents > 0) {
          line(formatLineLR('Balance Due', moneyShort(data.balanceDueCents, data.currency), width));
        }
        line(formatLineLR('Status', data.paymentStatus.replace(/_/g, ' ').toUpperCase(), width));
        if (data.isRefund && data.refundReason) {
          line(divider);
          for (const wl of wrapText(`Reason: ${data.refundReason}`, width)) line(wl);
        }
        if (data.note) {
          line(divider);
          for (const wl of wrapText(`Note: ${data.note}`, width)) line(wl);
        }
        break;
      }
      case 'fiscal': {
        if (template.showKraEtims !== false && (data.kraPin || data.kraInvoiceNo || data.kraControlCode)) {
          chunks.push(ESCPOS_COMMANDS.ALIGN_LEFT);
          line(divider);
          if (data.kraPin) line(formatLineLR('KRA PIN:', data.kraPin, width));
          if (data.kraInvoiceNo) line(formatLineLR('eTIMS Inv:', data.kraInvoiceNo, width));
          if (data.kraControlCode) line(formatLineLR('CU Serial:', data.kraControlCode, width));
        }
        break;
      }
      case 'qr_code': {
        if (template.qrPosition !== 'hidden' && (data.verificationUrl || data.receiptNo)) {
          chunks.push(ESCPOS_COMMANDS.ALIGN_CENTER);
          line(divider);
          chunks.push(encodeQrCodeEscPos(data.verificationUrl || data.receiptNo, template.paperWidthMm === 58 ? 4 : 5));
          line('Scan to verify receipt');
        }
        if (template.showBarcode !== false && sanitizeBarcodePayload(data.receiptNo)) {
          chunks.push(ESCPOS_COMMANDS.ALIGN_CENTER);
          chunks.push(encodeCode128EscPos(data.receiptNo));
        }
        break;
      }
      case 'policy': {
        if (template.returnPolicy) {
          chunks.push(ESCPOS_COMMANDS.ALIGN_CENTER);
          line(divider);
          for (const wl of wrapText(template.returnPolicy, width)) line(wl);
        }
        break;
      }
      case 'footer': {
        chunks.push(ESCPOS_COMMANDS.ALIGN_CENTER);
        line(divider);
        if (template.customMessage) for (const wl of wrapText(template.customMessage, width)) line(wl);
        if (template.thankYouMessage) {
          chunks.push(ESCPOS_COMMANDS.BOLD_ON);
          for (const wl of wrapText(template.thankYouMessage, width)) line(wl);
          chunks.push(ESCPOS_COMMANDS.BOLD_OFF);
        }
        if (template.footerText) for (const wl of wrapText(template.footerText, width)) line(wl);
        break;
      }
    }
  }

  chunks.push(new Uint8Array([0x1b, 0x64, 4]));
  if (template.cut !== false) chunks.push(ESCPOS_COMMANDS.CUT_PARTIAL);
  if (template.openDrawer) chunks.push(encodeCashDrawerPulse(template.drawerPin ?? 2));
  return concatBytes(chunks);
}
