import { authenticatedFetch } from './authService.ts';
import {
  base64ToBytes,
  bytesToBase64,
  encodeCashDrawerPulse,
  encodePoleDisplayText,
  ESCPOS_COMMANDS,
  parseEscPosPaperStatus,
  type HardwareConnectionType,
  type HardwareDeviceKind,
  type HardwareProtocol,
  type HardwareStatus,
} from '../../shared/escpos.ts';
import { makeSafeId } from '../../shared/validation.ts';

export interface RegisteredHardwareDevice {
  id: string;
  tenantId: string;
  branchId: string;
  assignedTerminalId?: string;
  name: string;
  kind: HardwareDeviceKind;
  connectionType: HardwareConnectionType;
  protocol: HardwareProtocol;
  paperWidthMm: 58 | 80;
  labelSize: '40x30' | '50x30' | '58x40' | '100x50';
  host?: string;
  port?: number;
  baudRate?: number;
  vendorId?: number;
  productId?: number;
  serialNumber?: string;
  bluetoothDeviceId?: string;
  drawerPin: 2 | 5;
  autoOpenDrawerOnCash: boolean;
  isDefault: boolean;
  status: HardwareStatus;
  lastError?: string;
  lastCheckedAtIso?: string;
  createdAtIso: string;
}

export interface QueuedPrintJob {
  jobId: string;
  tenantId: string;
  deviceId: string;
  deviceLabel: string;
  kind: 'receipt' | 'refund_receipt' | 'test_page' | 'label' | 'pole_display';
  receiptNo?: string;
  payloadBase64: string;
  attempts: number;
  lastError?: string;
  createdAtIso: string;
}

export interface HardwareActivityEntry {
  id: string;
  tenantId: string;
  deviceId?: string;
  deviceName: string;
  event: string;
  outcome: 'ok' | 'warn' | 'error';
  detail: string;
  timestampIso: string;
}

export interface HardwareCapabilities {
  webUsb: boolean;
  webSerial: boolean;
  webBluetooth: boolean;
  broadcastChannel: boolean;
  hidScanner: boolean;
  systemPrint: boolean;
  secureContext: boolean;
  networkTcpBridge: boolean;
  deploymentNote?: string;
}

// Well-known Bluetooth Low Energy GATT service UUIDs used by ESC/POS thermal printers
const BLE_PRINTER_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
];

const DEVICES_KEY = 'retail360_hw_devices_';
const QUEUE_KEY = 'retail360_hw_print_queue_';
const LOG_KEY = 'retail360_hw_activity_';

// Runtime live handles (cannot be serialized to localStorage)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const liveUsbHandles = new Map<string, { device: any; interfaceNumber: number; outEndpoint: number; inEndpoint?: number }>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const liveSerialHandles = new Map<string, { port: any }>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const liveBleHandles = new Map<string, { device: any; characteristic: any; useWithoutResponse: boolean }>();

export function detectBrowserCapabilities(): HardwareCapabilities {
  const nav = typeof navigator !== 'undefined' ? (navigator as unknown as Record<string, unknown>) : {};
  const isSecure = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false;
  return {
    webUsb: Boolean(isSecure && 'usb' in nav && nav.usb),
    webSerial: Boolean(isSecure && 'serial' in nav && nav.serial),
    webBluetooth: Boolean(isSecure && 'bluetooth' in nav && nav.bluetooth),
    broadcastChannel: typeof BroadcastChannel !== 'undefined',
    hidScanner: typeof window !== 'undefined',
    systemPrint: typeof window !== 'undefined' && typeof window.print === 'function',
    secureContext: isSecure,
    networkTcpBridge: true,
  };
}

export async function fetchServerHardwareCapabilities(): Promise<{
  networkTcpBridge: boolean;
  allowedPorts: number[];
  deploymentNote: string;
}> {
  try {
    const res = await fetch('/api/hardware/capabilities');
    if (!res.ok) throw new Error('Unavailable');
    return await res.json();
  } catch {
    return {
      networkTcpBridge: false,
      allowedPorts: [9100],
      deploymentNote: 'Server bridge unavailable (offline). Local WebUSB, Web Serial, Web Bluetooth, and HID scanning continue to work offline.',
    };
  }
}

