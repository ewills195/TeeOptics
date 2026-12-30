import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Crosshair,
  Ruler,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CalibrationConfig,
  CalibrationPreset,
  Handedness,
  Point2D,
} from '../types/baseball';
import {
  computeScaleCalibrationPpm,
  estimatePpmFromTripodDistance,
} from '../engine/physics';
import { estimateCameraPpm } from '../engine/cameraController';
import { CameraHealthStrip } from './CameraHealthStrip';

interface CalibrationWizardModalProps {
  open: boolean;
  onClose: () => void;
  calibration: CalibrationConfig;
  presets: CalibrationPreset[];
  measuredFps: number;
  lumaMean: number | null;
  tiltDeg: number | null;
  needsMotionPermission: boolean;
  onRequestTiltPermission: () => void;
  onUpdateCalibration: (next: CalibrationConfig) => void;
  onSavePreset: (name: string, config: CalibrationConfig) => void;
  onDeletePreset: (presetId: string) => void;
  previewImageUrl: string | null;
  isCameraMode: boolean;
  baseFovDeg: number;
  hwZoom: number;
  swZoom: number;
}

const SCALE_PRESETS = [
  { label: '30" Tee Stem', inches: 30 },
  { label: '33" Bat', inches: 33 },
  { label: '34" Bat', inches: 34 },
  { label: '24" Ref', inches: 24 },
] as const;

