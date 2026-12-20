import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base64ToBytes,
  bytesToBase64,
  encodeCashDrawerPulse,
  encodeEscPosReceipt,
  encodeEscPosTestPage,
  encodePoleDisplayText,
  encodeTsplLabel,
  encodeZplLabel,
  parseEscPosPaperStatus,
  parseEscPosPrinterStatus,
  sanitizeEscPosText,
} from '../../shared/escpos.ts';
import { encodeCode128BBars } from '../../src/components/BarcodeSvg.tsx';
import { classifyBarcodeFormat, verifyEanChecksum } from '../../src/lib/barcodeScanner.ts';
import { isAllowedLanPrinterHost, isAllowedPrinterPort } from '../../server/hardwareRoutes.ts';

const decoder = new TextDecoder();

test('sanitizeEscPosText strips ESC/POS control injection bytes', () => {
  const dirty = 'Milk\x1b\x70\x00\x19\xfa1L\n\r\x07';
  const cleaned = sanitizeEscPosText(dirty);
  assert.equal(cleaned.includes('\x1b'), false);
  assert.equal(cleaned.includes('\x00'), false);
  assert.equal(cleaned.includes('\n'), false);
  assert.ok(cleaned.includes('Milk'));
  assert.ok(cleaned.includes('1L'));
});

test('encodeCashDrawerPulse generates valid ESC p commands for pins 2 and 5', () => {
  const pin2 = encodeCashDrawerPulse(2, 50, 500);
  assert.equal(pin2[0], 0x1b);
  assert.equal(pin2[1], 0x70);
  assert.equal(pin2[2], 0x00);
  assert.equal(pin2[3], 25); // 50ms / 2
  assert.equal(pin2[4], 250); // 500ms / 2

  const pin5 = encodeCashDrawerPulse(5);
  assert.equal(pin5[2], 0x01);
});

test('encodeEscPosReceipt renders 58mm/80mm receipts with refund/reprint banners and cut/drawer bytes', () => {
  const bytes = encodeEscPosReceipt(
    {
      businessName: 'Rift Valley Mart',
      currency: 'KES',
      receiptNo: 'R360-123456',
      dateText: '2026-12-19 10:00',
      cashierName: 'Amina',
      paymentMethod: 'cash',
      paymentStatus: 'refunded',
      items: [{ name: 'Sugar 2kg', quantity: 2, unitPriceCents: 32000, lineTotalCents: 64000 }],
      subtotalCents: 64000,
      discountCents: 0,
      taxCents: 8828,
      totalCents: 64000,
      isRefund: true,
      refundReason: 'Damaged pack',
    },
    { paperWidthMm: 58, cut: true, openDrawer: true, drawerPin: 2 },
  );
  const text = decoder.decode(bytes);
  assert.ok(text.includes('RIFT VALLEY MART'));
  assert.ok(text.includes('*** REFUND RECEIPT ***'));
  assert.ok(text.includes('R360-123456'));
  assert.ok(text.includes('Sugar 2kg'));
  assert.ok(text.includes('Damaged pack'));
  // Ends with ESC p 0 ... drawer pulse
  assert.equal(bytes[bytes.length - 5], 0x1b);
  assert.equal(bytes[bytes.length - 4], 0x70);
  assert.equal(bytes[bytes.length - 3], 0x00);

  const testPage = encodeEscPosTestPage('Test Shop', 'Counter 1', 80);
  assert.ok(decoder.decode(testPage).includes('RETAIL360 PRINTER TEST'));
});

test('base64 helpers round-trip binary ESC/POS buffers accurately', () => {
  const original = new Uint8Array([0x1b, 0x40, 0x1d, 0x56, 0x42, 0x03, 0xff, 0x00]);
  const encoded = bytesToBase64(original);
  const decoded = base64ToBytes(encoded);
  assert.deepEqual(Array.from(decoded), Array.from(original));
});

test('parseEscPosPaperStatus and parseEscPosPrinterStatus decode DLE EOT bits accurately', () => {
  assert.equal(parseEscPosPaperStatus(0x12), 'ready');
  assert.equal(parseEscPosPaperStatus(0x1e), 'paper_near_end');
  assert.equal(parseEscPosPaperStatus(0x72), 'paper_out');

  assert.deepEqual(parseEscPosPrinterStatus(0x12), { online: true, drawerPin3High: false });
  assert.deepEqual(parseEscPosPrinterStatus(0x1a), { online: false, drawerPin3High: false });
  assert.deepEqual(parseEscPosPrinterStatus(0x16), { online: true, drawerPin3High: true });
});

