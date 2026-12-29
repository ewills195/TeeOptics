import React from 'react';
import {
  Camera,
  Crosshair,
  Flashlight,
  FlipHorizontal,
  Focus,
  Gauge,
  Grid3x3,
  Move,
  RefreshCw,
  SlidersHorizontal,
  Sun,
  SwitchCamera,
  Zap,
  ZoomIn,
} from 'lucide-react';
import type {
  CameraDeviceOption,
  CameraResolutionPreset,
  CameraTrackCapabilitiesSummary,
  CameraViewTransform,
} from '../types/baseball';

interface CameraDirectorPanelProps {
  devices: CameraDeviceOption[];
  activeOption: CameraDeviceOption | null;
  caps: CameraTrackCapabilitiesSummary;
  videoSize: { width: number; height: number };
  aspectCropped: boolean;
  measuredFps: number;
  targetFps: number;
  resolutionPreset: CameraResolutionPreset;
  hardwareZoom: number;
  viewTransform: CameraViewTransform;
  focusLocked: boolean;
  focusDistance: number;
  fastShutterEnabled: boolean;
  exposureComp: number;
  torchEnabled: boolean;
  showFramingGrid: boolean;
  tiltDeg: number | null;
  needsMotionPermission: boolean;
  directorMode: boolean;
  usingWorker: boolean;
  wakeLockActive: boolean;
  probingFps: boolean;
  probeNote: string | null;
  scaleStaleNote: string | null;
  onSelectDevice: (deviceId: string) => void;
  onFlipFacing: () => void;
  onRescanDevices: () => void;
  onChangeTargetFps: (fps: number) => void;
  onProbeMaxFps: () => void;
  onChangeResolution: (preset: CameraResolutionPreset) => void;
  onChangeCombinedZoom: (targetTotalZoom: number) => void;
  onChangeViewTransform: (next: CameraViewTransform) => void;
  onToggleFocusLock: () => void;
  onChangeFocusDistance: (distance: number) => void;
  onToggleFastShutter: () => void;
  onChangeExposureComp: (ev: number) => void;
  onToggleTorch: () => void;
  onToggleFramingGrid: () => void;
  onRequestTiltPermission: () => void;
  onToggleDirectorMode: () => void;
  onResetSensor: () => void;
}

const FPS_PRESETS = [
  { label: '30 fps', value: 30 },
  { label: '60 fps HFR', value: 60 },
  { label: '120 fps Max', value: 120 },
] as const;

const RES_PRESETS: { label: string; value: CameraResolutionPreset }[] = [
  { label: '720p HFR', value: '720p' },
  { label: '1080p Crisp', value: '1080p' },
  { label: '480p Fast', value: '480p' },
];

