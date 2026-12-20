import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDefaultTemplateRecord,
  buildReceiptRenderDataFromSale,
  buildSampleReceiptData,
  computeTaxBreakdownFromItems,
  formatReceiptDate,
  formatReceiptMoney,
  formatReceiptNumber,
  isValidLogoDataUrl,
  mergeTemplateConfig,
  RECEIPT_PRESETS,
  resolveEffectiveTemplate,
} from '../../shared/receiptTemplates.ts';
import {
  encodeEscPosFromTemplate,
  encodeQrCodeEscPos,
} from '../../shared/escpos.ts';
import { buildPublicVerificationSummary } from '../../server/receiptRoutes.ts';

function containsSubsequence(haystack: Uint8Array, needle: number[]): boolean {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function bytesToAscii(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('latin1');
}

test('all 9 receipt presets exist with unique IDs and valid default configs', () => {
  assert.equal(RECEIPT_PRESETS.length, 9);
  const expectedIds = [
    'premium_retail',
    'modern_corporate',
    'minimal_professional',
    'luxury_business',
    'supermarket',
    'restaurant',
    'pharmacy',
    'wholesale',
    'tax_invoice',
  ];
  const ids = RECEIPT_PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, 9);
  for (const id of expectedIds) {
    assert.ok(ids.includes(id as (typeof ids)[number]), `Missing preset ${id}`);
  }
  for (const preset of RECEIPT_PRESETS) {
    assert.ok(preset.name.length > 0);
    assert.ok(preset.description.length > 10);
    assert.match(preset.config.accentColor, /^#[0-9a-fA-F]{6}$/);
    assert.ok(preset.config.sectionOrder.includes('header'));
    assert.ok(preset.config.sectionOrder.includes('items'));
    assert.ok(preset.config.sectionOrder.includes('totals'));
    assert.ok(preset.config.sectionOrder.includes('qr_code'));
  }
});

test('buildReceiptRenderDataFromSale preserves authoritative financial totals', () => {
  const tenant = { name: 'Rift Valley Market', currency: 'KES', timezone: 'Africa/Nairobi', kraPin: 'P051234567A' };

  // Standard cash sale with discount
  const cashData = buildReceiptRenderDataFromSale(
    tenant,
    {
      id: 'sale_1',
      receiptNo: 'NBI-2026-0001',
      branchId: 'br_1',
      terminalId: 't_1',
      cashierName: 'Grace Wanjiku',
      subtotalCents: 100000,
      discountCents: 10000,
      taxCents: 12414,
      totalCents: 90000,
      paymentMethod: 'cash',
      paymentStatus: 'paid_cash',
      cashTenderedCents: 100000,
      changeDueCents: 10000,
      idempotencyKey: 'IDEMPOTENCY-CASH-001',
      items: [
        {
          productId: 'p1',
          sku: 'SKU-1',
          name: 'Coffee Beans',
          quantity: 2,
          unitPriceCents: 50000,
          discountCents: 10000,
          taxRatePct: 16,
          lineTotalCents: 90000,
        },
      ],
      itemCount: 2,
      createdAt: '2026-06-15T10:30:00.000Z',
    },
    { branch: { name: 'Main Branch', code: 'NBI' }, terminalName: 'Reg 1' },
  );

  assert.equal(cashData.subtotalCents, 100000);
  assert.equal(cashData.discountCents, 10000);
  assert.equal(cashData.taxCents, 12414);
  assert.equal(cashData.totalCents, 90000);
  assert.equal(cashData.cashTenderedCents, 100000);
  assert.equal(cashData.changeDueCents, 10000);
  assert.equal(cashData.balanceDueCents, 0);
  assert.equal(cashData.paymentSplits.length, 1);

  // Split sale preserves exact split leg sum == authoritative totalCents
  const splitData = buildReceiptRenderDataFromSale(tenant, {
    id: 'sale_2',
    receiptNo: 'NBI-2026-0002',
    branchId: 'br_1',
    terminalId: 't_1',
    cashierName: 'Grace Wanjiku',
    subtotalCents: 250000,
    discountCents: 0,
    taxCents: 34483,
    totalCents: 250000,
    paymentMethod: 'split',
    paymentStatus: 'pending_verification',
    cashTenderedCents: 100000,
    changeDueCents: 0,
    idempotencyKey: 'SPLIT-KEY-002',
    items: [
      {
        productId: 'p1',
        sku: 'SKU-2',
        name: 'Olive Oil',
        quantity: 1,
        unitPriceCents: 250000,
        discountCents: 0,
        taxRatePct: 16,
        lineTotalCents: 250000,
      },
    ],
    itemCount: 1,
    createdAt: '2026-06-15T11:00:00.000Z',
  });

  assert.equal(splitData.paymentSplits.length, 2);
  assert.equal(
    splitData.paymentSplits.reduce((s, p) => s + p.amountCents, 0),
    250000,
  );
  assert.equal(splitData.balanceDueCents, 150000);

  // Credit sale shows full balance due
  const creditData = buildReceiptRenderDataFromSale(tenant, {
    id: 'sale_3',
    receiptNo: 'NBI-2026-0003',
    branchId: 'br_1',
    terminalId: 't_1',
    cashierName: 'John Kamau',
    subtotalCents: 80000,
    discountCents: 0,
    taxCents: 0,
    totalCents: 80000,
    paymentMethod: 'credit',
    paymentStatus: 'credit_posted',
    cashTenderedCents: 0,
    changeDueCents: 0,
    idempotencyKey: 'CREDIT-003',
    items: [
      {
        productId: 'p3',
        sku: 'SKU-3',
        name: 'Wholesale Rice',
        quantity: 1,
        unitPriceCents: 80000,
        discountCents: 0,
        taxRatePct: 0,
        lineTotalCents: 80000,
      },
    ],
    itemCount: 1,
    createdAt: '2026-06-15T12:00:00.000Z',
  });
  assert.equal(creditData.balanceDueCents, 80000);
});

test('computeTaxBreakdownFromItems reconciles single, zero, and mixed VAT rates to authoritative tax', () => {
  // Single rate
  const single = computeTaxBreakdownFromItems(
    [{ lineTotalCents: 116000, taxRatePct: 16 }],
    16000,
    116000,
  );
  assert.equal(single.length, 1);
  assert.equal(single[0].ratePct, 16);
  assert.equal(single[0].taxableAmountCents, 100000);
  assert.equal(single[0].taxAmountCents, 16000);

  // Zero rated
  const zero = computeTaxBreakdownFromItems(
    [{ lineTotalCents: 50000, taxRatePct: 0 }],
    0,
    50000,
  );
  assert.equal(zero.length, 1);
  assert.equal(zero[0].taxAmountCents, 0);
  assert.equal(zero[0].taxableAmountCents, 50000);

  // Mixed rates always sum to authoritativeTaxCents
  const mixed = computeTaxBreakdownFromItems(
    [
      { lineTotalCents: 43500, taxRatePct: 0 },
      { lineTotalCents: 116000, taxRatePct: 16 },
    ],
    15999,
    159500,
  );
  assert.equal(mixed.length, 2);
  assert.equal(mixed[0].ratePct, 0);
  assert.equal(mixed[0].taxAmountCents, 0);
  assert.equal(
    mixed.reduce((acc, l) => acc + l.taxAmountCents, 0),
    15999,
  );
});

test('formatReceiptNumber, formatReceiptMoney, formatReceiptDate, and isValidLogoDataUrl behave safely', () => {
  const dt = new Date('2026-03-07T09:05:00.000Z');
  assert.equal(
    formatReceiptNumber('{BRANCH}-{YYYY}{MM}{DD}-{SEQ}', {
      branchCode: 'nbi-1',
      sequence: 42,
      date: dt,
    }),
    'NBI1-20260307-0042',
  );
  assert.equal(formatReceiptMoney(123450, 'KES', 'code'), 'KES 1,234.50');
  assert.equal(formatReceiptMoney(123450, 'KES', 'symbol'), 'KSh 1,234.50');
  assert.equal(formatReceiptMoney(5000, 'USD', 'symbol'), '$ 50.00');
  assert.match(formatReceiptDate(dt, 'iso', 'UTC'), /^2026-03-07 /);

  assert.equal(isValidLogoDataUrl('data:image/png;base64,iVBORw0KGgo='), true);
  assert.equal(isValidLogoDataUrl('data:image/jpeg;base64,/9j/4AAQ='), true);
  assert.equal(isValidLogoDataUrl('javascript:alert(1)'), false);
  assert.equal(isValidLogoDataUrl('data:text/html;base64,PHNjcmlwdD4='), false);
  assert.equal(isValidLogoDataUrl('https://evil.example/logo.png'), false);
  assert.equal(isValidLogoDataUrl(''), false);
});

test('resolveEffectiveTemplate prioritizes published branch override over global default', () => {
  const globalDefault = buildDefaultTemplateRecord('t1', 'premium_retail');
  const branchDraft = {
    ...buildDefaultTemplateRecord('t1', 'supermarket'),
    id: 'br_draft',
    branchId: 'br_west',
    isDefault: false,
    isPublished: false,
  };
  const branchLive = {
    ...buildDefaultTemplateRecord('t1', 'pharmacy'),
    id: 'br_live',
    branchId: 'br_west',
    isDefault: false,
    isPublished: true,
  };

  assert.equal(resolveEffectiveTemplate([globalDefault, branchDraft], 't1', 'br_west').id, globalDefault.id);
  assert.equal(resolveEffectiveTemplate([globalDefault, branchDraft, branchLive], 't1', 'br_west').id, 'br_live');
  assert.equal(resolveEffectiveTemplate([globalDefault, branchLive], 't1', 'br_other').id, globalDefault.id);
  assert.equal(resolveEffectiveTemplate([], 't1', 'br_other').presetId, 'premium_retail');

  // mergeTemplateConfig preserves valid section ordering and fills missing sections
  const merged = mergeTemplateConfig('minimal_professional', {
    sectionOrder: ['header', 'items'],
    language: 'sw',
  });
  assert.equal(merged.language, 'sw');
  assert.equal(merged.sectionOrder[0], 'header');
  assert.equal(merged.sectionOrder[1], 'items');
  assert.ok(merged.sectionOrder.includes('qr_code'));
});

test('encodeQrCodeEscPos emits valid ESC/POS Model 2 GS ( k sequences', () => {
  const bytes = encodeQrCodeEscPos('https://pos.example/?verify=abc123', 5, 'M');
  // Select model 2: GS ( k 04 00 31 41 32 00
  assert.ok(containsSubsequence(bytes, [0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]));
  // Set module size 5: GS ( k 03 00 31 43 05
  assert.ok(containsSubsequence(bytes, [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x05]));
  // Print QR symbol: GS ( k 03 00 31 51 30
  assert.ok(containsSubsequence(bytes, [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]));
  // Payload embedded in bytes
  assert.ok(bytesToAscii(bytes).includes('https://pos.example/?verify=abc123'));
  // Empty string returns empty bytes
  assert.equal(encodeQrCodeEscPos('').length, 0);
});

test('encodeEscPosFromTemplate generates 58mm and 80mm output with banners, tax breakdown, QR, and cut', () => {
  const tenant = { name: 'Savannah Grocers', currency: 'KES', timezone: 'Africa/Nairobi', kraPin: 'P051999888Z' };
  const sample = buildSampleReceiptData(tenant, 'split_discount');
  sample.isReprint = true;
  sample.reprintCount = 2;

  for (const width of [58, 80] as const) {
    const out = encodeEscPosFromTemplate(
      {
        ...sample,
        dateText: '15 Jun 2026 10:30',
      },
      {
        paperWidthMm: width,
        receiptTitle: 'Sales Receipt',
        qrPosition: 'bottom_center',
        showBarcode: true,
        showKraEtims: true,
        cut: true,
        returnPolicy: 'Returns within 14 days.',
        thankYouMessage: 'Asante sana!',
      },
    );
    const txt = bytesToAscii(out);
    assert.ok(txt.includes('SAVANNAH GROCERS'));
    assert.ok(txt.includes('REPRINT COPY #2'));
    assert.ok(txt.includes('TAX BREAKDOWN:'));
    assert.ok(txt.includes('M-Pesa / Digital'));
    assert.ok(txt.includes('Returns within 14 days.'));
    assert.ok(txt.includes('Asante sana!'));
    // Contains QR print command and partial paper cut (GS V 66 00)
    assert.ok(containsSubsequence(out, [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]));
    assert.ok(containsSubsequence(out, [0x1d, 0x56, 0x42, 0x00]));
  }

  // Refund receipt includes refund banner and reason
  const refundSample = buildSampleReceiptData(tenant, 'refund');
  const refundBytes = encodeEscPosFromTemplate(
    { ...refundSample, dateText: '15 Jun 2026 11:00' },
    {
      paperWidthMm: 80,
      refundTitle: 'REFUND RECEIPT',
      cut: true,
    },
  );
  const refundTxt = bytesToAscii(refundBytes);
  assert.ok(refundTxt.includes('REFUND RECEIPT'));
  assert.ok(refundTxt.includes('unopened item'));
});

test('buildPublicVerificationSummary strips PII and exposes only safe authenticity fields', () => {
  const summary = buildPublicVerificationSummary(
    {
      receiptNo: 'NBI-2026-0099',
      businessName: 'Savannah Grocers',
      branchName: 'Main Branch',
      currency: 'KES',
      subtotalCents: 100000,
      discountCents: 5000,
      taxCents: 13103,
      totalCents: 95000,
      paymentMethod: 'mpesa_stk',
      paymentStatus: 'verified',
      isRefund: false,
      kraInvoiceNo: '0040129384000099',
      issuedAtIso: '2026-06-15T12:00:00.000Z',
    },
    'database',
  );

  assert.equal(summary.verified, true);
  assert.equal(summary.authentic, true);
  assert.equal(summary.source, 'database');
  const keys = Object.keys(summary);
  for (const forbidden of [
    'customerEmail',
    'customerPhone',
    'customerName',
    'password',
    'token',
    'pin',
    'secret',
    'staffId',
    'userId',
  ]) {
    assert.ok(!keys.includes(forbidden), `Forbidden field leaked: ${forbidden}`);
  }
});
