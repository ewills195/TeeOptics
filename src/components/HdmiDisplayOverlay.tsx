import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, Monitor, X } from 'lucide-react';
import type {
  OverlaySettings,
  PlayerProfile,
  SessionSummary,
  SwingClip,
  TvLiveStatusPayload,
} from '../types/baseball';
import {
  frameIndexToSwingProgress,
  swingProgressToFrameIndex,
} from '../engine/swingKinematics';
import {
  BroadcastScoreboard,
  type BroadcastViewMode,
} from './BroadcastScoreboard';

interface HdmiDisplayOverlayProps {
  profile: PlayerProfile;
  clip: SwingClip | null;
  sessionSummary: SessionSummary;
  overlays: OverlaySettings;
  liveStatus?: TvLiveStatusPayload | null;
  isPersonalRecord?: boolean;
  rotationLabel?: string;
  derbyMode?: boolean;
  sessionSwingCount?: number;
  onClose: () => void;
}

export const HdmiDisplayOverlay: React.FC<HdmiDisplayOverlayProps> = ({
  profile,
  clip,
  sessionSummary,
  overlays,
  liveStatus = null,
  isPersonalRecord = false,
  rotationLabel,
  derbyMode = false,
  sessionSwingCount,
  onClose,
}) => {
  const totalFrames = clip ? (clip.frames.length > 0 ? clip.frames.length : 26) : 26;
  const [frameIndex, setFrameIndex] = useState(clip?.contactFrameIndex ?? 13);
  const [swingProgress, setSwingProgress] = useState(0.5);
  const [viewMode, setViewMode] = useState<BroadcastViewMode>('split');
  const [playing, setPlaying] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [castNotice, setCastNotice] = useState<string | null>(null);
  const progressRef = useRef(0.5);
  progressRef.current = swingProgress;

  const accentColor =
    profile.accentColor ?? (profile.bats === 'LHH' ? '#10B981' : '#38BDF8');
  const jerseyNumber =
    profile.jerseyNumber ??
    String(((profile.name.charCodeAt(0) + profile.name.length) % 88) + 2);

  useEffect(() => {
    if (clip) {
      const contact = Math.max(0, Math.min(totalFrames - 1, clip.contactFrameIndex));
      setFrameIndex(contact);
      setSwingProgress(frameIndexToSwingProgress(contact, clip.contactFrameIndex, totalFrames));
    }
  }, [clip?.id, totalFrames]);

  useEffect(() => {
    if (!playing || !clip) return;
    let rafId = 0;
    let lastMs = performance.now();
    const durationMs = 5000; // smooth 0.25x broadcast auto-loop

    const tick = (nowMs: number) => {
      const dt = Math.min(80, Math.max(0, nowMs - lastMs));
      lastMs = nowMs;
      const nextP = (progressRef.current + dt / durationMs) % 1;
      progressRef.current = nextP;
      setSwingProgress(nextP);
      setFrameIndex(swingProgressToFrameIndex(nextP, clip.contactFrameIndex, totalFrames));
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, clip, totalFrames]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === 'v' || e.key === 'V') {
        setViewMode((cur) => (cur === 'split' ? '2d' : cur === '2d' ? '3d' : 'split'));
      }
    };
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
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
      window as unknown as {
        PresentationRequest?: new (urls: string[]) => { start: () => Promise<unknown> };
      }
    ).PresentationRequest;

    if (PresentationReq) {
      try {
        const req = new PresentationReq([window.location.href]);
        await req.start();
        setCastNotice('Connected to external HDMI / Cast presentation display.');
        return;
      } catch {
        setCastNotice(
          'No separate secondary screen detected via Web Presentation API. Mirror via USB-C HDMI and tap Fullscreen.',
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
    setCastNotice('Direct USB-C to HDMI active: use Fullscreen for edge-to-edge output.');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="HDMI External Display Broadcast Mode"
      data-testid="hdmi-overlay"
      className="fixed inset-0 z-50 bg-[#0B0F14] overflow-y-auto"
    >
      {castNotice && (
        <div className="px-6 py-2 bg-[#131A22] border-b border-[#24303F] text-xs text-amber-300 text-center">
          {castNotice}
        </div>
      )}

      <BroadcastScoreboard
        brandTitle="TeeOptics HDMI"
        profileName={profile.name}
        bats={profile.bats}
        teeLocation={liveStatus?.teeLocation ?? 'Middle'}
        accentColor={accentColor}
        jerseyNumber={jerseyNumber}
        sessionSwingCount={sessionSwingCount ?? sessionSummary.swingCount}
        rotationLabel={rotationLabel}
        derbyMode={derbyMode}
        isPersonalRecord={isPersonalRecord}
        liveStatus={liveStatus}
        clip={clip}
        frameIndex={frameIndex}
        swingProgress={swingProgress}
        overlays={overlays}
        viewMode={viewMode}
        playing={playing}
        avgExitVeloMph={sessionSummary.avgExitVeloMph}
        peakExitVeloMph={sessionSummary.peakExitVeloMph}
        onChangeViewMode={setViewMode}
        onTogglePlay={() => setPlaying((p) => !p)}
        headerActions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void requestExternalPresentation()}
              className="min-h-[42px] px-3 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E] hidden sm:flex items-center gap-1.5 whitespace-nowrap"
            >
              <Monitor className="w-4 h-4 text-amber-400" />
              External
            </button>
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="min-h-[42px] px-3 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E] flex items-center gap-1.5 whitespace-nowrap"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              <span className="hidden sm:inline">{isFullscreen ? 'Windowed' : 'Fullscreen'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-3.5 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-bold hover:bg-amber-400 flex items-center gap-1.5 whitespace-nowrap"
            >
              <X className="w-4 h-4" />
              Exit HDMI
            </button>
          </div>
        }
      />
    </div>
  );
};
