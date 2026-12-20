import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Eye,
  EyeOff,
  ImagePlus,
  Printer,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  buildDefaultTemplateRecord,
  buildSampleReceiptData,
  getReceiptPreset,
  RECEIPT_PRESETS,
  SECTION_LABELS,
} from '../../../shared/receiptTemplates.ts';
import type {
  ReceiptDeliveryRecord,
  ReceiptPaperSize,
  ReceiptPrintLogRecord,
  ReceiptSectionKey,
  ReceiptTemplateConfig,
  ReceiptTemplatePresetId,
  ReceiptTemplateRecord,
} from '../../../shared/receiptTypes.ts';
import type { BranchRecord, TenantRecord } from '../../../shared/types.ts';
import { encodeEscPosFromTemplate } from '../../../shared/escpos.ts';
import { formatReceiptDate } from '../../../shared/receiptTemplates.ts';
import {
  convertLogoToEscPosRaster,
  createReceiptTemplate,
  deleteReceiptTemplate,
  fetchReceiptDeliveries,
  fetchReceiptPrintLogs,
  fetchReceiptTemplates,
  updateReceiptTemplate,
} from '../../lib/receiptClient.ts';
import { getAssignedPrinter, sendRawBytesToDevice } from '../../lib/hardwareManager.ts';
import { makeSafeId } from '../../../shared/validation.ts';
import {
  btnPrimaryClass,
  btnSecondaryClass,
  inputClass,
  labelClass,
  Panel,
} from '../UiPrimitives.tsx';
import { ReceiptRenderer } from './ReceiptRenderer.tsx';

interface ReceiptDesignerViewProps {
  tenant: TenantRecord;
  branches: BranchRecord[];
  canManage: boolean;
}

type DesignerTab = 'library' | 'designer' | 'history';
type SampleVariant = 'standard' | 'long' | 'split_discount' | 'refund';

