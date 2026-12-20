import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileText,
  Mail,
  MessageSquare,
  Printer,
  Share2,
} from 'lucide-react';
import {
  buildReceiptRenderDataFromSale,
  formatReceiptDate,
} from '../../../shared/receiptTemplates.ts';
import type {
  ReceiptPaperSize,
  ReceiptTemplateRecord,
} from '../../../shared/receiptTypes.ts';
import type { BranchRecord, SaleRecord, TenantRecord } from '../../../shared/types.ts';
import { encodeEscPosFromTemplate } from '../../../shared/escpos.ts';
import {
  convertLogoToEscPosRaster,
  deliverDigitalReceipt,
  enqueueDigitalDelivery,
  fetchDigitalReceiptChannels,
  getEffectiveCachedTemplate,
  logReceiptPrintAttempt,
  requestReceiptVerificationToken,
  type DigitalChannelStatus,
} from '../../lib/receiptClient.ts';
import { getAssignedPrinter, sendRawBytesToDevice } from '../../lib/hardwareManager.ts';
import { downloadTextFile } from '../../lib/csvExport.ts';
import { makeSafeId } from '../../../shared/validation.ts';
import { btnPrimaryClass, btnSecondaryClass, inputClass, Modal } from '../UiPrimitives.tsx';
import { ReceiptRenderer } from './ReceiptRenderer.tsx';

interface ReceiptModalProps {
  open: boolean;
  onClose: () => void;
  tenant: TenantRecord;
  sale: SaleRecord;
  branch?: BranchRecord;
  terminalName?: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  note?: string;
  isReprint?: boolean;
  reprintCount?: number;
  templateOverride?: ReceiptTemplateRecord;
  autoPrintOnOpen?: boolean;
}

