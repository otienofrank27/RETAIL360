import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface ReceiptQrCodeProps {
  value: string;
  size?: number;
  className?: string;
}

/**
 * Generates a real standards-compliant ISO/IEC 18004 QR code as crisp inline SVG.
 */
export function ReceiptQrCode({ value, size = 96, className = '' }: ReceiptQrCodeProps) {
  const [svgMarkup, setSvgMarkup] = useState<string>('');

  useEffect(() => {
    let active = true;
    const payload = (value || '').trim();
    if (!payload) {
      setSvgMarkup('');
      return;
    }
    QRCode.toString(payload, {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#000000',
        light: '#FFFFFF',
      },
      width: size,
    })
      .then((svg) => {
        if (active) setSvgMarkup(svg);
      })
      .catch(() => {
        if (active) setSvgMarkup('');
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  if (!svgMarkup) {
    return (
      <div
        style={{ width: size, height: size }}
        className={`border border-slate-300 bg-slate-50 flex items-center justify-center text-[9px] text-slate-400 font-mono ${className}`}
      >
        QR
      </div>
    );
  }

  return (
    <div
      style={{ width: size, height: size }}
      className={`inline-block leading-none [&>svg]:w-full [&>svg]:h-full [&>svg]:block ${className}`}
      // Safe: generated strictly from qrcode.toString() vector matrix with no user HTML
      dangerouslySetInnerHTML={{ __html: svgMarkup }}
    />
  );
}