export function ReceiptDesignerView({
  tenant,
  branches,
  canManage,
}: ReceiptDesignerViewProps) {
  const [subTab, setSubTab] = useState<DesignerTab>('designer');
  const [templates, setTemplates] = useState<ReceiptTemplateRecord[]>(() => [
    buildDefaultTemplateRecord(tenant.id, 'premium_retail'),
  ]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [draft, setDraft] = useState<ReceiptTemplateRecord>(() =>
    buildDefaultTemplateRecord(tenant.id, 'premium_retail'),
  );
  const [sampleVariant, setSampleVariant] = useState<SampleVariant>('standard');
  const [previewPaper, setPreviewPaper] = useState<ReceiptPaperSize>('80mm');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [printLogs, setPrintLogs] = useState<ReceiptPrintLogRecord[]>([]);
  const [deliveries, setDeliveries] = useState<ReceiptDeliveryRecord[]>([]);

  const loadAll = async () => {
    setLoading(true);
    const res = await fetchReceiptTemplates(tenant.id);
    setTemplates(res.templates);
    setMigrationRequired(res.migrationRequired);
    const initial = res.templates.find((t) => t.isDefault) || res.templates[0];
    if (initial) {
      setSelectedId(initial.id);
      setDraft(initial);
      setPreviewPaper(initial.paperSize);
    }
    setLoading(false);
  };

  useEffect(() => {
    void loadAll();
  }, [tenant.id]);

  useEffect(() => {
    if (subTab !== 'history') return;
    Promise.all([
      fetchReceiptPrintLogs(tenant.id),
      fetchReceiptDeliveries(tenant.id),
    ]).then(([logs, dlv]) => {
      setPrintLogs(logs);
      setDeliveries(dlv);
    });
  }, [subTab, tenant.id]);

  const sampleBranch = useMemo(
    () => branches.find((b) => b.id === draft.branchId) || branches[0],
    [branches, draft.branchId],
  );

  const sampleData = useMemo(
    () => buildSampleReceiptData(tenant, sampleVariant, sampleBranch),
    [tenant, sampleVariant, sampleBranch],
  );

  const updateConfig = <K extends keyof ReceiptTemplateConfig>(
    key: K,
    value: ReceiptTemplateConfig[K],
  ) => {
    setDraft((prev) => ({
      ...prev,
      config: { ...prev.config, [key]: value },
    }));
  };

  const toggleSection = (key: ReceiptSectionKey) => {
    setDraft((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        visibleSections: {
          ...prev.config.visibleSections,
          [key]: prev.config.visibleSections[key] === false,
        },
      },
    }));
  };

  const moveSection = (key: ReceiptSectionKey, dir: -1 | 1) => {
    setDraft((prev) => {
      const order = [...prev.config.sectionOrder];
      const idx = order.indexOf(key);
      const next = idx + dir;
      if (idx < 0 || next < 0 || next >= order.length) return prev;
      [order[idx], order[next]] = [order[next], order[idx]];
      return { ...prev, config: { ...prev.config, sectionOrder: order } };
    });
  };

  const applyPreset = (presetId: ReceiptTemplatePresetId) => {
    const preset = getReceiptPreset(presetId);
    setDraft((prev) => ({
      ...prev,
      presetId,
      paperSize: preset.recommendedPaper,
      config: {
        ...preset.config,
        // Keep user's saved branding text & logo when switching layout presets
        businessName: prev.config.businessName,
        businessAddress: prev.config.businessAddress,
        businessPhone: prev.config.businessPhone,
        businessEmail: prev.config.businessEmail,
        registrationDetails: prev.config.registrationDetails,
        sectionOrder: [...preset.config.sectionOrder],
        visibleSections: { ...preset.config.visibleSections },
      },
    }));
    setPreviewPaper(preset.recommendedPaper);
    setSubTab('designer');
    setFeedback({ tone: 'ok', text: `Loaded "${preset.name}" layout. Click Publish or Save Draft to keep changes.` });
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setFeedback({ tone: 'err', text: 'Select a valid PNG, JPEG, WebP, or SVG image.' });
      return;
    }
    if (file.size > 240_000) {
      setFeedback({ tone: 'err', text: 'Logo image must be under 240 KB for fast thermal & digital rendering.' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setDraft((prev) => ({
          ...prev,
          logoDataUrl: reader.result as string,
          config: { ...prev.config, showLogo: true },
        }));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async (publish: boolean) => {
    if (!canManage) return;
    setSaving(true);
    setFeedback(null);
    try {
      const isVirtual = draft.id.startsWith('default_');
      let saved: ReceiptTemplateRecord;
      if (isVirtual) {
        saved = await createReceiptTemplate(tenant.id, {
          name: draft.name,
          branchId: draft.branchId,
          presetId: draft.presetId,
          paperSize: draft.paperSize,
          config: draft.config,
          logoDataUrl: draft.logoDataUrl ?? null,
          isDefault: !draft.branchId,
          isPublished: publish,
        });
      } else {
        saved = await updateReceiptTemplate(tenant.id, draft.id, {
          name: draft.name,
          branchId: draft.branchId,
          presetId: draft.presetId,
          paperSize: draft.paperSize,
          config: draft.config,
          logoDataUrl: draft.logoDataUrl ?? null,
          isDefault: publish && !draft.branchId ? true : draft.isDefault,
          isPublished: publish,
        });
      }
      await loadAll();
      setSelectedId(saved.id);
      setDraft(saved);
      setFeedback({
        tone: 'ok',
        text: publish
          ? `Published "${saved.name}" (v${saved.version}). Active for ${saved.branchId ? 'selected branch' : 'all branches'}.`
          : `Saved draft "${saved.name}".`,
      });
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to save template.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async () => {
    if (!canManage) return;
    setSaving(true);
    try {
      const copy = await createReceiptTemplate(tenant.id, {
        name: `${draft.name} Copy`.slice(0, 80),
        branchId: draft.branchId,
        presetId: draft.presetId,
        paperSize: draft.paperSize,
        config: draft.config,
        logoDataUrl: draft.logoDataUrl ?? null,
        isDefault: false,
        isPublished: false,
      });
      await loadAll();
      setSelectedId(copy.id);
      setDraft(copy);
      setFeedback({ tone: 'ok', text: `Created duplicate "${copy.name}".` });
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to duplicate template.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreDefault = () => {
    const preset = getReceiptPreset(draft.presetId);
    setDraft((prev) => ({
      ...prev,
      paperSize: preset.recommendedPaper,
      config: {
        ...preset.config,
        sectionOrder: [...preset.config.sectionOrder],
        visibleSections: { ...preset.config.visibleSections },
      },
    }));
    setPreviewPaper(preset.recommendedPaper);
    setFeedback({ tone: 'ok', text: `Restored "${preset.name}" defaults in preview. Save or Publish to persist.` });
  };

  const handleDelete = async () => {
    if (!canManage || draft.id.startsWith('default_') || draft.isDefault) return;
    setSaving(true);
    try {
      await deleteReceiptTemplate(tenant.id, draft.id);
      setFeedback({ tone: 'ok', text: `Deleted "${draft.name}".` });
      await loadAll();
    } catch (err) {
      setFeedback({ tone: 'err', text: err instanceof Error ? err.message : 'Unable to delete template.' });
    } finally {
      setSaving(false);
    }
  };

  const handleTestPrint = async () => {
    if (previewPaper === 'a4') {
      window.print();
      return;
    }
    const printer = getAssignedPrinter(tenant.id, 'receipt_printer', draft.branchId || undefined);
    if (!printer || printer.connectionType === 'system_print') {
      window.print();
      return;
    }
    setPrinting(true);
    try {
      const widthMm: 58 | 80 = previewPaper === '58mm' ? 58 : 80;
      const logoRaster =
        draft.config.showLogo && draft.logoDataUrl
          ? await convertLogoToEscPosRaster(draft.logoDataUrl, widthMm)
          : undefined;
      const bytes = encodeEscPosFromTemplate(
        {
          ...sampleData,
          dateText: formatReceiptDate(sampleData.dateIso, draft.config.dateFormat),
        },
        {
          paperWidthMm: widthMm,
          headerAlignment: draft.config.headerAlignment,
          receiptTitle: draft.config.receiptTitle,
          refundTitle: draft.config.refundTitle,
          businessNameOverride: draft.config.businessName,
          tagline: draft.config.tagline,
          businessAddress: draft.config.businessAddress,
          businessPhone: draft.config.businessPhone,
          businessEmail: draft.config.businessEmail,
          registrationDetails: draft.config.registrationDetails,
          headerText: draft.config.headerText,
          footerText: draft.config.footerText,
          thankYouMessage: draft.config.thankYouMessage,
          returnPolicy: draft.config.returnPolicy,
          customMessage: draft.config.customMessage,
          qrPosition: draft.config.qrPosition,
          showLogo: draft.config.showLogo,
          showBranchInfo: draft.config.showBranchInfo,
          showCashierInfo: draft.config.showCashierInfo,
          showTerminalInfo: draft.config.showTerminalInfo,
          showCustomerInfo: draft.config.showCustomerInfo,
          showSku: draft.config.showSku,
          showUnitPrice: draft.config.showUnitPrice,
          showLineDiscount: draft.config.showLineDiscount,
          showPaymentReference: draft.config.showPaymentReference,
          showBarcode: draft.config.showBarcode,
          showKraEtims: draft.config.showKraEtims,
          sectionOrder: draft.config.sectionOrder,
          visibleSections: draft.config.visibleSections,
          cut: draft.config.cutPaper,
          logoRaster,
        },
      );
      const res = await sendRawBytesToDevice(printer, bytes, {
        jobId: makeSafeId('tpltest'),
        kind: 'test_page',
        receiptNo: 'PREVIEW',
        queueOnFailure: false,
      });
      setFeedback({
        tone: res.ok ? 'ok' : 'err',
        text: res.ok
          ? `Sent sample receipt to ${printer.name} (${widthMm}mm).`
          : `Printer error: ${res.error || 'Could not reach printer.'}`,
      });
    } finally {
      setPrinting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {([
            ['designer', 'Receipt Designer'],
            ['library', 'Template Library (9)'],
            ['history', 'Print & Delivery Log'],
          ] as Array<[DesignerTab, string]>).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                subTab === key
                  ? 'bg-white dark:bg-[#1C2A3B] text-[#14263D] dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Select saved template"
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            value={selectedId}
            onChange={(e) => {
              const found = templates.find((t) => t.id === e.target.value);
              if (found) {
                setSelectedId(found.id);
                setDraft(found);
                setPreviewPaper(found.paperSize);
              }
            }}
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.branchId ? ` · ${branches.find((b) => b.id === t.branchId)?.name || 'Branch'}` : ' · Global'}
                {t.isPublished ? ' (Published)' : ' (Draft)'}
              </option>
            ))}
          </select>

          <button type="button" onClick={() => void handleTestPrint()} disabled={printing} className={btnSecondaryClass}>
            <Printer className="w-3.5 h-3.5" />
            {printing ? 'Printing...' : 'Test Print'}
          </button>

          {canManage && (
            <>
              <button type="button" onClick={() => void handleSave(false)} disabled={saving} className={btnSecondaryClass}>
                <Save className="w-3.5 h-3.5" />
                Save Draft
              </button>
              <button type="button" onClick={() => void handleSave(true)} disabled={saving} className={btnPrimaryClass}>
                <Check className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Publish'}
              </button>
            </>
          )}
        </div>
      </div>

      {migrationRequired && (
        <div className="px-4 py-2.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200">
          Preview works immediately using built-in templates. Run <code>supabase/migrations/005_receipt_system.sql</code> in Supabase SQL Editor to persist custom templates, print logs, and delivery history.
        </div>
      )}

      {!canManage && (
        <div className="px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-600 dark:text-slate-300">
          View-only mode: only the business owner or administrator can edit and publish receipt templates.
        </div>
      )}

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-xs ${
            feedback.tone === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200'
              : feedback.tone === 'warn'
                ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200'
                : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Template Library */}
      {subTab === 'library' && (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-5">
          {RECEIPT_PRESETS.map((preset) => {
            const tempRecord: ReceiptTemplateRecord = {
              id: `lib_${preset.id}`,
              tenantId: tenant.id,
              branchId: null,
              name: preset.name,
              presetId: preset.id,
              paperSize: preset.recommendedPaper,
              config: preset.config,
              logoDataUrl: draft.logoDataUrl,
              isDefault: false,
              isPublished: true,
              version: 1,
            };
            const isActive = draft.presetId === preset.id;
            return (
              <div
                key={preset.id}
                className={`rounded-xl border bg-white dark:bg-[#1C2A3B] p-4 flex flex-col gap-3 ${
                  isActive
                    ? 'border-[#14263D] dark:border-[#E87935] ring-1 ring-[#14263D]/20'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#14263D] dark:text-white">{preset.name}</h3>
                    <p className="text-[11px] text-slate-500">
                      {preset.category} · {preset.recommendedPaper.toUpperCase()}
                    </p>
                  </div>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{preset.description}</p>
                <div className="bg-slate-100 dark:bg-slate-900 rounded-lg p-3 h-52 overflow-hidden flex items-start justify-center border border-slate-200 dark:border-slate-800">
                  <div className="w-[240px] origin-top scale-[0.72]">
                    <ReceiptRenderer
                      template={tempRecord}
                      data={buildSampleReceiptData(tenant, 'standard', sampleBranch)}
                      paperSizeOverride="80mm"
                      compactPreview={true}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!canManage}
                  onClick={() => applyPreset(preset.id)}
                  className={isActive ? btnPrimaryClass : btnSecondaryClass}
                >
                  {isActive ? 'Selected Layout' : 'Use This Layout'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Live Visual Editor + Sticky Live Preview */}
      {subTab === 'designer' && (
        <div className="grid xl:grid-cols-[minmax(0,1.05fr)_minmax(360px,0.95fr)] gap-6 items-start">
          {/* Controls Column */}
          <div className="space-y-5">
            <Panel title="Template Identity & Branch Scope" subtitle="Create a global default or override a single branch.">
              <div className="grid sm:grid-cols-2 gap-3.5">
                <div>
                  <label className={labelClass}>Template Name</label>
                  <input
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </div>
                <div>
                  <label className={labelClass}>Apply To</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.branchId || ''}
                    onChange={(e) => setDraft({ ...draft, branchId: e.target.value || null })}
                  >
                    <option value="">All Branches (Global Default)</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Layout Preset</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.presetId}
                    onChange={(e) => applyPreset(e.target.value as ReceiptTemplatePresetId)}
                  >
                    {RECEIPT_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.category})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Paper Size</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.paperSize}
                    onChange={(e) => {
                      const next = e.target.value as ReceiptPaperSize;
                      setDraft({ ...draft, paperSize: next });
                      setPreviewPaper(next);
                    }}
                  >
                    <option value="58mm">58mm Thermal Roll</option>
                    <option value="80mm">80mm Thermal Roll</option>
                    <option value="a4">A4 Tax Invoice / PDF</option>
                  </select>
                </div>
              </div>
              {canManage && (
                <div className="flex flex-wrap gap-2 mt-4 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <button type="button" onClick={() => void handleDuplicate()} disabled={saving} className={btnSecondaryClass}>
                    <Copy className="w-3.5 h-3.5" /> Duplicate
                  </button>
                  <button type="button" onClick={handleRestoreDefault} className={btnSecondaryClass}>
                    <RotateCcw className="w-3.5 h-3.5" /> Restore Default
                  </button>
                  {!draft.id.startsWith('default_') && !draft.isDefault && (
                    <button type="button" onClick={() => void handleDelete()} className={btnSecondaryClass}>
                      <Trash2 className="w-3.5 h-3.5 text-rose-600" /> Delete
                    </button>
                  )}
                </div>
              )}
            </Panel>

            <Panel title="Branding, Logo & Business Details" subtitle="Leave blank to inherit from your business or branch record.">
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="w-20 h-16 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center bg-slate-50 dark:bg-slate-900 overflow-hidden">
                    {draft.logoDataUrl ? (
                      <img src={draft.logoDataUrl} alt="Logo" className="max-w-full max-h-full object-contain" />
                    ) : (
                      <ImagePlus className="w-5 h-5 text-slate-400" />
                    )}
                  </div>
                  <div className="flex-1 min-w-[200px] space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className={`${btnSecondaryClass} cursor-pointer ${!canManage ? 'opacity-50 pointer-events-none' : ''}`}>
                        <Upload className="w-3.5 h-3.5" />
                        Upload Logo
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/svg+xml"
                          className="hidden"
                          onChange={handleLogoUpload}
                          disabled={!canManage}
                        />
                      </label>
                      {draft.logoDataUrl && canManage && (
                        <button
                          type="button"
                          onClick={() => setDraft((p) => ({ ...p, logoDataUrl: null }))}
                          className="text-xs text-rose-600 hover:underline"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        disabled={!canManage}
                        className={inputClass}
                        value={draft.config.logoPosition}
                        onChange={(e) => updateConfig('logoPosition', e.target.value as ReceiptTemplateConfig['logoPosition'])}
                      >
                        <option value="top_center">Top Center</option>
                        <option value="top_left">Top Left</option>
                        <option value="top_right">Top Right</option>
                      </select>
                      <input
                        disabled={!canManage}
                        type="range"
                        min={48}
                        max={160}
                        value={draft.config.logoWidthPx}
                        onChange={(e) => updateConfig('logoWidthPx', Number(e.target.value))}
                        aria-label="Logo width"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelClass}>Business Name Override</label>
                    <input
                      disabled={!canManage}
                      className={inputClass}
                      placeholder={tenant.name}
                      value={draft.config.businessName}
                      onChange={(e) => updateConfig('businessName', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Tagline (optional)</label>
                    <input
                      disabled={!canManage}
                      className={inputClass}
                      placeholder="Quality every day"
                      value={draft.config.tagline}
                      onChange={(e) => updateConfig('tagline', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Business Address</label>
                    <input
                      disabled={!canManage}
                      className={inputClass}
                      value={draft.config.businessAddress}
                      onChange={(e) => updateConfig('businessAddress', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Phone Number</label>
                    <input
                      disabled={!canManage}
                      className={inputClass}
                      value={draft.config.businessPhone}
                      onChange={(e) => updateConfig('businessPhone', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Email Address</label>
                    <input
                      disabled={!canManage}
                      className={inputClass}
                      value={draft.config.businessEmail}
                      onChange={(e) => updateConfig('businessEmail', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={labelClass}>Registration / License Details</label>
                    <input
                      disabled={!canManage}
                      className={inputClass}
                      placeholder="Reg No. / Pharmacy License"
                      value={draft.config.registrationDetails}
                      onChange={(e) => updateConfig('registrationDetails', e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </Panel>

            <Panel title="Typography, Layout & Localization" subtitle="Fine-tune fonts, spacing, alignment, QR placement, and formatting.">
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className={labelClass}>Font Family</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.fontFamily}
                    onChange={(e) => updateConfig('fontFamily', e.target.value as ReceiptTemplateConfig['fontFamily'])}
                  >
                    <option value="sans">Sans (Modern)</option>
                    <option value="serif">Serif (Editorial)</option>
                    <option value="mono">Monospace (Thermal)</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Font Size</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.fontSize}
                    onChange={(e) => updateConfig('fontSize', e.target.value as ReceiptTemplateConfig['fontSize'])}
                  >
                    <option value="compact">Compact</option>
                    <option value="standard">Standard</option>
                    <option value="large">Large</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Header Alignment</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.headerAlignment}
                    onChange={(e) => updateConfig('headerAlignment', e.target.value as ReceiptTemplateConfig['headerAlignment'])}
                  >
                    <option value="center">Center</option>
                    <option value="left">Left</option>
                    <option value="right">Right</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Line Spacing</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.lineSpacing}
                    onChange={(e) => updateConfig('lineSpacing', e.target.value as ReceiptTemplateConfig['lineSpacing'])}
                  >
                    <option value="tight">Tight</option>
                    <option value="normal">Normal</option>
                    <option value="relaxed">Relaxed</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>QR Code Position</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.qrPosition}
                    onChange={(e) => updateConfig('qrPosition', e.target.value as ReceiptTemplateConfig['qrPosition'])}
                  >
                    <option value="bottom_center">Bottom Center</option>
                    <option value="bottom_split">Bottom Split with Barcode</option>
                    <option value="header_right">Header Right (A4/Corp)</option>
                    <option value="hidden">Hidden</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Accent Color</label>
                  <input
                    disabled={!canManage}
                    type="color"
                    className="h-9 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1"
                    value={draft.config.accentColor}
                    onChange={(e) => updateConfig('accentColor', e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelClass}>Language</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.language}
                    onChange={(e) => updateConfig('language', e.target.value as ReceiptTemplateConfig['language'])}
                  >
                    <option value="en">English</option>
                    <option value="sw">Kiswahili</option>
                    <option value="fr">Français</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Currency Format</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.currencyDisplay}
                    onChange={(e) => updateConfig('currencyDisplay', e.target.value as ReceiptTemplateConfig['currencyDisplay'])}
                  >
                    <option value="code">Code ({tenant.currency} 100.00)</option>
                    <option value="symbol">Symbol (KSh 100.00)</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Date Format</label>
                  <select
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.dateFormat}
                    onChange={(e) => updateConfig('dateFormat', e.target.value as ReceiptTemplateConfig['dateFormat'])}
                  >
                    <option value="dmy_12">DD MMM YYYY, 12-hr</option>
                    <option value="dmy_24">DD MMM YYYY, 24-hr</option>
                    <option value="iso">YYYY-MM-DD HH:mm</option>
                    <option value="mdy_12">MMM DD, YYYY, 12-hr</option>
                  </select>
                </div>
              </div>
              <div className="mt-3 grid sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>Receipt Numbering Format</label>
                  <input
                    disabled={!canManage}
                    className={`${inputClass} font-mono`}
                    value={draft.config.numberingFormat}
                    onChange={(e) => updateConfig('numberingFormat', e.target.value)}
                    placeholder="{BRANCH}-{YYYY}-{SEQ}"
                  />
                </div>
                <div className="flex items-end pb-1 gap-5 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      disabled={!canManage}
                      type="checkbox"
                      checked={draft.config.autoPrintOnSale}
                      onChange={(e) => updateConfig('autoPrintOnSale', e.target.checked)}
                    />
                    Auto-print after payment
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      disabled={!canManage}
                      type="checkbox"
                      checked={draft.config.cutPaper}
                      onChange={(e) => updateConfig('cutPaper', e.target.checked)}
                    />
                    Auto-cut paper
                  </label>
                </div>
              </div>
            </Panel>

            <Panel title="Titles, Messages & Return Policy" subtitle="Customize headings, footer text, and customer-facing policies.">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>Receipt Title</label>
                  <input
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.receiptTitle}
                    onChange={(e) => updateConfig('receiptTitle', e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelClass}>Thank-You Message</label>
                  <input
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.thankYouMessage}
                    onChange={(e) => updateConfig('thankYouMessage', e.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass}>Header Note</label>
                  <input
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.headerText}
                    onChange={(e) => updateConfig('headerText', e.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass}>Return & Exchange Policy</label>
                  <textarea
                    disabled={!canManage}
                    rows={2}
                    className={inputClass}
                    value={draft.config.returnPolicy}
                    onChange={(e) => updateConfig('returnPolicy', e.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass}>Footer Text</label>
                  <input
                    disabled={!canManage}
                    className={inputClass}
                    value={draft.config.footerText}
                    onChange={(e) => updateConfig('footerText', e.target.value)}
                  />
                </div>
              </div>
            </Panel>

            <Panel title="Section Order & Field Visibility" subtitle="Reorder receipt sections or toggle individual fields on and off.">
              <div className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-xs mb-4 pb-4 border-b border-slate-100 dark:border-slate-800">
                {([
                  ['showBranchInfo', 'Show branch name'],
                  ['showCashierInfo', 'Show cashier name'],
                  ['showTerminalInfo', 'Show terminal ID'],
                  ['showCustomerInfo', 'Show customer details'],
                  ['showSku', 'Show product SKU'],
                  ['showUnitPrice', 'Show unit prices'],
                  ['showLineDiscount', 'Show item discounts'],
                  ['showTaxRatePerItem', 'Show VAT rate per item'],
                  ['showPaymentReference', 'Show payment reference'],
                  ['showBarcode', 'Show Code 128 barcode'],
                  ['showKraEtims', 'Show KRA / eTIMS fiscal block'],
                ] as Array<[keyof ReceiptTemplateConfig, string]>).map(([field, label]) => (
                  <label key={field} className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      disabled={!canManage}
                      type="checkbox"
                      checked={Boolean(draft.config[field])}
                      onChange={(e) => updateConfig(field, e.target.checked)}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <div className="space-y-1.5">
                {draft.config.sectionOrder.map((key, idx) => {
                  const visible = draft.config.visibleSections[key] !== false;
                  return (
                    <div
                      key={key}
                      className={`flex items-center justify-between px-3 py-1.5 rounded-lg border text-xs ${
                        visible
                          ? 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                          : 'border-dashed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-400'
                      }`}
                    >
                      <span className="font-medium">{SECTION_LABELS[key]}</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={!canManage || idx === 0}
                          onClick={() => moveSection(key, -1)}
                          className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30"
                          aria-label={`Move ${SECTION_LABELS[key]} up`}
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={!canManage || idx === draft.config.sectionOrder.length - 1}
                          onClick={() => moveSection(key, 1)}
                          className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30"
                          aria-label={`Move ${SECTION_LABELS[key]} down`}
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={!canManage}
                          onClick={() => toggleSection(key)}
                          className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                          aria-label={`Toggle ${SECTION_LABELS[key]}`}
                        >
                          {visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>
          </div>

          {/* Sticky Live Preview Column */}
          <div className="xl:sticky xl:top-20 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                {(['58mm', '80mm', 'a4'] as ReceiptPaperSize[]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPreviewPaper(p)}
                    className={`px-2.5 py-1 text-[11px] font-mono rounded-md ${
                      previewPaper === p
                        ? 'bg-white dark:bg-[#1C2A3B] text-[#14263D] dark:text-white shadow-sm'
                        : 'text-slate-500'
                    }`}
                  >
                    {p.toUpperCase()}
                  </button>
                ))}
              </div>
              <select
                aria-label="Preview receipt scenario"
                className="px-2.5 py-1 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                value={sampleVariant}
                onChange={(e) => setSampleVariant(e.target.value as SampleVariant)}
              >
                <option value="standard">Standard Sale</option>
                <option value="long">Long Multi-Item (12 SKUs)</option>
                <option value="split_discount">Discount + Split Payment</option>
                <option value="refund">Refund Receipt</option>
              </select>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-200/70 dark:bg-slate-950 p-5 overflow-auto max-h-[78vh] print-receipt">
              {loading ? (
                <p className="text-xs text-slate-500 text-center py-12">Loading receipt design…</p>
              ) : (
                <ReceiptRenderer
                  template={draft}
                  data={sampleData}
                  paperSizeOverride={previewPaper}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Print & Delivery History */}
      {subTab === 'history' && (
        <div className="grid lg:grid-cols-2 gap-5">
          <Panel title="Print & Reprint History" subtitle="Every physical/PDF print job and reprint copy count.">
            {printLogs.length === 0 ? (
              <p className="text-xs text-slate-500">No print jobs recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs max-h-96 overflow-y-auto">
                {printLogs.map((log) => (
                  <div key={log.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div>
                      <p className="font-mono font-semibold">
                        {log.receiptNo} · Copy #{log.copyNumber}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {log.paperSize.toUpperCase()}
                        {log.printerName ? ` · ${log.printerName}` : ''} · {log.printedByName || 'Staff'}
                      </p>
                    </div>
                    <span className="text-[11px] font-medium uppercase text-slate-600 dark:text-slate-300">
                      {log.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel title="Digital Delivery History" subtitle="Email, SMS, WhatsApp, and verification link deliveries.">
            {deliveries.length === 0 ? (
              <p className="text-xs text-slate-500">No digital receipts sent yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs max-h-96 overflow-y-auto">
                {deliveries.map((d) => (
                  <div key={d.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono font-semibold truncate">
                        {d.receiptNo} · {d.channel.toUpperCase()}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">{d.recipient}</p>
                      {d.errorMessage && <p className="text-[10px] text-amber-700">{d.errorMessage}</p>}
                    </div>
                    <span className="text-[11px] font-medium uppercase text-slate-600 dark:text-slate-300">
                      {d.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
