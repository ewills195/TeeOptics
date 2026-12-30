import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  FastForward,
  Pause,
  Play,
  Star,
  Trophy,
  Zap,
} from 'lucide-react';
import type {
  CageLoopPhase,
  OverlaySettings,
  PlayerProfile,
  SwingClip,
} from '../types/baseball';
import { ReplayCanvas } from './ReplayCanvas';
import { SwingSim3D } from './SwingSim3D';
import { swingProgressToFrameIndex } from '../engine/swingKinematics';

interface CaptureHudOverlayProps {
  cagePhase: CageLoopPhase;
  latestSwing: SwingClip | null;
  latestSwingIsPr: boolean;
  wakeLockActive: boolean;
  onOpenSwingReplay: (clipId: string) => void;
  onToggleFavoriteSwing: (clipId: string) => void;
}

const PHASE_BADGES: Record<
  CageLoopPhase,
  { text: string; pillClass: string; dotClass: string; pulse?: boolean }
> = {
  place_ball: {
    text: 'PLACE BALL',
    pillClass: 'bg-[#0B0F14]/82 border-[#334358] text-[#CBD5E1]',
    dotClass: 'bg-[#8FA1B3]',
  },
  armed: {
    text: 'READY — SWING!',
    pillClass: 'bg-emerald-500/20 border-emerald-400/70 text-emerald-200',
    dotClass: 'bg-emerald-400',
    pulse: true,
  },
  analyzing: {
    text: 'ANALYZING',
    pillClass: 'bg-cyan-500/20 border-cyan-400/70 text-cyan-200',
    dotClass: 'bg-cyan-400',
    pulse: true,
  },
  replay_hold: {
    text: 'REPLAY HOLD',
    pillClass: 'bg-amber-500/20 border-amber-400/70 text-amber-200',
    dotClass: 'bg-amber-400',
  },
  paused: {
    text: 'PAUSED',
    pillClass: 'bg-[#0B0F14]/88 border-amber-500/50 text-amber-200',
    dotClass: 'bg-amber-400',
  },
};

