import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Eye,
  Film,
  Monitor,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  Star,
} from 'lucide-react';
import type { OverlaySettings, PlayerProfile, SwingClip } from '../types/baseball';
import { ReplayCanvas } from './ReplayCanvas';
import { SwingSim3D } from './SwingSim3D';
import {
  frameIndexToSwingProgress,
  getSwingPhase,
  SWING_PHASES,
  swingProgressToFrameIndex,
} from '../engine/swingKinematics';

interface ReplayAnalyzerProps {
  swings: SwingClip[];
  selectedSwingId: string | null;
  onSelectSwing: (id: string) => void;
  overlays: OverlaySettings;
  onUpdateOverlays: (next: OverlaySettings) => void;
  onOpenHdmi: () => void;
  hydratingClipId?: string | null;
  activeProfile?: PlayerProfile;
  onToggleFavorite?: (clipId: string) => void;
  profiles?: PlayerProfile[];
  activeProfileId?: string;
  onReassignSwing?: (clipId: string, targetProfileId: string) => void;
}

type ReplayViewMode = '2d' | '3d' | 'split';

const SPEED_OPTIONS = [0.05, 0.1, 0.25, 0.5, 1.0] as const;
const SWING_PLAYBACK_DURATION_MS = 1250; // 1.0x full swing cycle duration

