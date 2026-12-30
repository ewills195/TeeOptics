import React from 'react';
import {
  AlertTriangle,
  Box,
  Columns2,
  Film,
  Pause,
  Play,
  Trophy,
} from 'lucide-react';
import type {
  CageLoopPhase,
  OverlaySettings,
  SwingClip,
  TvLiveStatusPayload,
} from '../types/baseball';
import { ReplayCanvas } from './ReplayCanvas';
import { SwingSim3D } from './SwingSim3D';

export type BroadcastViewMode = 'split' | '2d' | '3d';

interface BroadcastScoreboardProps {
  brandTitle: string;
  profileName: string;
  bats: 'RHH' | 'LHH';
  teeLocation: string;
  accentColor: string;
  jerseyNumber: string;
  sessionSwingCount: number;
  rotationLabel?: string;
  derbyMode?: boolean;
  isPersonalRecord?: boolean;
  liveStatus: TvLiveStatusPayload | null;
  clip: SwingClip | null;
  frameIndex: number;
  swingProgress: number;
  overlays: OverlaySettings;
  viewMode: BroadcastViewMode;
  playing: boolean;
  avgExitVeloMph?: number;
  peakExitVeloMph?: number;
  transferProgress?: number | null;
  latencyMs?: number | null;
  transportLabel?: string | null;
  onChangeViewMode: (mode: BroadcastViewMode) => void;
  onTogglePlay: () => void;
  headerActions?: React.ReactNode;
  stageFooterLeft?: React.ReactNode;
  stageFooterRight?: React.ReactNode;
}

function resolveBroadcastState(liveStatus: TvLiveStatusPayload | null): {
  label: string;
  cls: string;
  dotCls: string;
  pulse: boolean;
} {
  const phase: CageLoopPhase | undefined = liveStatus?.cagePhase;
  if (
    phase === 'analyzing' ||
    (liveStatus && liveStatus.cooldownRemainingMs > 0) ||
    liveStatus?.classification === 'swing_detected'
  ) {
    return {
      label: 'TRACKING',
      cls: 'bg-cyan-500/20 border-cyan-400 text-cyan-200',
      dotCls: 'bg-cyan-400',
      pulse: true,
    };
  }
  if (phase === 'armed' || liveStatus?.classification === 'ball_ready') {
    return {
      label: 'READY',
      cls: 'bg-emerald-500/22 border-emerald-400 text-emerald-200',
      dotCls: 'bg-emerald-400',
      pulse: true,
    };
  }
  if (phase === 'replay_hold') {
    return {
      label: 'REPLAY',
      cls: 'bg-amber-500/20 border-amber-400 text-amber-200',
      dotCls: 'bg-amber-400',
      pulse: false,
    };
  }
  if (phase === 'paused') {
    return {
      label: 'PAUSED',
      cls: 'bg-[#131A22] border-amber-500/50 text-amber-200',
      dotCls: 'bg-amber-400',
      pulse: false,
    };
  }
  return {
    label: 'PLACE BALL',
    cls: 'bg-[#131A22] border-[#334358] text-[#CBD5E1]',
    dotCls: 'bg-[#8FA1B3]',
    pulse: false,
  };
}

/**
 * Shared 10-foot dark broadcast display layout for both FireTvReceiver (43" Fire TV)
 * and HdmiDisplayOverlay (USB-C HDMI). Designed for effortless legibility from 8–10 ft.
 */
