import React, { useMemo } from 'react';
import { encode } from 'uqr';

interface QrCodeSvgProps {
  value: string;
  size?: number;
  label?: string;
  className?: string;
}

/**
 * Pure React SVG QR code renderer backed by zero-dependency `uqr`.
 * Includes a bright white quiet zone so phone cameras scan reliably off a 43" TV screen.
 */
export const QrCodeSvg: React.FC<QrCodeSvgProps> = ({
  value,
  size = 240,
  label = 'Pairing QR code',
  className = '',
}) => {
  const { pathD, totalSize } = useMemo(() => {
    const result = encode(value, { ecc: 'M', border: 2 });
    const modules = result.data;
    const dim = modules.length;
    let d = '';
    for (let y = 0; y < dim; y++) {
      const row = modules[y];
      for (let x = 0; x < dim; x++) {
        if (row[x]) {
          d += `M${x},${y}h1v1h-1z`;
        }
      }
    }
    return { pathD: d, totalSize: dim };
  }, [value]);

  return (
    <div
      className={`inline-flex items-center justify-center rounded-2xl bg-white p-3 shadow-lg ${className}`}
    >
      <svg
        role="img"
        aria-label={label}
        width={size}
        height={size}
        viewBox={`0 0 ${totalSize} ${totalSize}`}
        shapeRendering="crispEdges"
        className="block w-full h-full max-w-full max-h-full"
      >
        <rect width={totalSize} height={totalSize} fill="#FFFFFF" />
        <path d={pathD} fill="#0B0F14" />
      </svg>
    </div>
  );
};
