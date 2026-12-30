import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Lock,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Tv,
  Wifi,
} from 'lucide-react';
import type {
  OverlaySettings,
  SwingClip,
  TvConnectionState,
  TvLiveStatusPayload,
  TvSessionSnapshotPayload,
  TvSyncDiagnostics,
} from '../types/baseball';
import {
  buildPairingUrl,
  generatePairingCode,
  TvSyncSession,
} from '../engine/tvSync';
import { getBallPhysicsPreset } from '../engine/physics';
import {
  frameIndexToSwingProgress,
  swingProgressToFrameIndex,
} from '../engine/swingKinematics';
import { QrCodeSvg } from './QrCodeSvg';
import {
  BroadcastScoreboard,
  type BroadcastViewMode,
} from './BroadcastScoreboard';

const DEFAULT_TV_OVERLAYS: OverlaySettings = {
  showBatPath: true,
  showLaunchVector: true,
  showAttackAngle: true,
  showMetricsHud: true,
  showTripodGrid: true,
};

const MAX_CLIPS_WITH_FRAMES = 3; // Volatile RAM guardrail for Fire TV Silk

function isPreviewMode(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('preview') === '1';
}

function createDemoPreviewData(): {
  clip: SwingClip;
  session: TvSessionSnapshotPayload;
  liveStatus: TvLiveStatusPayload;
} {
  const clip: SwingClip = {
    id: 'tv-demo-pr-1',
    swingNumber: 5,
    timestampIso: '2026-12-30T04:00:00.000Z',
    handedness: 'RHH',
    launchDirection: 'right',
    teePoint: { x: 0.44, y: 0.58 },
    contactFrameIndex: 13,
    frames: [],
    sourceType: 'simulator',
    barrelTrail: [
      { x: 0.24, y: 0.65 },
      { x: 0.31, y: 0.63 },
      { x: 0.38, y: 0.60 },
      { x: 0.44, y: 0.58 },
    ],
    ballTrail: [
      { x: 0.44, y: 0.58 },
      { x: 0.53, y: 0.52 },
      { x: 0.62, y: 0.46 },
      { x: 0.72, y: 0.40 },
      { x: 0.82, y: 0.35 },
    ],
    metrics: {
      batSpeedMph: 76.2,
      batSpeedErrorMph: 1.1,
      exitVelocityMph: 94.8,
      exitVelocityErrorMph: 1.2,
      launchAngleDeg: 17.4,
      attackAngleDeg: 10.2,
      smashFactor: 1.24,
      estimatedDistanceFt: 334,
      battedBallType: 'Line Drive',
      isSweetSpot: true,
      contactQualityScore: 96,
      capturedFps: 120,
      motionBlurCompensated: false,
      measurementConfidence: 'high',
      magnusLiftIncluded: true,
    },
  };

  const session: TvSessionSnapshotPayload = {
    profileLabel: 'Maya Reyes',
    bats: 'RHH',
    batSpec: '33" / 30 oz BBCOR',
    sessionLabel: 'Middle Tee Session',
    teeLocation: 'Middle',
    accentColor: '#38BDF8',
    jerseyNumber: '12',
    sessionSwingCount: 5,
    personalBestEvMph: 94.8,
    isPersonalRecord: true,
    rotationLabel: 'AUTO-ROTATE · NEXT: DEVON',
    derbyMode: false,
    recentExitVelos: [88.4, 90.1, 86.7, 92.3, 94.8],
    overlays: DEFAULT_TV_OVERLAYS,
    latestClipId: clip.id,
    updatedAtMs: Date.now(),
    summary: {
      swingCount: 5,
      avgExitVeloMph: 90.5,
      peakExitVeloMph: 94.8,
      avgBatSpeedMph: 74.1,
      peakBatSpeedMph: 76.2,
      avgLaunchAngleDeg: 16.2,
      avgAttackAngleDeg: 9.4,
      avgSmashFactor: 1.22,
      sweetSpotPct: 80,
      exitVeloStdDev: 2.9,
      battedBallCounts: {
        'Ground Ball': 0,
        'Line Drive': 4,
        'Fly Ball': 1,
        'Pop Up': 0,
      },
      earlyAvgExitVelo: 89.2,
      lateAvgExitVelo: 93.5,
      exitVeloDeltaEarlyToLate: 4.3,
      launchAngleDeltaEarlyToLate: 1.8,
      insights: [],
    },
  };

  const liveStatus: TvLiveStatusPayload = {
    classification: 'ball_ready',
    cagePhase: 'armed',
    label: 'Tee armed',
    detail: 'Ready for next swing',
    teeEnergy: 0.02,
    boxEnergy: 0.04,
    cooldownRemainingMs: 0,
    flickerCompensated: false,
    fps: 120,
    sourceMode: 'camera',
    teeLocation: 'Middle',
    updatedAtMs: Date.now(),
  };

  return { clip, session, liveStatus };
}

