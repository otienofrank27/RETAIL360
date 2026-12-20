import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Barcode,
  Bluetooth,
  Check,
  Copy,
  ExternalLink,
  HardDrive,
  Info,
  KeyRound,
  ListChecks,
  Monitor,
  Plug,
  PlugZap,
  Printer,
  RefreshCw,
  RotateCcw,
  Star,
  Tag,
  Trash2,
  Usb,
  Wifi,
  X,
} from 'lucide-react';
import { formatMoney } from '../../../shared/money.ts';
import {
  encodeEscPosTestPage,
  encodeTsplLabel,
  encodeZplLabel,
  type HardwareDeviceKind,
  type HardwareProtocol,
  type HardwareStatus,
} from '../../../shared/escpos.ts';
import { makeSafeId } from '../../../shared/validation.ts';
import type { ManagerOverrideRecord, ProductRecord, TenantRecord } from '../../../shared/types.ts';
import type { TenantWorkspaceData } from '../../lib/dataService.ts';
import { useBarcodeScanner, type ScannedBarcodeEvent } from '../../lib/barcodeScanner.ts';
import { publishCustomerDisplay } from '../../lib/customerDisplay.ts';
import {
  appendHardwareActivity,
  detectBrowserCapabilities,
  disconnectDevice,
  fetchServerHardwareCapabilities,
  isDeviceHandleLive,
  loadHardwareActivity,
  loadPrintQueue,
  loadRegisteredDevices,
  pairWebBluetoothDevice,
  pairWebSerialDevice,
  pairWebUsbDevice,
  reconnectDevice,
  removePrintJob,
  retryQueuedPrintJob,
  saveRegisteredDevices,
  sendPoleDisplayMessage,
  sendRawBytesToDevice,
  triggerCashDrawerPulse,
  type HardwareActivityEntry,
  type QueuedPrintJob,
  type RegisteredHardwareDevice,
} from '../../lib/hardwareManager.ts';
import { BarcodeSvg } from '../BarcodeSvg.tsx';
import { ManagerOverrideModal } from '../ManagerOverrideModal.tsx';
import {
  btnDangerClass,
  btnPrimaryClass,
  btnSecondaryClass,
  EmptyState,
  inputClass,
  labelClass,
  Modal,
  Panel,
} from '../UiPrimitives.tsx';

type HardwareSubTab = 'devices' | 'queue' | 'tests' | 'activity' | 'setup';

interface HardwareDevicesViewProps {
  tenant: TenantRecord;
  workspace: TenantWorkspaceData;
}

const KIND_LABELS: Record<HardwareDeviceKind, string> = {
  receipt_printer: 'Receipt Printer',
  label_printer: 'Label Printer',
  cash_drawer: 'Cash Drawer',
  barcode_scanner: 'Barcode Scanner',
  customer_display: 'Customer Display',
};

const CONNECTION_LABELS: Record<RegisteredHardwareDevice['connectionType'], string> = {
  webusb: 'USB (WebUSB)',
  webserial: 'Serial / COM (Web Serial)',
  webbluetooth: 'Bluetooth (BLE GATT)',
  network_tcp: 'LAN / Wi-Fi (TCP 9100)',
  hid_keyboard: 'HID Keyboard-Wedge',
  secondary_screen: 'Second Screen Display',
  system_print: 'System Print Dialog',
};

