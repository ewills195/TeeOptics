import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ActivityClassification,
  CageLoopPhase,
  CaptureSessionSettings,
  PlayerProfile,
  SwingClip,
} from '../types/baseball';
import {
  cancelSpeech,
  playPrChime,
  playReadyChime,
  speakSwingAnnouncement,
  speakUpNext,
} from '../engine/audioFeedback';

export interface UndoDiscardToast {
  clip: SwingClip;
  sessionId: string;
  expiresAtMs: number;
}

export interface InfoToast {
  id: number;
  message: string;
}

interface UseCaptureSessionOptions {
  activeProfile: PlayerProfile;
  profiles: PlayerProfile[];
  sessionSwings: SwingClip[];
  /** Previous best exit velocity across ALL sessions for the active profile */
  personalBestEvMph: number;
  classification: ActivityClassification;
  cooldownRemainingMs: number;
  isAnalyzingPostFrames: boolean;
  captureSettings: CaptureSessionSettings;
  shortcutsDisabled: boolean;
  onSwitchProfile: (profileId: string) => void;
  onDiscardSwing: (clipId: string) => { clip: SwingClip; sessionId: string } | null;
  onCommitDiscardClip: (clipId: string) => void;
  onRestoreSwing: (clip: SwingClip, sessionId: string) => void;
  onReassignLastSwing: () => { swingNumber: number; targetProfileName: string } | null;
}

export interface UseCaptureSessionResult {
  cagePhase: CageLoopPhase;
  paused: boolean;
  replayHoldClip: SwingClip | null;
  replayHoldIsPr: boolean;
  replayHoldRemainingMs: number;
  replayHoldTotalMs: number;
  replayHoldPaused: boolean;
  wakeLockSupported: boolean;
  wakeLockActive: boolean;
  undoToast: UndoDiscardToast | null;
  infoToast: InfoToast | null;
  swingsSinceRotate: number;
  onSwingFinalized: (clip: SwingClip) => void;
  togglePause: () => void;
  toggleReplayHoldPaused: () => void;
  dismissReplayHold: () => void;
  triggerReplayLastSwing: () => void;
  discardLastSwing: () => void;
  undoDiscard: () => void;
  reassignLastSwing: () => void;
  switchProfileByOffset: (delta: -1 | 1) => void;
}

const UNDO_WINDOW_MS = 3000;

