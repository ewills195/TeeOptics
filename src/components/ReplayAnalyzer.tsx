import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Monitor,
  Pause,
  Play,
} from 'lucide-react';
import type { OverlaySettings, SwingClip } from '../types/baseball';
import { ReplayCanvas } from './ReplayCanvas';

interface ReplayAnalyzerProps {
  swings: SwingClip[];
  selectedSwingId: string | null;
  onSelectSwing: (id: string) => void;
  overlays: OverlaySettings;
  onUpdateOverlays: (next: OverlaySettings) => void;
  onOpenHdmi: () => void;
}

const SPEED_OPTIONS = [0.1, 0.25, 0.5, 1.0] as const;

export const ReplayAnalyzer: React.FC<ReplayAnalyzerProps> = ({
  swings,
  selectedSwingId,
  onSelectSwing,
  overlays,
  onUpdateOverlays,
  onOpenHdmi,
}) => {
  const activeClip =
    swings.find((s) => s.id === selectedSwingId) ?? swings[swings.length - 1] ?? null;

  const totalFrames = activeClip ? Math.max(26, activeClip.frames.length) : 26;
  const [frameIndex, setFrameIndex] = useState<number>(activeClip?.contactFrameIndex ?? 13);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [speed, setSpeed] = useState<number>(0.25);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Reset to contact frame when selecting a different swing
  useEffect(() => {
    if (activeClip) {
      setFrameIndex(activeClip.contactFrameIndex);
      setIsPlaying(false);
    }
  }, [activeClip?.id]);

  // Slow-motion playback timer
  useEffect(() => {
    if (!isPlaying || !activeClip) return;
    // Base playback at 24 visual frames/sec scaled by selected slow-mo speed
    const intervalMs = Math.max(28, Math.round(1000 / (24 * speed)));
    const timer = window.setInterval(() => {
      setFrameIndex((prev) => (prev + 1 >= totalFrames ? 0 : prev + 1));
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, speed, totalFrames, activeClip]);

  // Keyboard frame stepping (ArrowLeft / ArrowRight / Space)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setIsPlaying(false);
        setFrameIndex((prev) => Math.min(totalFrames - 1, prev + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIsPlaying(false);
        setFrameIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === ' ') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [totalFrames]);

  const handleExportFrame = () => {
    const canvas = canvasRef.current;
    if (!canvas || !activeClip) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `teeoptics-swing-${activeClip.swingNumber}-f${frameIndex + 1}.png`;
    a.click();
  };

  if (!activeClip) {
    return (
      <div className="p-10 rounded-2xl bg-[#131A22] border border-[#24303F] text-center space-y-2">
        <h2 className="text-lg font-semibold text-[#F4F7FA]">No Swing Clips Available</h2>
        <p className="text-sm text-[#8FA1B3]">
          Capture a swing in the Capture tab to inspect frame-by-frame slow-motion video and telemetry overlays.
        </p>
      </div>
    );
  }

  const dtMs = Math.round(1000 / Math.max(30, activeClip.metrics.capturedFps));
  const relativeMs =
    activeClip.frames[frameIndex]?.telemetry.timestampMs ??
    (frameIndex - activeClip.contactFrameIndex) * dtMs;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-6 items-start">
      {/* Main Frame-by-Frame Slow-Motion Stage */}
      <div className="space-y-4">
        {/* Swing Clip Strip Selector */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {swings.map((clip) => {
              const selected = clip.id === activeClip.id;
              return (
                <button
                  key={clip.id}
                  type="button"
                  onClick={() => onSelectSwing(clip.id)}
                  className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-mono-tabular transition-colors whitespace-nowrap shrink-0 border ${
                    selected
                      ? 'bg-amber-500 text-[#0B0F14] border-amber-500 font-semibold'
                      : 'bg-[#131A22] text-[#CBD5E1] border-[#24303F] hover:bg-[#1A232E]'
                  }`}
                >
                  #{clip.swingNumber} · {clip.metrics.exitVelocityMph.toFixed(0)} mph
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onOpenHdmi}
            className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#1A232E] transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Monitor className="w-3.5 h-3.5 text-amber-400" />
            Send to HDMI Display
          </button>
        </div>

        {/* Canvas Stage */}
        <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#0B0F14]">
          <ReplayCanvas
            clip={activeClip}
            frameIndex={frameIndex}
            overlays={overlays}
            canvasRef={canvasRef}
          />
        </div>

        {/* Frame-by-Frame Transport & Scrubber */}
        <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
          {/* Timeline Scrubber */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-mono-tabular">
              <span className="text-[#8FA1B3]">
                Frame {frameIndex + 1} / {totalFrames}
              </span>
              <span
                data-testid="replay-timestamp"
                className={relativeMs === 0 ? 'text-amber-400 font-semibold' : 'text-[#F4F7FA]'}
              >
                {relativeMs === 0
                  ? 'CONTACT (t = 0 ms)'
                  : `${relativeMs > 0 ? '+' : ''}${relativeMs} ms from contact`}
              </span>
            </div>

            <div className="relative flex items-center">
              <input
                type="range"
                aria-label="Swing frame timeline scrubber"
                min={0}
                max={totalFrames - 1}
                value={frameIndex}
                onChange={(e) => {
                  setIsPlaying(false);
                  setFrameIndex(Number(e.target.value));
                }}
                className="w-full telemetry-slider"
              />
            </div>

            {/* Key Phase Quick Jumps */}
            <div className="flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setFrameIndex(Math.max(0, activeClip.contactFrameIndex - 8));
                }}
                className="text-[#8FA1B3] hover:text-[#F4F7FA] transition-colors"
              >
                Jump: Load
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setFrameIndex(activeClip.contactFrameIndex);
                }}
                className="font-semibold text-amber-400 hover:text-amber-300 transition-colors"
              >
                Jump: Contact (t=0)
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setFrameIndex(Math.min(totalFrames - 1, activeClip.contactFrameIndex + 5));
                }}
                className="text-[#8FA1B3] hover:text-[#F4F7FA] transition-colors"
              >
                Jump: Launch
              </button>
            </div>
          </div>

          {/* Playback Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#24303F]">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Previous frame"
                onClick={() => {
                  setIsPlaying(false);
                  setFrameIndex((prev) => Math.max(0, prev - 1));
                }}
                className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-[#1A232E] border border-[#24303F] text-[#F4F7FA] hover:bg-[#24303F] flex items-center justify-center gap-1 text-xs font-medium"
              >
                <ChevronLeft className="w-4 h-4" />
                -1f
              </button>

              <button
                type="button"
                aria-label={isPlaying ? 'Pause slow-motion replay' : 'Play slow-motion replay'}
                onClick={() => setIsPlaying((p) => !p)}
                className="min-h-[44px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] font-semibold text-sm hover:bg-amber-400 flex items-center gap-1.5 transition-colors"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {isPlaying ? 'Pause' : 'Play'}
              </button>

              <button
                type="button"
                aria-label="Next frame"
                onClick={() => {
                  setIsPlaying(false);
                  setFrameIndex((prev) => Math.min(totalFrames - 1, prev + 1));
                }}
                className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-[#1A232E] border border-[#24303F] text-[#F4F7FA] hover:bg-[#24303F] flex items-center justify-center gap-1 text-xs font-medium"
              >
                +1f
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Slow-Motion Speed Selector */}
            <div className="flex items-center gap-1 p-1 rounded-xl bg-[#0B0F14] border border-[#24303F]">
              {SPEED_OPTIONS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => setSpeed(sp)}
                  className={`min-h-[36px] px-2.5 rounded-lg text-xs font-mono-tabular transition-colors ${
                    speed === sp
                      ? 'bg-[#24303F] text-amber-400 font-semibold'
                      : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleExportFrame}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#24303F] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              Save Frame
            </button>
          </div>
        </div>
      </div>

      {/* Right Column: Data Overlays & Swing Breakdown */}
      <aside className="space-y-5">
        {/* Biomechanical Metrics Breakdown */}
        <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F4F7FA]">
              Swing #{activeClip.swingNumber} Breakdown
            </h2>
            <span className="text-xs font-mono-tabular text-[#8FA1B3]">
              {activeClip.metrics.capturedFps} fps
            </span>
          </div>

          <dl className="divide-y divide-[#24303F]/70 text-sm">
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Exit Velocity</dt>
              <dd className="font-mono-tabular font-bold text-[#F4F7FA]">
                {activeClip.metrics.exitVelocityMph.toFixed(1)} mph{' '}
                <span className="text-xs font-normal text-[#8FA1B3]">
                  (±{activeClip.metrics.exitVelocityErrorMph.toFixed(1)})
                </span>
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Bat Speed</dt>
              <dd className="font-mono-tabular font-bold text-amber-400">
                {activeClip.metrics.batSpeedMph.toFixed(1)} mph{' '}
                <span className="text-xs font-normal text-[#8FA1B3]">
                  (±{activeClip.metrics.batSpeedErrorMph.toFixed(1)})
                </span>
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Launch Angle</dt>
              <dd className="font-mono-tabular font-semibold text-[#F4F7FA]">
                {activeClip.metrics.launchAngleDeg.toFixed(1)}° · {activeClip.metrics.battedBallType}
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Bat / Club Angle</dt>
              <dd className="font-mono-tabular font-semibold text-sky-400">
                {activeClip.metrics.attackAngleDeg >= 0 ? '+' : ''}
                {activeClip.metrics.attackAngleDeg.toFixed(1)}°
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Smash Factor (EV/Bat)</dt>
              <dd
                className={`font-mono-tabular font-semibold ${
                  activeClip.metrics.smashFactor >= 1.18 ? 'text-emerald-400' : 'text-[#F4F7FA]'
                }`}
              >
                {activeClip.metrics.smashFactor.toFixed(2)}×
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Estimated Carry</dt>
              <dd className="font-mono-tabular font-semibold text-[#F4F7FA]">
                {activeClip.metrics.estimatedDistanceFt} ft
              </dd>
            </div>
          </dl>

          <p className="text-xs text-[#8FA1B3] leading-relaxed">
            {activeClip.metrics.motionBlurCompensated
              ? 'Motion-blur streak compensation applied for ≤60 fps sensor capture.'
              : 'Direct multi-frame optical centroid tracking with gravity-adjusted launch angle.'}
          </p>
        </section>

        {/* On-Screen Overlay Controls */}
        <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-3">
          <h2 className="text-sm font-semibold text-[#F4F7FA] flex items-center gap-2">
            <Eye className="w-4 h-4 text-[#8FA1B3]" />
            Replay Data Overlays
          </h2>

          <div className="space-y-1.5">
            {(
              [
                ['showBatPath', 'Bat Barrel Path Arc'],
                ['showAttackAngle', 'Bat / Club Angle Protractor'],
                ['showLaunchVector', 'Launch Vector & Sweet-Spot Cone'],
                ['showMetricsHud', 'Live Telemetry HUD Bar'],
                ['showTripodGrid', 'Perpendicular Tripod Grid'],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center justify-between min-h-[42px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] cursor-pointer hover:border-[#334358] transition-colors"
              >
                <span className="text-xs font-medium text-[#CBD5E1]">{label}</span>
                <input
                  type="checkbox"
                  checked={overlays[key]}
                  onChange={(e) =>
                    onUpdateOverlays({ ...overlays, [key]: e.target.checked })
                  }
                  className="w-4 h-4 accent-amber-500 rounded"
                />
              </label>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
};