/**
 * Standalone Fire TV (Insignia 43" F50 / Amazon Silk) live broadcast receiver.
 * Mounted when URL contains `?mode=tv`.
 * Supports `?mode=tv&preview=1` to inspect the 10-foot paired broadcast layout without a phone.
 * Privacy guarantee: keeps all received telemetry and video frames strictly in volatile RAM
 * (zero localStorage / IndexedDB reads or writes).
 */
export const FireTvReceiver: React.FC = () => {
  const preview = useMemo(() => isPreviewMode(), []);
  const demoData = useMemo(() => (preview ? createDemoPreviewData() : null), [preview]);

  const [pairingCode, setPairingCode] = useState<string>(() => generatePairingCode());
  const [connState, setConnState] = useState<TvConnectionState>(preview ? 'paired' : 'waiting');
  const [connDetail, setConnDetail] = useState<string>(
    'Waiting for phone to scan or enter code…',
  );
  const [diagnostics, setDiagnostics] = useState<TvSyncDiagnostics>({
    transport: preview ? 'webrtc-lan' : 'none',
    encryptedSignaling: true,
    dtlsVerified: preview,
    maxUsersLocked: true,
    lastTransferBytes: 0,
    lastLatencyMs: preview ? 18 : null,
  });

  const [liveStatus, setLiveStatus] = useState<TvLiveStatusPayload | null>(
    demoData?.liveStatus ?? null,
  );
  const [sessionSnapshot, setSessionSnapshot] = useState<TvSessionSnapshotPayload | null>(
    demoData?.session ?? null,
  );
  const [clips, setClips] = useState<SwingClip[]>(demoData ? [demoData.clip] : []);
  const [activeClipIndex, setActiveClipIndex] = useState<number>(0);
  const [transferProgress, setTransferProgress] = useState<number | null>(null);

  const [frameIndex, setFrameIndex] = useState<number>(demoData ? 13 : 0);
  const [swingProgress, setSwingProgress] = useState<number>(0.5);
  const [viewMode, setViewMode] = useState<BroadcastViewMode>('split');
  const [playing, setPlaying] = useState<boolean>(true);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  const sessionRef = useRef<TvSyncSession | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const progressRef = useRef<number>(0.5);
  progressRef.current = swingProgress;

  const clearVolatileSession = useCallback(() => {
    setClips([]);
    setActiveClipIndex(0);
    setSessionSnapshot(null);
    setLiveStatus(null);
    setTransferProgress(null);
    setFrameIndex(0);
    setSwingProgress(0.5);
  }, []);

  // Acquire Wake Lock so Fire TV screensaver stays off during hitting sessions
  useEffect(() => {
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    const acquire = async () => {
      if (!nav.wakeLock?.request) return;
      try {
        wakeLockRef.current = await nav.wakeLock.request('screen');
      } catch {
        // Ignore if Silk denies Wake Lock
      }
    };
    void acquire();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void acquire();
    };
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('fullscreenchange', onFsChange);
      void wakeLockRef.current?.release().catch(() => {});
      wakeLockRef.current = null;
    };
  }, []);

  // Manage encrypted WebRTC / BroadcastChannel session (skipped in ?preview=1 mode)
  useEffect(() => {
    if (preview) return;
    let cancelled = false;
    const sync = new TvSyncSession('tv', pairingCode, {
      onStateChange: (next, detail) => {
        if (cancelled) return;
        setConnState(next);
        if (detail) setConnDetail(detail);
      },
      onDiagnosticsChange: (diag) => {
        if (cancelled) return;
        setDiagnostics(diag);
      },
      onStatus: (status) => {
        if (cancelled) return;
        setLiveStatus(status);
      },
      onSession: (snapshot) => {
        if (cancelled) return;
        setSessionSnapshot(snapshot);
      },
      onClip: (incomingClip) => {
        if (cancelled) return;
        setTransferProgress(null);
        setClips((prev) => {
          const filtered = prev.filter((c) => c.id !== incomingClip.id);
          const next = [...filtered, incomingClip];
          const trimmed = next.map((c, idx) =>
            idx < next.length - MAX_CLIPS_WITH_FRAMES && c.frames.length > 0
              ? { ...c, frames: [], storedFrameCount: 0 }
              : c,
          );
          const capped = trimmed.length > 25 ? trimmed.slice(trimmed.length - 25) : trimmed;
          setActiveClipIndex(capped.length - 1);
          return capped;
        });
        setFrameIndex(Math.max(0, incomingClip.contactFrameIndex));
        setSwingProgress(0.5);
        setPlaying(true);
      },
      onTransferProgress: (progress, direction) => {
        if (cancelled || direction !== 'receive') return;
        setTransferProgress(progress >= 1 ? null : Math.max(0, Math.min(1, progress)));
      },
      onClearTv: () => {
        if (cancelled) return;
        clearVolatileSession();
      },
    });

    sessionRef.current = sync;
    void sync.connect();

    return () => {
      cancelled = true;
      sessionRef.current = null;
      void sync.disconnect();
    };
  }, [pairingCode, clearVolatileSession, preview]);

  const activeClip = clips[activeClipIndex] ?? null;
  const totalFrames = activeClip
    ? activeClip.frames.length > 0
      ? activeClip.frames.length
      : 26
    : 26;
  const overlays = sessionSnapshot?.overlays ?? DEFAULT_TV_OVERLAYS;

  useEffect(() => {
    if (activeClip) {
      const contact = Math.max(0, Math.min(totalFrames - 1, activeClip.contactFrameIndex));
      setFrameIndex(contact);
      setSwingProgress(frameIndexToSwingProgress(contact, activeClip.contactFrameIndex, totalFrames));
    }
  }, [activeClip?.id, totalFrames]);

  // Smooth 0.25x slow-motion auto-loop synced with frameIndex
  useEffect(() => {
    if (!playing || !activeClip) return;
    let rafId = 0;
    let lastMs = performance.now();
    const durationMs = 5000;

    const tick = (nowMs: number) => {
      const dt = Math.min(80, Math.max(0, nowMs - lastMs));
      lastMs = nowMs;
      const nextP = (progressRef.current + dt / durationMs) % 1;
      progressRef.current = nextP;
      setSwingProgress(nextP);
      setFrameIndex(swingProgressToFrameIndex(nextP, activeClip.contactFrameIndex, totalFrames));
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, activeClip, totalFrames]);

  // Fire TV D-pad remote / keyboard support
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (connState !== 'paired') return;
      if (e.key === 'ArrowLeft' && clips.length > 0) {
        e.preventDefault();
        setActiveClipIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight' && clips.length > 0) {
        e.preventDefault();
        setActiveClipIndex((i) => Math.min(clips.length - 1, i + 1));
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === 'v' || e.key === 'V') {
        setViewMode((cur) => (cur === 'split' ? '2d' : cur === '2d' ? '3d' : 'split'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [connState, clips.length]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Some Silk builds restrict fullscreen API outside user gestures
    }
  };

  const handleDisconnectAndWipe = () => {
    clearVolatileSession();
    setConnState('waiting');
    setPairingCode(generatePairingCode());
  };

  const pairingUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return buildPairingUrl(window.location.href, pairingCode);
  }, [pairingCode]);

  const phoneAppHref = useMemo(() => {
    if (typeof window === 'undefined') return './';
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    return url.toString();
  }, []);

  const transportLabel =
    diagnostics.transport === 'webrtc-lan'
      ? 'LAN Wi-Fi · E2EE'
      : diagnostics.transport === 'local-tab'
        ? 'Local Tab Link'
        : diagnostics.transport === 'webrtc-direct'
          ? 'Direct WebRTC · E2EE'
          : 'Encrypted Signaling';

  // Waiting / Pairing Screen
  if (connState !== 'paired') {
    return (
      <div className="min-h-dvh bg-[#0B0F14] text-[#F4F7FA] flex flex-col justify-between p-6 lg:p-10">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#24303F] pb-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center">
              <Tv className="w-5 h-5 text-amber-400" />
            </div>
            <div>
              <h1 className="font-display text-3xl font-bold tracking-wide leading-none">
                TeeOptics TV
              </h1>
              <p className="text-xs text-[#8FA1B3] mt-1">
                Fire TV Live Cage Receiver · Volatile RAM Mode (Zero Disk Storage)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setPairingCode(generatePairingCode())}
              className="min-h-[44px] px-4 rounded-xl bg-[#131A22] border border-[#24303F] text-sm font-medium text-[#F4F7FA] hover:bg-[#1A232E] flex items-center gap-2"
            >
              <RefreshCw className="w-4 h-4 text-amber-400" />
              New Code
            </button>
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="min-h-[44px] px-4 rounded-xl bg-[#131A22] border border-[#24303F] text-sm font-medium text-[#F4F7FA] hover:bg-[#1A232E] flex items-center gap-2"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              {isFullscreen ? 'Windowed' : 'Fullscreen'}
            </button>
            <a
              href={phoneAppHref}
              className="min-h-[44px] px-4 rounded-xl bg-[#1A232E] border border-[#24303F] text-sm font-medium text-[#CBD5E1] hover:bg-[#24303F] flex items-center gap-2"
            >
              <Smartphone className="w-4 h-4" />
              Phone App
            </a>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center py-8">
          <div className="max-w-5xl w-full grid grid-cols-1 lg:grid-cols-[1.25fr_auto] gap-8 items-center p-8 lg:p-10 rounded-3xl bg-[#131A22] border border-[#24303F]">
            <div className="space-y-6">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-xs font-mono-tabular text-amber-300">
                <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                {connState === 'error' ? 'PAIRING ERROR' : 'READY TO PAIR · 1-TO-1 LOCK'}
              </div>

              <div>
                <div className="text-xs font-mono-tabular tracking-widest text-[#8FA1B3] uppercase">
                  Enter this code on your phone
                </div>
                <div
                  data-testid="tv-pairing-code"
                  className="text-5xl sm:text-6xl xl:text-7xl font-display font-bold font-mono-tabular tracking-[0.14em] text-[#F4F7FA] mt-2"
                >
                  {pairingCode}
                </div>
                <p className="text-sm text-[#8FA1B3] mt-3 max-w-xl">{connDetail}</p>
              </div>

              <ol className="space-y-2 text-sm text-[#CBD5E1]">
                <li>1. Connect your phone and Fire TV to the same Wi-Fi network.</li>
                <li>
                  2. Scan the QR code with your phone camera, or tap{' '}
                  <span className="text-amber-300 font-semibold">Pair TV</span> in TeeOptics.
                </li>
                <li>3. Set down the phone and swing — live 0.25× slow-mo &amp; 3D replays stream automatically.</li>
              </ol>

              <div className="flex flex-wrap gap-2 pt-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs text-emerald-300">
                  <Lock className="w-3.5 h-3.5" />
                  E2EE Signaling
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs text-emerald-300">
                  <Wifi className="w-3.5 h-3.5" />
                  Direct Wi-Fi
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs text-sky-300">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  1-to-1 Lock
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs text-amber-200">
                  <Trash2 className="w-3.5 h-3.5" />
                  Volatile RAM Only
                </span>
              </div>
            </div>

            <div className="flex flex-col items-center gap-3">
              <QrCodeSvg
                value={pairingUrl}
                size={240}
                label={`Pair TeeOptics phone with Fire TV code ${pairingCode}`}
              />
              <div className="text-xs font-mono-tabular text-[#8FA1B3]">
                Scan to auto-pair via URL fragment
              </div>
            </div>
          </div>
        </main>

        <footer className="text-xs text-[#64748B] flex flex-wrap items-center justify-between gap-2 border-t border-[#24303F] pt-4">
          <span>Videos &amp; metrics never upload to any cloud server or database.</span>
          <span className="font-mono-tabular">Tip: Bookmark ?mode=tv in Amazon Silk for cage nights.</span>
        </footer>
      </div>
    );
  }

  // Paired 10-Foot Live Broadcast Screen
  const profileName = sessionSnapshot?.profileLabel ?? 'Paired Batter';
  const bats = sessionSnapshot?.bats ?? 'RHH';
  const accentColor =
    sessionSnapshot?.accentColor ?? (bats === 'LHH' ? '#10B981' : '#38BDF8');
  const jerseyNumber =
    sessionSnapshot?.jerseyNumber ??
    String(((profileName.charCodeAt(0) + profileName.length) % 88) + 2);
  const summary = sessionSnapshot?.summary;
  const isPersonalRecord = Boolean(
    sessionSnapshot?.isPersonalRecord ||
      (activeClip &&
        sessionSnapshot?.personalBestEvMph &&
        sessionSnapshot.personalBestEvMph > 0 &&
        activeClip.metrics.exitVelocityMph >= sessionSnapshot.personalBestEvMph - 0.05 &&
        clips.length >= 2),
  );

  const showUpNext =
    sessionSnapshot?.upNextBanner &&
    sessionSnapshot.upNextBanner.expiresAtMs > Date.now();
  const ballShort = sessionSnapshot?.ballType
    ? getBallPhysicsPreset(sessionSnapshot.ballType).shortLabel
    : null;
  const displayProfileName = ballShort ? `${profileName} · ${ballShort}` : profileName;

  return (
    <div className="min-h-dvh bg-[#070A0E] text-[#F4F7FA] flex flex-col">
      {showUpNext && sessionSnapshot?.upNextBanner && (
        <div
          data-testid="tv-up-next-banner"
          className="px-6 py-4 border-b border-white/15 flex flex-wrap items-center justify-center gap-4 text-center"
          style={{
            backgroundColor: `${sessionSnapshot.upNextBanner.nextAccentColor}26`,
          }}
        >
          <span
            className="w-11 h-11 rounded-full flex items-center justify-center text-sm font-mono-tabular font-bold text-[#0B0F14] shrink-0"
            style={{ backgroundColor: sessionSnapshot.upNextBanner.nextAccentColor }}
          >
            #{sessionSnapshot.upNextBanner.nextJerseyNumber}
          </span>
          <span className="font-display text-3xl sm:text-4xl font-bold tracking-wide text-[#F4F7FA]">
            UP NEXT: {sessionSnapshot.upNextBanner.nextPlayerName}
          </span>
          <span className="text-sm font-mono-tabular text-[#CBD5E1] px-3 py-1 rounded-full bg-[#0B0F14]/70 border border-white/15">
            {sessionSnapshot.upNextBanner.swingsPerTurn} swings
          </span>
        </div>
      )}

      {sessionSnapshot?.cageMode === 'derby' &&
        sessionSnapshot.derbyLeaderboard &&
        sessionSnapshot.derbyLeaderboard.length > 0 && (
          <div
            data-testid="tv-derby-leaderboard"
            className="px-6 py-2.5 bg-[#0C1118] border-b border-amber-500/35 flex flex-wrap items-center justify-between gap-3"
          >
            <span className="text-xs font-mono-tabular font-bold text-amber-300 tracking-wider">
              HOME RUN / BARREL DERBY
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {sessionSnapshot.derbyLeaderboard.map((entry, idx) => (
                <div
                  key={entry.profileId}
                  className="flex items-center gap-2 px-3 py-1 rounded-full bg-[#131A22] border border-[#24303F] text-xs"
                >
                  <span className="font-mono-tabular text-[#8FA1B3]">{idx + 1}.</span>
                  <span
                    className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-mono-tabular font-bold text-[#0B0F14]"
                    style={{ backgroundColor: entry.accentColor }}
                  >
                    #{entry.jerseyNumber}
                  </span>
                  <span className="font-semibold text-[#F4F7FA]">{entry.name}</span>
                  <span className="font-mono-tabular text-amber-400 font-bold">
                    {entry.points.toFixed(0)} pt
                  </span>
                  <span className="font-mono-tabular text-[#8FA1B3]">
                    ({entry.swingsTaken}/{entry.swingsLimit})
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

      <BroadcastScoreboard
        brandTitle="TeeOptics TV"
        profileName={displayProfileName}
        bats={bats}
        teeLocation={sessionSnapshot?.teeLocation ?? liveStatus?.teeLocation ?? 'Middle'}
        accentColor={accentColor}
        jerseyNumber={jerseyNumber}
        sessionSwingCount={sessionSnapshot?.sessionSwingCount ?? clips.length}
        rotationLabel={sessionSnapshot?.rotationLabel}
        derbyMode={sessionSnapshot?.derbyMode || sessionSnapshot?.cageMode === 'derby'}
        isPersonalRecord={isPersonalRecord}
        liveStatus={liveStatus}
        clip={activeClip}
        frameIndex={frameIndex}
        swingProgress={swingProgress}
        overlays={overlays}
        viewMode={viewMode}
        playing={playing}
        avgExitVeloMph={summary?.avgExitVeloMph}
        peakExitVeloMph={summary?.peakExitVeloMph}
        transferProgress={transferProgress}
        latencyMs={diagnostics.lastLatencyMs}
        transportLabel={transportLabel}
        onChangeViewMode={setViewMode}
        onTogglePlay={() => setPlaying((p) => !p)}
        headerActions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="min-h-[42px] px-3 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E] flex items-center gap-1.5"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              <span className="hidden sm:inline">{isFullscreen ? 'Windowed' : 'Fullscreen'}</span>
            </button>
            <button
              type="button"
              onClick={handleDisconnectAndWipe}
              className="min-h-[42px] px-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 flex items-center gap-1.5"
            >
              <Trash2 className="w-4 h-4" />
              <span className="hidden sm:inline">Disconnect</span>
            </button>
          </div>
        }
        stageFooterRight={
          clips.length > 1 ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={activeClipIndex <= 0}
                onClick={() => setActiveClipIndex((i) => Math.max(0, i - 1))}
                className="min-h-[38px] px-2.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] disabled:opacity-40 flex items-center gap-1"
              >
                <ChevronLeft className="w-4 h-4" />
                Prev
              </button>
              <button
                type="button"
                disabled={activeClipIndex >= clips.length - 1}
                onClick={() => setActiveClipIndex((i) => Math.min(clips.length - 1, i + 1))}
                className="min-h-[38px] px-2.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] disabled:opacity-40 flex items-center gap-1"
              >
                Next
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          ) : undefined
        }
      />
    </div>
  );
};
