import React, { useMemo } from 'react';

// Standard Code128-B bar/space module patterns (values 0..106)
const CODE128_PATTERNS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
];

export function encodeCode128BBars(rawValue: string): { totalWidth: number; bars: Array<{ x: number; w: number }> } {
  const safe = rawValue.replace(/[^\x20-\x7E]/g, '').slice(0, 64);
  if (!safe) return { totalWidth: 0, bars: [] };
  const codes: number[] = [104]; // Start Code B
  let checksum = 104;
  for (let i = 0; i < safe.length; i += 1) {
    const val = safe.charCodeAt(i) - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop

  const bars: Array<{ x: number; w: number }> = [];
  let cursor = 10; // Quiet zone left
  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code];
    for (let i = 0; i < pattern.length; i += 1) {
      const w = Number(pattern[i]);
      if (i % 2 === 0) {
        bars.push({ x: cursor, w });
      }
      cursor += w;
    }
  }
  return { totalWidth: cursor + 10, bars };
}

interface BarcodeSvgProps {
  value: string;
  height?: number;
  showText?: boolean;
  className?: string;
}

export function BarcodeSvg({ value, height = 44, showText = true, className = '' }: BarcodeSvgProps) {
  const encoded = useMemo(() => encodeCode128BBars(value), [value]);
  if (!value || encoded.totalWidth === 0) return null;

  return (
    <div className={`inline-flex flex-col items-center bg-white text-black px-2 py-1 ${className}`}>
      <svg
        viewBox={`0 0 ${encoded.totalWidth} ${height}`}
        className="w-full h-auto max-w-[240px]"
        role="img"
        aria-label={`Barcode ${value}`}
        shapeRendering="crispEdges"
      >
        <rect x="0" y="0" width={encoded.totalWidth} height={height} fill="#ffffff" />
        {encoded.bars.map((bar, idx) => (
          <rect key={idx} x={bar.x} y={0} width={bar.w} height={height} fill="#000000" />
        ))}
      </svg>
      {showText && (
        <span className="mt-0.5 font-mono text-[10px] tracking-[0.18em] text-black select-all">
          {value}
        </span>
      )}
    </div>
  );
}
