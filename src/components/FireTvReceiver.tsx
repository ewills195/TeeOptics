import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Film,
  Lock,
  Maximize2,
  Minimize2,
  Pause,
  Play,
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
import { ReplayCanvas } from './ReplayCanvas';
import { SwingSim3D } from './SwingSim3D';
import {
  frameIndexToSwingProgress,
  swingProgressToFrameIndex,
} from '../engine/swingKinematics';
import { QrCodeSvg } from './QrCodeSvg';

type TvViewMode = '2d' | '3d' | 'split';

const DEFAULT_TV_OVERLAYS: OverlaySettings = {
  showBatPath: true,
  showLaunchVector: true,
  showAttackAngle: true,
  showMetricsHud: true,
  showTripodGrid: true,
};

const MAX_CLIPS_WITH_FRAMES = 3; // Volatile RAM guardrail for Fire TV Silk

/**
 * Standalone Fire TV (Insignia 43" F50 / Amazon Silk) live broadcast receiver.
 * Mounted when URL contains `?mode=tv`.
 * Privacy guarantee: keeps all received telemetry and video frames strictly in volatile RAM
 * (zero localStorage / IndexedDB reads or writes).
 */
export const FireTvReceiver: React.FC = () => {
  const [pairingCode, setPairingCode] = useState<string>(() => generatePairingCode());
  const [connState, setConnState] = useState<TvConnectionState>('waiting');
  const [connDetail, setConnDetail] = useState<string>('Waiting for phone to scan or enter code…');
  const [diagnostics, setDiagnostics] = useState<TvSyncDiagnostics>({
    transport: 'none',
    encryptedSignaling: true,
    dtlsVerified: false,
    maxUsersLocked: true,
    lastTransferBytes: 0,
    lastLatencyMs: null,
  });

  const [liveStatus, setLiveStatus] = useState<TvLiveStatusPayload | null>(null);
  const [sessionSnapshot, setSessionSnapshot] = useState<TvSessionSnapshotPayload | null>(null);
  const [clips, setClips] = useState<SwingClip[]>([]);
  const [activeClipIndex, setActiveClipIndex] = useState<number>(0);
  const [transferProgress, setTransferProgress] = useState<number | null>(null);

  const [frameIndex, setFrameIndex] = useState<number>(0);
  const [swingProgress, setSwingProgress] = useState<number>(0.5);
  const [viewMode, setViewMode] = useState<TvViewMode>('2d');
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
      if (document.visibilityState === 'visible') {
        void acquire();
      }
    };
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('fullscreenchange', onFsChange);
      void wakeLockRef.current?.release().catch(() => {});
      wakeLockRef.current = null;
    };
  }, []);

  // Manage encrypted WebRTC / BroadcastChannel session for current pairing code
  useEffect(() => {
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
          // Retain full frames for at most latest 3 clips in volatile RAM to prevent Silk OOM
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
  }, [pairingCode, clearVolatileSession]);

  const activeClip = clips[activeClipIndex] ?? null;
  const totalFrames = activeClip ? (activeClip.frames.length > 0 ? activeClip.frames.length : 26) : 26;
  const overlays = sessionSnapshot?.overlays ?? DEFAULT_TV_OVERLAYS;

  // Reset frame cursor when switching clips
  useEffect(() => {
    if (activeClip) {
      const contact = Math.max(0, Math.min(totalFrames - 1, activeClip.contactFrameIndex));
      setFrameIndex(contact);
      setSwingProgress(frameIndexToSwingProgress(contact, activeClip.contactFrameIndex, totalFrames));
    }
  }, [activeClip?.id, totalFrames]);

  // Smooth 60fps slow-motion auto-loop synced with frameIndex
  useEffect(() => {
    if (!playing || !activeClip) return;
    let rafId = 0;
    let lastMs = performance.now();
    const durationMs = 4600;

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
      if (connState !== 'paired' || clips.length === 0) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveClipIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setActiveClipIndex((i) => Math.min(clips.length - 1, i + 1));
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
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
      ? 'Direct LAN Wi-Fi · E2EE'
      : diagnostics.transport === 'local-tab'
        ? 'Local Tab Link'
        : diagnostics.transport === 'webrtc-direct'
          ? 'Direct WebRTC · E2EE'
          : 'Encrypted Signaling Ready';

  // Waiting / Pairing Screen
  if (connState !== 'paired') {
    return (
      <div className="min-h-dvh bg-[#070A0E] text-[#F4F7FA] flex flex-col justify-between p-6 lg:p-10">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E293B] pb-5">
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
              className="min-h-[44px] px-4 rounded-xl bg-[#131A22] border border-[#24303F] text-sm font-medium text-[#F4F7FA] hover:bg-[#1A232E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 flex items-center gap-2"
            >
              <RefreshCw className="w-4 h-4 text-amber-400" />
              New Code
            </button>
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="min-h-[44px] px-4 rounded-xl bg-[#131A22] border border-[#24303F] text-sm font-medium text-[#F4F7FA] hover:bg-[#1A232E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 flex items-center gap-2"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              {isFullscreen ? 'Windowed' : 'Fullscreen'}
            </button>
            <a
              href={phoneAppHref}
              className="min-h-[44px] px-4 rounded-xl bg-[#1A232E] border border-[#24303F] text-sm font-medium text-[#CBD5E1] hover:bg-[#24303F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 flex items-center gap-2"
            >
              <Smartphone className="w-4 h-4" />
              Open Phone App
            </a>
          </div>
        </header>

        {/* Center Pairing Card */}
        <main className="flex-1 flex items-center justify-center py-8">
          <div className="max-w-5xl w-full grid grid-cols-1 lg:grid-cols-[1.25fr_auto] gap-8 items-center p-8 lg:p-10 rounded-3xl bg-[#0F151C] border border-[#24303F]">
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
                <li>1. Connect your phone and this Fire TV to the same Wi-Fi network.</li>
                <li>2. Scan the QR code with your phone camera, or tap <span className="text-amber-300 font-semibold">Pair TV</span> in TeeOptics and enter the code.</li>
                <li>3. Take a swing — metrics and slow-mo replay stream directly over encrypted Wi-Fi.</li>
              </ol>

              {/* Privacy Badges */}
              <div className="flex flex-wrap gap-2 pt-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#131A22] border border-[#24303F] text-xs text-emerald-300">
                  <Lock className="w-3.5 h-3.5" />
                  E2EE Signaling
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#131A22] border border-[#24303F] text-xs text-emerald-300">
                  <Wifi className="w-3.5 h-3.5" />
                  Direct Wi-Fi (No Relay)
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#131A22] border border-[#24303F] text-xs text-sky-300">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  1-to-1 Lock
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#131A22] border border-[#24303F] text-xs text-amber-200">
                  <Trash2 className="w-3.5 h-3.5" />
                  Volatile RAM Only
                </span>
              </div>
            </div>

            {/* QR Code */}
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

        {/* Footer */}
        <footer className="text-xs text-[#64748B] flex flex-wrap items-center justify-between gap-2 border-t border-[#1E293B] pt-4">
          <span>Videos & metrics never upload to any cloud server or database.</span>
          <span className="font-mono-tabular">Tip: Bookmark this page in Amazon Silk for cage nights.</span>
        </footer>
      </div>
    );
  }

  // Paired Live Broadcast Screen
  const recentExitVelos = sessionSnapshot?.recentExitVelos ?? clips.map((c) => c.metrics.exitVelocityMph);
  const summary = sessionSnapshot?.summary;
  const statusColor =
    liveStatus && liveStatus.cooldownRemainingMs > 0
      ? 'text-cyan-300 bg-cyan-500/15 border-cyan-500/40'
      : liveStatus?.classification === 'swing_detected'
        ? 'text-emerald-300 bg-emerald-500/15 border-emerald-500/40'
        : liveStatus?.classification === 'ball_ready'
          ? 'text-amber-300 bg-amber-500/15 border-amber-500/40'
          : 'text-[#CBD5E1] bg-[#131A22] border-[#24303F]';

  const statusTag =
    liveStatus && liveStatus.cooldownRemainingMs > 0
      ? `◉ LOCKOUT ${(liveStatus.cooldownRemainingMs / 1000).toFixed(1)}s`
      : liveStatus?.classification === 'swing_detected'
        ? '● CAPTURED'
        : liveStatus?.classification === 'ball_ready'
          ? '● TEE ARMED'
          : liveStatus?.classification === 'setting_ball' ||
              liveStatus?.classification === 'getting_set' ||
              liveStatus?.classification === 'practice_swing'
            ? '▲ FILTERED'
            : '○ STANDBY';

  return (
    <div className="min-h-dvh bg-[#070A0E] text-[#F4F7FA] flex flex-col">
      {/* Top Broadcast Header */}
      <header className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-[#1E293B] shrink-0">
        <div className="flex items-center gap-4 min-w-0">
          <span className="font-display text-2xl font-bold tracking-wide text-[#F4F7FA] whitespace-nowrap">
            TeeOptics TV
          </span>
          {sessionSnapshot ? (
            <div className="flex items-center gap-2.5 min-w-0">
              {sessionSnapshot.accentColor && (
                <span
                  className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-mono-tabular font-bold text-[#0B0F14] shrink-0 ring-2 ring-white/20"
                  style={{ backgroundColor: sessionSnapshot.accentColor }}
                >
                  #{sessionSnapshot.jerseyNumber ?? '?'}
                </span>
              )}
              <div className="min-w-0">
                <div className="text-base font-bold text-[#F4F7FA] truncate leading-tight">
                  {sessionSnapshot.profileLabel}
                  <span className="text-[#8FA1B3] font-normal text-sm ml-2">
                    {sessionSnapshot.bats}
                    {sessionSnapshot.ageDivision ? ` · ${sessionSnapshot.ageDivision}` : ''}
                    {sessionSnapshot.ballType
                      ? ` · ${getBallPhysicsPreset(sessionSnapshot.ballType).shortLabel}`
                      : ''}
                  </span>
                </div>
                <div className="text-xs font-mono-tabular text-[#8FA1B3] truncate">
                  {sessionSnapshot.teeLocation} Tee
                  {sessionSnapshot.personalRecords && sessionSnapshot.personalRecords.maxExitVelo > 0
                    ? ` · PR ${sessionSnapshot.personalRecords.maxExitVelo.toFixed(1)} mph`
                    : ''}
                  {sessionSnapshot.personalRecords && sessionSnapshot.personalRecords.bestBarrelStreak > 0
                    ? ` · Best Streak ${sessionSnapshot.personalRecords.bestBarrelStreak}`
                    : ''}
                </div>
              </div>
            </div>
          ) : (
            <span className="text-sm text-[#CBD5E1] truncate">
              Paired — ready for live session
            </span>
          )}
          <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-xs font-mono-tabular text-emerald-300 whitespace-nowrap">
            <Lock className="w-3 h-3" />
            {transportLabel}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="min-h-[42px] px-3.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 flex items-center gap-1.5"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            {isFullscreen ? 'Windowed' : 'Fullscreen'}
          </button>
          <button
            type="button"
            onClick={handleDisconnectAndWipe}
            className="min-h-[42px] px-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 flex items-center gap-1.5"
          >
            <Trash2 className="w-4 h-4" />
            Disconnect & Wipe
          </button>
        </div>
      </header>

      {/* Live Auto-Rotate / Derby UP NEXT Banner */}
      {sessionSnapshot?.upNextBanner &&
        sessionSnapshot.upNextBanner.expiresAtMs > Date.now() && (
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

      {/* Live Phone Status Ribbon */}
      <div className="px-6 py-2.5 bg-[#0C1118] border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className={`px-2.5 py-1 rounded-md border text-xs font-mono-tabular font-semibold whitespace-nowrap ${statusColor}`}>
            {statusTag}
          </span>
          <span className="text-sm text-[#CBD5E1] truncate">
            {liveStatus ? `${liveStatus.label} — ${liveStatus.detail}` : 'Waiting for phone camera telemetry…'}
          </span>
        </div>

        <div className="flex items-center gap-3 text-xs font-mono-tabular text-[#8FA1B3]">
          {transferProgress !== null && (
            <span className="text-amber-300">
              Receiving clip {Math.round(transferProgress * 100)}%
            </span>
          )}
          {liveStatus?.cameraSummary && (
            <span className="px-2 py-0.5 rounded bg-[#131A22] border border-[#24303F] text-amber-200">
              {liveStatus.cameraSummary}
            </span>
          )}
          {liveStatus && (
            <span>
              {liveStatus.fps} fps · {liveStatus.sourceMode.toUpperCase()}
            </span>
          )}
          {diagnostics.lastLatencyMs !== null && (
            <span>{diagnostics.lastLatencyMs}ms</span>
          )}
        </div>
      </div>

      {/* Main 65% Replay / 35% Scoreboard Layout */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-[1.65fr_1fr] gap-6 p-6 items-center max-w-[1600px] w-full mx-auto">
        <div className="space-y-4">
          {activeClip ? (
            <>
              {viewMode === 'split' ? (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                  <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#0B0F14]">
                    <ReplayCanvas
                      clip={activeClip}
                      frameIndex={frameIndex}
                      overlays={overlays}
                      isHdmi
                      swingProgress={
                        activeClip.sourceType === 'camera' || activeClip.sourceType === 'video'
                          ? undefined
                          : swingProgress
                      }
                    />
                  </div>
                  <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#080C12]">
                    <SwingSim3D
                      clip={activeClip}
                      progress={swingProgress}
                      showBatPath={overlays.showBatPath}
                      showBallFlight={overlays.showLaunchVector}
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
                  />
                </div>
              ) : (
                <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#0B0F14]">
                  <ReplayCanvas
                    clip={activeClip}
                    frameIndex={frameIndex}
                    overlays={overlays}
                    isHdmi
                    swingProgress={
                      activeClip.sourceType === 'camera' || activeClip.sourceType === 'video'
                        ? undefined
                        : swingProgress
                    }
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                <div className="text-sm text-[#8FA1B3] font-mono-tabular">
                  Swing #{activeClip.swingNumber} · {activeClip.metrics.capturedFps} fps
                  {activeClip.frames.length > 0 ? ' · Real Frames' : ' · Telemetry Model'}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-0.5 p-0.5 rounded-xl bg-[#131A22] border border-[#24303F]">
                    {(
                      [
                        ['2d', '2D', Film],
                        ['3d', '3D', Box],
                        ['split', 'Split', Columns2],
                      ] as const
                    ).map(([mode, label, Icon]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setViewMode(mode)}
                        className={`min-h-[36px] px-2.5 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors ${
                          viewMode === mode
                            ? 'bg-amber-500 text-[#0B0F14] font-semibold'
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
                    disabled={activeClipIndex <= 0}
                    onClick={() => setActiveClipIndex((i) => Math.max(0, i - 1))}
                    className="min-h-[42px] px-3 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 flex items-center gap-1"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    Prev
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlaying((p) => !p)}
                    className="min-h-[42px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 flex items-center gap-1.5"
                  >
                    {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                    {playing ? 'Pause' : 'Play'}
                  </button>
                  <button
                    type="button"
                    disabled={activeClipIndex >= clips.length - 1}
                    onClick={() => setActiveClipIndex((i) => Math.min(clips.length - 1, i + 1))}
                    className="min-h-[42px] px-3 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 flex items-center gap-1"
                  >
                    Next
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="aspect-video rounded-2xl border border-[#24303F] bg-[#131A22] flex flex-col items-center justify-center p-8 text-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center">
                <ShieldCheck className="w-6 h-6 text-emerald-400" />
              </div>
              <p className="text-xl font-semibold text-[#F4F7FA]">
                Phone Paired & Live
              </p>
              <p className="text-sm text-[#8FA1B3] max-w-md">
                Take a swing on the tee (or tap Simulate Line Drive on your phone) to stream instant slow-motion replay directly to this TV.
              </p>
            </div>
          )}
        </div>

        {/* 15-Foot Readable Scoreboard */}
        <div className="space-y-5">
          {activeClip ? (
            <>
              <div className="p-6 rounded-2xl bg-[#131A22] border border-[#24303F]">
                <div className="text-xs font-mono-tabular text-[#8FA1B3] tracking-wider">
                  EXIT VELOCITY
                </div>
                <div className="text-6xl xl:text-7xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1 leading-none">
                  {activeClip.metrics.exitVelocityMph > 0 ? (
                    <>
                      {activeClip.metrics.exitVelocityMph.toFixed(1)}
                      <span className="text-xl font-normal text-[#8FA1B3] ml-2">mph</span>
                    </>
                  ) : (
                    <span className="text-4xl text-rose-300">Unmeasured</span>
                  )}
                </div>
                {summary && (
                  <div className="mt-2 text-sm font-mono-tabular text-[#8FA1B3]">
                    Avg {summary.avgExitVeloMph.toFixed(1)} mph · Peak {summary.peakExitVeloMph.toFixed(1)} mph
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
                  <div className="text-xs font-mono-tabular text-[#8FA1B3]">BAT SPEED</div>
                  <div className="text-4xl font-display font-bold font-mono-tabular text-amber-400 mt-1">
                    {activeClip.metrics.batSpeedMph > 0 ? (
                      <>
                        {activeClip.metrics.batSpeedMph.toFixed(1)}
                        <span className="text-sm font-normal text-[#8FA1B3] ml-1">mph</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
                  <div className="text-xs font-mono-tabular text-[#8FA1B3]">LAUNCH ANGLE</div>
                  <div
                    className={`text-4xl font-display font-bold font-mono-tabular mt-1 ${
                      activeClip.metrics.isSweetSpot ? 'text-emerald-400' : 'text-[#F4F7FA]'
                    }`}
                  >
                    {activeClip.metrics.exitVelocityMph > 0
                      ? `${activeClip.metrics.launchAngleDeg.toFixed(1)}°`
                      : '—'}
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
                  <div className="text-xs font-mono-tabular text-[#8FA1B3]">BAT ANGLE</div>
                  <div className="text-4xl font-display font-bold font-mono-tabular text-sky-400 mt-1">
                    {activeClip.metrics.batSpeedMph > 0
                      ? `${activeClip.metrics.attackAngleDeg >= 0 ? '+' : ''}${activeClip.metrics.attackAngleDeg.toFixed(1)}°`
                      : '—'}
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
                  <div className="text-xs font-mono-tabular text-[#8FA1B3]">EST. CARRY</div>
                  <div className="text-4xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1">
                    {activeClip.metrics.estimatedDistanceFt > 0 ? (
                      <>
                        {activeClip.metrics.estimatedDistanceFt}
                        <span className="text-sm font-normal text-[#8FA1B3] ml-1">ft</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="p-6 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-2">
              <div className="text-xs font-mono-tabular text-[#8FA1B3]">SESSION SUMMARY</div>
              <div className="text-lg font-semibold text-[#F4F7FA]">
                {summary ? `${summary.swingCount} Swings Logged` : 'No swings yet'}
              </div>
              {summary && summary.swingCount > 0 && (
                <div className="text-sm font-mono-tabular text-[#CBD5E1]">
                  Avg EV {summary.avgExitVeloMph.toFixed(1)} mph · Peak {summary.peakExitVeloMph.toFixed(1)} mph · Sweet Spot {summary.sweetSpotPct}%
                </div>
              )}
            </div>
          )}

          {/* Derby Leaderboard */}
          {sessionSnapshot?.cageMode === 'derby' &&
            sessionSnapshot.derbyLeaderboard &&
            sessionSnapshot.derbyLeaderboard.length > 0 && (
              <div
                data-testid="tv-derby-leaderboard"
                className="p-4 rounded-2xl bg-[#131A22] border border-amber-500/40 space-y-2.5"
              >
                <div className="flex items-center justify-between text-xs font-mono-tabular text-amber-300">
                  <span>HOME RUN / BARREL DERBY</span>
                  <span>PTS</span>
                </div>
                <div className="space-y-1.5">
                  {sessionSnapshot.derbyLeaderboard.map((entry, idx) => (
                    <div
                      key={entry.profileId}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#0B0F14] border border-[#24303F]"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-xs font-mono-tabular text-[#8FA1B3] w-4">
                          {idx + 1}.
                        </span>
                        <span
                          className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-mono-tabular font-bold text-[#0B0F14] shrink-0"
                          style={{ backgroundColor: entry.accentColor }}
                        >
                          #{entry.jerseyNumber}
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#F4F7FA] truncate">
                            {entry.name}
                          </div>
                          <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                            {entry.swingsTaken}/{entry.swingsLimit} · {entry.barrels} barrels · {entry.maxExitVeloMph.toFixed(1)} mph
                          </div>
                        </div>
                      </div>
                      <span className="text-lg font-display font-bold font-mono-tabular text-amber-400">
                        {entry.points.toFixed(0)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

          {/* Velocity Trend Sparkline */}
          {recentExitVelos.length >= 2 && (
            <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="flex items-center justify-between text-xs font-mono-tabular text-[#8FA1B3] mb-2">
                <span>SESSION VELOCITY TREND ({recentExitVelos.length})</span>
                {summary && <span>SWEET SPOT {summary.sweetSpotPct}%</span>}
              </div>
              <svg viewBox="0 0 320 64" className="w-full h-16 overflow-visible">
                {(() => {
                  const minV = Math.min(...recentExitVelos) - 4;
                  const maxV = Math.max(...recentExitVelos) + 4;
                  const span = Math.max(1, maxV - minV);
                  const pts = recentExitVelos
                    .map((v, idx) => {
                      const x = (idx / Math.max(1, recentExitVelos.length - 1)) * 304 + 8;
                      const y = 56 - ((v - minV) / span) * 48;
                      return `${x},${y}`;
                    })
                    .join(' ');
                  return (
                    <>
                      <polyline fill="none" stroke="#F59E0B" strokeWidth="2.5" points={pts} />
                      {recentExitVelos.map((v, idx) => {
                        const x = (idx / Math.max(1, recentExitVelos.length - 1)) * 304 + 8;
                        const y = 56 - ((v - minV) / span) * 48;
                        return (
                          <circle
                            key={idx}
                            cx={x}
                            cy={y}
                            r={idx === recentExitVelos.length - 1 ? 4.5 : 3}
                            fill={idx === recentExitVelos.length - 1 ? '#10B981' : '#F59E0B'}
                          />
                        );
                      })}
                    </>
                  );
                })()}
              </svg>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