export function ReceiptModal({
  open,
  onClose,
  tenant,
  sale,
  branch,
  terminalName,
  customerName,
  customerEmail,
  customerPhone,
  note,
  isReprint = false,
  reprintCount,
  templateOverride,
  autoPrintOnOpen = false,
}: ReceiptModalProps) {
  const [template] = useState<ReceiptTemplateRecord>(
    () => templateOverride || getEffectiveCachedTemplate(tenant.id, sale.branchId),
  );
  const [paperSize, setPaperSize] = useState<ReceiptPaperSize>(template.paperSize || '80mm');
  const [verificationUrl, setVerificationUrl] = useState<string | undefined>(undefined);
  const [channels, setChannels] = useState<DigitalChannelStatus | null>(null);
  const [deliveryChannel, setDeliveryChannel] = useState<'email' | 'sms' | 'whatsapp'>('email');
  const [recipient, setRecipient] = useState(customerEmail || customerPhone || '');
  const [sending, setSending] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [waShareUrl, setWaShareUrl] = useState<string | null>(null);
  const autoPrintedSaleRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    fetchDigitalReceiptChannels().then(setChannels);
    requestReceiptVerificationToken(tenant.id, {
      saleId: sale.id,
      isRefund: false,
      offlineSale:
        sale.syncStatus === 'offline_queued'
          ? {
              receiptNo: sale.receiptNo,
              branchName: branch?.name,
              businessName: tenant.name,
              currency: tenant.currency,
              subtotalCents: sale.subtotalCents,
              discountCents: sale.discountCents,
              taxCents: sale.taxCents,
              totalCents: sale.totalCents,
              paymentMethod: sale.paymentMethod,
              paymentStatus: sale.paymentStatus,
              issuedAtIso: typeof sale.createdAt === 'string' ? sale.createdAt : new Date().toISOString(),
            }
          : undefined,
    }).then((res) => {
      if (res?.verificationUrl) setVerificationUrl(res.verificationUrl);
    });
  }, [open, tenant.id, sale.id]);

  const renderData = useMemo(
    () =>
      buildReceiptRenderDataFromSale(tenant, sale, {
        branch,
        terminalName,
        customerName,
        customerPhone,
        note,
        isReprint,
        reprintCount,
        verificationUrl,
      }),
    [tenant, sale, branch, terminalName, customerName, customerPhone, note, isReprint, reprintCount, verificationUrl],
  );

  const handlePrint = async (mode: 'thermal' | 'a4') => {
    const targetPaper: ReceiptPaperSize = mode === 'a4' ? 'a4' : paperSize === 'a4' ? '80mm' : paperSize;
    const printJobKey = `${sale.id}_${targetPaper}_${isReprint ? `reprint_${Date.now()}` : 'orig_1'}`;

    if (mode === 'a4') {
      setPaperSize('a4');
      setTimeout(() => {
        window.print();
        void logReceiptPrintAttempt(tenant.id, {
          branchId: sale.branchId,
          saleId: sale.id,
          receiptNo: sale.receiptNo,
          printJobKey,
          isReprint,
          paperSize: 'a4',
          printerName: 'Browser A4 / PDF',
          status: 'sent',
        });
      }, 60);
      return;
    }

    const printer = getAssignedPrinter(tenant.id, 'receipt_printer', sale.branchId, sale.terminalId);
    if (!printer || printer.connectionType === 'system_print') {
      window.print();
      const logRes = await logReceiptPrintAttempt(tenant.id, {
        branchId: sale.branchId,
        saleId: sale.id,
        receiptNo: sale.receiptNo,
        printJobKey,
        isReprint,
        paperSize: targetPaper,
        printerName: 'System Print',
        status: 'sent',
      });
      if (logRes.error) {
        setStatusMsg({ tone: 'err', text: logRes.error });
      } else {
        setStatusMsg({ tone: 'ok', text: `Opened browser print dialog (${targetPaper.toUpperCase()}).` });
      }
      return;
    }

    setPrinting(true);
    try {
      const widthMm: 58 | 80 = targetPaper === '58mm' ? 58 : 80;
      const logoRaster =
        template.config.showLogo && template.logoDataUrl
          ? await convertLogoToEscPosRaster(template.logoDataUrl, widthMm)
          : undefined;

      const bytes = encodeEscPosFromTemplate(
        {
          ...renderData,
          dateText: formatReceiptDate(renderData.dateIso, template.config.dateFormat),
        },
        {
          paperWidthMm: widthMm,
          headerAlignment: template.config.headerAlignment,
          receiptTitle: template.config.receiptTitle,
          refundTitle: template.config.refundTitle,
          businessNameOverride: template.config.businessName,
          tagline: template.config.tagline,
          businessAddress: template.config.businessAddress,
          businessPhone: template.config.businessPhone,
          businessEmail: template.config.businessEmail,
          registrationDetails: template.config.registrationDetails,
          headerText: template.config.headerText,
          footerText: template.config.footerText,
          thankYouMessage: template.config.thankYouMessage,
          returnPolicy: template.config.returnPolicy,
          customMessage: template.config.customMessage,
          qrPosition: template.config.qrPosition,
          showLogo: template.config.showLogo,
          showBranchInfo: template.config.showBranchInfo,
          showCashierInfo: template.config.showCashierInfo,
          showTerminalInfo: template.config.showTerminalInfo,
          showCustomerInfo: template.config.showCustomerInfo,
          showSku: template.config.showSku,
          showUnitPrice: template.config.showUnitPrice,
          showLineDiscount: template.config.showLineDiscount,
          showPaymentReference: template.config.showPaymentReference,
          showBarcode: template.config.showBarcode,
          showKraEtims: template.config.showKraEtims,
          sectionOrder: template.config.sectionOrder,
          visibleSections: template.config.visibleSections,
          cut: template.config.cutPaper,
          logoRaster,
        },
      );

      const res = await sendRawBytesToDevice(printer, bytes, {
        jobId: makeSafeId('rcptp'),
        kind: 'receipt',
        receiptNo: sale.receiptNo,
        queueOnFailure: true,
      });

      await logReceiptPrintAttempt(tenant.id, {
        branchId: sale.branchId,
        saleId: sale.id,
        receiptNo: sale.receiptNo,
        printJobKey,
        isReprint,
        paperSize: targetPaper,
        printerName: printer.name,
        status: res.ok ? 'sent' : res.queued ? 'queued' : 'failed',
        errorMessage: res.error,
      });

      if (res.ok) {
        setStatusMsg({
          tone: 'ok',
          text: `Printed ${sale.receiptNo} to ${printer.name} (${widthMm}mm).`,
        });
      } else {
        setStatusMsg({
          tone: res.queued ? 'warn' : 'err',
          text: res.queued
            ? `Printer offline — queued for safe retry (${res.error}).`
            : `Print failed: ${res.error}`,
        });
      }
    } finally {
      setPrinting(false);
    }
  };

  useEffect(() => {
    if (!open || !autoPrintOnOpen || !template.config.autoPrintOnSale) return;
    if (autoPrintedSaleRef.current === sale.id) return;
    autoPrintedSaleRef.current = sale.id;
    void handlePrint(template.paperSize === 'a4' ? 'a4' : 'thermal');
  }, [open, autoPrintOnOpen, sale.id]);

  const handleDeliver = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recipient.trim()) return;
    setSending(true);
    setWaShareUrl(null);
    setStatusMsg(null);
    const res = await deliverDigitalReceipt(tenant.id, {
      branchId: sale.branchId,
      saleId: sale.id,
      receiptNo: sale.receiptNo,
      channel: deliveryChannel,
      recipient: recipient.trim(),
      verificationUrl,
      note,
      returnPolicy: template.config.returnPolicy,
      thankYouMessage: template.config.thankYouMessage,
      accentColor: template.config.accentColor,
    });
    setSending(false);
    if (res.shareUrl) setWaShareUrl(res.shareUrl);
    if (res.ok) {
      setStatusMsg({ tone: 'ok', text: `Receipt sent via ${deliveryChannel.toUpperCase()} (${res.status}).` });
    } else if (res.status === 'queued') {
      enqueueDigitalDelivery({
        tenantId: tenant.id,
        branchId: sale.branchId,
        saleId: sale.id,
        receiptNo: sale.receiptNo,
        channel: deliveryChannel,
        recipient: recipient.trim(),
        verificationUrl,
        note,
        returnPolicy: template.config.returnPolicy,
        thankYouMessage: template.config.thankYouMessage,
        accentColor: template.config.accentColor,
      });
      setStatusMsg({ tone: 'warn', text: res.error || 'Queued offline for delivery when connected.' });
    } else {
      setStatusMsg({ tone: 'warn', text: res.error || `Could not send via ${deliveryChannel.toUpperCase()}.` });
    }
  };

  const handleDownloadTxt = () => {
    const lines = [
      tenant.name.toUpperCase(),
      ...(branch?.name ? [`Branch: ${branch.name}`] : []),
      `Receipt: ${sale.receiptNo}`,
      `Date: ${formatReceiptDate(renderData.dateIso, template.config.dateFormat)}`,
      `Cashier: ${sale.cashierName}`,
      '--------------------------------',
      ...sale.items.map(
        (i) => `${i.quantity}x ${i.name} @ ${(i.unitPriceCents / 100).toFixed(2)} = ${(i.lineTotalCents / 100).toFixed(2)}`,
      ),
      '--------------------------------',
      `Subtotal: ${(sale.subtotalCents / 100).toFixed(2)}`,
      `Discount: -${(sale.discountCents / 100).toFixed(2)}`,
      `VAT: ${(sale.taxCents / 100).toFixed(2)}`,
      `GRAND TOTAL: ${tenant.currency} ${(sale.totalCents / 100).toFixed(2)}`,
      ...(verificationUrl ? ['', `Verify: ${verificationUrl}`] : []),
    ];
    downloadTextFile(`${sale.receiptNo}.txt`, lines.join('\n'));
  };

  const handleCopyVerifyLink = async () => {
    if (!verificationUrl) return;
    try {
      await navigator.clipboard.writeText(verificationUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      setStatusMsg({ tone: 'warn', text: 'Clipboard unavailable.' });
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isReprint ? `Reprint Receipt · ${sale.receiptNo}` : `Receipt · ${sale.receiptNo}`}
      subtitle={`${template.name} · ${paperSize.toUpperCase()}`}
      maxWidth="max-w-4xl"
    >
      <div className="grid lg:grid-cols-[minmax(0,1fr)_280px] gap-5 items-start">
        <div className="bg-slate-100 dark:bg-slate-950 rounded-xl p-4 max-h-[68vh] overflow-auto border border-slate-200 dark:border-slate-800 print-receipt">
          <ReceiptRenderer
            template={template}
            data={renderData}
            paperSizeOverride={paperSize}
          />
        </div>

        <div className="space-y-4 no-print">
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Paper Format</p>
            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              {(['58mm', '80mm', 'a4'] as ReceiptPaperSize[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPaperSize(p)}
                  className={`py-1.5 text-[11px] font-mono rounded-md ${
                    paperSize === p
                      ? 'bg-white dark:bg-[#1C2A3B] text-[#14263D] dark:text-white shadow-sm'
                      : 'text-slate-500'
                  }`}
                >
                  {p.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <button
              type="button"
              disabled={printing}
              onClick={() => void handlePrint('thermal')}
              className={`${btnPrimaryClass} w-full`}
            >
              <Printer className="w-3.5 h-3.5" />
              {printing ? 'Printing...' : 'Print Thermal Receipt'}
            </button>
            <button
              type="button"
              onClick={() => void handlePrint('a4')}
              className={`${btnSecondaryClass} w-full`}
            >
              <FileText className="w-3.5 h-3.5" />
              Print A4 / Save PDF
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={handleDownloadTxt} className={btnSecondaryClass}>
                <Download className="w-3.5 h-3.5" />
                TXT
              </button>
              <button
                type="button"
                disabled={!verificationUrl}
                onClick={() => void handleCopyVerifyLink()}
                className={btnSecondaryClass}
              >
                {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedLink ? 'Copied' : 'Verify URL'}
              </button>
            </div>
          </div>

          {/* Digital Delivery */}
          <form onSubmit={handleDeliver} className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Send Digital Receipt</p>
            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-[11px]">
              {([
                ['email', Mail, 'Email'],
                ['sms', MessageSquare, 'SMS'],
                ['whatsapp', Share2, 'WA'],
              ] as const).map(([key, Icon, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setDeliveryChannel(key);
                    setWaShareUrl(null);
                  }}
                  className={`flex items-center justify-center gap-1 py-1.5 rounded-md font-medium ${
                    deliveryChannel === key
                      ? 'bg-white dark:bg-[#1C2A3B] text-[#14263D] dark:text-white shadow-sm'
                      : 'text-slate-500'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  {label}
                </button>
              ))}
            </div>
            <input
              className={inputClass}
              type={deliveryChannel === 'email' ? 'email' : 'tel'}
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder={deliveryChannel === 'email' ? 'customer@email.com' : '+254700000000'}
              required
            />
            {channels && !channels[deliveryChannel].configured && (
              <p className="text-[10px] text-amber-700 dark:text-amber-400">
                {deliveryChannel.toUpperCase()} provider is not configured on the server.
                {deliveryChannel === 'whatsapp' ? ' A direct WhatsApp share link will be generated.' : ''}
              </p>
            )}
            <button type="submit" disabled={sending} className={`${btnSecondaryClass} w-full`}>
              {sending ? 'Sending...' : `Send via ${deliveryChannel.toUpperCase()}`}
            </button>
            {waShareUrl && (
              <a
                href={waShareUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="block text-center text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
              >
                Open WhatsApp Share Link
              </a>
            )}
          </form>

          {statusMsg && (
            <div
              className={`p-2.5 rounded-lg border text-[11px] ${
                statusMsg.tone === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200'
                  : statusMsg.tone === 'warn'
                    ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200'
                    : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200'
              }`}
            >
              {statusMsg.text}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