export const CameraDirectorPanel: React.FC<CameraDirectorPanelProps> = ({
  devices,
  activeOption,
  caps,
  videoSize,
  aspectCropped,
  measuredFps,
  targetFps,
  resolutionPreset,
  hardwareZoom,
  viewTransform,
  focusLocked,
  focusDistance,
  fastShutterEnabled,
  exposureComp,
  torchEnabled,
  showFramingGrid,
  tiltDeg,
  needsMotionPermission,
  directorMode,
  usingWorker,
  wakeLockActive,
  probingFps,
  probeNote,
  scaleStaleNote,
  onSelectDevice,
  onFlipFacing,
  onRescanDevices,
  onChangeTargetFps,
  onProbeMaxFps,
  onChangeResolution,
  onChangeCombinedZoom,
  onChangeViewTransform,
  onToggleFocusLock,
  onChangeFocusDistance,
  onToggleFastShutter,
  onChangeExposureComp,
  onToggleTorch,
  onToggleFramingGrid,
  onRequestTiltPermission,
  onToggleDirectorMode,
  onResetSensor,
}) => {
  const effectiveHardwareZoom = caps.supportsHardwareZoom ? hardwareZoom : 1;
  const totalZoom = Math.round(effectiveHardwareZoom * viewTransform.softwareZoom * 100) / 100;
  const sliderMin = caps.supportsHardwareZoom && caps.minZoom < 1 ? Math.max(0.5, caps.minZoom) : 1;
  const maxHardware = caps.supportsHardwareZoom ? Math.max(1, caps.maxZoom) : 1;
  // Combined zoom allows hardware optical/sensor zoom up to maxHardware, plus software 16:9 crop up to 3x
  const sliderMax = Math.round(Math.min(8, Math.max(3, maxHardware * 1.5)) * 10) / 10;

  const zoomPresets = [
    ...(caps.supportsHardwareZoom && caps.minZoom < 0.95
      ? [{ label: `${Math.max(0.5, Math.round(caps.minZoom * 10) / 10)}× Wide`, value: Math.max(0.5, caps.minZoom) }]
      : []),
    { label: '1× Regular', value: 1 },
    { label: '1.25×', value: 1.25 },
    { label: '1.5×', value: 1.5 },
    { label: '2×', value: 2 },
    { label: '3×', value: 3 },
  ];

  const isFrontCamera = activeOption?.facing === 'user';
  const showPanPad = viewTransform.softwareZoom > 1.01 || aspectCropped;

  return (
    <div className="p-4 rounded-xl bg-[#131A22] border border-[#24303F] space-y-4">
      {/* Header & Active Sensor Readout */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[#F4F7FA]">
            <Camera className="w-3.5 h-3.5 text-amber-400" />
            {activeOption?.friendlyLabel ?? 'Active Camera'}
          </span>
          <span className="font-mono-tabular text-[#CBD5E1]">
            {videoSize.width > 0 && videoSize.height > 0
              ? `${videoSize.width}×${videoSize.height}`
              : '—'}
          </span>
          <span className="text-[#475569]">·</span>
          <span className="font-mono-tabular text-amber-300">{measuredFps} fps</span>
          <span className="text-[#475569]">·</span>
          <span className="font-mono-tabular text-[#CBD5E1]">{totalZoom.toFixed(2)}×</span>

          {usingWorker && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-mono-tabular">
              WORKER CV
            </span>
          )}
          {wakeLockActive && (
            <span className="px-1.5 py-0.5 rounded bg-[#0B0F14] border border-[#24303F] text-[#CBD5E1] text-[10px] font-mono-tabular inline-flex items-center gap-1">
              <Zap className="w-3 h-3 text-amber-400" />
              AWAKE
            </span>
          )}
          {aspectCropped && (
            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 text-[10px] font-mono-tabular">
              AUTO-CROP 16:9
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onFlipFacing}
            className="min-h-[36px] px-2.5 rounded-lg bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#24303F] inline-flex items-center gap-1.5"
          >
            <SwitchCamera className="w-3.5 h-3.5 text-amber-400" />
            {isFrontCamera ? 'Switch to Rear' : 'Switch to Selfie'}
          </button>
          <button
            type="button"
            onClick={onToggleDirectorMode}
            className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
              directorMode
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                : 'bg-[#1A232E] border-[#24303F] text-[#CBD5E1] hover:bg-[#24303F]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {directorMode ? 'Director On' : 'Director'}
          </button>
          <button
            type="button"
            onClick={onResetSensor}
            className="min-h-[36px] px-2.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E] inline-flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Reset
          </button>
        </div>
      </div>

      {/* Physical Camera Lens Selector */}
      <div className="space-y-2 pt-3 border-t border-[#24303F]/80">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono-tabular uppercase tracking-wide text-[#8FA1B3]">
            Lens Selection ({devices.length || 1} detected)
          </span>
          <div className="flex items-center gap-2">
            {isFrontCamera && (
              <button
                type="button"
                onClick={() =>
                  onChangeViewTransform({
                    ...viewTransform,
                    mirrorHorizontal: !viewTransform.mirrorHorizontal,
                  })
                }
                className={`min-h-[30px] px-2 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 ${
                  viewTransform.mirrorHorizontal
                    ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                    : 'bg-[#0B0F14] border-[#24303F] text-[#8FA1B3]'
                }`}
              >
                <FlipHorizontal className="w-3 h-3" />
                Mirror Selfie
              </button>
            )}
            <button
              type="button"
              onClick={onRescanDevices}
              className="text-[11px] text-[#8FA1B3] hover:text-[#F4F7FA] inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" />
              Rescan Lenses
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {devices.length === 0 ? (
            <span className="text-xs text-[#8FA1B3]">
              Browser exposed a single default camera input.
            </span>
          ) : (
            devices.map((opt) => {
              const selected = activeOption?.deviceId === opt.deviceId;
              return (
                <button
                  key={opt.deviceId}
                  type="button"
                  onClick={() => onSelectDevice(opt.deviceId)}
                  title={opt.rawLabel || opt.friendlyLabel}
                  className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                    selected
                      ? 'bg-amber-500 text-[#0B0F14] border-amber-500 font-semibold'
                      : 'bg-[#0B0F14] border-[#24303F] text-[#CBD5E1] hover:border-[#3B4C63]'
                  }`}
                >
                  {opt.shortBadge}
                  <span className={`ml-1.5 text-[10px] font-mono-tabular ${selected ? 'text-[#0B0F14]/75' : 'text-[#64748B]'}`}>
                    {opt.estimatedHorizontalFovDeg}°
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* De-Fisheye Zoom & Framing Pan */}
      <div className="space-y-2.5 pt-3 border-t border-[#24303F]/80">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-mono-tabular uppercase tracking-wide text-[#8FA1B3] inline-flex items-center gap-1.5">
            <ZoomIn className="w-3.5 h-3.5 text-amber-400" />
            De-Fisheye Zoom ({totalZoom.toFixed(2)}×)
          </span>
          <span className="text-[11px] font-mono-tabular text-[#64748B]">
            {caps.supportsHardwareZoom ? `HW ${effectiveHardwareZoom.toFixed(2)}×` : 'SW Crop'}
            {viewTransform.softwareZoom > 1.01 ? ` · SW ${viewTransform.softwareZoom.toFixed(2)}×` : ''}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {zoomPresets.map((preset) => {
            const active = Math.abs(totalZoom - preset.value) < 0.08;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => onChangeCombinedZoom(preset.value)}
                className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-mono-tabular transition-colors ${
                  active
                    ? 'bg-[#24303F] border-amber-500/70 text-amber-300 font-semibold'
                    : 'bg-[#0B0F14] border-[#24303F] text-[#CBD5E1] hover:border-[#3B4C63]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <input
          type="range"
          aria-label="Combined camera zoom"
          min={sliderMin}
          max={sliderMax}
          step={0.05}
          value={Math.max(sliderMin, Math.min(sliderMax, totalZoom))}
          onChange={(e) => onChangeCombinedZoom(Number(e.target.value))}
          className="w-full telemetry-slider"
        />

        {scaleStaleNote && (
          <p className="text-[11px] text-amber-300/90 leading-snug">{scaleStaleNote}</p>
        )}

        {showPanPad && (
          <div className="p-3 rounded-lg bg-[#0B0F14] border border-[#24303F] space-y-2.5">
            <div className="flex items-center justify-between text-[11px] text-[#8FA1B3]">
              <span className="inline-flex items-center gap-1.5 font-medium text-[#CBD5E1]">
                <Move className="w-3.5 h-3.5 text-amber-400" />
                Digital Tripod Pan
              </span>
              <button
                type="button"
                onClick={() =>
                  onChangeViewTransform({
                    ...viewTransform,
                    panX: 0,
                    panY: 0,
                  })
                }
                className="text-amber-300 hover:text-amber-200 inline-flex items-center gap-1"
              >
                <Crosshair className="w-3 h-3" />
                Center Frame
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="flex justify-between text-[10px] font-mono-tabular text-[#8FA1B3] mb-1">
                  <label htmlFor="cam-pan-x">Pan Horizontal</label>
                  <span>{Math.round(viewTransform.panX * 100)}%</span>
                </div>
                <input
                  id="cam-pan-x"
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={viewTransform.panX}
                  onChange={(e) =>
                    onChangeViewTransform({
                      ...viewTransform,
                      panX: Number(e.target.value),
                    })
                  }
                  className="w-full telemetry-slider"
                />
              </div>

              <div>
                <div className="flex justify-between text-[10px] font-mono-tabular text-[#8FA1B3] mb-1">
                  <label htmlFor="cam-pan-y">Pan Vertical</label>
                  <span>{Math.round(viewTransform.panY * 100)}%</span>
                </div>
                <input
                  id="cam-pan-y"
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={viewTransform.panY}
                  onChange={(e) =>
                    onChangeViewTransform({
                      ...viewTransform,
                      panY: Number(e.target.value),
                    })
                  }
                  className="w-full telemetry-slider"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* High Frame Rate & Resolution */}
      <div className="space-y-2.5 pt-3 border-t border-[#24303F]/80">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-mono-tabular uppercase tracking-wide text-[#8FA1B3] inline-flex items-center gap-1.5">
            <Gauge className="w-3.5 h-3.5 text-amber-400" />
            Frame Rate & Resolution
          </span>
          <button
            type="button"
            disabled={probingFps}
            onClick={onProbeMaxFps}
            className="min-h-[32px] px-2.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
          >
            {probingFps ? 'Probing Modes…' : 'Auto-Probe Max FPS'}
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {FPS_PRESETS.map((fps) => (
            <button
              key={fps.value}
              type="button"
              onClick={() => onChangeTargetFps(fps.value)}
              className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-mono-tabular transition-colors ${
                targetFps === fps.value
                  ? 'bg-[#24303F] border-amber-500/70 text-amber-300 font-semibold'
                  : 'bg-[#0B0F14] border-[#24303F] text-[#CBD5E1] hover:border-[#3B4C63]'
              }`}
            >
              {fps.label}
            </button>
          ))}
          <span className="w-px bg-[#24303F] mx-0.5 self-stretch hidden sm:block" />
          {RES_PRESETS.map((res) => (
            <button
              key={res.value}
              type="button"
              onClick={() => onChangeResolution(res.value)}
              className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-mono-tabular transition-colors ${
                resolutionPreset === res.value
                  ? 'bg-[#24303F] border-sky-500/60 text-sky-300 font-semibold'
                  : 'bg-[#0B0F14] border-[#24303F] text-[#CBD5E1] hover:border-[#3B4C63]'
              }`}
            >
              {res.label}
            </button>
          ))}
        </div>

        {probeNote && (
          <p className="text-[11px] text-emerald-300 leading-snug">{probeNote}</p>
        )}
      </div>

      {/* Sensor, Lighting & Tripod Alignment Controls */}
      <div className="space-y-2.5 pt-3 border-t border-[#24303F]/80">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleFramingGrid}
            className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
              showFramingGrid
                ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                : 'bg-[#1A232E] border-[#24303F] text-[#CBD5E1] hover:bg-[#24303F]'
            }`}
          >
            <Grid3x3 className="w-3.5 h-3.5" />
            Framing &amp; Level Grid
            {tiltDeg !== null && (
              <span className={`font-mono-tabular text-[10px] ${Math.abs(tiltDeg) <= 1.5 ? 'text-emerald-300' : 'text-amber-300'}`}>
                {tiltDeg >= 0 ? '+' : ''}
                {tiltDeg.toFixed(1)}°
              </span>
            )}
          </button>

          {needsMotionPermission && (
            <button
              type="button"
              onClick={onRequestTiltPermission}
              className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs text-[#CBD5E1] hover:border-[#3B4C63]"
            >
              Enable Tilt Level
            </button>
          )}

          {caps.supportsFocusLock && (
            <button
              type="button"
              onClick={onToggleFocusLock}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                focusLocked
                  ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                  : 'bg-[#1A232E] border-[#24303F] text-[#CBD5E1] hover:bg-[#24303F]'
              }`}
            >
              <Focus className="w-3.5 h-3.5" />
              {focusLocked ? 'Focus Locked' : 'Lock Focus'}
            </button>
          )}

          {caps.supportsFastShutter && (
            <button
              type="button"
              onClick={onToggleFastShutter}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                fastShutterEnabled
                  ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
                  : 'bg-[#1A232E] border-[#24303F] text-[#CBD5E1] hover:bg-[#24303F]'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              {fastShutterEnabled ? 'Fast Shutter On' : 'Fast Shutter'}
            </button>
          )}

          {caps.supportsTorch && (
            <button
              type="button"
              onClick={onToggleTorch}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                torchEnabled
                  ? 'bg-amber-500 text-[#0B0F14] border-amber-500 font-semibold'
                  : 'bg-[#1A232E] border-[#24303F] text-[#CBD5E1] hover:bg-[#24303F]'
              }`}
            >
              <Flashlight className="w-3.5 h-3.5" />
              {torchEnabled ? 'Light On' : 'LED Light'}
            </button>
          )}
        </div>

        {(caps.supportsFocusDistance || caps.supportsExposureComp) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            {caps.supportsFocusDistance && (
              <div>
                <div className="flex justify-between text-[10px] font-mono-tabular text-[#8FA1B3] mb-1">
                  <label htmlFor="cam-focus-dist">Focus Distance</label>
                  <span>{focusDistance.toFixed(2)} m</span>
                </div>
                <input
                  id="cam-focus-dist"
                  type="range"
                  min={caps.minFocusDistance}
                  max={caps.maxFocusDistance}
                  step={caps.stepFocusDistance}
                  value={focusDistance}
                  onChange={(e) => onChangeFocusDistance(Number(e.target.value))}
                  className="w-full telemetry-slider"
                />
              </div>
            )}

            {caps.supportsExposureComp && (
              <div>
                <div className="flex justify-between text-[10px] font-mono-tabular text-[#8FA1B3] mb-1">
                  <label htmlFor="cam-exposure-ev">Exposure (EV)</label>
                  <span>
                    {exposureComp >= 0 ? '+' : ''}
                    {exposureComp.toFixed(1)} EV
                  </span>
                </div>
                <input
                  id="cam-exposure-ev"
                  type="range"
                  min={caps.minExposureComp}
                  max={caps.maxExposureComp}
                  step={caps.stepExposureComp}
                  value={exposureComp}
                  onChange={(e) => onChangeExposureComp(Number(e.target.value))}
                  className="w-full telemetry-slider"
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