export const CalibrationWizardModal: React.FC<CalibrationWizardModalProps> = ({
  open,
  onClose,
  calibration,
  presets,
  measuredFps,
  lumaMean,
  tiltDeg,
  needsMotionPermission,
  onRequestTiltPermission,
  onUpdateCalibration,
  onSavePreset,
  onDeletePreset,
  previewImageUrl,
  isCameraMode,
  baseFovDeg,
  hwZoom,
  swZoom,
}) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [tapMode, setTapMode] = useState<'tee' | 'scale'>('tee');
  const [scaleInches, setScaleInches] = useState<number>(30);
  const [scaleLabel, setScaleLabel] = useState<string>('30" Tee Stem');
  const [firstTap, setFirstTap] = useState<Point2D | null>(null);
  const [presetName, setPresetName] = useState('Basement Cage');
  const [presetSavedNotice, setPresetSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open) {
      setFirstTap(null);
      setPresetSavedNotice(null);
    }
  }, [open]);

  if (!open) return null;

  const isTiltWarn = tiltDeg !== null && Math.abs(tiltDeg) > 2;
  const isTiltLevel = tiltDeg !== null && Math.abs(tiltDeg) <= 2;
  const bubbleOffsetPct =
    tiltDeg === null ? 0 : Math.max(-42, Math.min(42, (tiltDeg / 10) * 42));
  const pxPerFt = Math.round(calibration.pixelsPerMeter * 0.3048);

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rawX = (e.clientX - rect.left) / rect.width;
    const rawY = (e.clientY - rect.top) / rect.height;
    const pt: Point2D = {
      x: Math.round(Math.max(0.03, Math.min(0.97, rawX)) * 1000) / 1000,
      y: Math.round(Math.max(0.03, Math.min(0.97, rawY)) * 1000) / 1000,
    };

    if (tapMode === 'tee') {
      onUpdateCalibration({
        ...calibration,
        teePoint: {
          x: Math.max(0.15, Math.min(0.85, pt.x)),
          y: Math.max(0.2, Math.min(0.82, pt.y)),
        },
      });
      return;
    }

    if (!firstTap) {
      setFirstTap(pt);
      return;
    }

    try {
      const ppm = Math.round(
        computeScaleCalibrationPpm(firstTap, pt, scaleInches, 640, 360),
      );
      onUpdateCalibration({
        ...calibration,
        pixelsPerMeter: ppm,
        scaleReference: {
          p1: firstTap,
          p2: pt,
          referenceInches: scaleInches,
          label: scaleLabel,
        },
      });
      setFirstTap(null);
    } catch {
      setFirstTap(pt);
    }
  };

  const handleDistanceChange = (distanceM: number) => {
    const nextPpm = Math.round(
      isCameraMode
        ? estimateCameraPpm(distanceM, baseFovDeg, hwZoom, swZoom, 640)
        : estimatePpmFromTripodDistance(distanceM, 640),
    );
    onUpdateCalibration({
      ...calibration,
      cameraDistanceM: distanceM,
      pixelsPerMeter: nextPpm,
      scaleReference: null,
    });
  };

  const handleHandednessChange = (handedness: Handedness) => {
    onUpdateCalibration({
      ...calibration,
      handedness,
      launchDirection: handedness === 'RHH' ? 'right' : 'left',
    });
  };

  const handleApplyPreset = (preset: CalibrationPreset) => {
    onUpdateCalibration({
      ...calibration,
      teePoint: { ...preset.teePoint },
      cameraDistanceM: preset.cameraDistanceM,
      pixelsPerMeter: preset.pixelsPerMeter,
      handedness: preset.handedness,
      launchDirection: preset.launchDirection,
      scaleReference: preset.scaleReference ?? null,
      cameraRollDeg: preset.cameraRollDeg ?? 0,
      ballColorMode: preset.ballColorMode ?? calibration.ballColorMode,
    });
    setPresetSavedNotice(`Applied preset "${preset.name}"`);
    window.setTimeout(() => setPresetSavedNotice(null), 2200);
  };

  const handleSaveCurrentPreset = () => {
    const cleanName = presetName.trim() || 'Basement Cage';
    onSavePreset(cleanName, {
      ...calibration,
      cameraRollDeg: tiltDeg ?? calibration.cameraRollDeg ?? 0,
    });
    setPresetSavedNotice(`Saved "${cleanName}"`);
    window.setTimeout(() => setPresetSavedNotice(null), 2400);
  };

  const dir = calibration.launchDirection === 'right' ? 1 : -1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Tripod Calibration Wizard"
      data-testid="calibration-wizard-modal"
      className="fixed inset-0 z-50 bg-[#0B0F14]/88 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
    >
      <div className="w-full max-w-2xl max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-3rem)] rounded-2xl bg-[#131A22] border border-[#24303F] shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-[#24303F] shrink-0">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-wide text-[#F4F7FA] leading-none">
              Cage Calibration Wizard
            </h2>
            <p className="text-xs text-[#8FA1B3] mt-1">
              Step {step} of 2 ·{' '}
              {step === 1
                ? 'Level tripod & frame batter reticle'
                : '1-tap tee anchor, 2-tap scale & saved preset'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close calibration wizard"
            className="min-h-[40px] min-w-[40px] rounded-xl bg-[#0B0F14] border border-[#24303F] text-[#CBD5E1] hover:bg-[#1A232E] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live Step Tabs + Health Strip */}
        <div className="px-4 sm:px-5 pt-3 space-y-2.5 shrink-0">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className={`min-h-[38px] px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                step === 1
                  ? 'bg-amber-500/15 border-amber-500/60 text-amber-300'
                  : 'bg-[#0B0F14] border-[#24303F] text-[#8FA1B3]'
              }`}
            >
              <Compass className="w-3.5 h-3.5" />
              1. Level & Reticle
            </button>
            <button
              type="button"
              onClick={() => setStep(2)}
              className={`min-h-[38px] px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                step === 2
                  ? 'bg-amber-500/15 border-amber-500/60 text-amber-300'
                  : 'bg-[#0B0F14] border-[#24303F] text-[#8FA1B3]'
              }`}
            >
              <Ruler className="w-3.5 h-3.5" />
              2. Anchor, Scale & Preset
            </button>
          </div>

          <CameraHealthStrip
            measuredFps={measuredFps}
            lumaMean={lumaMean}
            tiltDeg={tiltDeg}
            calibration={calibration}
            compact
          />
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-4 flex-1 min-h-0 overflow-y-auto">
          {step === 1 ? (
            <>
              {/* Translucent Batter / Tee Reticle Preview */}
              <div className="relative aspect-video rounded-xl overflow-hidden border border-[#24303F] bg-[#0B0F14]">
                {previewImageUrl && (
                  <img
                    src={previewImageUrl}
                    alt="Live camera calibration preview"
                    className="absolute inset-0 w-full h-full object-cover opacity-80"
                  />
                )}
                <svg
                  viewBox="0 0 640 360"
                  className="absolute inset-0 w-full h-full pointer-events-none"
                >
                  {/* Rule of thirds */}
                  <line x1="213" y1="0" x2="213" y2="360" stroke="rgba(244,247,250,0.16)" strokeWidth="1" />
                  <line x1="427" y1="0" x2="427" y2="360" stroke="rgba(244,247,250,0.16)" strokeWidth="1" />
                  <line x1="0" y1="120" x2="640" y2="120" stroke="rgba(244,247,250,0.16)" strokeWidth="1" />
                  <line x1="0" y1="240" x2="640" y2="240" stroke="rgba(244,247,250,0.16)" strokeWidth="1" />

                  {/* Translucent batter silhouette guide */}
                  <g
                    transform={`translate(${calibration.teePoint.x * 640 - dir * 105}, ${calibration.teePoint.y * 360 - 60})`}
                    opacity="0.5"
                  >
                    <circle cx="0" cy="0" r="18" fill="rgba(56,189,248,0.22)" stroke="#38BDF8" strokeWidth="2" strokeDasharray="4 3" />
                    <rect x="-20" y="22" width="40" height="72" rx="14" fill="rgba(56,189,248,0.16)" stroke="#38BDF8" strokeWidth="2" strokeDasharray="5 4" />
                    <line x1="-10" y1="94" x2="-22" y2="162" stroke="#38BDF8" strokeWidth="3" strokeDasharray="5 4" />
                    <line x1="10" y1="94" x2="22" y2="162" stroke="#38BDF8" strokeWidth="3" strokeDasharray="5 4" />
                    <text x="0" y="-26" textAnchor="middle" fill="#38BDF8" fontSize="11" fontFamily="JetBrains Mono, monospace" fontWeight="600">
                      BATTER ({calibration.handedness})
                    </text>
                  </g>

                  {/* Tee stem & ball anchor guide */}
                  <line
                    x1={calibration.teePoint.x * 640}
                    y1={calibration.teePoint.y * 360}
                    x2={calibration.teePoint.x * 640}
                    y2={330}
                    stroke="#F59E0B"
                    strokeWidth="3"
                    strokeDasharray="6 4"
                  />
                  <circle
                    cx={calibration.teePoint.x * 640}
                    cy={calibration.teePoint.y * 360}
                    r="14"
                    fill="rgba(245,158,11,0.2)"
                    stroke="#F59E0B"
                    strokeWidth="2.5"
                  />
                  <text
                    x={calibration.teePoint.x * 640}
                    y={calibration.teePoint.y * 360 - 22}
                    textAnchor="middle"
                    fill="#FDE68A"
                    fontSize="11"
                    fontFamily="JetBrains Mono, monospace"
                    fontWeight="600"
                  >
                    TEE
                  </text>
                </svg>
              </div>

              {/* Digital Level Bubble */}
              <div className="p-3.5 rounded-xl bg-[#0B0F14] border border-[#24303F] space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#F4F7FA] inline-flex items-center gap-1.5">
                    <Compass className="w-4 h-4 text-amber-400" />
                    Digital Horizon Level
                  </span>
                  <span
                    className={`font-mono-tabular font-bold ${
                      isTiltLevel
                        ? 'text-emerald-400'
                        : isTiltWarn
                          ? 'text-amber-400'
                          : 'text-[#8FA1B3]'
                    }`}
                  >
                    {tiltDeg === null
                      ? 'Sensor N/A'
                      : `${tiltDeg >= 0 ? '+' : ''}${tiltDeg.toFixed(1)}°`}
                  </span>
                </div>

                {/* Spirit-level tube */}
                <div className="relative h-7 rounded-full bg-[#131A22] border border-[#24303F] overflow-hidden flex items-center justify-center">
                  {/* Center ±2° tolerance gate */}
                  <div className="absolute top-0 bottom-0 w-10 border-x border-emerald-500/50 bg-emerald-500/10" />
                  {/* Moving bubble */}
                  <div
                    className={`absolute w-5 h-5 rounded-full shadow-md transition-transform duration-100 ${
                      isTiltLevel
                        ? 'bg-emerald-400'
                        : isTiltWarn
                          ? 'bg-amber-400'
                          : 'bg-[#64748B]'
                    }`}
                    style={{
                      transform: `translateX(${bubbleOffsetPct * 2.6}px)`,
                    }}
                  />
                </div>

                {isTiltWarn && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-500/15 border border-amber-500/40 text-xs text-amber-200"
                  >
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>
                      Tripod tilted {Math.abs(tiltDeg).toFixed(1)}° — level phone within ±2° for accurate launch angles.
                    </span>
                  </div>
                )}

                {isTiltLevel && (
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/12 border border-emerald-500/35 text-xs text-emerald-300">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    Tripod level locked within ±2°.
                  </div>
                )}

                {tiltDeg === null && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8FA1B3]">
                    <span>Tilt sensor unavailable on this device — align horizon grid manually.</span>
                    {needsMotionPermission && (
                      <button
                        type="button"
                        onClick={onRequestTiltPermission}
                        className="min-h-[32px] px-2.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 font-semibold"
                      >
                        Enable Sensor
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Handedness & Distance Quick Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3 rounded-xl bg-[#0B0F14] border border-[#24303F] space-y-2">
                  <span className="text-[11px] font-mono-tabular uppercase text-[#8FA1B3]">
                    Batter Side
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['RHH', 'LHH'] as const).map((side) => (
                      <button
                        key={side}
                        type="button"
                        onClick={() => handleHandednessChange(side)}
                        className={`min-h-[38px] rounded-lg border text-xs font-semibold transition-colors ${
                          calibration.handedness === side
                            ? 'bg-amber-500 text-[#0B0F14] border-amber-500'
                            : 'bg-[#131A22] border-[#24303F] text-[#CBD5E1]'
                        }`}
                      >
                        {side === 'RHH' ? 'Right (RHH)' : 'Left (LHH)'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#0B0F14] border border-[#24303F] space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono-tabular">
                    <span className="uppercase text-[#8FA1B3]">Tripod Distance</span>
                    <span className="text-[#F4F7FA]">
                      {calibration.cameraDistanceM.toFixed(1)} m ({(calibration.cameraDistanceM * 3.281).toFixed(1)} ft)
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Tripod distance meters"
                    min={1.6}
                    max={4.2}
                    step={0.1}
                    value={calibration.cameraDistanceM}
                    onChange={(e) => handleDistanceChange(Number(e.target.value))}
                    className="w-full telemetry-slider"
                  />
                </div>
              </div>
            </>
          ) : (
            <>
              {/* Step 2 Mode Toggle: 1-Tap Tee Anchor vs 2-Tap Scale */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex p-1 rounded-xl bg-[#0B0F14] border border-[#24303F]">
                  <button
                    type="button"
                    onClick={() => {
                      setTapMode('tee');
                      setFirstTap(null);
                    }}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                      tapMode === 'tee'
                        ? 'bg-amber-500 text-[#0B0F14]'
                        : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                    }`}
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    1-Tap Tee Ball
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTapMode('scale');
                      setFirstTap(null);
                    }}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                      tapMode === 'scale'
                        ? 'bg-amber-500 text-[#0B0F14]'
                        : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                    }`}
                  >
                    <Ruler className="w-3.5 h-3.5" />
                    2-Tap Scale
                  </button>
                </div>

                <span className="text-xs font-mono-tabular text-[#CBD5E1]">
                  {pxPerFt} px/ft ({calibration.pixelsPerMeter} px/m)
                  {calibration.scaleReference ? ' · LOCKED' : ' · est'}
                </span>
              </div>

              {tapMode === 'scale' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {SCALE_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => {
                        setScaleInches(p.inches);
                        setScaleLabel(p.label);
                        setFirstTap(null);
                      }}
                      className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-mono-tabular ${
                        scaleInches === p.inches
                          ? 'bg-[#24303F] border-amber-500/70 text-amber-300 font-semibold'
                          : 'bg-[#0B0F14] border-[#24303F] text-[#8FA1B3]'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                  <span className="text-[11px] text-amber-200 ml-1">
                    {!firstTap
                      ? `Tap Point 1 (start of ${scaleLabel})`
                      : `Tap Point 2 (end of ${scaleLabel})`}
                  </span>
                </div>
              )}

              {/* Interactive Calibration Canvas */}
              <div
                onClick={handleStageClick}
                className="relative aspect-video rounded-xl overflow-hidden border border-amber-500/40 bg-[#0B0F14] cursor-crosshair select-none"
              >
                {previewImageUrl && (
                  <img
                    src={previewImageUrl}
                    alt="Tap to calibrate tee anchor or scale"
                    className="absolute inset-0 w-full h-full object-cover pointer-events-none"
                  />
                )}
                <svg
                  viewBox="0 0 640 360"
                  className="absolute inset-0 w-full h-full pointer-events-none"
                >
                  {/* Tee crosshair */}
                  <line
                    x1={calibration.teePoint.x * 640}
                    y1={0}
                    x2={calibration.teePoint.x * 640}
                    y2={360}
                    stroke="rgba(245,158,11,0.35)"
                    strokeDasharray="5 5"
                  />
                  <line
                    x1={0}
                    y1={calibration.teePoint.y * 360}
                    x2={640}
                    y2={calibration.teePoint.y * 360}
                    stroke="rgba(245,158,11,0.35)"
                    strokeDasharray="5 5"
                  />
                  <circle
                    cx={calibration.teePoint.x * 640}
                    cy={calibration.teePoint.y * 360}
                    r="16"
                    fill="rgba(245,158,11,0.18)"
                    stroke="#F59E0B"
                    strokeWidth="2.5"
                  />

                  {/* Saved 2-tap reference line */}
                  {calibration.scaleReference && !firstTap && (
                    <>
                      <line
                        x1={calibration.scaleReference.p1.x * 640}
                        y1={calibration.scaleReference.p1.y * 360}
                        x2={calibration.scaleReference.p2.x * 640}
                        y2={calibration.scaleReference.p2.y * 360}
                        stroke="#10B981"
                        strokeWidth="3"
                        strokeDasharray="5 3"
                      />
                      <circle cx={calibration.scaleReference.p1.x * 640} cy={calibration.scaleReference.p1.y * 360} r="6" fill="#10B981" />
                      <circle cx={calibration.scaleReference.p2.x * 640} cy={calibration.scaleReference.p2.y * 360} r="6" fill="#10B981" />
                    </>
                  )}

                  {/* In-progress first tap */}
                  {firstTap && (
                    <>
                      <circle cx={firstTap.x * 640} cy={firstTap.y * 360} r="7" fill="#22D3EE" />
                      <text x={firstTap.x * 640 + 10} y={firstTap.y * 360 + 4} fill="#67E8F9" fontSize="12" fontFamily="JetBrains Mono, monospace" fontWeight="700">
                        P1
                      </text>
                    </>
                  )}
                </svg>

                <div className="absolute bottom-2 left-2 px-2 py-1 rounded bg-[#0B0F14]/82 border border-[#24303F] text-[10px] font-mono-tabular text-[#CBD5E1] pointer-events-none">
                  {tapMode === 'tee'
                    ? `Tee (${Math.round(calibration.teePoint.x * 100)}%, ${Math.round(calibration.teePoint.y * 100)}%) — Tap to anchor`
                    : !firstTap
                      ? `Tap end #1 of ${scaleLabel}`
                      : `Tap end #2 of ${scaleLabel}`}
                </div>
              </div>

              {/* Saved Reusable Presets (e.g., "Basement Cage") */}
              <div className="p-3.5 rounded-xl bg-[#0B0F14] border border-[#24303F] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#F4F7FA] inline-flex items-center gap-1.5">
                    <Bookmark className="w-3.5 h-3.5 text-amber-400" />
                    Saved Cage Presets
                  </span>
                  {presetSavedNotice && (
                    <span className="text-[11px] text-emerald-400 font-medium">
                      {presetSavedNotice}
                    </span>
                  )}
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    placeholder="Basement Cage"
                    aria-label="Calibration preset name"
                    className="flex-1 min-h-[38px] px-3 rounded-lg bg-[#131A22] border border-[#24303F] text-xs text-[#F4F7FA] focus:outline-none focus:border-amber-500"
                  />
                  <button
                    type="button"
                    onClick={handleSaveCurrentPreset}
                    className="min-h-[38px] px-3.5 rounded-lg bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 whitespace-nowrap"
                  >
                    Save Preset
                  </button>
                </div>

                <div className="space-y-1.5 max-h-32 overflow-y-auto">
                  {presets.map((preset) => (
                    <div
                      key={preset.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#131A22] border border-[#24303F] text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#F4F7FA] truncate">
                          {preset.name}
                        </div>
                        <div className="text-[10px] font-mono-tabular text-[#8FA1B3]">
                          {preset.handedness} · {preset.cameraDistanceM.toFixed(1)}m ·{' '}
                          {Math.round(preset.pixelsPerMeter * 0.3048)} px/ft
                          {preset.scaleReference ? ' (2-tap)' : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleApplyPreset(preset)}
                          className="min-h-[30px] px-2.5 rounded-md bg-[#1A232E] border border-[#24303F] text-[11px] font-medium text-amber-300 hover:bg-[#24303F]"
                        >
                          Apply
                        </button>
                        {presets.length > 1 && (
                          <button
                            type="button"
                            aria-label={`Delete preset ${preset.name}`}
                            onClick={() => onDeletePreset(preset.id)}
                            className="min-h-[30px] min-w-[30px] rounded-md text-[#64748B] hover:text-rose-400 hover:bg-[#0B0F14] flex items-center justify-center"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer Navigation */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-t border-[#24303F] bg-[#0F151C]">
          {step === 2 ? (
            <button
              type="button"
              onClick={() => setStep(1)}
              className="min-h-[42px] px-3.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E] inline-flex items-center gap-1"
            >
              <ChevronLeft className="w-4 h-4" />
              Back
            </button>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            {step === 1 ? (
              <button
                type="button"
                onClick={() => setStep(2)}
                className="min-h-[42px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 inline-flex items-center gap-1"
              >
                Next: Anchor & Scale
                <ChevronRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] px-5 rounded-xl bg-emerald-500 text-[#0B0F14] text-xs font-semibold hover:bg-emerald-400 inline-flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                Done & Lock Tripod
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