export function loadRegisteredDevices(tenantId: string): RegisteredHardwareDevice[] {
  try {
    const raw = window.localStorage.getItem(`${DEVICES_KEY}${tenantId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Never pretend a hardware handle survived a page reload!
    return parsed.map((d: RegisteredHardwareDevice) => ({
      ...d,
      status: isDeviceHandleLive(d) ? d.status : d.connectionType === 'hid_keyboard' || d.connectionType === 'secondary_screen' || d.connectionType === 'system_print' ? 'unverified' : 'disconnected',
    }));
  } catch {
    return [];
  }
}

export function saveRegisteredDevices(tenantId: string, devices: RegisteredHardwareDevice[]): void {
  try {
    window.localStorage.setItem(`${DEVICES_KEY}${tenantId}`, JSON.stringify(devices));
  } catch {
  }
}

export function isDeviceHandleLive(device: RegisteredHardwareDevice): boolean {
  if (device.connectionType === 'webusb') {
    const handle = liveUsbHandles.get(device.id);
    return Boolean(handle?.device?.opened);
  }
  if (device.connectionType === 'webserial') {
    const handle = liveSerialHandles.get(device.id);
    return Boolean(handle?.port?.writable);
  }
  if (device.connectionType === 'webbluetooth') {
    const handle = liveBleHandles.get(device.id);
    return Boolean(handle?.device?.gatt?.connected && handle?.characteristic);
  }
  return false;
}

export function loadPrintQueue(tenantId: string): QueuedPrintJob[] {
  try {
    const raw = window.localStorage.getItem(`${QUEUE_KEY}${tenantId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePrintQueue(tenantId: string, queue: QueuedPrintJob[]): void {
  try {
    window.localStorage.setItem(`${QUEUE_KEY}${tenantId}`, JSON.stringify(queue.slice(0, 200)));
  } catch {
  }
}

export function enqueuePrintJob(job: QueuedPrintJob): QueuedPrintJob[] {
  const current = loadPrintQueue(job.tenantId);
  if (current.some((j) => j.jobId === job.jobId)) return current;
  const updated = [job, ...current].slice(0, 200);
  savePrintQueue(job.tenantId, updated);
  return updated;
}

export function removePrintJob(tenantId: string, jobId: string): QueuedPrintJob[] {
  const updated = loadPrintQueue(tenantId).filter((j) => j.jobId !== jobId);
  savePrintQueue(tenantId, updated);
  return updated;
}

export function loadHardwareActivity(tenantId: string): HardwareActivityEntry[] {
  try {
    const raw = window.localStorage.getItem(`${LOG_KEY}${tenantId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendHardwareActivity(
  tenantId: string,
  entry: Omit<HardwareActivityEntry, 'id' | 'tenantId' | 'timestampIso'>,
): HardwareActivityEntry[] {
  const current = loadHardwareActivity(tenantId);
  const full: HardwareActivityEntry = {
    id: makeSafeId('hwlog'),
    tenantId,
    timestampIso: new Date().toISOString(),
    ...entry,
  };
  const updated = [full, ...current].slice(0, 120);
  try {
    window.localStorage.setItem(`${LOG_KEY}${tenantId}`, JSON.stringify(updated));
  } catch {
  }
  return updated;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function openAndClaimUsbDevice(device: any): Promise<{ interfaceNumber: number; outEndpoint: number; inEndpoint?: number }> {
  if (!device.opened) {
    await device.open();
  }
  if (!device.configuration) {
    await device.selectConfiguration(1);
  }
  for (const iface of device.configuration.interfaces) {
    for (const alt of iface.alternates) {
      // Prefer printer class (0x07) or any interface with a bulk OUT endpoint
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const outEp = alt.endpoints.find((ep: any) => ep.direction === 'out' && ep.type === 'bulk');
      if (outEp) {
        await device.claimInterface(iface.interfaceNumber);
        if (iface.alternate?.alternateSetting !== alt.alternateSetting) {
          await device.selectAlternateInterface(iface.interfaceNumber, alt.alternateSetting);
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const inEp = alt.endpoints.find((ep: any) => ep.direction === 'in' && ep.type === 'bulk');
        return {
          interfaceNumber: iface.interfaceNumber,
          outEndpoint: outEp.endpointNumber,
          inEndpoint: inEp?.endpointNumber,
        };
      }
    }
  }
  throw new Error('Selected USB device does not expose a compatible bulk OUT printer endpoint.');
}

export async function pairWebUsbDevice(
  tenantId: string,
  branchId: string,
  kind: HardwareDeviceKind,
  protocol: HardwareProtocol,
  onDisconnect?: (deviceId: string) => void,
): Promise<RegisteredHardwareDevice> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const usb = (navigator as any).usb;
  if (!usb) {
    throw new Error('WebUSB is not supported in this browser. Use Google Chrome or Microsoft Edge on HTTPS/localhost.');
  }
  const device = await usb.requestDevice({ filters: [] });
  const claimed = await openAndClaimUsbDevice(device);
  const id = makeSafeId('hw');
  liveUsbHandles.set(id, { device, ...claimed });

  const reg: RegisteredHardwareDevice = {
    id,
    tenantId,
    branchId,
    name: [device.manufacturerName, device.productName].filter(Boolean).join(' ').trim() || `USB Device (${device.vendorId.toString(16)}:${device.productId.toString(16)})`,
    kind,
    connectionType: 'webusb',
    protocol,
    paperWidthMm: 80,
    labelSize: '50x30',
    vendorId: device.vendorId,
    productId: device.productId,
    serialNumber: device.serialNumber || undefined,
    drawerPin: 2,
    autoOpenDrawerOnCash: false,
    isDefault: false,
    status: 'connected',
    lastCheckedAtIso: new Date().toISOString(),
    createdAtIso: new Date().toISOString(),
  };

  if (onDisconnect) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    usb.addEventListener('disconnect', (ev: any) => {
      if (ev.device === device) {
        liveUsbHandles.delete(id);
        onDisconnect(id);
      }
    });
  }

  appendHardwareActivity(tenantId, {
    deviceId: id,
    deviceName: reg.name,
    event: 'USB_PAIRED',
    outcome: 'ok',
    detail: `Connected via WebUSB (${device.vendorId.toString(16)}:${device.productId.toString(16)}).`,
  });
  return reg;
}

export async function pairWebSerialDevice(
  tenantId: string,
  branchId: string,
  kind: HardwareDeviceKind,
  protocol: HardwareProtocol,
  baudRate = 9600,
): Promise<RegisteredHardwareDevice> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const serial = (navigator as any).serial;
  if (!serial) {
    throw new Error('Web Serial is not supported in this browser. Use Google Chrome or Microsoft Edge.');
  }
  const port = await serial.requestPort();
  if (!port.writable) {
    await port.open({ baudRate });
  }
  const info = port.getInfo?.() || {};
  const id = makeSafeId('hw');
  liveSerialHandles.set(id, { port });

  const reg: RegisteredHardwareDevice = {
    id,
    tenantId,
    branchId,
    name: info.usbVendorId
      ? `Serial Device (${Number(info.usbVendorId).toString(16)}:${Number(info.usbProductId || 0).toString(16)})`
      : kind === 'customer_display'
        ? 'Serial Customer Pole Display'
        : 'Serial POS Printer',
    kind,
    connectionType: 'webserial',
    protocol,
    paperWidthMm: 80,
    labelSize: '50x30',
    vendorId: info.usbVendorId,
    productId: info.usbProductId,
    baudRate,
    drawerPin: 2,
    autoOpenDrawerOnCash: false,
    isDefault: false,
    status: 'connected',
    lastCheckedAtIso: new Date().toISOString(),
    createdAtIso: new Date().toISOString(),
  };

  appendHardwareActivity(tenantId, {
    deviceId: id,
    deviceName: reg.name,
    event: 'SERIAL_PAIRED',
    outcome: 'ok',
    detail: `Opened serial port at ${baudRate} baud.`,
  });
  return reg;
}

export async function pairWebBluetoothDevice(
  tenantId: string,
  branchId: string,
  kind: HardwareDeviceKind,
  protocol: HardwareProtocol,
  onDisconnect?: (deviceId: string) => void,
): Promise<RegisteredHardwareDevice> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bluetooth = (navigator as any).bluetooth;
  if (!bluetooth) {
    throw new Error('Web Bluetooth is not supported in this browser. Use Chrome/Edge on Android, Windows, or macOS.');
  }
  const device = await bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: BLE_PRINTER_SERVICES,
  });
  const server = await device.gatt.connect();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let matchedChar: any = null;
  let useWithoutResponse = false;

  for (const svcUuid of BLE_PRINTER_SERVICES) {
    try {
      const svc = await server.getPrimaryService(svcUuid);
      const chars = await svc.getCharacteristics();
      for (const ch of chars) {
        if (ch.properties.write || ch.properties.writeWithoutResponse) {
          matchedChar = ch;
          useWithoutResponse = Boolean(!ch.properties.write && ch.properties.writeWithoutResponse);
          break;
        }
      }
      if (matchedChar) break;
    } catch {
    }
  }

  if (!matchedChar) {
    device.gatt.disconnect();
    throw new Error('Bluetooth device connected, but no writable ESC/POS printer GATT characteristic was found.');
  }

  const id = makeSafeId('hw');
  liveBleHandles.set(id, { device, characteristic: matchedChar, useWithoutResponse });

  if (onDisconnect) {
    device.addEventListener('gattserverdisconnected', () => {
      liveBleHandles.delete(id);
      onDisconnect(id);
    });
  }

  const reg: RegisteredHardwareDevice = {
    id,
    tenantId,
    branchId,
    name: device.name || 'Bluetooth Thermal Printer',
    kind,
    connectionType: 'webbluetooth',
    protocol,
    paperWidthMm: 58,
    labelSize: '50x30',
    bluetoothDeviceId: device.id,
    drawerPin: 2,
    autoOpenDrawerOnCash: false,
    isDefault: false,
    status: 'connected',
    lastCheckedAtIso: new Date().toISOString(),
    createdAtIso: new Date().toISOString(),
  };

  appendHardwareActivity(tenantId, {
    deviceId: id,
    deviceName: reg.name,
    event: 'BLUETOOTH_PAIRED',
    outcome: 'ok',
    detail: 'Connected via Web Bluetooth GATT.',
  });
  return reg;
}

export async function reconnectDevice(
  device: RegisteredHardwareDevice,
  onDisconnect?: (deviceId: string) => void,
): Promise<{ status: HardwareStatus; error?: string; latencyMs?: number }> {
  try {
    if (device.connectionType === 'webusb') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const usb = (navigator as any).usb;
      if (!usb) return { status: 'error', error: 'WebUSB is not available in this browser.' };
      const devices = await usb.getDevices();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const match = devices.find((d: any) =>
        d.vendorId === device.vendorId &&
        d.productId === device.productId &&
        (!device.serialNumber || d.serialNumber === device.serialNumber),
      );
      if (!match) {
        return { status: 'disconnected', error: 'USB device not detected. Plug it in or re-pair.' };
      }
      const claimed = await openAndClaimUsbDevice(match);
      liveUsbHandles.set(device.id, { device: match, ...claimed });
      if (onDisconnect) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        usb.addEventListener('disconnect', (ev: any) => {
          if (ev.device === match) {
            liveUsbHandles.delete(device.id);
            onDisconnect(device.id);
          }
        });
      }
      return { status: 'connected' };
    }

    if (device.connectionType === 'webserial') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const serial = (navigator as any).serial;
      if (!serial) return { status: 'error', error: 'Web Serial is not available in this browser.' };
      const ports = await serial.getPorts();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const match = ports.find((p: any) => {
        const info = p.getInfo?.() || {};
        return device.vendorId ? info.usbVendorId === device.vendorId && info.usbProductId === device.productId : true;
      });
      if (!match) {
        return { status: 'disconnected', error: 'Serial port not detected. Check cable or re-pair.' };
      }
      if (!match.writable) {
        await match.open({ baudRate: device.baudRate || 9600 });
      }
      liveSerialHandles.set(device.id, { port: match });
      return { status: 'connected' };
    }

    if (device.connectionType === 'webbluetooth') {
      const handle = liveBleHandles.get(device.id);
      if (!handle) {
        return { status: 'disconnected', error: 'Bluetooth session expired. Click Pair Bluetooth to reconnect.' };
      }
      await handle.device.gatt.connect();
      return { status: 'connected' };
    }

    if (device.connectionType === 'network_tcp') {
      if (!device.host) return { status: 'error', error: 'Missing LAN IP address.' };
      const res = await authenticatedFetch('/api/hardware/network-probe', {
        method: 'POST',
        body: JSON.stringify({
          tenantId: device.tenantId,
          host: device.host,
          port: device.port || 9100,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.reachable) {
        return { status: 'error', error: String(data.error || 'Printer unreachable.') };
      }
      const mappedStatus: HardwareStatus =
        data.paperStatus === 'paper_out'
          ? 'paper_out'
          : data.paperStatus === 'paper_near_end'
            ? 'paper_near_end'
            : 'ready';
      return { status: mappedStatus, latencyMs: data.latencyMs };
    }

    return { status: 'unverified' };
  } catch (err) {
    return { status: 'error', error: err instanceof Error ? err.message : 'Unable to connect to device.' };
  }
}

export async function disconnectDevice(device: RegisteredHardwareDevice): Promise<void> {
  if (device.connectionType === 'webusb') {
    const handle = liveUsbHandles.get(device.id);
    if (handle?.device?.opened) {
      try {
        await handle.device.close();
      } catch {
      }
    }
    liveUsbHandles.delete(device.id);
  }
  if (device.connectionType === 'webserial') {
    const handle = liveSerialHandles.get(device.id);
    if (handle?.port) {
      try {
        await handle.port.close();
      } catch {
      }
    }
    liveSerialHandles.delete(device.id);
  }
  if (device.connectionType === 'webbluetooth') {
    const handle = liveBleHandles.get(device.id);
    if (handle?.device?.gatt?.connected) {
      try {
        handle.device.gatt.disconnect();
      } catch {
      }
    }
    liveBleHandles.delete(device.id);
  }
}

export async function sendRawBytesToDevice(
  device: RegisteredHardwareDevice,
  bytes: Uint8Array,
  meta: {
    jobId: string;
    kind: QueuedPrintJob['kind'];
    receiptNo?: string;
    queueOnFailure?: boolean;
  },
): Promise<{
  ok: boolean;
  queued?: boolean;
  paperStatus?: 'ready' | 'paper_near_end' | 'paper_out' | 'unknown';
  error?: string;
}> {
  try {
    if (device.connectionType === 'webusb') {
      const handle = liveUsbHandles.get(device.id);
      if (!handle || !handle.device.opened) {
        throw new Error('USB printer is disconnected. Reconnect or plug in the USB cable.');
      }
      await handle.device.transferOut(handle.outEndpoint, bytes);

      let paperStatus: 'ready' | 'paper_near_end' | 'paper_out' | 'unknown' = 'unknown';
      if (handle.inEndpoint && device.protocol === 'escpos' && meta.kind !== 'label') {
        try {
          await handle.device.transferOut(handle.outEndpoint, ESCPOS_COMMANDS.QUERY_PAPER_STATUS);
          const statusRes = await handle.device.transferIn(handle.inEndpoint, 1);
          if (statusRes?.data?.byteLength > 0) {
            paperStatus = parseEscPosPaperStatus(statusRes.data.getUint8(0));
          }
        } catch {
        }
      }
      appendHardwareActivity(device.tenantId, {
        deviceId: device.id,
        deviceName: device.name,
        event: `PRINT_${meta.kind.toUpperCase()}`,
        outcome: paperStatus === 'paper_out' ? 'warn' : 'ok',
        detail: `Sent ${bytes.length} bytes via WebUSB${paperStatus !== 'unknown' ? ` (paper: ${paperStatus})` : ''}.`,
      });
      return { ok: true, paperStatus };
    }

    if (device.connectionType === 'webserial') {
      const handle = liveSerialHandles.get(device.id);
      if (!handle?.port?.writable) {
        throw new Error('Serial device is disconnected.');
      }
      const writer = handle.port.writable.getWriter();
      try {
        await writer.write(bytes);
      } finally {
        writer.releaseLock();
      }
      appendHardwareActivity(device.tenantId, {
        deviceId: device.id,
        deviceName: device.name,
        event: `SEND_${meta.kind.toUpperCase()}`,
        outcome: 'ok',
        detail: `Sent ${bytes.length} bytes via Web Serial.`,
      });
      return { ok: true, paperStatus: 'unknown' };
    }

    if (device.connectionType === 'webbluetooth') {
      const handle = liveBleHandles.get(device.id);
      if (!handle || !handle.device.gatt?.connected) {
        throw new Error('Bluetooth printer is disconnected. Re-pair to resume printing.');
      }
      const chunkSize = 100;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const chunk = bytes.slice(offset, offset + chunkSize);
        if (handle.useWithoutResponse && handle.characteristic.writeValueWithoutResponse) {
          await handle.characteristic.writeValueWithoutResponse(chunk);
        } else {
          await handle.characteristic.writeValue(chunk);
        }
      }
      appendHardwareActivity(device.tenantId, {
        deviceId: device.id,
        deviceName: device.name,
        event: `PRINT_${meta.kind.toUpperCase()}`,
        outcome: 'ok',
        detail: `Sent ${bytes.length} bytes via Web Bluetooth.`,
      });
      return { ok: true, paperStatus: 'unknown' };
    }

    if (device.connectionType === 'network_tcp') {
      if (!device.host) throw new Error('LAN printer IP address is missing.');
      const res = await authenticatedFetch('/api/hardware/network-print', {
        method: 'POST',
        body: JSON.stringify({
          tenantId: device.tenantId,
          host: device.host,
          port: device.port || 9100,
          jobId: meta.jobId,
          deviceLabel: device.name,
          kind: meta.kind,
          receiptNo: meta.receiptNo,
          payloadBase64: bytesToBase64(bytes),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(String(data.error || `LAN print failed (${res.status}).`));
      }
      appendHardwareActivity(device.tenantId, {
        deviceId: device.id,
        deviceName: device.name,
        event: `PRINT_${meta.kind.toUpperCase()}`,
        outcome: 'ok',
        detail: `Sent ${data.bytesWritten || bytes.length} bytes to ${device.host}:${device.port || 9100} (${data.latencyMs ?? 0}ms).`,
      });
      return { ok: true, paperStatus: data.paperStatus || 'unknown' };
    }

    throw new Error(`Device connection type "${device.connectionType}" does not accept raw binary jobs.`);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Hardware write failed.';
    appendHardwareActivity(device.tenantId, {
      deviceId: device.id,
      deviceName: device.name,
      event: `PRINT_FAILED_${meta.kind.toUpperCase()}`,
      outcome: 'error',
      detail: message,
    });
    if (meta.queueOnFailure !== false) {
      enqueuePrintJob({
        jobId: meta.jobId,
        tenantId: device.tenantId,
        deviceId: device.id,
        deviceLabel: device.name,
        kind: meta.kind,
        receiptNo: meta.receiptNo,
        payloadBase64: bytesToBase64(bytes),
        attempts: 1,
        lastError: message,
        createdAtIso: new Date().toISOString(),
      });
      return { ok: false, queued: true, error: message };
    }
    return { ok: false, queued: false, error: message };
  }
}

export async function retryQueuedPrintJob(
  device: RegisteredHardwareDevice,
  job: QueuedPrintJob,
): Promise<{ ok: boolean; error?: string }> {
  const bytes = base64ToBytes(job.payloadBase64);
  const res = await sendRawBytesToDevice(device, bytes, {
    jobId: job.jobId,
    kind: job.kind,
    receiptNo: job.receiptNo,
    queueOnFailure: false,
  });
  if (res.ok) {
    removePrintJob(job.tenantId, job.jobId);
    return { ok: true };
  }
  const queue = loadPrintQueue(job.tenantId).map((j) =>
    j.jobId === job.jobId ? { ...j, attempts: j.attempts + 1, lastError: res.error } : j,
  );
  savePrintQueue(job.tenantId, queue);
  return { ok: false, error: res.error };
}

export async function triggerCashDrawerPulse(
  device: RegisteredHardwareDevice,
  options: { reason: 'cash_sale' | 'manual_authorized'; saleId?: string; overrideId?: string },
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (device.connectionType === 'network_tcp') {
    if (!device.host) return { ok: false, error: 'Missing LAN printer IP address.' };
    const res = await authenticatedFetch('/api/hardware/drawer-pulse', {
      method: 'POST',
      body: JSON.stringify({
        tenantId: device.tenantId,
        host: device.host,
        port: device.port || 9100,
        pin: device.drawerPin || 2,
        reason: options.reason,
        saleId: options.saleId,
        overrideId: options.overrideId,
        deviceLabel: device.name,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return { ok: false, error: String(data.error || 'Cash drawer pulse failed.') };
    }
    return {
      ok: true,
      message: 'Pulse sent to LAN printer RJ11 drawer port. Physical latch confirmation is not supported by standard RJ11 drawers.',
    };
  }

  const pulse = encodeCashDrawerPulse(device.drawerPin || 2);
  const res = await sendRawBytesToDevice(device, pulse, {
    jobId: makeSafeId('drw'),
    kind: 'test_page',
    queueOnFailure: false,
  });
  if (!res.ok) {
    return { ok: false, error: res.error || 'Unable to send cash drawer pulse.' };
  }
  return {
    ok: true,
    message: 'ESC/POS drawer pulse sent via local connection. Verify drawer opened physically (standard RJ11 drawers do not send open/closed feedback).',
  };
}

export async function sendPoleDisplayMessage(
  tenantId: string,
  line1: string,
  line2: string,
): Promise<boolean> {
  const devices = loadRegisteredDevices(tenantId).filter(
    (d) => d.kind === 'customer_display' && d.connectionType === 'webserial' && isDeviceHandleLive(d),
  );
  if (devices.length === 0) return false;
  const bytes = encodePoleDisplayText(line1, line2);
  let sent = false;
  for (const d of devices) {
    const res = await sendRawBytesToDevice(d, bytes, {
      jobId: makeSafeId('pole'),
      kind: 'pole_display',
      queueOnFailure: false,
    });
    if (res.ok) sent = true;
  }
  return sent;
}

export function getAssignedPrinter(
  tenantId: string,
  kind: 'receipt_printer' | 'label_printer',
  branchId?: string,
  terminalId?: string,
): RegisteredHardwareDevice | null {
  const devices = loadRegisteredDevices(tenantId).filter((d) => d.kind === kind);
  if (devices.length === 0) return null;
  if (terminalId) {
    const byTermDefault = devices.find((d) => d.assignedTerminalId === terminalId && d.isDefault);
    if (byTermDefault) return byTermDefault;
    const byTerm = devices.find((d) => d.assignedTerminalId === terminalId);
    if (byTerm) return byTerm;
  }
  if (branchId) {
    const byBranchDefault = devices.find((d) => d.branchId === branchId && d.isDefault);
    if (byBranchDefault) return byBranchDefault;
    const byBranch = devices.find((d) => d.branchId === branchId);
    if (byBranch) return byBranch;
  }
  return devices.find((d) => d.isDefault) || devices[0];
}