export const ReplayAnalyzer: React.FC<ReplayAnalyzerProps> = ({
  swings,
  selectedSwingId,
  onSelectSwing,
  overlays,
  onUpdateOverlays,
  onOpenHdmi,
  hydratingClipId = null,
  activeProfile,
  onToggleFavorite,
  profiles = [],
  activeProfileId,
  onReassignSwing,
}) => {
  const activeClip =
    swings.find((s) => s.id === selectedSwingId) ?? swings[swings.length - 1] ?? null;

  // Use exact captured frame count when real frames exist — never pad real video clips to 26
  const totalFrames = activeClip
    ? activeClip.frames.length > 0
      ? activeClip.frames.length
      : 26
    : 26;
  const [frameIndex, setFrameIndex] = useState<number>(activeClip?.contactFrameIndex ?? 13);
  const [swingProgress, setSwingProgress] = useState<number>(0.5);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [speed, setSpeed] = useState<number>(0.25);
  const [viewMode, setViewMode] = useState<ReplayViewMode>('split');
  const [showDebugFilmstrip, setShowDebugFilmstrip] = useState<boolean>(true);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const progressRef = useRef<number>(0.5);
  progressRef.current = swingProgress;

  const accentColor =
    activeProfile?.accentColor ??
    (activeClip?.handedness === 'LHH' ? '#10B981' : '#38BDF8');
  const jerseyNumber = activeProfile
    ? activeProfile.jerseyNumber ??
      String(((activeProfile.name.charCodeAt(0) + activeProfile.name.length) % 88) + 2)
    : '12';

  const peakExitVelo = useMemo(
    () => swings.reduce((max, s) => Math.max(max, s.metrics.exitVelocityMph), 0),
    [swings],
  );
  const isPersonalRecord = Boolean(
    activeClip &&
      activeClip.metrics.exitVelocityMph > 0 &&
      swings.length >= 2 &&
      activeClip.metrics.exitVelocityMph >= peakExitVelo - 0.05,
  );

  // Reset to contact frame (progress = 0.50) when selecting a different swing or hydrating frames
  useEffect(() => {
    if (activeClip) {
      const clampedContact = Math.max(
        0,
        Math.min(Math.max(1, totalFrames) - 1, activeClip.contactFrameIndex),
      );
      setFrameIndex(clampedContact);
      setSwingProgress(
        frameIndexToSwingProgress(clampedContact, activeClip.contactFrameIndex, totalFrames),
      );
      setIsPlaying(false);
    }
  }, [activeClip?.id, totalFrames]);

  // Smooth 60fps requestAnimationFrame playback loop synced with frameIndex
  useEffect(() => {
    if (!isPlaying || !activeClip) return;
    let rafId = 0;
    let lastMs = performance.now();

    const step = (nowMs: number) => {
      const dt = Math.min(80, Math.max(0, nowMs - lastMs));
      lastMs = nowMs;
      const nextProgress =
        (progressRef.current + (dt * speed) / SWING_PLAYBACK_DURATION_MS) % 1;
      progressRef.current = nextProgress;
      setSwingProgress(nextProgress);
      setFrameIndex(
        swingProgressToFrameIndex(nextProgress, activeClip.contactFrameIndex, totalFrames),
      );
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, speed, totalFrames, activeClip]);

  const jumpToFrame = (idx: number) => {
    if (!activeClip) return;
    const clamped = Math.max(0, Math.min(totalFrames - 1, idx));
    setIsPlaying(false);
    setFrameIndex(clamped);
    setSwingProgress(
      frameIndexToSwingProgress(clamped, activeClip.contactFrameIndex, totalFrames),
    );
  };

  const jumpToProgress = (p: number) => {
    if (!activeClip) return;
    const clamped = Math.max(0, Math.min(1, p));
    setIsPlaying(false);
    setSwingProgress(clamped);
    setFrameIndex(
      swingProgressToFrameIndex(clamped, activeClip.contactFrameIndex, totalFrames),
    );
  };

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
        setFrameIndex((prev) => {
          const next = Math.min(totalFrames - 1, prev + 1);
          if (activeClip) {
            setSwingProgress(
              frameIndexToSwingProgress(next, activeClip.contactFrameIndex, totalFrames),
            );
          }
          return next;
        });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIsPlaying(false);
        setFrameIndex((prev) => {
          const next = Math.max(0, prev - 1);
          if (activeClip) {
            setSwingProgress(
              frameIndexToSwingProgress(next, activeClip.contactFrameIndex, totalFrames),
            );
          }
          return next;
        });
      } else if (e.key === ' ') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [totalFrames, activeClip]);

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
  const safeFrameIndex = Math.max(0, Math.min(totalFrames - 1, frameIndex));
  const isRealVideo =
    activeClip.sourceType === 'camera' || activeClip.sourceType === 'video';
  const relativeMs = isRealVideo
    ? (activeClip.frames[safeFrameIndex]?.telemetry.timestampMs ??
      (safeFrameIndex - activeClip.contactFrameIndex) * dtMs)
    : Math.round((swingProgress - 0.5) * 2 * activeClip.contactFrameIndex * dtMs);
  const hasRealFrames = activeClip.frames.some((f) => Boolean(f.dataUrl));
  const isHydrating = hydratingClipId === activeClip.id;

  const confidence = activeClip.metrics.measurementConfidence ?? 'high';
  const confidenceBadge =
    confidence === 'high'
      ? { text: 'High Confidence', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' }
      : confidence === 'medium'
        ? { text: 'Medium Confidence', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' }
        : confidence === 'low'
          ? { text: 'Low Confidence', cls: 'bg-orange-500/15 text-orange-300 border-orange-500/30' }
          : { text: 'Unmeasured', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' };

  const sourceBadge =
    activeClip.sourceType === 'video'
      ? { text: 'Real Slow-Mo Video', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' }
      : activeClip.sourceType === 'camera'
        ? { text: 'Real Camera Video', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' }
        : activeClip.sourceType === 'simulator'
          ? { text: 'Cage Simulator', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' }
          : { text: 'Reconstructed Model', cls: 'bg-slate-500/15 text-slate-300 border-slate-500/30' };

  // Build contact-centered optical debug filmstrip indices (t - 2f through t + 4f)
  const filmstripIndices: number[] = [];
  if (hasRealFrames) {
    const startIdx = Math.max(0, activeClip.contactFrameIndex - 2);
    const endIdx = Math.min(activeClip.frames.length - 1, activeClip.contactFrameIndex + 4);
    for (let i = startIdx; i <= endIdx; i++) {
      filmstripIndices.push(i);
    }
  }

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
                  #{clip.swingNumber} ·{' '}
                  {clip.metrics.exitVelocityMph > 0
                    ? `${clip.metrics.exitVelocityMph.toFixed(0)} mph`
                    : '—'}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onToggleFavorite && (
              <button
                type="button"
                onClick={() => onToggleFavorite(activeClip.id)}
                className={`min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                  activeClip.isFavorite
                    ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                    : 'bg-[#131A22] border-[#24303F] text-[#CBD5E1] hover:bg-[#1A232E]'
                }`}
              >
                <Star
                  className="w-3.5 h-3.5 text-amber-400"
                  fill={activeClip.isFavorite ? 'currentColor' : 'none'}
                />
                {activeClip.isFavorite ? 'Favorited' : 'Favorite'}
              </button>
            )}

            <button
              type="button"
              onClick={onOpenHdmi}
              className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#1A232E] transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <Monitor className="w-3.5 h-3.5 text-amber-400" />
              Send to HDMI Display
            </button>
          </div>
        </div>

        {/* Source Provenance, Confidence & 2D/3D View Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-medium ${sourceBadge.cls}`}
            >
              <Film className="w-3 h-3" />
              {sourceBadge.text}
            </span>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-medium ${confidenceBadge.cls}`}
            >
              <ShieldCheck className="w-3 h-3" />
              {confidenceBadge.text}
            </span>
            {activeClip.metrics.inlierCount !== undefined && activeClip.metrics.inlierCount > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-[#0B0F14] border border-[#24303F] text-[#8FA1B3] font-mono-tabular">
                {activeClip.metrics.inlierCount} inliers ·{' '}
                {(activeClip.metrics.rmsResidualPx ?? activeClip.metrics.trajectoryResidualPx ?? 0).toFixed(1)} px
              </span>
            )}
            {activeClip.metrics.rollingShutterCorrected && (
              <span className="px-2 py-0.5 rounded-md bg-[#0B0F14] border border-[#24303F] text-[#8FA1B3] font-mono-tabular">
                RS-Corrected
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[#0B0F14] border border-[#24303F]">
              {(
                [
                  ['2d', '2D Replay', Film],
                  ['3d', '3D Statcast', Box],
                  ['split', 'Split', Columns2],
                ] as const
              ).map(([mode, label, Icon]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setViewMode(mode)}
                  className={`min-h-[30px] px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
                    viewMode === mode
                      ? 'bg-amber-500 text-[#0B0F14] font-semibold'
                      : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  {label}
                </button>
              ))}
            </div>
            <span className="hidden sm:inline font-mono-tabular text-[#8FA1B3]">
              {activeClip.metrics.capturedFps} fps · {totalFrames}f
              {isRealVideo && !hasRealFrames && isHydrating ? ' · loading…' : ''}
            </span>
          </div>
        </div>

        {/* 1-Tap Reassign Hitter ("Wrong Kid Swung!") */}
        {profiles.length > 1 && onReassignSwing && (
          <div className="flex flex-wrap items-center gap-2 px-3.5 py-2 rounded-xl bg-[#131A22]/80 border border-[#24303F] text-xs">
            <span className="text-[#8FA1B3] font-medium">Wrong kid swung? Move to:</span>
            {profiles
              .filter((p) => p.id !== (activeClip.profileId ?? activeProfileId))
              .map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onReassignSwing(activeClip.id, p.id)}
                  className="min-h-[32px] pl-1.5 pr-2.5 rounded-full bg-[#0B0F14] border text-[#F4F7FA] hover:bg-[#1A232E] flex items-center gap-1.5 font-semibold transition-colors"
                  style={{ borderColor: `${p.accentColor}88` }}
                >
                  <span
                    className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-mono-tabular font-bold text-[#0B0F14]"
                    style={{ backgroundColor: p.accentColor }}
                  >
                    #{p.jerseyNumber}
                  </span>
                  <span>{p.nickname?.trim() || p.name.split(/\s+/)[0]}</span>
                </button>
              ))}
          </div>
        )}

        {/* Synchronized 2D / 3D / Split Stage */}
        {viewMode === 'split' ? (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
            <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#0B0F14]">
              <ReplayCanvas
                clip={activeClip}
                frameIndex={safeFrameIndex}
                overlays={overlays}
                canvasRef={canvasRef}
                hydratingFrames={isHydrating}
                swingProgress={isRealVideo ? undefined : swingProgress}
                accentColor={accentColor}
                jerseyNumber={jerseyNumber}
              />
            </div>
            <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#080C12]">
              <SwingSim3D
                clip={activeClip}
                progress={swingProgress}
                showBatPath={overlays.showBatPath}
                showBallFlight={overlays.showLaunchVector}
                accentColor={accentColor}
                jerseyNumber={jerseyNumber}
                isPersonalRecord={isPersonalRecord}
                compact
              />
            </div>
          </div>
        ) : viewMode === '3d' ? (
          <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#080C12]">
            <SwingSim3D
              clip={activeClip}
              progress={swingProgress}
              showBatPath={overlays.showBatPath}
              showBallFlight={overlays.showLaunchVector}
              accentColor={accentColor}
              jerseyNumber={jerseyNumber}
              isPersonalRecord={isPersonalRecord}
            />
          </div>
        ) : (
          <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#0B0F14]">
            <ReplayCanvas
              clip={activeClip}
              frameIndex={safeFrameIndex}
              overlays={overlays}
              canvasRef={canvasRef}
              hydratingFrames={isHydrating}
              swingProgress={isRealVideo ? undefined : swingProgress}
              accentColor={accentColor}
              jerseyNumber={jerseyNumber}
            />
          </div>
        )}

        {/* Frame-by-Frame Transport & Scrubber */}
        <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
          {/* Timeline Scrubber */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-mono-tabular">
              <span className="text-[#8FA1B3]">
                Frame {safeFrameIndex + 1} / {totalFrames} ·{' '}
                <span className="text-sky-300 font-semibold">
                  {getSwingPhase(swingProgress).label}
                </span>{' '}
                ({Math.round(swingProgress * 100)}%)
              </span>
              <span
                data-testid="replay-timestamp"
                className={
                  Math.abs(swingProgress - 0.5) < 0.02 || relativeMs === 0
                    ? 'text-amber-400 font-semibold'
                    : 'text-[#F4F7FA]'
                }
              >
                {Math.abs(swingProgress - 0.5) < 0.02 || relativeMs === 0
                  ? 'CONTACT (t = 0 ms)'
                  : `${relativeMs > 0 ? '+' : ''}${relativeMs} ms from contact`}
              </span>
            </div>

            <div className="relative flex items-center">
              <input
                type="range"
                aria-label="Swing frame timeline scrubber"
                min={0}
                max={1000}
                value={Math.round(swingProgress * 1000)}
                onChange={(e) => jumpToProgress(Number(e.target.value) / 1000)}
                className="w-full telemetry-slider"
              />
            </div>

            {/* Interactive 6-Phase Kinematic Chain Bar */}
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 pt-1">
              {SWING_PHASES.map((phase) => {
                const isActive = getSwingPhase(swingProgress).id === phase.id;
                const isContact = phase.id === 'contact';
                return (
                  <button
                    key={phase.id}
                    type="button"
                    onClick={() => jumpToProgress(phase.sampleT)}
                    className={`min-h-[34px] px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors whitespace-nowrap ${
                      isActive
                        ? isContact
                          ? 'bg-amber-500 text-[#0B0F14] border-amber-400 font-bold'
                          : 'bg-sky-500/20 text-sky-200 border-sky-400/70 font-semibold'
                        : isContact
                          ? 'bg-[#0B0F14] text-amber-400 border-amber-500/35 hover:bg-amber-500/10'
                          : 'bg-[#0B0F14] text-[#8FA1B3] border-[#24303F] hover:text-[#F4F7FA] hover:border-[#334358]'
                    }`}
                  >
                    {phase.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Playback Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#24303F]">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Previous frame"
                onClick={() => jumpToFrame(safeFrameIndex - 1)}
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
                onClick={() => jumpToFrame(safeFrameIndex + 1)}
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
                  className={`min-h-[36px] px-2 rounded-lg text-xs font-mono-tabular transition-colors ${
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
              disabled={viewMode === '3d'}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#24303F] disabled:opacity-40 flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              Save Frame
            </button>
          </div>
        </div>

        {/* Optical Debug Contact Filmstrip (for real video/camera clips) */}
        {hasRealFrames && filmstripIndices.length > 0 && (
          <section className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-[#F4F7FA]">
                  Optical Debug Filmstrip (Contact Window)
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowDebugFilmstrip((v) => !v)}
                className="text-xs text-[#8FA1B3] hover:text-[#F4F7FA]"
              >
                {showDebugFilmstrip ? 'Hide' : 'Show'}
              </button>
            </div>

            {showDebugFilmstrip && (
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
                {filmstripIndices.map((idx) => {
                  const f = activeClip.frames[idx];
                  const isCurrent = idx === safeFrameIndex;
                  const isContact = idx === activeClip.contactFrameIndex;
                  const streak = f.telemetry.ballStreak;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setIsPlaying(false);
                        setFrameIndex(idx);
                      }}
                      className={`group text-left rounded-xl overflow-hidden border transition-all bg-[#0B0F14] ${
                        isCurrent
                          ? 'border-amber-400 ring-1 ring-amber-400'
                          : isContact
                            ? 'border-emerald-500/70'
                            : 'border-[#24303F] hover:border-[#3B4C63]'
                      }`}
                    >
                      <div className="relative aspect-video bg-[#0B0F14] overflow-hidden">
                        {f.dataUrl && (
                          <img
                            src={f.dataUrl}
                            alt={`Frame ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                        )}
                        <svg
                          viewBox="0 0 100 100"
                          preserveAspectRatio="none"
                          className="absolute inset-0 w-full h-full pointer-events-none"
                        >
                          {/* Tee reticle marker */}
                          <circle
                            cx={activeClip.teePoint.x * 100}
                            cy={activeClip.teePoint.y * 100}
                            r="3.2"
                            fill="none"
                            stroke="#F59E0B"
                            strokeWidth="1.4"
                          />
                          {/* Detected ball streak */}
                          {streak && (
                            <line
                              x1={streak.x1 * 100}
                              y1={streak.y1 * 100}
                              x2={streak.x2 * 100}
                              y2={streak.y2 * 100}
                              stroke="#22D3EE"
                              strokeWidth="2.4"
                              strokeLinecap="round"
                            />
                          )}
                          {/* Tracked ball dot */}
                          {f.telemetry.ballPos && (
                            <circle
                              cx={f.telemetry.ballPos.x * 100}
                              cy={f.telemetry.ballPos.y * 100}
                              r="2.8"
                              fill="none"
                              stroke="#10B981"
                              strokeWidth="1.6"
                            />
                          )}
                        </svg>
                        {isContact && (
                          <span className="absolute top-1 left-1 px-1 py-0.5 rounded bg-emerald-500/90 text-[9px] font-mono-tabular font-bold text-[#0B0F14]">
                            HIT
                          </span>
                        )}
                      </div>
                      <div className="px-1.5 py-1 text-[10px] font-mono-tabular flex items-center justify-between text-[#CBD5E1]">
                        <span>
                          {f.telemetry.timestampMs >= 0 ? '+' : ''}
                          {f.telemetry.timestampMs}ms
                        </span>
                        <span className={streak ? 'text-cyan-400' : 'text-[#64748B]'}>
                          {streak ? `${Math.round(streak.lengthPx)}px` : f.telemetry.teeBallPresent ? 'TEE' : '—'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}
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
                {activeClip.metrics.exitVelocityMph > 0 ? (
                  <>
                    {activeClip.metrics.exitVelocityMph.toFixed(1)} mph{' '}
                    <span className="text-xs font-normal text-[#8FA1B3]">
                      (±{activeClip.metrics.exitVelocityErrorMph.toFixed(1)})
                    </span>
                  </>
                ) : (
                  <span className="text-rose-300 font-medium">Unmeasured</span>
                )}
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Bat Speed</dt>
              <dd className="font-mono-tabular font-bold text-amber-400">
                {activeClip.metrics.batSpeedMph > 0 ? (
                  <>
                    {activeClip.metrics.batSpeedMph.toFixed(1)} mph{' '}
                    <span className="text-xs font-normal text-[#8FA1B3]">
                      (±{activeClip.metrics.batSpeedErrorMph.toFixed(1)})
                    </span>
                  </>
                ) : (
                  <span className="text-amber-300/80 font-medium">Unmeasured</span>
                )}
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Launch Angle</dt>
              <dd className="font-mono-tabular font-semibold text-[#F4F7FA]">
                {activeClip.metrics.exitVelocityMph > 0
                  ? `${activeClip.metrics.launchAngleDeg.toFixed(1)}° · ${activeClip.metrics.battedBallType}`
                  : '—'}
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Bat / Club Angle</dt>
              <dd className="font-mono-tabular font-semibold text-sky-400">
                {activeClip.metrics.batSpeedMph > 0
                  ? `${activeClip.metrics.attackAngleDeg >= 0 ? '+' : ''}${activeClip.metrics.attackAngleDeg.toFixed(1)}°`
                  : '—'}
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Smash Factor (EV/Bat)</dt>
              <dd
                className={`font-mono-tabular font-semibold ${
                  activeClip.metrics.smashFactor >= 1.18 ? 'text-emerald-400' : 'text-[#F4F7FA]'
                }`}
              >
                {activeClip.metrics.smashFactor > 0
                  ? `${activeClip.metrics.smashFactor.toFixed(2)}×`
                  : '—'}
              </dd>
            </div>
            <div className="py-2.5 flex items-baseline justify-between">
              <dt className="text-[#8FA1B3]">Estimated Carry</dt>
              <dd className="font-mono-tabular font-semibold text-[#F4F7FA]">
                {activeClip.metrics.estimatedDistanceFt > 0
                  ? `${activeClip.metrics.estimatedDistanceFt} ft`
                  : '—'}
              </dd>
            </div>
          </dl>

          <p className="text-xs text-[#8FA1B3] leading-relaxed">
            {(activeClip.metrics.confidenceReasons && activeClip.metrics.confidenceReasons.length > 0
              ? activeClip.metrics.confidenceReasons.join(' ')
              : activeClip.metrics.measurementNotes) ||
              (activeClip.metrics.motionBlurCompensated
                ? 'Motion-blur streak compensation applied for ≤60 fps sensor capture.'
                : 'Parabolic multi-frame optical tracking with rolling-shutter and Magnus-lift carry modeling.')}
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