const STATUS_STYLE: Record<HardwareStatus, { label: string; cls: string }> = {
  connected: { label: 'Connected', cls: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/50 dark:border-emerald-800' },
  ready: { label: 'Ready', cls: 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/50 dark:border-emerald-800' },
  connecting: { label: 'Connecting', cls: 'text-sky-700 bg-sky-50 border-sky-200 dark:text-sky-300 dark:bg-sky-950/50 dark:border-sky-800' },
  paper_near_end: { label: 'Paper Low', cls: 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/50 dark:border-amber-800' },
  paper_out: { label: 'Paper Out', cls: 'text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/50 dark:border-rose-800' },
  error: { label: 'Error', cls: 'text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/50 dark:border-rose-800' },
  disconnected: { label: 'Disconnected', cls: 'text-slate-600 bg-slate-100 border-slate-200 dark:text-slate-300 dark:bg-slate-800 dark:border-slate-700' },
  unverified: { label: 'Not Probed', cls: 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/50 dark:border-amber-800' },
};

const LABEL_SIZES: Array<RegisteredHardwareDevice['labelSize']> = ['40x30', '50x30', '58x40', '100x50'];

function parseLabelDimensions(size: RegisteredHardwareDevice['labelSize']): { widthMm: number; heightMm: number } {
  const [w, h] = size.split('x').map(Number);
  return { widthMm: w || 50, heightMm: h || 30 };
}

export function HardwareDevicesView({ tenant, workspace }: HardwareDevicesViewProps) {
  const [subTab, setSubTab] = useState<HardwareSubTab>('devices');
  const [devices, setDevices] = useState<RegisteredHardwareDevice[]>(() => loadRegisteredDevices(tenant.id));
  const [queue, setQueue] = useState<QueuedPrintJob[]>(() => loadPrintQueue(tenant.id));
  const [activity, setActivity] = useState<HardwareActivityEntry[]>(() => loadHardwareActivity(tenant.id));
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  const browserCaps = useMemo(() => detectBrowserCapabilities(), []);
  const [serverCaps, setServerCaps] = useState<{
    networkTcpBridge: boolean;
    allowedPorts: number[];
    deploymentNote: string;
  } | null>(null);

  // Pair / Add modals
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [pairKind, setPairKind] = useState<HardwareDeviceKind>('receipt_printer');
  const [pairProtocol, setPairProtocol] = useState<HardwareProtocol>('escpos');
  const [pairBranchId, setPairBranchId] = useState(workspace.branches[0]?.id || 'default');
  const [pairTerminalId, setPairTerminalId] = useState('');
  const [pairBaud, setPairBaud] = useState(9600);
  const [lanName, setLanName] = useState('');
  const [lanHost, setLanHost] = useState('192.168.1.');
  const [lanPort, setLanPort] = useState('9100');
  const [lanPaperWidth, setLanPaperWidth] = useState<58 | 80>(80);
  const [addMode, setAddMode] = useState<'usb' | 'serial' | 'bluetooth' | 'lan' | 'hid' | 'display' | 'system'>('usb');
  const [pairingBusy, setPairingBusy] = useState(false);

  // Tests state
  const [lastScan, setLastScan] = useState<(ScannedBarcodeEvent & { matchedProduct?: ProductRecord }) | null>(null);
  const [drawerModalDevice, setDrawerModalDevice] = useState<RegisteredHardwareDevice | null>(null);
  const [labelProductId, setLabelProductId] = useState(workspace.products[0]?.id || '');
  const [labelSize, setLabelSize] = useState<RegisteredHardwareDevice['labelSize']>('50x30');
  const [labelCopies, setLabelCopies] = useState(1);
  const [labelFormat, setLabelFormat] = useState<'sheet' | 'tspl' | 'zpl'>('sheet');
  const [labelDeviceId, setLabelDeviceId] = useState('');
  const [labelBatch, setLabelBatch] = useState('');
  const [displayCopied, setDisplayCopied] = useState(false);
  const [testDisplayMsg, setTestDisplayMsg] = useState('Welcome! Ready to serve you.');

  const refreshLocalState = useCallback(() => {
    setDevices(loadRegisteredDevices(tenant.id));
    setQueue(loadPrintQueue(tenant.id));
    setActivity(loadHardwareActivity(tenant.id));
  }, [tenant.id]);

  useEffect(() => {
    refreshLocalState();
    void fetchServerHardwareCapabilities().then(setServerCaps);
  }, [refreshLocalState]);

  const persistDevices = useCallback(
    (next: RegisteredHardwareDevice[]) => {
      setDevices(next);
      saveRegisteredDevices(tenant.id, next);
    },
    [tenant.id],
  );

  const handleDisconnectEvent = useCallback(
    (deviceId: string) => {
      const current = loadRegisteredDevices(tenant.id);
      const updated = current.map((d) =>
        d.id === deviceId ? { ...d, status: 'disconnected' as HardwareStatus, lastError: 'Device disconnected.' } : d,
      );
      persistDevices(updated);
      const hit = current.find((d) => d.id === deviceId);
      if (hit) {
        setActivity(
          appendHardwareActivity(tenant.id, {
            deviceId,
            deviceName: hit.name,
            event: 'DISCONNECTED',
            outcome: 'warn',
            detail: 'Physical connection dropped.',
          }),
        );
      }
    },
    [tenant.id, persistDevices],
  );

  useBarcodeScanner({
    enabled: subTab === 'tests' && !drawerModalDevice && !pairModalOpen,
    onScan: (evt) => {
      const needle = evt.value.toLowerCase();
      const matched = workspace.products.find(
        (p) => (p.barcode || '').toLowerCase() === needle || p.sku.toLowerCase() === needle,
      );
      setLastScan({ ...evt, matchedProduct: matched });
      setActivity(
        appendHardwareActivity(tenant.id, {
          deviceName: 'HID Barcode Scanner',
          event: matched ? 'SCAN_MATCHED' : 'SCAN_UNKNOWN',
          outcome: matched ? 'ok' : 'warn',
          detail: matched
            ? `${evt.format} ${evt.value} matched ${matched.name} (${evt.avgIntervalMs}ms/char)`
            : `${evt.format} ${evt.value} did not match any product`,
        }),
      );
    },
  });

  const filteredDevices = useMemo(() => {
    if (branchFilter === 'all') return devices;
    return devices.filter((d) => d.branchId === branchFilter);
  }, [devices, branchFilter]);

  const receiptPrinters = devices.filter((d) => d.kind === 'receipt_printer' || d.kind === 'cash_drawer');
  const labelPrinters = devices.filter((d) => d.kind === 'label_printer');
  const activeProduct = workspace.products.find((p) => p.id === labelProductId) || workspace.products[0];
  const customerDisplayUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?display=customer&tenant=${encodeURIComponent(tenant.id)}`
      : `/?display=customer&tenant=${encodeURIComponent(tenant.id)}`;

  const handleAddDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setPairingBusy(true);
    setFeedback(null);
    try {
      let created: RegisteredHardwareDevice;
      if (addMode === 'usb') {
        created = await pairWebUsbDevice(tenant.id, pairBranchId, pairKind, pairProtocol, handleDisconnectEvent);
      } else if (addMode === 'serial') {
        created = await pairWebSerialDevice(tenant.id, pairBranchId, pairKind, pairProtocol, pairBaud);
      } else if (addMode === 'bluetooth') {
        created = await pairWebBluetoothDevice(tenant.id, pairBranchId, pairKind, pairProtocol, handleDisconnectEvent);
      } else if (addMode === 'lan') {
        const portNum = Number(lanPort) || 9100;
        const temp: RegisteredHardwareDevice = {
          id: makeSafeId('hw'),
          tenantId: tenant.id,
          branchId: pairBranchId,
          assignedTerminalId: pairTerminalId || undefined,
          name: lanName.trim() || `LAN Printer (${lanHost.trim()})`,
          kind: pairKind,
          connectionType: 'network_tcp',
          protocol: pairProtocol,
          paperWidthMm: lanPaperWidth,
          labelSize: '50x30',
          host: lanHost.trim(),
          port: portNum,
          drawerPin: 2,
          autoOpenDrawerOnCash: false,
          isDefault: false,
          status: 'connecting',
          createdAtIso: new Date().toISOString(),
        };
        const probe = await reconnectDevice(temp);
        created = {
          ...temp,
          status: probe.status,
          lastError: probe.error,
          lastCheckedAtIso: new Date().toISOString(),
        };
        appendHardwareActivity(tenant.id, {
          deviceId: created.id,
          deviceName: created.name,
          event: probe.error ? 'LAN_PROBE_FAILED' : 'LAN_PROBE_OK',
          outcome: probe.error ? 'error' : 'ok',
          detail: probe.error
            ? `${temp.host}:${portNum} — ${probe.error}`
            : `${temp.host}:${portNum} reachable (${probe.latencyMs ?? 0}ms, status: ${probe.status}).`,
        });
      } else if (addMode === 'hid') {
        created = {
          id: makeSafeId('hw'),
          tenantId: tenant.id,
          branchId: pairBranchId,
          assignedTerminalId: pairTerminalId || undefined,
          name: lanName.trim() || 'HID Barcode / QR Scanner',
          kind: 'barcode_scanner',
          connectionType: 'hid_keyboard',
          protocol: 'hid',
          paperWidthMm: 80,
          labelSize: '50x30',
          drawerPin: 2,
          autoOpenDrawerOnCash: false,
          isDefault: false,
          status: 'unverified',
          createdAtIso: new Date().toISOString(),
        };
        appendHardwareActivity(tenant.id, {
          deviceId: created.id,
          deviceName: created.name,
          event: 'HID_REGISTERED',
          outcome: 'ok',
          detail: 'Registered HID keyboard-wedge scanner. Run a live scan in Tests to verify.',
        });
      } else if (addMode === 'display') {
        created = {
          id: makeSafeId('hw'),
          tenantId: tenant.id,
          branchId: pairBranchId,
          assignedTerminalId: pairTerminalId || undefined,
          name: lanName.trim() || 'Customer-Facing Screen',
          kind: 'customer_display',
          connectionType: 'secondary_screen',
          protocol: 'system',
          paperWidthMm: 80,
          labelSize: '50x30',
          drawerPin: 2,
          autoOpenDrawerOnCash: false,
          isDefault: false,
          status: 'unverified',
          createdAtIso: new Date().toISOString(),
        };
      } else {
        created = {
          id: makeSafeId('hw'),
          tenantId: tenant.id,
          branchId: pairBranchId,
          assignedTerminalId: pairTerminalId || undefined,
          name: lanName.trim() || 'System Print Fallback',
          kind: pairKind,
          connectionType: 'system_print',
          protocol: 'system',
          paperWidthMm: lanPaperWidth,
          labelSize: '50x30',
          drawerPin: 2,
          autoOpenDrawerOnCash: false,
          isDefault: false,
          status: 'unverified',
          createdAtIso: new Date().toISOString(),
        };
      }

      created.assignedTerminalId = pairTerminalId || undefined;
      const hasDefaultForKind = devices.some((d) => d.kind === created.kind && d.branchId === created.branchId && d.isDefault);
      if (!hasDefaultForKind) {
        created.isDefault = true;
      }
      persistDevices([created, ...devices]);
      setActivity(loadHardwareActivity(tenant.id));
      setPairModalOpen(false);
      setLanName('');
      setFeedback({
        tone: created.status === 'error' ? 'warn' : 'ok',
        text:
          created.status === 'error'
            ? `Saved ${created.name}, but live probe failed: ${created.lastError}`
            : `Registered ${created.name} (${STATUS_STYLE[created.status].label}).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Unable to pair or add hardware device.',
      });
    } finally {
      setPairingBusy(false);
    }
  };

  const handleReconnect = async (device: RegisteredHardwareDevice) => {
    setBusyId(device.id);
    setFeedback(null);
    const result = await reconnectDevice(device, handleDisconnectEvent);
    const next = devices.map((d) =>
      d.id === device.id
        ? { ...d, status: result.status, lastError: result.error, lastCheckedAtIso: new Date().toISOString() }
        : d,
    );
    persistDevices(next);
    setActivity(
      appendHardwareActivity(tenant.id, {
        deviceId: device.id,
        deviceName: device.name,
        event: result.error ? 'CONNECT_FAILED' : 'CONNECTED',
        outcome: result.error ? 'error' : 'ok',
        detail: result.error || `Status: ${result.status}${result.latencyMs != null ? ` (${result.latencyMs}ms)` : ''}.`,
      }),
    );
    setFeedback({
      tone: result.error ? 'err' : 'ok',
      text: result.error ? `${device.name}: ${result.error}` : `${device.name} is ${STATUS_STYLE[result.status].label}.`,
    });
    setBusyId(null);
  };

  const handleDisconnect = async (device: RegisteredHardwareDevice) => {
    setBusyId(device.id);
    await disconnectDevice(device);
    persistDevices(
      devices.map((d) => (d.id === device.id ? { ...d, status: 'disconnected', lastError: undefined } : d)),
    );
    setActivity(
      appendHardwareActivity(tenant.id, {
        deviceId: device.id,
        deviceName: device.name,
        event: 'MANUAL_DISCONNECT',
        outcome: 'ok',
        detail: 'Disconnected by operator.',
      }),
    );
    setBusyId(null);
  };

  const handleRemove = async (device: RegisteredHardwareDevice) => {
    await disconnectDevice(device);
    persistDevices(devices.filter((d) => d.id !== device.id));
    setFeedback({ tone: 'ok', text: `Removed ${device.name}.` });
  };

  const updateDevice = (id: string, patch: Partial<RegisteredHardwareDevice>) => {
    const next = devices.map((d) => {
      if (patch.isDefault && d.id !== id && d.kind === devices.find((x) => x.id === id)?.kind && d.branchId === devices.find((x) => x.id === id)?.branchId) {
        return { ...d, isDefault: false };
      }
      return d.id === id ? { ...d, ...patch } : d;
    });
    persistDevices(next);
  };

  const handleTestPrint = async (device: RegisteredHardwareDevice) => {
    setBusyId(device.id);
    setFeedback(null);
    const bytes = encodeEscPosTestPage(tenant.name, device.name, device.paperWidthMm);
    const res = await sendRawBytesToDevice(device, bytes, {
      jobId: makeSafeId('test'),
      kind: 'test_page',
      queueOnFailure: false,
    });
    setActivity(loadHardwareActivity(tenant.id));
    if (res.ok) {
      if (res.paperStatus && res.paperStatus !== 'unknown') {
        updateDevice(device.id, { status: res.paperStatus, lastError: undefined, lastCheckedAtIso: new Date().toISOString() });
      }
      setFeedback({
        tone: res.paperStatus === 'paper_out' ? 'warn' : 'ok',
        text: `Test slip transmitted to ${device.name}${res.paperStatus && res.paperStatus !== 'unknown' ? ` (paper: ${res.paperStatus.replace(/_/g, ' ')})` : ''}. Confirm print output physically.`,
      });
    } else {
      updateDevice(device.id, { status: 'error', lastError: res.error, lastCheckedAtIso: new Date().toISOString() });
      setFeedback({ tone: 'err', text: `${device.name}: ${res.error}` });
    }
    setBusyId(null);
  };

  const handlePrintLabel = async () => {
    if (!activeProduct) return;
    if (labelFormat === 'sheet') {
      window.print();
      return;
    }
    const target = labelPrinters.find((d) => d.id === labelDeviceId) || labelPrinters[0];
    if (!target) {
      setFeedback({ tone: 'warn', text: 'Register and connect a TSPL or ZPL label printer first, or use Printable Sheet.' });
      return;
    }
    const dims = parseLabelDimensions(labelSize);
    const payload = {
      businessName: tenant.name,
      productName: activeProduct.name,
      sku: activeProduct.sku,
      barcode: activeProduct.barcode || activeProduct.sku,
      priceText: formatMoney(activeProduct.unitPriceCents, tenant.currency),
      batchNumber: labelBatch.trim() || undefined,
      copies: labelCopies,
      widthMm: dims.widthMm,
      heightMm: dims.heightMm,
    };
    const bytes = labelFormat === 'tspl' ? encodeTsplLabel(payload) : encodeZplLabel(payload);
    setBusyId(target.id);
    const res = await sendRawBytesToDevice(target, bytes, {
      jobId: makeSafeId('lbl'),
      kind: 'label',
      queueOnFailure: true,
    });
    setQueue(loadPrintQueue(tenant.id));
    setActivity(loadHardwareActivity(tenant.id));
    setFeedback({
      tone: res.ok ? 'ok' : 'warn',
      text: res.ok
        ? `Sent ${labelCopies} ${labelFormat.toUpperCase()} label(s) for ${activeProduct.name} to ${target.name}.`
        : `Label send failed and queued offline: ${res.error}`,
    });
    setBusyId(null);
  };

  const handleRetryJob = async (job: QueuedPrintJob) => {
    const device = devices.find((d) => d.id === job.deviceId);
    if (!device) {
      setFeedback({ tone: 'err', text: `Target device "${job.deviceLabel}" is no longer registered. Discard or re-add it.` });
      return;
    }
    setBusyId(job.jobId);
    const res = await retryQueuedPrintJob(device, job);
    setQueue(loadPrintQueue(tenant.id));
    setActivity(loadHardwareActivity(tenant.id));
    setFeedback({
      tone: res.ok ? 'ok' : 'err',
      text: res.ok ? `Printed queued job ${job.receiptNo || job.jobId}.` : `Retry failed: ${res.error}`,
    });
    setBusyId(null);
  };

  const handleRetryAllQueue = async () => {
    for (const job of queue) {
      await handleRetryJob(job);
    }
  };

  const handleTestCustomerDisplay = async () => {
    const ok = publishCustomerDisplay({
      tenantId: tenant.id,
      businessName: tenant.name,
      currency: tenant.currency,
      state: 'idle',
      items: [],
      subtotalCents: 0,
      discountCents: 0,
      taxCents: 0,
      totalCents: 0,
      message: testDisplayMsg.trim() || 'Welcome!',
      updatedAtIso: new Date().toISOString(),
    });
    const poleSent = await sendPoleDisplayMessage(tenant.id, tenant.name, testDisplayMsg.trim() || 'WELCOME');
    setActivity(
      appendHardwareActivity(tenant.id, {
        deviceName: 'Customer Display',
        event: 'DISPLAY_TEST',
        outcome: ok || poleSent ? 'ok' : 'warn',
        detail: `BroadcastChannel=${ok ? 'sent' : 'unavailable'}, Serial pole=${poleSent ? 'sent' : 'none connected'}.`,
      }),
    );
    setFeedback({
      tone: ok || poleSent ? 'ok' : 'warn',
      text: `Sent message to customer display${poleSent ? ' and serial pole display' : ' (open the secondary screen tab to view)'}.`,
    });
  };

  const handleCopyDisplayUrl = async () => {
    try {
      await navigator.clipboard.writeText(customerDisplayUrl);
      setDisplayCopied(true);
      setTimeout(() => setDisplayCopied(false), 1800);
    } catch {
      setFeedback({ tone: 'warn', text: 'Clipboard unavailable. Select and copy the URL manually.' });
    }
  };

  const handleDrawerApproved = async (ovr: ManagerOverrideRecord) => {
    const dev = drawerModalDevice;
    setDrawerModalDevice(null);
    if (!dev) return;
    setBusyId(dev.id);
    const res = await triggerCashDrawerPulse(dev, {
      reason: 'manual_authorized',
      overrideId: ovr.id,
    });
    setActivity(
      appendHardwareActivity(tenant.id, {
        deviceId: dev.id,
        deviceName: dev.name,
        event: res.ok ? 'DRAWER_PULSE_SENT' : 'DRAWER_PULSE_FAILED',
        outcome: res.ok ? 'ok' : 'error',
        detail: res.ok ? (res.message || 'Pulse transmitted.') : (res.error || 'Pulse failed.'),
      }),
    );
    setFeedback({
      tone: res.ok ? 'ok' : 'err',
      text: res.ok ? (res.message || 'Drawer pulse sent.') : (res.error || 'Drawer command failed.'),
    });
    setBusyId(null);
  };

  const fallbackStaff = workspace.staff.find((s) => s.active) || {
    id: 'owner',
    tenantId: tenant.id,
    branchId: workspace.branches[0]?.id || 'default',
    employeeCode: 'OWNER',
    fullName: 'Store Administrator',
    role: 'owner' as const,
    pinHash: '',
    maxDiscountPct: 100,
    maxRefundCents: 100_000_000,
    rfidEnabled: false,
    active: true,
    createdAt: '',
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[#14263D] dark:text-slate-100">Hardware & Devices</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Direct WebUSB, Web Serial, Web Bluetooth, LAN TCP 9100, HID scanner, and customer display management.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setPairBranchId(workspace.branches[0]?.id || 'default');
            setPairModalOpen(true);
          }}
          className={btnPrimaryClass}
        >
          <Plug className="w-3.5 h-3.5" />
          Add / Pair Device
        </button>
      </div>

      {feedback && (
        <div
          className={`flex items-start justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
            feedback.tone === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
              : feedback.tone === 'warn'
                ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="shrink-0 opacity-70 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Capability Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {[
          { label: 'WebUSB', ok: browserCaps.webUsb, icon: Usb },
          { label: 'Web Serial', ok: browserCaps.webSerial, icon: HardDrive },
          { label: 'Web Bluetooth', ok: browserCaps.webBluetooth, icon: Bluetooth },
          { label: 'LAN TCP 9100', ok: Boolean(serverCaps?.networkTcpBridge), icon: Wifi },
          { label: 'HID Scanner', ok: browserCaps.hidScanner, icon: Barcode },
          { label: 'Dual Screen', ok: browserCaps.broadcastChannel, icon: Monitor },
        ].map((cap) => {
          const Icon = cap.icon;
          return (
            <div
              key={cap.label}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1A2B] px-3 py-2.5 flex items-center justify-between"
            >
              <span className="flex items-center gap-1.5 text-xs font-medium text-[#14263D] dark:text-slate-200">
                <Icon className="w-3.5 h-3.5 text-slate-400" />
                {cap.label}
              </span>
              <span
                className={`text-[10px] font-semibold uppercase tracking-wide ${
                  cap.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-slate-500'
                }`}
              >
                {cap.ok ? 'API Ready' : 'No API'}
              </span>
            </div>
          );
        })}
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 dark:border-slate-800">
        {(
          [
            { key: 'devices', label: `Devices (${devices.length})`, icon: HardDrive },
            { key: 'queue', label: `Print Queue (${queue.length})`, icon: ListChecks },
            { key: 'tests', label: 'Hardware Tests & Labels', icon: PlugZap },
            { key: 'activity', label: 'Activity Log', icon: Activity },
            { key: 'setup', label: 'Drivers & Setup', icon: Info },
          ] as Array<{ key: HardwareSubTab; label: string; icon: React.FC<{ className?: string }> }>
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setSubTab(tab.key)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors ${
                active
                  ? 'border-[#E87935] text-[#14263D] dark:text-white'
                  : 'border-transparent text-slate-500 hover:text-[#14263D] dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {subTab === 'devices' && (
        <Panel
          title="Registered Devices"
          subtitle="Live connection state resets to Disconnected after a page reload until physically re-opened or probed."
          action={
            workspace.branches.length > 1 ? (
              <select
                className="text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1A2B] px-2.5 py-1.5"
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
              >
                <option value="all">All Branches</option>
                {workspace.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            ) : undefined
          }
        >
          {filteredDevices.length === 0 ? (
            <EmptyState
              title="No hardware devices registered"
              description="Pair a real USB, Serial, Bluetooth, or LAN TCP 9100 printer, register a HID barcode scanner, or configure a customer-facing display."
              action={
                <button type="button" onClick={() => setPairModalOpen(true)} className={btnPrimaryClass}>
                  <Plug className="w-3.5 h-3.5" />
                  Add / Pair Device
                </button>
              }
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredDevices.map((device) => {
                const live = isDeviceHandleLive(device);
                const statusMeta = STATUS_STYLE[device.status] || STATUS_STYLE.disconnected;
                const branchName = workspace.branches.find((b) => b.id === device.branchId)?.name || device.branchId;
                const termName = workspace.terminals.find((t) => t.id === device.assignedTerminalId)?.name;
                return (
                  <div key={device.id} className="py-4 first:pt-0 last:pb-0 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-[#14263D] dark:text-slate-100">
                            {device.name}
                          </span>
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${statusMeta.cls}`}>
                            {statusMeta.label}
                          </span>
                          {device.isDefault && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#E87935]">
                              <Star className="w-3 h-3 fill-[#E87935]" /> Default
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {KIND_LABELS[device.kind]} · {CONNECTION_LABELS[device.connectionType]} · {device.protocol.toUpperCase()}
                          {device.host ? ` · ${device.host}:${device.port || 9100}` : ''}
                          {device.vendorId ? ` · VID:PID ${device.vendorId.toString(16)}:${(device.productId || 0).toString(16)}` : ''}
                          {` · ${branchName}${termName ? ` / ${termName}` : ''}`}
                        </p>
                        {device.lastError && (
                          <p className="text-[11px] text-rose-600 dark:text-rose-400">{device.lastError}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {['webusb', 'webserial', 'webbluetooth', 'network_tcp'].includes(device.connectionType) && (
                          <button
                            type="button"
                            disabled={busyId === device.id}
                            onClick={() => void handleReconnect(device)}
                            className={btnSecondaryClass}
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${busyId === device.id ? 'animate-spin' : ''}`} />
                            {device.connectionType === 'network_tcp' ? 'Probe' : live ? 'Recheck' : 'Connect'}
                          </button>
                        )}
                        {live && (
                          <button type="button" onClick={() => void handleDisconnect(device)} className={btnSecondaryClass}>
                            Disconnect
                          </button>
                        )}
                        {(device.kind === 'receipt_printer' || device.kind === 'cash_drawer') &&
                          device.connectionType !== 'system_print' && (
                            <button
                              type="button"
                              disabled={busyId === device.id}
                              onClick={() => void handleTestPrint(device)}
                              className={btnPrimaryClass}
                            >
                              <Printer className="w-3.5 h-3.5" />
                              Test Print
                            </button>
                          )}
                        {!device.isDefault && (
                          <button
                            type="button"
                            onClick={() => updateDevice(device.id, { isDefault: true })}
                            className={btnSecondaryClass}
                          >
                            Set Default
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleRemove(device)}
                          className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                          title="Remove device"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {(device.kind === 'receipt_printer' || device.kind === 'cash_drawer' || device.kind === 'label_printer') && (
                      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900/60 rounded-lg px-3 py-2 border border-slate-100 dark:border-slate-800">
                        <label className="inline-flex items-center gap-1.5">
                          Terminal:
                          <select
                            className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1A2B] px-2 py-1 text-xs"
                            value={device.assignedTerminalId || ''}
                            onChange={(e) => updateDevice(device.id, { assignedTerminalId: e.target.value || undefined })}
                          >
                            <option value="">Any in branch</option>
                            {workspace.terminals.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        {device.kind !== 'label_printer' && (
                          <>
                            <label className="inline-flex items-center gap-1.5">
                              Paper:
                              <select
                                className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1A2B] px-2 py-1 text-xs"
                                value={device.paperWidthMm}
                                onChange={(e) => updateDevice(device.id, { paperWidthMm: Number(e.target.value) as 58 | 80 })}
                              >
                                <option value={58}>58mm (32 cols)</option>
                                <option value={80}>80mm (48 cols)</option>
                              </select>
                            </label>
                            <label className="inline-flex items-center gap-1.5">
                              Drawer Pin:
                              <select
                                className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1A2B] px-2 py-1 text-xs"
                                value={device.drawerPin}
                                onChange={(e) => updateDevice(device.id, { drawerPin: Number(e.target.value) as 2 | 5 })}
                              >
                                <option value={2}>Pin 2 (Standard)</option>
                                <option value={5}>Pin 5</option>
                              </select>
                            </label>
                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={device.autoOpenDrawerOnCash}
                                onChange={(e) => updateDevice(device.id, { autoOpenDrawerOnCash: e.target.checked })}
                              />
                              Auto-open drawer on cash sale
                            </label>
                          </>
                        )}
                        {device.kind === 'label_printer' && (
                          <label className="inline-flex items-center gap-1.5">
                            Label Size:
                            <select
                              className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1A2B] px-2 py-1 text-xs"
                              value={device.labelSize}
                              onChange={(e) => updateDevice(device.id, { labelSize: e.target.value as RegisteredHardwareDevice['labelSize'] })}
                            >
                              {LABEL_SIZES.map((s) => (
                                <option key={s} value={s}>
                                  {s} mm
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      )}

      {subTab === 'queue' && (
        <Panel
          title="Offline Print Queue"
          subtitle="Failed ESC/POS, TSPL, and ZPL print jobs are saved locally so receipts are never silently lost."
          action={
            queue.length > 0 ? (
              <button type="button" onClick={() => void handleRetryAllQueue()} className={btnPrimaryClass}>
                <RotateCcw className="w-3.5 h-3.5" />
                Retry All
              </button>
            ) : undefined
          }
        >
          {queue.length === 0 ? (
            <EmptyState
              title="Print queue is empty"
              description="No failed or pending print jobs are waiting to be dispatched."
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {queue.map((job) => (
                <div key={job.jobId} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-[#14263D] dark:text-slate-100">
                      {job.receiptNo || job.jobId} · {job.kind.replace(/_/g, ' ').toUpperCase()} → {job.deviceLabel}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Attempts: {job.attempts} · Queued: {new Date(job.createdAtIso).toLocaleString()}
                      {job.lastError ? ` · Error: ${job.lastError}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === job.jobId}
                      onClick={() => void handleRetryJob(job)}
                      className={btnSecondaryClass}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => setQueue(removePrintJob(tenant.id, job.jobId))}
                      className={btnDangerClass}
                    >
                      Discard
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {subTab === 'tests' && (
        <div className="grid lg:grid-cols-2 gap-5">
          {/* Live Barcode Scanner Test */}
          <Panel
            title="Live Barcode / QR Scanner Test"
            subtitle="Scan any product barcode with your USB, Bluetooth, or 2.4GHz HID scanner — no text field focus required."
          >
            <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-4 text-center space-y-2">
              <Barcode className="w-6 h-6 mx-auto text-[#E87935]" />
              <p className="text-xs font-medium text-[#14263D] dark:text-slate-200">
                Listening globally for keyboard-wedge scanner bursts…
              </p>
              {lastScan ? (
                <div className="mt-3 text-left rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1A2B] p-3 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Value:</span>
                    <span className="font-mono font-semibold">{lastScan.value}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Format:</span>
                    <span>
                      {lastScan.format}
                      {lastScan.checksumValid !== null && (
                        <span className={lastScan.checksumValid ? 'text-emerald-600 ml-1' : 'text-rose-600 ml-1'}>
                          ({lastScan.checksumValid ? 'valid checksum' : 'invalid checksum'})
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Keystroke Speed:</span>
                    <span className="font-mono">{lastScan.avgIntervalMs} ms/char</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Catalog Lookup:</span>
                    <span className={lastScan.matchedProduct ? 'text-emerald-600 font-medium' : 'text-amber-600'}>
                      {lastScan.matchedProduct ? `${lastScan.matchedProduct.name} (${lastScan.matchedProduct.sku})` : 'No matching SKU/barcode'}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">Waiting for physical scanner input.</p>
              )}
            </div>
          </Panel>

          {/* Authorized Cash Drawer Test */}
          <Panel
            title="Cash Drawer Pulse Test"
            subtitle="Requires manager PIN override and transmits a real ESC/POS RJ11 pin pulse."
          >
            {receiptPrinters.length === 0 ? (
              <p className="text-xs text-slate-500">
                Register a receipt printer or cash drawer first to send an RJ11 kick pulse.
              </p>
            ) : (
              <div className="space-y-2.5">
                {receiptPrinters.map((d) => (
                  <div
                    key={d.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5"
                  >
                    <div>
                      <p className="text-xs font-semibold text-[#14263D] dark:text-slate-100">{d.name}</p>
                      <p className="text-[11px] text-slate-500">
                        Pin {d.drawerPin} · {CONNECTION_LABELS[d.connectionType]}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === d.id || d.connectionType === 'system_print'}
                      onClick={() => setDrawerModalDevice(d)}
                      className={btnSecondaryClass}
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      Authorize Open Pulse
                    </button>
                  </div>
                ))}
                <p className="text-[11px] text-slate-500">
                  Note: Standard RJ11/RJ12 cash drawers do not report latch-open status back to the printer; confirm physically that the drawer popped open.
                </p>
              </div>
            )}
          </Panel>

          {/* Customer-Facing Display */}
          <Panel
            title="Customer-Facing Display"
            subtitle="Launch a second-screen display window or send a message to a connected serial pole display."
          >
            <div className="space-y-3">
              <div>
                <label className={labelClass}>Second-Screen URL</label>
                <div className="flex gap-2">
                  <input readOnly value={customerDisplayUrl} className={`${inputClass} font-mono text-[11px]`} />
                  <button type="button" onClick={() => void handleCopyDisplayUrl()} className={btnSecondaryClass}>
                    {displayCopied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                  <a
                    href={customerDisplayUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={btnPrimaryClass}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open
                  </a>
                </div>
              </div>
              <div className="flex gap-2">
                <input
                  value={testDisplayMsg}
                  onChange={(e) => setTestDisplayMsg(e.target.value)}
                  className={inputClass}
                  placeholder="Welcome message"
                />
                <button type="button" onClick={() => void handleTestCustomerDisplay()} className={btnSecondaryClass}>
                  Send Test
                </button>
              </div>
            </div>
          </Panel>

          {/* Barcode Label Printer */}
          <Panel
            title="Barcode Label Printing"
            subtitle="Generate scannable Code128-B labels or dispatch native TSPL/ZPL II commands."
          >
            <div className="space-y-3">
              <div className="grid sm:grid-cols-2 gap-2.5">
                <div>
                  <label className={labelClass}>Product</label>
                  <select
                    className={inputClass}
                    value={activeProduct?.id || ''}
                    onChange={(e) => setLabelProductId(e.target.value)}
                  >
                    {workspace.products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.sku})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Output Mode</label>
                  <select
                    className={inputClass}
                    value={labelFormat}
                    onChange={(e) => setLabelFormat(e.target.value as 'sheet' | 'tspl' | 'zpl')}
                  >
                    <option value="sheet">Printable Code128-B Sheet</option>
                    <option value="tspl">TSPL (TSC / Xprinter / Godex)</option>
                    <option value="zpl">ZPL II (Zebra / HoneyWell)</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Label Size</label>
                  <select
                    className={inputClass}
                    value={labelSize}
                    onChange={(e) => setLabelSize(e.target.value as RegisteredHardwareDevice['labelSize'])}
                  >
                    {LABEL_SIZES.map((s) => (
                      <option key={s} value={s}>
                        {s} mm
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Copies</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    className={inputClass}
                    value={labelCopies}
                    onChange={(e) => setLabelCopies(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
                  />
                </div>
              </div>
              <div className="grid sm:grid-cols-2 gap-2.5">
                <div>
                  <label className={labelClass}>Batch / Lot (Optional)</label>
                  <input
                    className={inputClass}
                    value={labelBatch}
                    onChange={(e) => setLabelBatch(e.target.value)}
                    placeholder="e.g. LOT-2026-04"
                  />
                </div>
                {labelFormat !== 'sheet' && (
                  <div>
                    <label className={labelClass}>Target Label Printer</label>
                    <select
                      className={inputClass}
                      value={labelDeviceId || labelPrinters[0]?.id || ''}
                      onChange={(e) => setLabelDeviceId(e.target.value)}
                    >
                      {labelPrinters.length === 0 ? (
                        <option value="">No label printer registered</option>
                      ) : (
                        labelPrinters.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                )}
              </div>

              {activeProduct && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white p-3 text-black flex flex-col items-center">
                  <span className="text-[11px] font-semibold truncate max-w-full">{activeProduct.name}</span>
                  <span className="text-xs font-bold mb-1">
                    {formatMoney(activeProduct.unitPriceCents, tenant.currency)}
                  </span>
                  <BarcodeSvg value={activeProduct.barcode || activeProduct.sku} height={38} />
                  <span className="text-[9px] text-slate-600 mt-0.5">
                    SKU: {activeProduct.sku}
                    {labelBatch ? ` · Batch: ${labelBatch}` : ''}
                  </span>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={!activeProduct}
                  onClick={() => void handlePrintLabel()}
                  className={btnPrimaryClass}
                >
                  <Tag className="w-3.5 h-3.5" />
                  {labelFormat === 'sheet' ? 'Print Label Sheet' : `Send ${labelFormat.toUpperCase()} Job`}
                </button>
              </div>
            </div>
          </Panel>
        </div>
      )}

      {subTab === 'activity' && (
        <Panel title="Hardware Activity Log" subtitle="Recent real pairing, print, scan, and drawer pulse events on this workstation.">
          {activity.length === 0 ? (
            <EmptyState title="No hardware events yet" description="Events will appear here as you pair devices, scan items, or print receipts." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 pr-3 font-medium">Time</th>
                    <th className="py-2 pr-3 font-medium">Device</th>
                    <th className="py-2 pr-3 font-medium">Event</th>
                    <th className="py-2 font-medium">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {activity.map((entry) => (
                    <tr key={entry.id}>
                      <td className="py-2 pr-3 whitespace-nowrap font-mono text-[11px] text-slate-500">
                        {new Date(entry.timestampIso).toLocaleTimeString()}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap font-medium">{entry.deviceName}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <span
                          className={
                            entry.outcome === 'ok'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : entry.outcome === 'warn'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-rose-600 dark:text-rose-400'
                          }
                        >
                          {entry.event}
                        </span>
                      </td>
                      <td className="py-2 text-slate-600 dark:text-slate-300">{entry.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {subTab === 'setup' && (
        <div className="grid md:grid-cols-2 gap-5">
          <Panel title="Supported Transports & Browsers">
            <ul className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 list-disc pl-4">
              <li>
                <strong>USB Thermal & Label Printers (WebUSB):</strong> Works directly in Google Chrome / Microsoft Edge on HTTPS or localhost, including offline. Windows users must bind the printer to the <strong>WinUSB</strong> driver (via Zadig) if the vendor driver locks the USB interface. Linux users need a <code className="font-mono">udev</code> rule granting user read/write access to the printer&apos;s VID:PID.
              </li>
              <li>
                <strong>Serial / COM & Pole Displays (Web Serial):</strong> Works in Chrome / Edge for USB-to-Serial printers and 2×20 CD5220 customer pole displays (default 9600 baud).
              </li>
              <li>
                <strong>Bluetooth Printers (Web Bluetooth BLE):</strong> Supports ESC/POS BLE printers exposing GATT services <code className="font-mono">18F0</code>, <code className="font-mono">49535343</code>, <code className="font-mono">E7810A71</code>, <code className="font-mono">FF00</code>, or <code className="font-mono">FFE0</code>. Classic Bluetooth SPP-only printers require a USB/Serial bridge or the OS system print driver.
              </li>
              <li>
                <strong>Safari / Firefox:</strong> These browsers do not expose WebUSB, Web Serial, or Web Bluetooth. Use LAN TCP 9100 (on-site deployment) or System Print fallback.
              </li>
            </ul>
          </Panel>
          <Panel title="LAN / Wi-Fi Raw TCP (Port 9100)">
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-3">
              {serverCaps?.deploymentNote ||
                'Raw TCP printing (port 9100) connects directly to RFC1918 private store LAN printers (10.x.x.x, 172.16-31.x.x, 192.168.x.x). Cloud-hosted servers cannot reach private LAN devices without an on-site server or VPN.'}
            </p>
            <ul className="space-y-2 text-xs text-slate-600 dark:text-slate-300 list-disc pl-4">
              <li>Allowed printer ports: {(serverCaps?.allowedPorts || [9100]).join(', ')}.</li>
              <li>Loopback, link-local, metadata, and public IP addresses are blocked server-side to prevent SSRF.</li>
              <li><strong>Barcode Scanners:</strong> Plug in any USB, Bluetooth, or 2.4GHz HID scanner configured with an <strong>Enter</strong> (CR) suffix — Retail360 captures scan bursts globally without focusing the search bar.</li>
              <li><strong>Cash Drawers:</strong> Wire the drawer&apos;s RJ11/RJ12 cable to the receipt printer&apos;s DK port. Select Pin 2 (most Epson/Star/Xprinter drawers) or Pin 5.</li>
            </ul>
          </Panel>
        </div>
      )}

      {/* Add / Pair Modal */}
      <Modal
        open={pairModalOpen}
        onClose={() => setPairModalOpen(false)}
        title="Add or Pair Hardware Device"
        subtitle="Browser permission prompt opens immediately for USB, Serial, and Bluetooth devices."
      >
        <form onSubmit={handleAddDevice} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Connection Method</label>
              <select
                className={inputClass}
                value={addMode}
                onChange={(e) => {
                  const m = e.target.value as typeof addMode;
                  setAddMode(m);
                  if (m === 'hid') {
                    setPairKind('barcode_scanner');
                    setPairProtocol('hid');
                  } else if (m === 'display') {
                    setPairKind('customer_display');
                    setPairProtocol('system');
                  } else if (m === 'system') {
                    setPairProtocol('system');
                  } else {
                    setPairProtocol('escpos');
                  }
                }}
              >
                <option value="usb">USB (WebUSB)</option>
                <option value="serial">Serial / COM (Web Serial)</option>
                <option value="bluetooth">Bluetooth BLE (Web Bluetooth)</option>
                <option value="lan">LAN / Wi-Fi (TCP Port 9100)</option>
                <option value="hid">HID Barcode / QR Scanner</option>
                <option value="display">Second-Screen Customer Display</option>
                <option value="system">System Print Dialog Fallback</option>
              </select>
            </div>
            <div>
              <label className={labelClass}>Device Type</label>
              <select
                className={inputClass}
                value={pairKind}
                disabled={addMode === 'hid' || addMode === 'display'}
                onChange={(e) => setPairKind(e.target.value as HardwareDeviceKind)}
              >
                {Object.entries(KIND_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Branch</label>
              <select className={inputClass} value={pairBranchId} onChange={(e) => setPairBranchId(e.target.value)}>
                {workspace.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Assigned Terminal (Optional)</label>
              <select className={inputClass} value={pairTerminalId} onChange={(e) => setPairTerminalId(e.target.value)}>
                <option value="">Any in branch</option>
                {workspace.terminals.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {['usb', 'serial', 'bluetooth', 'lan'].includes(addMode) && (
            <div>
              <label className={labelClass}>Protocol</label>
              <select
                className={inputClass}
                value={pairProtocol}
                onChange={(e) => setPairProtocol(e.target.value as HardwareProtocol)}
              >
                <option value="escpos">ESC/POS (Receipt Printer / Cash Drawer)</option>
                <option value="tspl">TSPL (Label Printer)</option>
                <option value="zpl">ZPL II (Zebra Label Printer)</option>
                <option value="cd5220">CD5220 (2×20 Pole Display)</option>
              </select>
            </div>
          )}

          {addMode === 'serial' && (
            <div>
              <label className={labelClass}>Baud Rate</label>
              <select className={inputClass} value={pairBaud} onChange={(e) => setPairBaud(Number(e.target.value))}>
                {[9600, 19200, 38400, 57600, 115200].map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
          )}

          {['lan', 'hid', 'display', 'system'].includes(addMode) && (
            <div>
              <label className={labelClass}>Display Name</label>
              <input
                className={inputClass}
                value={lanName}
                onChange={(e) => setLanName(e.target.value)}
                placeholder="e.g. Counter 1 Epson TM-T20"
              />
            </div>
          )}

          {addMode === 'lan' && (
            <div className="grid sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className={labelClass}>Private LAN IPv4 Address</label>
                <input
                  required
                  className={`${inputClass} font-mono`}
                  value={lanHost}
                  onChange={(e) => setLanHost(e.target.value)}
                  placeholder="192.168.1.50"
                />
              </div>
              <div>
                <label className={labelClass}>TCP Port</label>
                <input
                  required
                  type="number"
                  className={`${inputClass} font-mono`}
                  value={lanPort}
                  onChange={(e) => setLanPort(e.target.value)}
                />
              </div>
            </div>
          )}

          {(addMode === 'lan' || addMode === 'system') && (
            <div>
              <label className={labelClass}>Paper Width</label>
              <select
                className={inputClass}
                value={lanPaperWidth}
                onChange={(e) => setLanPaperWidth(Number(e.target.value) as 58 | 80)}
              >
                <option value={80}>80mm (48 characters)</option>
                <option value={58}>58mm (32 characters)</option>
              </select>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPairModalOpen(false)} className={btnSecondaryClass}>
              Cancel
            </button>
            <button type="submit" disabled={pairingBusy} className={btnPrimaryClass}>
              {pairingBusy
                ? 'Connecting...'
                : addMode === 'lan'
                  ? 'Save & Probe Printer'
                  : ['usb', 'serial', 'bluetooth'].includes(addMode)
                    ? 'Open Browser Device Picker'
                    : 'Register Device'}
            </button>
          </div>
        </form>
      </Modal>

      {drawerModalDevice && (
        <ManagerOverrideModal
          open={true}
          onClose={() => setDrawerModalDevice(null)}
          tenantId={tenant.id}
          branchId={drawerModalDevice.branchId}
          terminalId={drawerModalDevice.assignedTerminalId || workspace.terminals[0]?.id || 'default'}
          actionType="drawer_open"
          actionLabel={`Hardware pulse test on ${drawerModalDevice.name} (Pin ${drawerModalDevice.drawerPin})`}
          requestedBy={fallbackStaff}
          staffList={workspace.staff}
          amountCents={0}
          onApproved={handleDrawerApproved}
        />
      )}
    </div>
  );
}
