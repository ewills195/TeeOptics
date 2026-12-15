import React, { useEffect, useState } from 'react';
import { Maximize2, Minimize2, Monitor, Pause, Play, X } from 'lucide-react';
import type {
  OverlaySettings,
  PlayerProfile,
  SessionSummary,
  SwingClip,
} from '../types/baseball';
import { ReplayCanvas } from './ReplayCanvas';

interface HdmiDisplayOverlayProps {
  profile: PlayerProfile;
  clip: SwingClip | null;
  sessionSummary: SessionSummary;
  recentExitVelos: number[];
  overlays: OverlaySettings;
  onClose: () => void;
}

export const HdmiDisplayOverlay: React.FC<HdmiDisplayOverlayProps> = ({
  profile,
  clip,
  sessionSummary,
  recentExitVelos,
  overlays,
  onClose,
}) => {
  const totalFrames = clip ? (clip.frames.length > 0 ? clip.frames.length : 26) : 26;
  const [frameIndex, setFrameIndex] = useState(clip?.contactFrameIndex ?? 13);
  const [playing, setPlaying] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [castNotice, setCastNotice] = useState<string | null>(null);

  useEffect(() => {
    if (clip) {
      setFrameIndex(Math.max(0, Math.min(totalFrames - 1, clip.contactFrameIndex)));
    }
  }, [clip?.id, totalFrames]);

  useEffect(() => {
    if (!playing || !clip) return;
    const timer = window.setInterval(() => {
      setFrameIndex((prev) => (prev + 1 >= totalFrames ? 0 : prev + 1));
    }, 150);
    return () => window.clearInterval(timer);
  }, [playing, clip, totalFrames]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, [onClose]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      setCastNotice('Fullscreen mode is managed by your device HDMI mirror settings.');
    }
  };

  const requestExternalPresentation = async () => {
    const nav = navigator as unknown as {
      presentation?: { defaultRequest?: { start: () => Promise<unknown> } };
    };
    const PresentationReq = (
      window as unknown as { PresentationRequest?: new (urls: string[]) => { start: () => Promise<unknown> } }
    ).PresentationRequest;

    if (PresentationReq) {
      try {
        const req = new PresentationReq([window.location.href]);
        await req.start();
        setCastNotice('Connected to external HDMI / Cast presentation display.');
        return;
      } catch {
        setCastNotice(
          'No separate secondary screen detected via Web Presentation API. Mirror your phone via USB-C HDMI and tap Fullscreen.',
        );
        return;
      }
    }
    if (nav.presentation?.defaultRequest) {
      try {
        await nav.presentation.defaultRequest.start();
        return;
      } catch {
        // Fallback notice below
      }
    }
    setCastNotice(
      'Direct USB-C to HDMI mirroring active: use Fullscreen for edge-to-edge cage monitor output.',
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="HDMI External Display Broadcast Mode"
      data-testid="hdmi-overlay"
      className="fixed inset-0 z-50 bg-[#070A0E] text-[#F4F7FA] flex flex-col overflow-y-auto"
    >
      {/* Top Broadcast Header */}
      <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-[#1E293B] shrink-0">
        <div className="flex items-center gap-4 min-w-0">
          <span className="font-display text-2xl font-bold tracking-wide text-[#F4F7FA] whitespace-nowrap">
            TeeOptics HDMI
          </span>
          <span className="text-sm text-[#8FA1B3] truncate">
            {profile.name} · {profile.bats} · {profile.batSpec}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void requestExternalPresentation()}
            className="min-h-[42px] px-3.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E] flex items-center gap-1.5 whitespace-nowrap"
          >
            <Monitor className="w-4 h-4 text-amber-400" />
            External Screen
          </button>
          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="min-h-[42px] px-3.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E] flex items-center gap-1.5 whitespace-nowrap"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            {isFullscreen ? 'Windowed' : 'Fullscreen'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 flex items-center gap-1.5 whitespace-nowrap"
          >
            <X className="w-4 h-4" />
            Exit HDMI View
          </button>
        </div>
      </div>

      {castNotice && (
        <div className="px-6 py-2 bg-[#131A22] border-b border-[#24303F] text-xs text-amber-300">
          {castNotice}
        </div>
      )}

      {/* Main Broadcast Grid (65% Slow-Mo Feed / 35% Large-Type Cage Scoreboard) */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1.65fr_1fr] gap-6 p-6 items-center max-w-[1600px] w-full mx-auto">
        <div className="space-y-4">
          {clip ? (
            <>
              <div className="rounded-2xl overflow-hidden border border-[#24303F] bg-[#0B0F14]">
                <ReplayCanvas
                  clip={clip}
                  frameIndex={frameIndex}
                  overlays={overlays}
                  isHdmi
                />
              </div>
              <div className="flex items-center justify-between px-2">
                <div className="text-sm text-[#8FA1B3] font-mono-tabular">
                  Auto-Loop 0.25x Slow-Motion · Swing #{clip.swingNumber} · {clip.metrics.capturedFps} fps
                </div>
                <button
                  type="button"
                  onClick={() => setPlaying((p) => !p)}
                  className="min-h-[40px] px-3.5 rounded-lg bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] flex items-center gap-1.5 hover:bg-[#1A232E]"
                >
                  {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {playing ? 'Pause Loop' : 'Resume Loop'}
                </button>
              </div>
            </>
          ) : (
            <div className="aspect-video rounded-2xl border border-[#24303F] bg-[#131A22] flex items-center justify-center p-8 text-center">
              <p className="text-lg text-[#8FA1B3]">
                Ready for live cage swing. Take a swing to display instant slow-motion replay.
              </p>
            </div>
          )}
        </div>

        {/* High-Contrast 15-Foot Readable Telemetry Board */}
        <div className="space-y-5">
          {clip ? (
            <>
              <div className="p-6 rounded-2xl bg-[#131A22] border border-[#24303F]">
                <div className="text-xs font-mono-tabular text-[#8FA1B3] tracking-wider">
                  EXIT VELOCITY
                </div>
                <div className="text-6xl xl:text-7xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1 leading-none">
                  {clip.metrics.exitVelocityMph > 0 ? (
                    <>
                      {clip.metrics.exitVelocityMph.toFixed(1)}
                      <span className="text-xl font-normal text-[#8FA1B3] ml-2">mph</span>
                    </>
                  ) : (
                    <span className="text-4xl text-rose-300">Unmeasured</span>
                  )}
                </div>
                <div className="mt-2 text-sm font-mono-tabular text-[#8FA1B3]">
                  Session Avg {sessionSummary.avgExitVeloMph.toFixed(1)} mph · Peak{' '}
                  {sessionSummary.peakExitVeloMph.toFixed(1)} mph
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
                  <div className="text-xs font-mono-tabular text-[#8FA1B3]">BAT SPEED</div>
                  <div className="text-4xl font-display font-bold font-mono-tabular text-amber-400 mt-1">
                    {clip.metrics.batSpeedMph > 0 ? (
                      <>
                        {clip.metrics.batSpeedMph.toFixed(1)}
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
                      clip.metrics.isSweetSpot ? 'text-emerald-400' : 'text-[#F4F7FA]'
                    }`}
                  >
                    {clip.metrics.exitVelocityMph > 0
                      ? `${clip.metrics.launchAngleDeg.toFixed(1)}°`
                      : '—'}
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
                  <div className="text-xs font-mono-tabular text-[#8FA1B3]">BAT ANGLE</div>
                  <div className="text-4xl font-display font-bold font-mono-tabular text-sky-400 mt-1">
                    {clip.metrics.batSpeedMph > 0
                      ? `${clip.metrics.attackAngleDeg >= 0 ? '+' : ''}${clip.metrics.attackAngleDeg.toFixed(1)}°`
                      : '—'}
                  </div>
                </div>

                <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
                  <div className="text-xs font-mono-tabular text-[#8FA1B3]">EST. CARRY</div>
                  <div className="text-4xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1">
                    {clip.metrics.estimatedDistanceFt > 0 ? (
                      <>
                        {clip.metrics.estimatedDistanceFt}
                        <span className="text-sm font-normal text-[#8FA1B3] ml-1">ft</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </div>
                </div>
              </div>

              {/* Mini Exit Velocity Session Trend */}
              {recentExitVelos.length >= 2 && (
                <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
                  <div className="flex items-center justify-between text-xs font-mono-tabular text-[#8FA1B3] mb-2">
                    <span>SESSION VELOCITY TREND ({recentExitVelos.length} SWINGS)</span>
                    <span>SWEET SPOT {sessionSummary.sweetSpotPct}%</span>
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
                          <polyline
                            fill="none"
                            stroke="#F59E0B"
                            strokeWidth="2.5"
                            points={pts}
                          />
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
            </>
          ) : (
            <div className="p-6 rounded-2xl bg-[#131A22] border border-[#24303F] text-sm text-[#8FA1B3]">
              Session metrics will appear here automatically after the first swing.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