export const CaptureHudOverlay: React.FC<CaptureHudOverlayProps> = ({
  cagePhase,
  latestSwing,
  latestSwingIsPr,
  wakeLockActive,
  onOpenSwingReplay,
  onToggleFavoriteSwing,
}) => {
  const badge = PHASE_BADGES[cagePhase];
  const latestConf = latestSwing?.metrics.measurementConfidence;
  const showLowConfidence = latestConf === 'low' || latestConf === 'unmeasured';

  return (
    <div className="absolute inset-0 pointer-events-none flex flex-col justify-between p-2.5 sm:p-3">
      {/* Top Status Row */}
      <div className="flex items-start justify-between gap-2">
        <div
          data-testid="hud-status-pill"
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border backdrop-blur-md text-[11px] sm:text-xs font-mono-tabular font-bold tracking-wide shadow-sm ${badge.pillClass}`}
        >
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${badge.dotClass} ${
              badge.pulse ? 'animate-pulse' : ''
            }`}
          />
          {badge.text}
        </div>

        <div className="flex items-center gap-1.5">
          {showLowConfidence && (
            <div
              data-testid="hud-low-confidence"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-orange-500/20 border border-orange-400/70 backdrop-blur-md text-[10px] sm:text-[11px] font-mono-tabular font-bold text-orange-200"
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              {latestConf === 'unmeasured' ? 'UNMEASURED' : 'LOW CONF'}
            </div>
          )}

          {wakeLockActive && (
            <div
              title="Screen Wake Lock active"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[#0B0F14]/80 border border-[#24303F] backdrop-blur-md text-[10px] font-mono-tabular text-amber-300"
            >
              <Zap className="w-3 h-3" />
              <span className="hidden sm:inline">AWAKE</span>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Last-Swing Quick KPI Pill (hidden while replay hold card is active) */}
      <div className="flex items-end justify-between gap-2">
        {cagePhase !== 'replay_hold' && latestSwing ? (
          <div className="pointer-events-auto inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-[#0B0F14]/84 border border-[#24303F] backdrop-blur-md text-xs font-mono-tabular shadow-sm">
            <button
              type="button"
              onClick={() => onOpenSwingReplay(latestSwing.id)}
              className="flex items-center gap-2 text-left hover:text-amber-300 transition-colors"
            >
              {latestSwingIsPr && (
                <Trophy className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              )}
              <span className="font-bold text-[#F4F7FA]">
                {latestSwing.metrics.exitVelocityMph > 0
                  ? `${latestSwing.metrics.exitVelocityMph.toFixed(1)} mph`
                  : '—'}
              </span>
              <span className="text-[#475569]">·</span>
              <span className="text-emerald-300">
                {latestSwing.metrics.exitVelocityMph > 0
                  ? `${latestSwing.metrics.launchAngleDeg.toFixed(0)}°`
                  : '—'}
              </span>
              <span className="text-[#475569] hidden sm:inline">·</span>
              <span className="text-[#CBD5E1] hidden sm:inline">
                {latestSwing.metrics.estimatedDistanceFt > 0
                  ? `${latestSwing.metrics.estimatedDistanceFt} ft`
                  : '—'}
              </span>
            </button>

            <button
              type="button"
              aria-label={latestSwing.isFavorite ? 'Remove favorite' : 'Star as favorite'}
              onClick={() => onToggleFavoriteSwing(latestSwing.id)}
              className={`p-1 rounded-md transition-colors ${
                latestSwing.isFavorite
                  ? 'text-amber-400 hover:bg-amber-500/15'
                  : 'text-[#64748B] hover:text-amber-300 hover:bg-[#1A232E]'
              }`}
            >
              <Star
                className="w-3.5 h-3.5"
                fill={latestSwing.isFavorite ? 'currentColor' : 'none'}
              />
            </button>
          </div>
        ) : (
          <div />
        )}
      </div>
    </div>
  );
};

interface ReplayHoldCardProps {
  clip: SwingClip;
  activeProfile: PlayerProfile;
  isPersonalRecord: boolean;
  remainingMs: number;
  totalMs: number;
  paused: boolean;
  overlays: OverlaySettings;
  onDismiss: () => void;
  onTogglePaused: () => void;
  disableEmbedded3D?: boolean;
}

/**
 * Unclipped auto-replay hold showcase card rendered cleanly outside the 16:9 canvas
 * overflow-hidden container so KPIs, countdown bar, and Skip/Hold never clip on 390x844 mobile.
 */
export const ReplayHoldCard: React.FC<ReplayHoldCardProps> = ({
  clip,
  activeProfile,
  isPersonalRecord,
  remainingMs,
  totalMs,
  paused,
  overlays,
  onDismiss,
  onTogglePaused,
  disableEmbedded3D = false,
}) => {
  const [swingProgress, setSwingProgress] = useState(0);
  const progressRef = useRef(0);
  progressRef.current = swingProgress;

  const accentColor =
    activeProfile.accentColor ?? (activeProfile.bats === 'LHH' ? '#10B981' : '#38BDF8');
  const jerseyNumber =
    activeProfile.jerseyNumber ??
    String(((activeProfile.name.charCodeAt(0) + activeProfile.name.length) % 88) + 2);

  useEffect(() => {
    progressRef.current = 0;
    setSwingProgress(0);
    if (paused) return;

    let rafId = 0;
    let lastMs = performance.now();
    const durationMs = 4500;
    const tick = (nowMs: number) => {
      const dt = Math.min(80, Math.max(0, nowMs - lastMs));
      lastMs = nowMs;
      const next = (progressRef.current + dt / durationMs) % 1;
      progressRef.current = next;
      setSwingProgress(next);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [clip.id, paused]);

  const totalFrames = clip.frames.length > 0 ? clip.frames.length : 26;
  const replayFrameIndex = swingProgressToFrameIndex(
    swingProgress,
    clip.contactFrameIndex,
    totalFrames,
  );
  const isRealVideoClip = clip.sourceType === 'camera' || clip.sourceType === 'video';
  const countdownPct =
    totalMs > 0 ? Math.max(0, Math.min(100, (remainingMs / totalMs) * 100)) : 0;

  return (
    <div
      data-testid="replay-hold-card"
      className="rounded-2xl bg-[#0D131B] border border-amber-500/50 overflow-hidden shadow-2xl"
    >
      {isPersonalRecord && (
        <div className="animate-pr-banner px-3 py-1.5 bg-gradient-to-r from-amber-500 via-yellow-400 to-amber-500 text-[#0B0F14] flex items-center justify-center gap-1.5 text-xs font-display font-bold tracking-wider uppercase">
          <Trophy className="w-3.5 h-3.5" />
          New Personal Record · {clip.metrics.exitVelocityMph.toFixed(1)} MPH!
        </div>
      )}

      <div
        className={`grid gap-2 p-2.5 ${
          disableEmbedded3D ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'
        }`}
      >
        <div className="rounded-xl overflow-hidden border border-[#24303F] bg-[#070A0E]">
          <ReplayCanvas
            clip={clip}
            frameIndex={replayFrameIndex}
            overlays={overlays}
            swingProgress={isRealVideoClip ? undefined : swingProgress}
            accentColor={accentColor}
            jerseyNumber={jerseyNumber}
          />
        </div>
        {!disableEmbedded3D && (
          <div className="hidden sm:block rounded-xl overflow-hidden border border-[#24303F] bg-[#070A0E]">
            <SwingSim3D
              clip={clip}
              progress={swingProgress}
              showBatPath={overlays.showBatPath}
              showBallFlight={overlays.showLaunchVector}
              accentColor={accentColor}
              jerseyNumber={jerseyNumber}
              isPersonalRecord={isPersonalRecord}
              compact
            />
          </div>
        )}
      </div>

      <div className="px-3 pb-3 pt-0.5 space-y-2">
        <div className="grid grid-cols-4 gap-2 text-center">
          <div className="rounded-lg bg-[#131A22] border border-[#24303F] py-1.5 px-1">
            <div className="text-[9px] font-mono-tabular text-[#8FA1B3]">EXIT VELO</div>
            <div className="text-xl sm:text-2xl font-display font-bold font-mono-tabular text-[#F4F7FA] leading-none mt-0.5">
              {clip.metrics.exitVelocityMph > 0 ? clip.metrics.exitVelocityMph.toFixed(1) : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#131A22] border border-[#24303F] py-1.5 px-1">
            <div className="text-[9px] font-mono-tabular text-[#8FA1B3]">LAUNCH</div>
            <div className="text-xl sm:text-2xl font-display font-bold font-mono-tabular text-emerald-400 leading-none mt-0.5">
              {clip.metrics.exitVelocityMph > 0 ? `${clip.metrics.launchAngleDeg.toFixed(0)}°` : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#131A22] border border-[#24303F] py-1.5 px-1">
            <div className="text-[9px] font-mono-tabular text-[#8FA1B3]">DIST</div>
            <div className="text-xl sm:text-2xl font-display font-bold font-mono-tabular text-[#F4F7FA] leading-none mt-0.5">
              {clip.metrics.estimatedDistanceFt > 0 ? `${clip.metrics.estimatedDistanceFt}ft` : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-[#131A22] border border-[#24303F] py-1.5 px-1">
            <div className="text-[9px] font-mono-tabular text-[#8FA1B3]">BAT SPD</div>
            <div className="text-xl sm:text-2xl font-display font-bold font-mono-tabular text-amber-400 leading-none mt-0.5">
              {clip.metrics.batSpeedMph > 0 ? clip.metrics.batSpeedMph.toFixed(1) : '—'}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular">
          <span className="text-[#8FA1B3]">
            {paused
              ? 'Holding replay'
              : `Auto-arming in ${(remainingMs / 1000).toFixed(1)}s`}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onTogglePaused}
              className="min-h-[34px] px-3 rounded-lg bg-[#131A22] border border-[#24303F] text-[#CBD5E1] hover:bg-[#1A232E] inline-flex items-center gap-1"
            >
              {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              {paused ? 'Resume' : 'Hold'}
            </button>
            <button
              type="button"
              onClick={onDismiss}
              className="min-h-[34px] px-3 rounded-lg bg-amber-500 text-[#0B0F14] font-semibold hover:bg-amber-400 inline-flex items-center gap-1"
            >
              <FastForward className="w-3.5 h-3.5" />
              Skip
            </button>
          </div>
        </div>
      </div>

      <div className="h-1 w-full bg-[#1A232E]">
        <div
          className="h-full bg-amber-400 transition-[width] duration-100 ease-linear"
          style={{ width: `${countdownPct}%` }}
        />
      </div>
    </div>
  );
};