test('encodeTsplLabel and encodeZplLabel sanitize special delimiters and include dimensions/copies', () => {
  const tspl = decoder.decode(
    encodeTsplLabel({
      businessName: 'My "Best" Shop',
      productName: 'Coffee "250g"',
      sku: 'COF-250',
      barcode: '6161101234561',
      priceText: 'KES 450.00',
      copies: 3,
      widthMm: 50,
      heightMm: 30,
    }),
  );
  assert.ok(tspl.includes('SIZE 50 mm,30 mm'));
  assert.ok(tspl.includes('PRINT 3,1'));
  assert.ok(tspl.includes('BARCODE 16,92,"128"'));
  assert.ok(!tspl.includes('""'));

  const zpl = decoder.decode(
    encodeZplLabel({
      productName: 'Tea ^XA ~SD10',
      sku: 'TEA-100',
      barcode: 'TEA^100',
      priceText: 'KES 120.00',
      copies: 2,
      widthMm: 40,
      heightMm: 30,
    }),
  );
  assert.ok(zpl.startsWith('^XA'));
  assert.ok(zpl.includes('^PQ2'));
  assert.ok(zpl.includes('^XZ'));
  // Ensure injected ^XA did not sneak inside product field
  assert.equal(zpl.split('^XA').length, 2);
});

test('encodePoleDisplayText produces clear-screen byte plus 40 ASCII chars', () => {
  const bytes = encodePoleDisplayText('Bread 400g', 'TOTAL KES 65.00');
  assert.equal(bytes[0], 0x0c);
  assert.equal(bytes.length, 41);
  const text = decoder.decode(bytes.slice(1));
  assert.equal(text.slice(0, 20), 'Bread 400g          ');
  assert.equal(text.slice(20, 40), 'TOTAL KES 65.00     ');
});

test('encodeCode128BBars builds non-empty Code128-B geometry with quiet zones', () => {
  const empty = encodeCode128BBars('');
  assert.equal(empty.totalWidth, 0);
  assert.equal(empty.bars.length, 0);

  const encoded = encodeCode128BBars('R360-SKU-01');
  assert.ok(encoded.totalWidth > 100);
  assert.ok(encoded.bars.length > 20);
  assert.ok(encoded.bars[0].x >= 10);
});

test('verifyEanChecksum and classifyBarcodeFormat detect formats and checksums', () => {
  assert.equal(verifyEanChecksum('4006381333931'), true);
  assert.equal(verifyEanChecksum('4006381333932'), false);
  assert.deepEqual(classifyBarcodeFormat('4006381333931'), { format: 'EAN-13', checksumValid: true });
  assert.deepEqual(classifyBarcodeFormat('96385074'), { format: 'EAN-8', checksumValid: true });
  assert.deepEqual(classifyBarcodeFormat('036000291452'), { format: 'UPC-A', checksumValid: true });
  assert.deepEqual(classifyBarcodeFormat('SKU-001'), { format: 'CODE-39', checksumValid: null });
  assert.deepEqual(classifyBarcodeFormat('https://retail360.example/r/123'), { format: 'QR', checksumValid: null });
});

test('isAllowedLanPrinterHost and isAllowedPrinterPort enforce strict private-LAN SSRF guards', () => {
  assert.equal(isAllowedLanPrinterHost('192.168.1.50'), true);
  assert.equal(isAllowedLanPrinterHost('10.0.0.20'), true);
  assert.equal(isAllowedLanPrinterHost('172.16.5.10'), true);
  assert.equal(isAllowedLanPrinterHost('172.31.255.1'), true);

  assert.equal(isAllowedLanPrinterHost('127.0.0.1'), false);
  assert.equal(isAllowedLanPrinterHost('169.254.169.254'), false);
  assert.equal(isAllowedLanPrinterHost('8.8.8.8'), false);
  assert.equal(isAllowedLanPrinterHost('172.32.0.1'), false);
  assert.equal(isAllowedLanPrinterHost('localhost'), false);
  assert.equal(isAllowedLanPrinterHost('printer.internal'), false);
  assert.equal(isAllowedLanPrinterHost('999.168.1.1'), false);

  assert.equal(isAllowedPrinterPort(9100), true);
  assert.equal(isAllowedPrinterPort(9101), true);
  assert.equal(isAllowedPrinterPort(631), true);
  assert.equal(isAllowedPrinterPort(22), false);
  assert.equal(isAllowedPrinterPort(80), false);
  assert.equal(isAllowedPrinterPort(443), false);
  assert.equal(isAllowedPrinterPort(5432), false);
});