export const BroadcastScoreboard: React.FC<BroadcastScoreboardProps> = ({
  brandTitle,
  profileName,
  bats,
  teeLocation,
  accentColor,
  jerseyNumber,
  sessionSwingCount,
  rotationLabel,
  derbyMode = false,
  isPersonalRecord = false,
  liveStatus,
  clip,
  frameIndex,
  swingProgress,
  overlays,
  viewMode,
  playing,
  avgExitVeloMph,
  peakExitVeloMph,
  transferProgress = null,
  latencyMs = null,
  transportLabel = null,
  onChangeViewMode,
  onTogglePlay,
  headerActions,
  stageFooterLeft,
  stageFooterRight,
}) => {
  const state = resolveBroadcastState(liveStatus);
  const conf = clip?.metrics.measurementConfidence ?? 'high';
  const isUnmeasured = !clip || clip.metrics.exitVelocityMph <= 0 || conf === 'unmeasured';
  const isRealVideoClip =
    clip?.sourceType === 'camera' || clip?.sourceType === 'video';

  const confMeta = !clip
    ? { dot: 'bg-[#64748B]', label: 'WAITING', detail: 'No swing yet', cls: 'text-[#8FA1B3]', pulse: false }
    : conf === 'unmeasured' || clip.metrics.exitVelocityMph <= 0
      ? { dot: 'bg-rose-500', label: 'UNMEASURED', detail: 'Check tee alignment', cls: 'text-rose-300', pulse: true }
      : conf === 'low'
        ? { dot: 'bg-orange-400', label: 'LOW CONF', detail: clip.metrics.confidenceReasons?.[0] ?? 'Check lighting / angle', cls: 'text-orange-300', pulse: true }
        : conf === 'medium'
          ? { dot: 'bg-amber-400', label: 'MEDIUM', detail: 'Partial track lock', cls: 'text-amber-300', pulse: false }
          : { dot: 'bg-emerald-400', label: 'HIGH', detail: 'Optical lock solid', cls: 'text-emerald-300', pulse: false };

  return (
    <div className="min-h-dvh bg-[#0B0F14] text-[#F4F7FA] flex flex-col">
      {/* Player Accent Top Stripe */}
      <div className="h-1.5 w-full shrink-0" style={{ backgroundColor: accentColor }} />

      {/* 10-Foot Broadcast Top Bar */}
      <header className="px-4 sm:px-6 lg:px-8 py-3 border-b border-[#24303F] bg-[#0D131B] flex flex-wrap items-center justify-between gap-3 shrink-0">
        {/* Left: Jersey Badge + Player + Session Swing # + Rotation/Derby */}
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div
            className="min-w-[54px] h-11 sm:min-w-[64px] sm:h-12 px-2.5 rounded-xl flex items-center justify-center font-display text-2xl sm:text-3xl font-bold tracking-wide text-[#0B0F14] shadow-md shrink-0 whitespace-nowrap"
            style={{ backgroundColor: accentColor }}
          >
            #{jerseyNumber}
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="font-display text-2xl sm:text-3xl font-bold tracking-wide leading-none text-[#F4F7FA] truncate">
                {profileName}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-[#131A22] border border-[#24303F] text-xs font-mono-tabular text-[#CBD5E1]">
                {bats} · {teeLocation} Tee
              </span>
              <span className="px-2 py-0.5 rounded-md bg-[#131A22] border border-[#24303F] text-xs font-mono-tabular font-semibold text-amber-300">
                SWING #{clip ? clip.swingNumber : sessionSwingCount}
              </span>
              {derbyMode && (
                <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/50 text-xs font-mono-tabular font-bold text-amber-300 inline-flex items-center gap-1">
                  <Trophy className="w-3 h-3" />
                  HR DERBY
                </span>
              )}
              {rotationLabel && !derbyMode && (
                <span className="hidden md:inline-flex px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/40 text-xs font-mono-tabular text-sky-300">
                  {rotationLabel}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2.5 text-[11px] font-mono-tabular text-[#8FA1B3] mt-0.5">
              <span>{brandTitle}</span>
              {transportLabel && (
                <>
                  <span>·</span>
                  <span className="text-emerald-300">{transportLabel}</span>
                </>
              )}
              {latencyMs !== null && (
                <>
                  <span>·</span>
                  <span>{latencyMs}ms</span>
                </>
              )}
              {transferProgress !== null && (
                <span className="text-amber-300">
                  Sync {Math.round(transferProgress * 100)}%
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Center/Right: Giant Color-Coded State Indicator + Actions */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div
            data-testid="broadcast-state-indicator"
            className={`min-h-[46px] px-4 sm:px-5 rounded-xl border-2 flex items-center gap-2.5 font-display text-2xl sm:text-3xl font-bold tracking-wider leading-none ${state.cls}`}
          >
            <span
              className={`w-3 h-3 rounded-full shrink-0 ${state.dotCls} ${
                state.pulse ? 'animate-pulse' : ''
              }`}
            />
            {state.label}
          </div>

          {headerActions}
        </div>
      </header>

      {/* Non-Blocking Animated New PR Celebration Banner */}
      {isPersonalRecord && clip && clip.metrics.exitVelocityMph > 0 && (
        <div
          data-testid="broadcast-pr-banner"
          className="animate-pr-banner px-4 py-2 bg-gradient-to-r from-amber-500 via-yellow-300 to-amber-500 text-[#0B0F14] border-b border-amber-300 flex items-center justify-center gap-3 shrink-0"
        >
          <Trophy className="w-5 h-5 shrink-0" />
          <span className="font-display text-xl sm:text-2xl font-bold tracking-wider uppercase">
            New Personal Record! {profileName} · {clip.metrics.exitVelocityMph.toFixed(1)} MPH Exit Velo
          </span>
          <Trophy className="w-5 h-5 shrink-0" />
        </div>
      )}

      {/* Main Broadcast Stage */}
      <main className="flex-1 flex flex-col justify-between gap-4 px-4 sm:px-6 lg:px-8 py-4 max-w-[1860px] w-full mx-auto min-h-0">
        {clip ? (
          <div className="flex-1 flex flex-col justify-center gap-3 min-h-0">
            {viewMode === 'split' ? (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
                <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#070A0E] flex flex-col">
                  <div className="px-3.5 py-2 border-b border-[#24303F] bg-[#0F151C] flex items-center justify-between text-xs font-mono-tabular">
                    <span className="font-semibold text-amber-300">0.25× SLOW-MO · BALL PATH</span>
                    <span className="text-[#8FA1B3]">2D TRACKER</span>
                  </div>
                  <div className="flex-1 flex items-center">
                    <ReplayCanvas
                      clip={clip}
                      frameIndex={frameIndex}
                      overlays={overlays}
                      isHdmi
                      swingProgress={isRealVideoClip ? undefined : swingProgress}
                      accentColor={accentColor}
                      jerseyNumber={jerseyNumber}
                    />
                  </div>
                </div>
                <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#070A0E] flex flex-col">
                  <div className="px-3.5 py-2 border-b border-[#24303F] bg-[#0F151C] flex items-center justify-between text-xs font-mono-tabular">
                    <span className="font-semibold text-sky-300">3D SWING &amp; FLIGHT TRACER</span>
                    <span className="text-[#8FA1B3]">BIOMECHANICS</span>
                  </div>
                  <div className="flex-1 flex items-center">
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
                </div>
              </div>
            ) : viewMode === '3d' ? (
              <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#070A0E] max-w-5xl w-full mx-auto">
                <div className="px-3.5 py-2 border-b border-[#24303F] bg-[#0F151C] flex items-center justify-between text-xs font-mono-tabular">
                  <span className="font-semibold text-sky-300">3D SWING &amp; FLIGHT TRACER</span>
                  <span className="text-[#8FA1B3]">BIOMECHANICS</span>
                </div>
                <SwingSim3D
                  clip={clip}
                  progress={swingProgress}
                  showBatPath={overlays.showBatPath}
                  showBallFlight={overlays.showLaunchVector}
                  accentColor={accentColor}
                  jerseyNumber={jerseyNumber}
                  isPersonalRecord={isPersonalRecord}
                />
              </div>
            ) : (
              <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#070A0E] max-w-5xl w-full mx-auto">
                <div className="px-3.5 py-2 border-b border-[#24303F] bg-[#0F151C] flex items-center justify-between text-xs font-mono-tabular">
                  <span className="font-semibold text-amber-300">0.25× SLOW-MO · BALL PATH</span>
                  <span className="text-[#8FA1B3]">2D TRACKER</span>
                </div>
                <ReplayCanvas
                  clip={clip}
                  frameIndex={frameIndex}
                  overlays={overlays}
                  isHdmi
                  swingProgress={isRealVideoClip ? undefined : swingProgress}
                  accentColor={accentColor}
                  jerseyNumber={jerseyNumber}
                />
              </div>
            )}

            {/* Compact View Switcher & Transport Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-1">
              <div className="flex items-center gap-3 text-xs font-mono-tabular text-[#8FA1B3]">
                {stageFooterLeft ?? (
                  <span>
                    Swing #{clip.swingNumber} · {clip.metrics.capturedFps} fps ·{' '}
                    {clip.frames.length > 0 ? 'Real Camera Frames' : 'Biomechanical Tracer'}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-0.5 p-0.5 rounded-xl bg-[#131A22] border border-[#24303F]">
                  {(
                    [
                      ['split', 'Split', Columns2],
                      ['2d', '2D', Film],
                      ['3d', '3D', Box],
                    ] as const
                  ).map(([mode, label, Icon]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onChangeViewMode(mode)}
                      className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                        viewMode === mode
                          ? 'bg-amber-500 text-[#0B0F14]'
                          : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  className="min-h-[38px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-bold hover:bg-amber-400 flex items-center gap-1.5"
                >
                  {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  {playing ? 'Pause' : 'Play'}
                </button>

                {stageFooterRight}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 rounded-2xl border border-[#24303F] bg-[#131A22] flex flex-col items-center justify-center p-10 text-center gap-3">
            <p className="font-display text-4xl font-bold tracking-wide text-[#F4F7FA]">
              Ready for First Swing
            </p>
            <p className="text-base text-[#8FA1B3] max-w-lg">
              Place a ball on the tee. Side-by-side 0.25× slow-motion replay, 3D ball flight, and oversized Statcast numbers will appear automatically after contact.
            </p>
          </div>
        )}

        {/* 10-Foot High-Contrast Statcast Strip */}
        <section
          aria-label="Swing Statcast Telemetry"
          data-testid="broadcast-statcast-strip"
          className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 shrink-0"
        >
          {/* Exit Velocity */}
          <div className="px-4 sm:px-5 py-3.5 rounded-2xl bg-[#131A22] border border-[#24303F] flex flex-col justify-between">
            <div className="text-[11px] font-mono-tabular tracking-widest text-[#8FA1B3] uppercase">
              Exit Velo
            </div>
            <div className="font-display text-5xl xl:text-6xl font-bold font-mono-tabular text-[#F4F7FA] leading-none mt-1">
              {!isUnmeasured && clip ? (
                <>
                  {clip.metrics.exitVelocityMph.toFixed(1)}
                  <span className="text-xl font-normal text-[#8FA1B3] ml-1.5">mph</span>
                </>
              ) : (
                <span className="text-4xl text-[#64748B]">—</span>
              )}
            </div>
            <div className="text-xs font-mono-tabular text-[#8FA1B3] mt-1">
              {avgExitVeloMph !== undefined && avgExitVeloMph > 0
                ? `Avg ${avgExitVeloMph.toFixed(1)} · Pk ${(peakExitVeloMph ?? avgExitVeloMph).toFixed(1)}`
                : 'Session live'}
            </div>
          </div>

          {/* Launch Angle */}
          <div className="px-4 sm:px-5 py-3.5 rounded-2xl bg-[#131A22] border border-[#24303F] flex flex-col justify-between">
            <div className="text-[11px] font-mono-tabular tracking-widest text-[#8FA1B3] uppercase">
              Launch Angle
            </div>
            <div
              className={`font-display text-5xl xl:text-6xl font-bold font-mono-tabular leading-none mt-1 ${
                clip?.metrics.isSweetSpot ? 'text-emerald-400' : 'text-[#F4F7FA]'
              }`}
            >
              {!isUnmeasured && clip ? `${clip.metrics.launchAngleDeg.toFixed(1)}°` : <span className="text-4xl text-[#64748B]">—</span>}
            </div>
            <div className="text-xs font-mono-tabular text-[#CBD5E1] mt-1">
              {!isUnmeasured && clip ? clip.metrics.battedBallType : 'Awaiting contact'}
            </div>
          </div>

          {/* Projected Distance */}
          <div className="px-4 sm:px-5 py-3.5 rounded-2xl bg-[#131A22] border border-[#24303F] flex flex-col justify-between">
            <div className="text-[11px] font-mono-tabular tracking-widest text-[#8FA1B3] uppercase">
              Proj. Distance
            </div>
            <div className="font-display text-5xl xl:text-6xl font-bold font-mono-tabular text-sky-300 leading-none mt-1">
              {clip && clip.metrics.estimatedDistanceFt > 0 ? (
                <>
                  {clip.metrics.estimatedDistanceFt}
                  <span className="text-xl font-normal text-[#8FA1B3] ml-1.5">ft</span>
                </>
              ) : (
                <span className="text-4xl text-[#64748B]">—</span>
              )}
            </div>
            <div className="text-xs font-mono-tabular text-[#8FA1B3] mt-1">
              {clip?.metrics.magnusLiftIncluded ? 'RK4 + Magnus lift' : 'Ballistic carry'}
            </div>
          </div>

          {/* Bat Speed */}
          <div className="px-4 sm:px-5 py-3.5 rounded-2xl bg-[#131A22] border border-[#24303F] flex flex-col justify-between">
            <div className="text-[11px] font-mono-tabular tracking-widest text-[#8FA1B3] uppercase">
              Bat Speed
            </div>
            <div className="font-display text-5xl xl:text-6xl font-bold font-mono-tabular text-amber-400 leading-none mt-1">
              {clip && clip.metrics.batSpeedMph > 0 ? (
                <>
                  {clip.metrics.batSpeedMph.toFixed(1)}
                  <span className="text-xl font-normal text-[#8FA1B3] ml-1.5">mph</span>
                </>
              ) : (
                <span className="text-4xl text-[#64748B]">—</span>
              )}
            </div>
            <div className="text-xs font-mono-tabular text-[#8FA1B3] mt-1">
              {clip && clip.metrics.batSpeedMph > 0
                ? `Atk ${clip.metrics.attackAngleDeg >= 0 ? '+' : ''}${clip.metrics.attackAngleDeg.toFixed(1)}° · ${clip.metrics.smashFactor.toFixed(2)}×`
                : 'Barrel speed'}
            </div>
          </div>

          {/* Tracking Confidence (NEVER hidden) */}
          <div
            data-testid="broadcast-confidence-card"
            className={`col-span-2 md:col-span-1 px-4 sm:px-5 py-3.5 rounded-2xl border flex flex-col justify-between ${
              conf === 'low' || conf === 'unmeasured'
                ? 'bg-orange-500/12 border-orange-500/60'
                : 'bg-[#131A22] border-[#24303F]'
            }`}
          >
            <div className="text-[11px] font-mono-tabular tracking-widest text-[#8FA1B3] uppercase flex items-center gap-1.5">
              {(conf === 'low' || conf === 'unmeasured') && (
                <AlertTriangle className="w-3.5 h-3.5 text-orange-400 shrink-0" />
              )}
              Tracking Conf.
            </div>
            <div className={`flex items-center gap-2.5 mt-1 ${confMeta.cls}`}>
              <span
                className={`w-4 h-4 rounded-full shrink-0 ${confMeta.dot} ${
                  confMeta.pulse ? 'animate-pulse' : ''
                }`}
              />
              <span className="font-display text-3xl xl:text-4xl font-bold tracking-wide leading-none">
                {confMeta.label}
              </span>
            </div>
            <div className="text-xs text-[#CBD5E1] mt-1 truncate" title={confMeta.detail}>
              {confMeta.detail}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