export function useCaptureSession({
  activeProfile,
  profiles,
  sessionSwings,
  personalBestEvMph,
  classification,
  cooldownRemainingMs,
  isAnalyzingPostFrames,
  captureSettings,
  shortcutsDisabled,
  onSwitchProfile,
  onDiscardSwing,
  onCommitDiscardClip,
  onRestoreSwing,
  onReassignLastSwing,
}: UseCaptureSessionOptions): UseCaptureSessionResult {
  const [paused, setPaused] = useState(false);
  const [replayHoldClip, setReplayHoldClip] = useState<SwingClip | null>(null);
  const [replayHoldIsPr, setReplayHoldIsPr] = useState(false);
  const [replayHoldTotalMs, setReplayHoldTotalMs] = useState(
    Math.round(captureSettings.replayHoldSec * 1000),
  );
  const [replayHoldRemainingMs, setReplayHoldRemainingMs] = useState(0);
  const [replayHoldPaused, setReplayHoldPaused] = useState(false);

  const [wakeLockSupported, setWakeLockSupported] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);

  const [undoToast, setUndoToast] = useState<UndoDiscardToast | null>(null);
  const [infoToast, setInfoToast] = useState<InfoToast | null>(null);
  const [swingsSinceRotate, setSwingsSinceRotate] = useState(0);

  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const pendingRotateNextIdRef = useRef<string | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const infoTimerRef = useRef<number | null>(null);
  const prevPhaseRef = useRef<CageLoopPhase>('place_ball');
  const lastAudioMutedRef = useRef(captureSettings.audioMuted);
  lastAudioMutedRef.current = captureSettings.audioMuted;
  const latestProfileRef = useRef(activeProfile);
  latestProfileRef.current = activeProfile;
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const pbEvRef = useRef(personalBestEvMph);
  pbEvRef.current = personalBestEvMph;
  const settingsRef = useRef(captureSettings);
  settingsRef.current = captureSettings;
  const sessionSwingsRef = useRef(sessionSwings);
  sessionSwingsRef.current = sessionSwings;
  const onSwitchProfileRef = useRef(onSwitchProfile);
  onSwitchProfileRef.current = onSwitchProfile;
  const onDiscardSwingRef = useRef(onDiscardSwing);
  onDiscardSwingRef.current = onDiscardSwing;
  const onCommitDiscardClipRef = useRef(onCommitDiscardClip);
  onCommitDiscardClipRef.current = onCommitDiscardClip;
  const onRestoreSwingRef = useRef(onRestoreSwing);
  onRestoreSwingRef.current = onRestoreSwing;
  const onReassignLastSwingRef = useRef(onReassignLastSwing);
  onReassignLastSwingRef.current = onReassignLastSwing;

  const showInfoToast = useCallback((message: string, durationMs = 2400) => {
    if (infoTimerRef.current !== null) {
      window.clearTimeout(infoTimerRef.current);
    }
    setInfoToast({ id: Date.now(), message });
    infoTimerRef.current = window.setTimeout(() => {
      setInfoToast(null);
      infoTimerRef.current = null;
    }, durationMs);
  }, []);

  // Reset rotation counter when active batter changes manually
  useEffect(() => {
    setSwingsSinceRotate(0);
  }, [activeProfile.id]);

  // Compute canonical hands-free cage phase
  const cagePhase: CageLoopPhase = paused
    ? 'paused'
    : replayHoldClip !== null
      ? 'replay_hold'
      : isAnalyzingPostFrames || cooldownRemainingMs > 0
        ? 'analyzing'
        : classification === 'ball_ready'
          ? 'armed'
          : 'place_ball';

  // Play crisp ready chime whenever transitioning cleanly into ARMED state
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = cagePhase;
    if (cagePhase === 'armed' && prev !== 'armed' && prev !== 'paused') {
      playReadyChime(lastAudioMutedRef.current);
    }
  }, [cagePhase]);

  // Acquire Wake Lock automatically during an active capture session with graceful fallback
  useEffect(() => {
    const nav =
      typeof navigator !== 'undefined'
        ? (navigator as unknown as {
            wakeLock?: {
              request: (type: 'screen') => Promise<{
                release: () => Promise<void>;
                addEventListener?: (type: string, cb: () => void) => void;
              }>;
            };
          })
        : null;

    const supported = Boolean(nav?.wakeLock?.request);
    setWakeLockSupported(supported);
    if (!supported || paused) {
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
      setWakeLockActive(false);
      return;
    }

    let cancelled = false;
    const acquire = async () => {
      if (cancelled || !nav?.wakeLock?.request) return;
      try {
        const sentinel = await nav.wakeLock.request('screen');
        if (cancelled) {
          void sentinel.release().catch(() => {});
          return;
        }
        wakeLockRef.current = sentinel;
        setWakeLockActive(true);
        sentinel.addEventListener?.('release', () => {
          if (!cancelled) setWakeLockActive(false);
        });
      } catch {
        if (!cancelled) setWakeLockActive(false);
      }
    };

    void acquire();

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !paused) {
        void acquire();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (wakeLockRef.current) {
        void wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
      setWakeLockActive(false);
    };
  }, [paused]);

  // Replay hold countdown timer & auto-return / auto-rotate handoff
  useEffect(() => {
    if (!replayHoldClip || replayHoldPaused || paused) return;

    const intervalMs = 100;
    const timer = window.setInterval(() => {
      setReplayHoldRemainingMs((prev) => {
        const next = Math.max(0, prev - intervalMs);
        if (next === 0) {
          window.clearInterval(timer);
          setReplayHoldClip(null);
          setReplayHoldIsPr(false);
          const nextProfileId = pendingRotateNextIdRef.current;
          pendingRotateNextIdRef.current = null;
          if (nextProfileId) {
            onSwitchProfileRef.current(nextProfileId);
          }
        }
        return next;
      });
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [replayHoldClip, replayHoldPaused, paused]);

  const onSwingFinalized = useCallback(
    (clip: SwingClip) => {
      const ev = clip.metrics.exitVelocityMph;
      const isPr = ev > 0 && pbEvRef.current > 0 && ev > pbEvRef.current + 0.05;
      const settings = settingsRef.current;
      const muted = settings.audioMuted;

      if (isPr) {
        playPrChime(muted);
      }
      speakSwingAnnouncement({
        exitVelocityMph: ev,
        launchAngleDeg: clip.metrics.launchAngleDeg,
        battedBallType: clip.metrics.battedBallType,
        isPersonalRecord: isPr,
        confidence: clip.metrics.measurementConfidence,
        muted,
      });

      const holdMs = Math.max(1500, Math.round(settings.replayHoldSec * 1000));
      setReplayHoldClip(clip);
      setReplayHoldIsPr(isPr);
      setReplayHoldTotalMs(holdMs);
      setReplayHoldRemainingMs(holdMs);
      setReplayHoldPaused(false);

      // Handle Auto-Rotate batter turn tracking
      const list = profilesRef.current;
      if (settings.autoRotateInterval !== 'off' && list.length > 1) {
        const limit = Number(settings.autoRotateInterval);
        setSwingsSinceRotate((prevCount) => {
          const nextCount = prevCount + 1;
          if (nextCount >= limit) {
            const curIdx = list.findIndex((p) => p.id === latestProfileRef.current.id);
            const nextProfile = list[(curIdx + 1) % list.length];
            pendingRotateNextIdRef.current = nextProfile.id;
            speakUpNext(nextProfile.name, muted, true);
            return 0;
          }
          pendingRotateNextIdRef.current = null;
          return nextCount;
        });
      } else {
        pendingRotateNextIdRef.current = null;
      }
    },
    [],
  );

  const dismissReplayHold = useCallback(() => {
    setReplayHoldClip(null);
    setReplayHoldIsPr(false);
    setReplayHoldRemainingMs(0);
    setReplayHoldPaused(false);
    const nextProfileId = pendingRotateNextIdRef.current;
    pendingRotateNextIdRef.current = null;
    if (nextProfileId) {
      onSwitchProfileRef.current(nextProfileId);
    }
  }, []);

  const togglePause = useCallback(() => {
    setPaused((p) => {
      const next = !p;
      showInfoToast(next ? 'Auto-rearm paused' : 'Hands-free session resumed', 1800);
      return next;
    });
  }, [showInfoToast]);

  const toggleReplayHoldPaused = useCallback(() => {
    setReplayHoldPaused((p) => !p);
  }, []);

  const triggerReplayLastSwing = useCallback(() => {
    const list = sessionSwingsRef.current;
    const last = list[list.length - 1];
    if (!last) {
      showInfoToast('No swing yet to replay', 1800);
      return;
    }
    const holdMs = Math.max(2500, Math.round(settingsRef.current.replayHoldSec * 1000));
    setReplayHoldClip(last);
    setReplayHoldIsPr(
      last.metrics.exitVelocityMph > 0 &&
        pbEvRef.current > 0 &&
        last.metrics.exitVelocityMph >= pbEvRef.current - 0.05,
    );
    setReplayHoldTotalMs(holdMs);
    setReplayHoldRemainingMs(holdMs);
    setReplayHoldPaused(false);
  }, [showInfoToast]);

  const switchProfileByOffset = useCallback(
    (delta: -1 | 1) => {
      const list = profilesRef.current;
      if (list.length <= 1) return;
      const curIdx = list.findIndex((p) => p.id === latestProfileRef.current.id);
      const nextIdx = (curIdx + delta + list.length) % list.length;
      const nextProfile = list[nextIdx];
      pendingRotateNextIdRef.current = null;
      setReplayHoldClip(null);
      setReplayHoldRemainingMs(0);
      onSwitchProfileRef.current(nextProfile.id);
      showInfoToast(`Batter: ${nextProfile.name}`, 2000);
      speakUpNext(nextProfile.name, lastAudioMutedRef.current, false);
    },
    [showInfoToast],
  );

  const discardLastSwing = useCallback(() => {
    const list = sessionSwingsRef.current;
    const last = list[list.length - 1];
    if (!last) return;

    // Commit any previous pending discard immediately before replacing
    setUndoToast((prev) => {
      if (prev) {
        onCommitDiscardClipRef.current(prev.clip.id);
      }
      return null;
    });
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }

    const removed = onDiscardSwingRef.current(last.id);
    if (!removed) return;

    setReplayHoldClip((cur) => (cur?.id === last.id ? null : cur));
    setReplayHoldRemainingMs(0);

    const expiresAtMs = Date.now() + UNDO_WINDOW_MS;
    setUndoToast({ clip: removed.clip, sessionId: removed.sessionId, expiresAtMs });

    undoTimerRef.current = window.setTimeout(() => {
      onCommitDiscardClipRef.current(removed.clip.id);
      setUndoToast(null);
      undoTimerRef.current = null;
    }, UNDO_WINDOW_MS);
  }, []);

  const undoDiscard = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoToast((prev) => {
      if (prev) {
        onRestoreSwingRef.current(prev.clip, prev.sessionId);
        showInfoToast(`Restored Swing #${prev.clip.swingNumber}`, 1800);
      }
      return null;
    });
  }, [showInfoToast]);

  const reassignLastSwing = useCallback(() => {
    const result = onReassignLastSwingRef.current();
    if (!result) {
      showInfoToast(
        profilesRef.current.length <= 1
          ? 'Add another player profile to reassign swings'
          : 'No swing to reassign',
        2200,
      );
      return;
    }
    setReplayHoldClip(null);
    setReplayHoldRemainingMs(0);
    const shortName = result.targetProfileName.trim().split(/\s+/)[0] || result.targetProfileName;
    showInfoToast(`Moved Swing #${result.swingNumber} → ${result.targetProfileName}`, 2600);
    speakUpNext(shortName, lastAudioMutedRef.current, false);
  }, [showInfoToast]);

  // Remote / Keyboard shortcuts (Bluetooth clicker or Fire TV remote)
  useEffect(() => {
    if (shortcutsDisabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        discardLastSwing();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        switchProfileByOffset(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        switchProfileByOffset(1);
      } else if (e.key === ' ') {
        e.preventDefault();
        if (replayHoldClip !== null) {
          toggleReplayHoldPaused();
        } else {
          togglePause();
        }
      } else if ((e.key === 'r' || e.key === 'R') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        reassignLastSwing();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    shortcutsDisabled,
    replayHoldClip,
    discardLastSwing,
    switchProfileByOffset,
    toggleReplayHoldPaused,
    togglePause,
    reassignLastSwing,
  ]);

  // Cleanup timers and speech on unmount
  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
      if (infoTimerRef.current !== null) window.clearTimeout(infoTimerRef.current);
      cancelSpeech();
    };
  }, []);

  return {
    cagePhase,
    paused,
    replayHoldClip,
    replayHoldIsPr,
    replayHoldRemainingMs,
    replayHoldTotalMs,
    replayHoldPaused,
    wakeLockSupported,
    wakeLockActive,
    undoToast,
    infoToast,
    swingsSinceRotate,
    onSwingFinalized,
    togglePause,
    toggleReplayHoldPaused,
    dismissReplayHold,
    triggerReplayLastSwing,
    discardLastSwing,
    undoDiscard,
    reassignLastSwing,
    switchProfileByOffset,
  };
}
