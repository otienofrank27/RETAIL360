import { useEffect, useRef } from 'react';

export type BarcodeFormat = 'EAN-13' | 'EAN-8' | 'UPC-A' | 'CODE-128' | 'CODE-39' | 'QR' | 'OTHER';

export interface ScannedBarcodeEvent {
  value: string;
  format: BarcodeFormat;
  checksumValid: boolean | null;
  avgIntervalMs: number;
  timestampIso: string;
}

export function verifyEanChecksum(digits: string): boolean {
  if (!/^\d{8}$|^\d{12}$|^\d{13}$/.test(digits)) return false;
  const arr = digits.split('').map(Number);
  const check = arr.pop()!;
  let sum = 0;
  const rev = arr.reverse();
  for (let i = 0; i < rev.length; i += 1) {
    sum += rev[i] * (i % 2 === 0 ? 3 : 1);
  }
  const computed = (10 - (sum % 10)) % 10;
  return computed === check;
}

export function classifyBarcodeFormat(raw: string): { format: BarcodeFormat; checksumValid: boolean | null } {
  const value = raw.trim();
  if (/^\d{13}$/.test(value)) {
    return { format: 'EAN-13', checksumValid: verifyEanChecksum(value) };
  }
  if (/^\d{12}$/.test(value)) {
    return { format: 'UPC-A', checksumValid: verifyEanChecksum(value) };
  }
  if (/^\d{8}$/.test(value)) {
    return { format: 'EAN-8', checksumValid: verifyEanChecksum(value) };
  }
  if (/^https?:\/\//i.test(value) || value.includes('|') || value.includes('{') || value.length > 24) {
    return { format: 'QR', checksumValid: null };
  }
  if (/^[A-Z0-9\-. $/+%]+$/.test(value)) {
    return { format: 'CODE-39', checksumValid: null };
  }
  if (/^[\x20-\x7E]{3,}$/.test(value)) {
    return { format: 'CODE-128', checksumValid: null };
  }
  return { format: 'OTHER', checksumValid: null };
}

export interface BarcodeScannerOptions {
  enabled: boolean;
  onScan: (event: ScannedBarcodeEvent) => void;
  maxIntervalMs?: number;
  minLength?: number;
  dedupeWindowMs?: number;
}

/**
 * Global listener for USB, Bluetooth, and 2.4GHz HID keyboard-wedge barcode/QR scanners.
 * Distinguishes fast scanner keystroke bursts from normal human typing and suppresses
 * accidental duplicate scans within the dedupe window.
 */
export function useBarcodeScanner({
  enabled,
  onScan,
  maxIntervalMs = 65,
  minLength = 3,
  dedupeWindowMs = 350,
}: BarcodeScannerOptions): void {
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    let buffer = '';
    let firstKeyMs = 0;
    let lastKeyMs = 0;
    let intervals: number[] = [];
    let lastEmittedValue = '';
    let lastEmittedMs = 0;

    const reset = () => {
      buffer = '';
      firstKeyMs = 0;
      lastKeyMs = 0;
      intervals = [];
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        reset();
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      if (active) {
        const tag = active.tagName.toLowerCase();
        const type = (active.getAttribute('type') || '').toLowerCase();
        // Never intercept password / PIN fields
        if (tag === 'input' && type === 'password') {
          reset();
          return;
        }
      }

      const now = performance.now();

      if (e.key === 'Enter' || e.key === 'Tab') {
        if (buffer.length >= minLength) {
          const avgInterval =
            intervals.length > 0
              ? intervals.reduce((a, b) => a + b, 0) / intervals.length
              : 0;
          const totalDuration = now - firstKeyMs;
          const isScannerBurst =
            avgInterval <= maxIntervalMs ||
            (buffer.length >= 6 && totalDuration <= maxIntervalMs * buffer.length);

          if (isScannerBurst) {
            const value = buffer.trim();
            const isDuplicate =
              value === lastEmittedValue && now - lastEmittedMs < dedupeWindowMs;
            reset();
            if (!isDuplicate) {
              lastEmittedValue = value;
              lastEmittedMs = now;
              const { format, checksumValid } = classifyBarcodeFormat(value);
              e.preventDefault();
              e.stopPropagation();
              onScanRef.current({
                value,
                format,
                checksumValid,
                avgIntervalMs: Math.round(avgInterval * 10) / 10,
                timestampIso: new Date().toISOString(),
              });
            }
            return;
          }
        }
        reset();
        return;
      }

      if (e.key.length === 1) {
        if (lastKeyMs > 0) {
          const delta = now - lastKeyMs;
          if (delta > maxIntervalMs * 2.5) {
            // Too slow to be a single scan burst; restart buffer
            buffer = e.key;
            firstKeyMs = now;
            lastKeyMs = now;
            intervals = [];
            return;
          }
          intervals.push(delta);
        } else {
          firstKeyMs = now;
        }
        lastKeyMs = now;
        buffer += e.key;
        if (buffer.length > 128) reset();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [enabled, maxIntervalMs, minLength, dedupeWindowMs]);
}
