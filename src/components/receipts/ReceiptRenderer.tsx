import React from 'react';
import {
  formatReceiptDate,
  formatReceiptMoney,
} from '../../../shared/receiptTemplates.ts';
import {
  RECEIPT_LABELS_BY_LANG,
  type ReceiptPaperSize,
  type ReceiptRenderData,
  type ReceiptSectionKey,
  type ReceiptTemplateRecord,
} from '../../../shared/receiptTypes.ts';
import { BarcodeSvg } from '../BarcodeSvg.tsx';
import { ReceiptQrCode } from './ReceiptQrCode.tsx';

interface ReceiptRendererProps {
  template: ReceiptTemplateRecord;
  data: ReceiptRenderData;
  paperSizeOverride?: ReceiptPaperSize;
  compactPreview?: boolean;
  className?: string;
}

/**
 * Renders all 9 genuinely distinct enterprise receipt layouts across 58mm, 80mm, and A4 formats.
 * Uses only authoritative transaction totals from `data`.
 */
export function ReceiptRenderer({
  template,
  data,
  paperSizeOverride,
  compactPreview = false,
  className = '',
}: ReceiptRendererProps) {
  const cfg = template.config;
  const preset = template.presetId;
  const paper = paperSizeOverride || template.paperSize || '80mm';
  const isA4 = paper === 'a4';
  const is58 = paper === '58mm';
  const labels = RECEIPT_LABELS_BY_LANG[cfg.language || 'en'];
  const accent = /^#[0-9a-fA-F]{6}$/.test(cfg.accentColor || '') ? cfg.accentColor : '#14263D';

  const fmt = (cents: number) => formatReceiptMoney(cents, data.currency, cfg.currencyDisplay || 'code');
  const dateText = formatReceiptDate(data.dateIso, cfg.dateFormat || 'dmy_12');
  const brandName = (cfg.businessName || data.businessName || 'Business Name').trim();
  const address = cfg.businessAddress || data.branchAddress || '';
  const phone = cfg.businessPhone || data.branchPhone || '';

  const fontClass =
    cfg.fontFamily === 'serif'
      ? 'font-serif'
      : cfg.fontFamily === 'mono'
        ? 'font-mono'
        : 'font-sans';

  const textSizeClass = compactPreview
    ? 'text-[9px] leading-snug'
    : cfg.fontSize === 'compact'
      ? is58 ? 'text-[10px] leading-tight' : 'text-[11px] leading-snug'
      : cfg.fontSize === 'large'
        ? is58 ? 'text-[12px] leading-snug' : 'text-[13px] leading-relaxed'
        : is58 ? 'text-[10.5px] leading-snug' : 'text-[12px] leading-snug';

  const spacingClass =
    cfg.lineSpacing === 'tight'
      ? 'space-y-2'
      : cfg.lineSpacing === 'relaxed'
        ? 'space-y-4'
        : 'space-y-3';

  const widthClass = compactPreview
    ? 'w-full'
    : isA4
      ? 'w-full max-w-[780px]'
      : is58
        ? 'w-full max-w-[260px]'
        : 'w-full max-w-[340px]';

  const padClass = compactPreview
    ? 'p-3'
    : isA4
      ? 'p-8 sm:p-10'
      : is58
        ? 'p-3'
        : 'p-5';

  // Structural shell differentiation per template category
  const shellClass = (() => {
    switch (preset) {
      case 'luxury_business':
        return 'bg-[#FDFBF7] text-[#1F1914] border-2 border-[#2B2118]/80 outline outline-1 outline-offset-[-6px] outline-[#2B2118]/30';
      case 'modern_corporate':
        return 'bg-white text-slate-900 border border-slate-300 shadow-sm';
      case 'tax_invoice':
        return 'bg-white text-black border-2 border-slate-900';
      case 'pharmacy':
        return 'bg-white text-slate-900 border border-[#0F4C5C]/40 shadow-sm';
      case 'wholesale':
        return 'bg-white text-slate-900 border border-slate-300 shadow-sm';
      case 'minimal_professional':
        return 'bg-white text-zinc-900 border border-zinc-200';
      case 'supermarket':
        return 'bg-white text-slate-950 border border-dashed border-slate-300';
      case 'restaurant':
        return 'bg-[#FFFEFB] text-stone-900 border border-stone-200 shadow-sm';
      default:
        return 'bg-white text-slate-900 border border-slate-200 shadow-sm';
    }
  })();

  const dividerClass = (() => {
    switch (preset) {
      case 'minimal_professional':
        return 'border-t border-zinc-200';
      case 'luxury_business':
        return 'border-t border-[#2B2118]/25';
      case 'supermarket':
        return 'border-t border-dashed border-slate-400';
      case 'modern_corporate':
      case 'wholesale':
      case 'tax_invoice':
        return 'border-t border-slate-300';
      default:
        return 'border-t border-slate-200';
    }
  })();

  const alignClass =
    cfg.headerAlignment === 'left'
      ? 'text-left'
      : cfg.headerAlignment === 'right'
        ? 'text-right'
        : 'text-center';

  const logoFlexClass =
    cfg.logoPosition === 'top_left'
      ? 'justify-start'
      : cfg.logoPosition === 'top_right'
        ? 'justify-end'
        : 'justify-center';

  const qrPayload = data.verificationUrl || `R360:${data.receiptNo}`;
  const isTwoColHeader =
    (preset === 'modern_corporate' || preset === 'wholesale' || preset === 'tax_invoice') &&
    (isA4 || !is58);

  const renderLogo = () => {
    if (!cfg.showLogo || !template.logoDataUrl) return null;
    const w = compactPreview ? Math.min(48, cfg.logoWidthPx) : Math.min(is58 ? 64 : 140, cfg.logoWidthPx);
    return (
      <div className={`flex ${logoFlexClass} mb-2`}>
        <img
          src={template.logoDataUrl}
          alt={brandName}
          style={{ maxWidth: w, maxHeight: compactPreview ? 32 : 72 }}
          className="object-contain"
        />
      </div>
    );
  };

  const renderStatusBanner = () => {
    if (!data.isRefund && !data.isReprint) return null;
    return (
      <div
        className={`mt-2 py-1 px-2 text-center font-semibold tracking-wider uppercase border text-[10px] ${
          data.isRefund
            ? 'border-rose-700 text-rose-800 bg-rose-50'
            : 'border-amber-700 text-amber-800 bg-amber-50'
        }`}
      >
        {data.isRefund
          ? `*** ${labels.refundBanner} ***`
          : `*** ${labels.reprintBanner}${data.reprintCount ? ` #${data.reprintCount}` : ''} ***`}
      </div>
    );
  };

  const renderSection = (key: ReceiptSectionKey) => {
    if (cfg.visibleSections && cfg.visibleSections[key] === false) return null;

    switch (key) {
      case 'header': {
        if (isTwoColHeader) {
          return (
            <div key={key} className="pb-3 border-b-2" style={{ borderColor: accent }}>
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  {cfg.showLogo && template.logoDataUrl && (
                    <img
                      src={template.logoDataUrl}
                      alt={brandName}
                      style={{ maxWidth: compactPreview ? 44 : 120, maxHeight: compactPreview ? 28 : 56 }}
                      className="object-contain mb-2"
                    />
                  )}
                  <h2
                    className={`${isA4 ? 'text-xl' : 'text-sm'} font-bold tracking-tight uppercase`}
                    style={{ color: accent }}
                  >
                    {brandName}
                  </h2>
                  {cfg.tagline && <p className="text-[10px] text-slate-500 mt-0.5">{cfg.tagline}</p>}
                  {address && <p className="text-[10px] text-slate-600 mt-1">{address}</p>}
                  <p className="text-[10px] text-slate-600">
                    {[phone, cfg.businessEmail].filter(Boolean).join(' · ')}
                  </p>
                  {cfg.registrationDetails && (
                    <p className="text-[10px] font-mono text-slate-500 mt-0.5">{cfg.registrationDetails}</p>
                  )}
                  {cfg.headerText && <p className="text-[10px] text-slate-600 mt-1">{cfg.headerText}</p>}
                </div>

                <div className="text-right shrink-0 space-y-1">
                  <div
                    className="inline-block px-2.5 py-1 text-white font-bold tracking-wider uppercase text-[10px]"
                    style={{ backgroundColor: accent }}
                  >
                    {data.isRefund ? cfg.refundTitle || labels.refundBanner : cfg.receiptTitle || 'Sales Receipt'}
                  </div>
                  <p className="font-mono font-bold text-[11px]">{data.receiptNo}</p>
                  <p className="text-[10px] text-slate-500 tabular-nums">{dateText}</p>
                  {cfg.qrPosition === 'header_right' && (
                    <div className="pt-1 flex justify-end">
                      <ReceiptQrCode value={qrPayload} size={compactPreview ? 42 : isA4 ? 72 : 52} />
                    </div>
                  )}
                </div>
              </div>
              {renderStatusBanner()}
            </div>
          );
        }

        return (
          <div key={key} className={`${alignClass} pb-2.5 ${preset === 'luxury_business' ? 'border-b border-[#2B2118]/30' : 'border-b-2'}`} style={preset !== 'luxury_business' ? { borderColor: accent } : undefined}>
            {renderLogo()}
            {preset === 'pharmacy' && (
              <p className="text-[9px] font-semibold uppercase tracking-[0.2em] mb-0.5" style={{ color: accent }}>
                Licensed Dispensing Counter
              </p>
            )}
            <h2
              className={`${
                preset === 'luxury_business'
                  ? isA4 ? 'text-2xl tracking-[0.14em] uppercase font-normal' : 'text-base tracking-[0.14em] uppercase font-normal'
                  : preset === 'supermarket'
                    ? is58 ? 'text-sm font-black uppercase' : 'text-base font-black uppercase'
                    : isA4 ? 'text-xl font-bold' : 'text-sm font-bold'
              }`}
              style={{ color: accent }}
            >
              {brandName}
            </h2>
            {cfg.tagline && <p className="text-[10px] italic text-slate-500 mt-0.5">{cfg.tagline}</p>}
            {address && <p className="text-[10px] text-slate-600 mt-1">{address}</p>}
            {(phone || cfg.businessEmail) && (
              <p className="text-[10px] text-slate-600">
                {[phone ? `Tel: ${phone}` : '', cfg.businessEmail].filter(Boolean).join(' · ')}
              </p>
            )}
            {cfg.registrationDetails && (
              <p className="text-[10px] font-mono text-slate-500 mt-0.5">{cfg.registrationDetails}</p>
            )}
            {cfg.headerText && <p className="text-[10px] text-slate-600 mt-1">{cfg.headerText}</p>}
            <p
              className={`mt-2 uppercase tracking-[0.16em] font-semibold ${isA4 ? 'text-xs' : 'text-[10px]'}`}
              style={{ color: accent }}
            >
              {data.isRefund ? cfg.refundTitle || labels.refundBanner : cfg.receiptTitle || 'Sales Receipt'}
            </p>
            {renderStatusBanner()}
          </div>
        );
      }

      case 'meta': {
        if (isA4 && (preset === 'modern_corporate' || preset === 'wholesale' || preset === 'tax_invoice')) {
          return (
            <div key={key} className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-2 text-[11px] bg-slate-50 px-3 border border-slate-200">
              <div>
                <p className="text-[9px] uppercase tracking-wider text-slate-500">{labels.receiptNo}</p>
                <p className="font-mono font-semibold">{data.receiptNo}</p>
              </div>
              <div>
                <p className="text-[9px] uppercase tracking-wider text-slate-500">{labels.txRef}</p>
                <p className="font-mono">{data.transactionRef}</p>
              </div>
              {cfg.showBranchInfo && (
                <div>
                  <p className="text-[9px] uppercase tracking-wider text-slate-500">{labels.branch}</p>
                  <p className="font-medium">{data.branchName || 'Main Branch'}</p>
                </div>
              )}
              {cfg.showCashierInfo && (
                <div>
                  <p className="text-[9px] uppercase tracking-wider text-slate-500">{labels.cashier}</p>
                  <p className="font-medium">{data.cashierName}</p>
                </div>
              )}
            </div>
          );
        }

        return (
          <dl key={key} className="space-y-0.5 tabular-nums">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">{labels.receiptNo}</dt>
              <dd className="font-mono font-semibold">{data.receiptNo}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">{labels.txRef}</dt>
              <dd className="font-mono text-[10px]">{data.transactionRef}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">{labels.date}</dt>
              <dd className="text-right">{dateText}</dd>
            </div>
            {cfg.showBranchInfo && data.branchName && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{labels.branch}</dt>
                <dd className="text-right">{data.branchName}</dd>
              </div>
            )}
            {cfg.showCashierInfo && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{labels.cashier}</dt>
                <dd className="text-right">{data.cashierName}</dd>
              </div>
            )}
            {cfg.showTerminalInfo && data.terminalName && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">{labels.terminal}</dt>
                <dd className="text-right">{data.terminalName}</dd>
              </div>
            )}
          </dl>
        );
      }

      case 'customer': {
        if (!cfg.showCustomerInfo || (!data.customerName && !data.customerTaxPin)) return null;
        return (
          <div key={key} className={`pt-2 ${dividerClass}`}>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">{preset === 'pharmacy' ? 'Patient' : labels.customer}</span>
              <span className="font-semibold text-right">{data.customerName || 'Walk-in'}</span>
            </div>
            {data.customerPhone && (
              <div className="flex justify-between gap-2 text-[10px] text-slate-600">
                <span>Phone</span>
                <span className="font-mono">{data.customerPhone}</span>
              </div>
            )}
            {data.customerTaxPin && (
              <div className="flex justify-between gap-2 text-[10px] text-slate-600">
                <span>Buyer PIN</span>
                <span className="font-mono">{data.customerTaxPin}</span>
              </div>
            )}
          </div>
        );
      }

      case 'items': {
        const useGridTable = isA4 || preset === 'modern_corporate' || preset === 'wholesale' || preset === 'tax_invoice';
        if (useGridTable) {
          return (
            <div key={key} className="pt-1">
              <table className="w-full border-collapse tabular-nums">
                <thead>
                  <tr
                    className="text-left text-[10px] uppercase tracking-wider text-white"
                    style={{ backgroundColor: accent }}
                  >
                    <th className="py-1.5 px-2 font-semibold">{labels.item}</th>
                    <th className="py-1.5 px-1.5 text-right font-semibold">{labels.qty}</th>
                    {cfg.showUnitPrice && !is58 && (
                      <th className="py-1.5 px-1.5 text-right font-semibold">{labels.price}</th>
                    )}
                    {cfg.showTaxRatePerItem && isA4 && (
                      <th className="py-1.5 px-1.5 text-right font-semibold">VAT</th>
                    )}
                    <th className="py-1.5 px-2 text-right font-semibold">{labels.total}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 border border-t-0 border-slate-200">
                  {data.items.map((item, idx) => (
                    <tr key={`${item.name}-${idx}`}>
                      <td className="py-1.5 px-2">
                        <div className="font-medium">{item.name}</div>
                        {cfg.showSku && item.sku && (
                          <div className="font-mono text-[9px] text-slate-500">{item.sku}</div>
                        )}
                        {cfg.showLineDiscount && item.discountCents > 0 && (
                          <div className="text-[9px] text-emerald-700">
                            Discount: -{fmt(item.discountCents)}
                          </div>
                        )}
                      </td>
                      <td className="py-1.5 px-1.5 text-right font-mono">{item.quantity}</td>
                      {cfg.showUnitPrice && !is58 && (
                        <td className="py-1.5 px-1.5 text-right font-mono">
                          {(item.unitPriceCents / 100).toFixed(2)}
                        </td>
                      )}
                      {cfg.showTaxRatePerItem && isA4 && (
                        <td className="py-1.5 px-1.5 text-right font-mono text-[10px]">
                          {item.taxRatePct}%
                        </td>
                      )}
                      <td className="py-1.5 px-2 text-right font-mono font-semibold whitespace-nowrap">
                        {(item.lineTotalCents / 100).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preset === 'supermarket' && (
                <p className="text-[10px] text-slate-500 mt-1">Total items: {data.itemCount}</p>
              )}
            </div>
          );
        }

        // Thermal receipt compact layout (optimized for 58mm & 80mm readability)
        return (
          <div key={key} className={`pt-2 ${dividerClass}`}>
            <div className="flex justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-500 pb-1 border-b border-slate-200">
              <span>{labels.item}</span>
              <span>{labels.total}</span>
            </div>
            <div className={preset === 'supermarket' ? 'divide-y divide-dotted divide-slate-300' : 'space-y-1.5 pt-1.5'}>
              {data.items.map((item, idx) => (
                <div key={`${item.name}-${idx}`} className={preset === 'supermarket' ? 'py-1' : ''}>
                  <div className="flex justify-between items-baseline gap-2">
                    <span className="font-medium break-words min-w-0">
                      {item.name}
                    </span>
                    <span className="font-mono font-semibold tabular-nums whitespace-nowrap shrink-0">
                      {(item.lineTotalCents / 100).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[10px] text-slate-500 font-mono tabular-nums">
                    <span>
                      {cfg.showSku && item.sku ? `${item.sku} · ` : ''}
                      {item.quantity} {cfg.showUnitPrice ? `× ${(item.unitPriceCents / 100).toFixed(2)}` : 'pcs'}
                      {cfg.showTaxRatePerItem ? ` (${item.taxRatePct}%)` : ''}
                    </span>
                    {cfg.showLineDiscount && item.discountCents > 0 && (
                      <span className="text-emerald-700">-{(item.discountCents / 100).toFixed(2)}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {preset === 'supermarket' && (
              <div className="flex justify-between text-[10px] font-semibold pt-1.5 mt-1 border-t border-dashed border-slate-300">
                <span>TOTAL UNITS</span>
                <span className="font-mono">{data.itemCount}</span>
              </div>
            )}
          </div>
        );
      }

      case 'totals': {
        return (
          <div key={key} className={`pt-2 ${dividerClass} tabular-nums`}>
            <div className={`${isA4 ? 'ml-auto max-w-xs' : ''} space-y-1`}>
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">{labels.subtotal}</span>
                <span className="font-mono">{fmt(data.subtotalCents)}</span>
              </div>
              {data.discountCents > 0 && (
                <div className="flex justify-between gap-2 text-emerald-700">
                  <span>{labels.discount}</span>
                  <span className="font-mono">-{fmt(data.discountCents)}</span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">{labels.taxable}</span>
                <span className="font-mono">{fmt(data.taxableCents)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">{labels.tax}</span>
                <span className="font-mono">{fmt(data.taxCents)}</span>
              </div>

              <div
                className={`flex justify-between items-baseline gap-2 pt-2 mt-1.5 font-bold ${
                  preset === 'luxury_business'
                    ? 'border-y border-[#2B2118] py-2'
                    : isA4
                      ? 'border-t-2 text-base'
                      : 'border-t-2 text-sm'
                }`}
                style={preset !== 'luxury_business' ? { borderColor: accent, color: accent } : undefined}
              >
                <span className="uppercase tracking-wider">{labels.grandTotal}</span>
                <span className="font-mono tabular-nums">{fmt(data.totalCents)}</span>
              </div>

              {preset === 'supermarket' && data.discountCents > 0 && (
                <div className="text-center font-semibold text-[10px] py-1 bg-emerald-50 text-emerald-800 border border-emerald-200 mt-1">
                  You saved {fmt(data.discountCents)} today
                </div>
              )}
            </div>
          </div>
        );
      }

      case 'tax_breakdown': {
        if (!data.taxBreakdown || data.taxBreakdown.length === 0) return null;
        return (
          <div key={key} className={`pt-2 ${dividerClass} text-[10px] tabular-nums`}>
            <p className="font-semibold uppercase tracking-wider text-slate-500 mb-1">Tax Breakdown</p>
            <div className="grid grid-cols-3 font-mono text-slate-500 pb-0.5">
              <span>Rate</span>
              <span className="text-right">Taxable</span>
              <span className="text-right">VAT</span>
            </div>
            {data.taxBreakdown.map((line) => (
              <div key={line.ratePct} className="grid grid-cols-3 font-mono">
                <span>{line.ratePct}%</span>
                <span className="text-right">{(line.taxableAmountCents / 100).toFixed(2)}</span>
                <span className="text-right">{(line.taxAmountCents / 100).toFixed(2)}</span>
              </div>
            ))}
          </div>
        );
      }

      case 'payments': {
        return (
          <div key={key} className={`pt-2 ${dividerClass} tabular-nums space-y-1`}>
            {data.paymentSplits.map((sp, i) => (
              <div key={`${sp.method}-${i}`}>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-600">{sp.label}</span>
                  <span className="font-mono font-medium">{fmt(sp.amountCents)}</span>
                </div>
                {cfg.showPaymentReference && sp.reference && (
                  <div className="flex justify-between text-[10px] text-slate-500 font-mono">
                    <span>Ref</span>
                    <span>{sp.reference}</span>
                  </div>
                )}
              </div>
            ))}
            {data.cashTenderedCents > 0 && (
              <>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-600">{labels.received}</span>
                  <span className="font-mono">{fmt(data.cashTenderedCents)}</span>
                </div>
                <div className="flex justify-between gap-2 font-semibold">
                  <span>{labels.change}</span>
                  <span className="font-mono">{fmt(data.changeDueCents)}</span>
                </div>
              </>
            )}
            {data.balanceDueCents > 0 && (
              <div className="flex justify-between gap-2 text-amber-800 font-semibold">
                <span>{labels.balance}</span>
                <span className="font-mono">{fmt(data.balanceDueCents)}</span>
              </div>
            )}
            {data.isRefund && data.refundReason && (
              <p className="text-[10px] text-rose-800 pt-1">
                <strong>Reason:</strong> {data.refundReason}
              </p>
            )}
            {data.note && (
              <p className="text-[10px] text-slate-600 pt-1">
                <strong>Note:</strong> {data.note}
              </p>
            )}
          </div>
        );
      }

      case 'fiscal': {
        if (!cfg.showKraEtims || (!data.kraPin && !data.kraInvoiceNo && !data.kraControlCode)) return null;
        return (
          <div key={key} className={`pt-2 ${dividerClass} font-mono text-[10px] space-y-0.5`}>
            {data.kraPin && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Tax / KRA PIN</span>
                <span>{data.kraPin}</span>
              </div>
            )}
            {data.kraInvoiceNo && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">eTIMS Invoice</span>
                <span>{data.kraInvoiceNo}</span>
              </div>
            )}
            {data.kraControlCode && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">CU Serial</span>
                <span>{data.kraControlCode}</span>
              </div>
            )}
          </div>
        );
      }

      case 'qr_code': {
        if (cfg.qrPosition === 'hidden' && !cfg.showBarcode) return null;
        if (cfg.qrPosition === 'header_right' && isTwoColHeader && !cfg.showBarcode) return null;

        if (cfg.qrPosition === 'bottom_split') {
          return (
            <div key={key} className={`pt-2.5 ${dividerClass} flex items-center justify-between gap-3`}>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-semibold text-[10px]">{labels.verifyPrompt}</p>
                <p className="font-mono text-[9px] text-slate-500 break-all">{data.receiptNo}</p>
                {cfg.showBarcode && !compactPreview && (
                  <div className="pt-1">
                    <BarcodeSvg value={data.receiptNo} height={28} showText={false} />
                  </div>
                )}
              </div>
              <ReceiptQrCode value={qrPayload} size={compactPreview ? 46 : is58 ? 58 : 74} />
            </div>
          );
        }

        return (
          <div key={key} className={`pt-2.5 ${dividerClass} text-center space-y-2`}>
            {cfg.qrPosition !== 'hidden' && cfg.qrPosition !== 'header_right' && (
              <div className="flex flex-col items-center gap-1">
                <ReceiptQrCode value={qrPayload} size={compactPreview ? 48 : is58 ? 64 : isA4 ? 92 : 80} />
                <p className="text-[9px] text-slate-500">{labels.verifyPrompt}</p>
              </div>
            )}
            {cfg.showBarcode && !compactPreview && (
              <div className="flex justify-center pt-1">
                <BarcodeSvg value={data.receiptNo} height={30} showText={true} />
              </div>
            )}
          </div>
        );
      }

      case 'policy': {
        if (!cfg.returnPolicy?.trim()) return null;
        return (
          <div key={key} className={`pt-2 ${dividerClass} text-[10px] text-slate-600 text-center`}>
            <p className="font-semibold text-slate-700 mb-0.5">{labels.returnPolicyHeading}</p>
            <p>{cfg.returnPolicy}</p>
          </div>
        );
      }

      case 'footer': {
        return (
          <div key={key} className={`pt-2 ${dividerClass} text-center space-y-1`}>
            {cfg.customMessage && (
              <p className="text-[10px] italic text-slate-600">{cfg.customMessage}</p>
            )}
            {cfg.thankYouMessage && (
              <p className="font-semibold text-[11px]" style={{ color: accent }}>
                {cfg.thankYouMessage}
              </p>
            )}
            {cfg.footerText && (
              <p className="text-[9.5px] text-slate-500">{cfg.footerText}</p>
            )}
          </div>
        );
      }

      default:
        return null;
    }
  };

  const orderedSections = cfg.sectionOrder && cfg.sectionOrder.length > 0
    ? cfg.sectionOrder
    : ['header', 'meta', 'customer', 'items', 'totals', 'tax_breakdown', 'payments', 'fiscal', 'qr_code', 'policy', 'footer'] as ReceiptSectionKey[];

  return (
    <div
      className={`${widthClass} ${padClass} ${shellClass} ${fontClass} ${textSizeClass} ${spacingClass} mx-auto rounded-sm ${className}`}
      data-receipt-paper={paper}
      data-receipt-preset={preset}
    >
      {orderedSections.map((sectionKey) => renderSection(sectionKey))}
    </div>
  );
}
