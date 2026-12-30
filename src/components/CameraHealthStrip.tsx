import React from 'react';
import { Compass, Gauge, Ruler, Sun } from 'lucide-react';
import type { CalibrationConfig } from '../types/baseball';

interface CameraHealthStripProps {
  measuredFps: number;
  lumaMean: number | null;
  tiltDeg: number | null;
  calibration: CalibrationConfig;
  compact?: boolean;
  className?: string;
}

type PillTone = 'green' | 'amber' | 'red' | 'neutral';

function toneClasses(tone: PillTone): { pill: string; dot: string } {
  if (tone === 'green') {
    return {
      pill: 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300',
      dot: 'bg-emerald-400',
    };
  }
  if (tone === 'amber') {
    return {
      pill: 'bg-amber-500/12 border-amber-500/40 text-amber-300',
      dot: 'bg-amber-400',
    };
  }
  if (tone === 'red') {
    return {
      pill: 'bg-rose-500/15 border-rose-500/45 text-rose-300',
      dot: 'bg-rose-400',
    };
  }
  return {
    pill: 'bg-[#0B0F14] border-[#24303F] text-[#8FA1B3]',
    dot: 'bg-[#64748B]',
  };
}

/**
 * Compact Camera Health Strip displaying real-time Measured FPS, Lighting Brightness,
 * Phone Tilt (°), and Calibration Scale (px/ft) with Green / Amber / Red pills.
 */
export const CameraHealthStrip: React.FC<CameraHealthStripProps> = ({
  measuredFps,
  lumaMean,
  tiltDeg,
  calibration,
  compact = false,
  className = '',
}) => {
  // 1. FPS health
  const fpsTone: PillTone =
    measuredFps >= 60 ? 'green' : measuredFps >= 30 ? 'amber' : 'red';
  const fpsText = `${Math.round(measuredFps)} fps`;

  // 2. Lighting Brightness health (0..255 luma mean)
  let lightTone: PillTone = 'neutral';
  let lightText = 'Auto';
  if (lumaMean !== null && Number.isFinite(lumaMean)) {
    const l = Math.round(lumaMean);
    if (l >= 90 && l <= 210) {
      lightTone = 'green';
      lightText = `Good (${l})`;
    } else if ((l >= 55 && l < 90) || (l > 210 && l <= 235)) {
      lightTone = 'amber';
      lightText = l < 90 ? `Dim (${l})` : `Bright (${l})`;
    } else {
      lightTone = 'red';
      lightText = l < 55 ? `Dark (${l})` : `Glare (${l})`;
    }
  }

  // 3. Phone Tilt (°)
  let tiltTone: PillTone = 'neutral';
  let tiltText = 'N/A';
  if (tiltDeg !== null && Number.isFinite(tiltDeg)) {
    const abs = Math.abs(tiltDeg);
    tiltTone = abs <= 2 ? 'green' : abs <= 4.5 ? 'amber' : 'red';
    tiltText = `${tiltDeg >= 0 ? '+' : ''}${tiltDeg.toFixed(1)}°`;
  }

  // 4. Calibration Scale (px/ft derived from px/m)
  const pxPerFt = Math.round(calibration.pixelsPerMeter * 0.3048);
  const scaleLocked = Boolean(calibration.scaleReference);
  const scaleTone: PillTone =
    pxPerFt < 25 || pxPerFt > 300
      ? 'red'
      : scaleLocked && pxPerFt >= 40 && pxPerFt <= 220
        ? 'green'
        : 'amber';
  const scaleText = `${pxPerFt} px/ft${scaleLocked ? '' : ' est'}`;

  const items: Array<{
    key: string;
    label: string;
    value: string;
    tone: PillTone;
    Icon: typeof Gauge;
  }> = [
    { key: 'fps', label: 'FPS', value: fpsText, tone: fpsTone, Icon: Gauge },
    { key: 'light', label: 'Light', value: lightText, tone: lightTone, Icon: Sun },
    { key: 'tilt', label: 'Tilt', value: tiltText, tone: tiltTone, Icon: Compass },
    { key: 'scale', label: 'Scale', value: scaleText, tone: scaleTone, Icon: Ruler },
  ];

  return (
    <div
      data-testid="camera-health-strip"
      className={`grid grid-cols-2 sm:grid-cols-4 gap-1.5 ${className}`}
    >
      {items.map(({ key, label, value, tone, Icon }) => {
        const cls = toneClasses(tone);
        return (
          <div
            key={key}
            className={`flex items-center justify-between gap-1.5 rounded-lg border font-mono-tabular ${
              compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
            } ${cls.pill}`}
          >
            <span className="inline-flex items-center gap-1 min-w-0 opacity-90">
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${cls.dot}`} />
              <Icon className="w-3 h-3 shrink-0 hidden sm:inline" />
              <span className="truncate">{label}</span>
            </span>
            <span className="font-semibold whitespace-nowrap">{value}</span>
          </div>
        );
      })}
    </div>
  );
};
