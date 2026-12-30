import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Camera, Film, Monitor, Tv, User } from 'lucide-react';
import type {
  ActivityEvent,
  CageModeConfig,
  CalibrationConfig,
  CalibrationPreset,
  CaptureSessionSettings,
  ClipStorageStats,
  Handedness,
  HittingSession,
  OverlaySettings,
  PlayerProfile,
  SwingClip,
  TvConnectionState,
  TvLiveStatusPayload,
  TvPrivacySettings,
  TvSessionSnapshotPayload,
  TvSyncDiagnostics,
  UpNextBannerPayload,
} from './types/baseball';
import {
  exportFullBackupJson,
  loadPersistedState,
  parseFullBackupJson,
  reassignSwingBetweenProfiles,
  savePersistedState,
  type PersistedAppState,
} from './store/storage';
import {
  deleteClipFrames,
  getClipStorageStats,
  loadClipFrames,
  pruneOldClipBlobs,
  saveClipFrames,
  setClipFavorite,
} from './store/clipStorage';
import {
  computeDerbyStandings,
  computeSessionSummary,
  formatBatSpec,
  recomputeAllProfileRecords,
} from './engine/analytics';
import { applyProfileToCalibration } from './engine/physics';
import {
  formatProfileForTv,
  normalizePairingCode,
  parsePairingCodeFromHash,
  TvSyncSession,
} from './engine/tvSync';
import { CaptureStudio, type PostSwingToastData } from './components/CaptureStudio';
import { ReplayAnalyzer } from './components/ReplayAnalyzer';
import { SessionReportView } from './components/SessionReportView';
import { ProfileProgressView } from './components/ProfileProgressView';
import { HdmiDisplayOverlay } from './components/HdmiDisplayOverlay';
import { FireTvReceiver } from './components/FireTvReceiver';
import { TvPairModal } from './components/TvPairModal';
import { OfflineIndicator } from './components/PWAInstallButton';
import { PlayerSwitcherBar } from './components/PlayerSwitcherBar';
import {
  HitterProfileModal,
  type HitterProfileDraft,
} from './components/HitterProfileModal';

type ActiveTab = 'capture' | 'replay' | 'session' | 'progress';

const DEFAULT_OVERLAYS: OverlaySettings = {
  showBatPath: true,
  showLaunchVector: true,
  showAttackAngle: true,
  showMetricsHud: true,
  showTripodGrid: true,
};

const INITIAL_TV_DIAGNOSTICS: TvSyncDiagnostics = {
  transport: 'none',
  encryptedSignaling: true,
  dtlsVerified: false,
  maxUsersLocked: true,
  lastTransferBytes: 0,
  lastLatencyMs: null,
};

function isTvModeUrl(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('mode') === 'tv';
}

function getFavoriteClipIds(sessions: HittingSession[]): Set<string> {
  const ids = new Set<string>();
  for (const s of sessions) {
    for (const sw of s.swings) {
      if (sw.isFavorite) ids.add(sw.id);
    }
  }
  return ids;
}

export default function App() {
  if (isTvModeUrl()) {
    return <FireTvReceiver />;
  }
  return <PhoneApp />;
}

function PhoneApp() {
  const [appState, setAppState] = useState<PersistedAppState>(() => loadPersistedState());
  const [activeTab, setActiveTab] = useState<ActiveTab>('capture');
  const [selectedSwingId, setSelectedSwingId] = useState<string | null>(null);
  const [inspectedSessionId, setInspectedSessionId] = useState<string | null>(null);
  const [overlays, setOverlays] = useState<OverlaySettings>(DEFAULT_OVERLAYS);
  const [hdmiOpen, setHdmiOpen] = useState<boolean>(false);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [hydratingClipId, setHydratingClipId] = useState<string | null>(null);
  const [storageStats, setStorageStats] = useState<ClipStorageStats | null>(null);
  const [hdmiLiveStatus, setHdmiLiveStatus] = useState<TvLiveStatusPayload | null>(null);

  // Multi-kid profile modal, sibling cage mode, derby, & post-swing reassignment toast
  const [profileModal, setProfileModal] = useState<{
    open: boolean;
    editing: PlayerProfile | null;
  }>({ open: false, editing: null });
  const [cageMode, setCageMode] = useState<CageModeConfig>(() => ({
    mode: 'free_hit',
    participantIds: appState.profiles.map((p) => p.id),
    swingsPerTurn: 5,
    audioCalloutEnabled: false,
    derbyScoring: 'age_fair',
  }));
  const [turnSwingCount, setTurnSwingCount] = useState<number>(0);
  const [upNextBanner, setUpNextBanner] = useState<UpNextBannerPayload | null>(null);
  const [derbySwingsByProfile, setDerbySwingsByProfile] = useState<Record<string, SwingClip[]>>({});
  const [recentToastClip, setRecentToastClip] = useState<PostSwingToastData | null>(null);

  // Fire TV real-time encrypted sync state
  const [tvPairOpen, setTvPairOpen] = useState<boolean>(false);
  const [tvCode, setTvCode] = useState<string | null>(null);
  const [tvConnState, setTvConnState] = useState<TvConnectionState>('disconnected');
  const [tvConnDetail, setTvConnDetail] = useState<string>(
    'Open TeeOptics on your Fire TV (?mode=tv) and enter the 8-character pairing code.',
  );
  const [tvDiagnostics, setTvDiagnostics] = useState<TvSyncDiagnostics>(INITIAL_TV_DIAGNOSTICS);
  const [tvTransferProgress, setTvTransferProgress] = useState<number | null>(null);
  const [tvPrivacy, setTvPrivacy] = useState<TvPrivacySettings>({
    maskPlayerName: false,
    includeVideoFrames: true,
  });

  const tvSessionRef = useRef<TvSyncSession | null>(null);
  const latestLiveStatusRef = useRef<TvLiveStatusPayload | null>(null);
  const hdmiOpenRef = useRef(hdmiOpen);
  hdmiOpenRef.current = hdmiOpen;
  const appStateRef = useRef(appState);
  appStateRef.current = appState;
  const cageModeRef = useRef(cageMode);
  cageModeRef.current = cageMode;
  const turnSwingCountRef = useRef(turnSwingCount);
  turnSwingCountRef.current = turnSwingCount;
  const upNextTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    savePersistedState(appState);
  }, [appState]);

  useEffect(() => {
    return () => {
      if (upNextTimerRef.current !== null) window.clearTimeout(upNextTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const refreshStorageStats = useCallback(async (sessions?: HittingSession[]) => {
    const protectedIds = getFavoriteClipIds(sessions ?? appStateRef.current.sessions);
    const stats = await getClipStorageStats(protectedIds);
    setStorageStats(stats);
  }, []);

  useEffect(() => {
    void refreshStorageStats(appState.sessions);
  }, [refreshStorageStats]);

  const activeProfile = useMemo(
    () =>
      appState.profiles.find((p) => p.id === appState.activeProfileId) ??
      appState.profiles[0],
    [appState.profiles, appState.activeProfileId],
  );

  const profileSessions = useMemo(
    () => appState.sessions.filter((s) => s.profileId === activeProfile.id),
    [appState.sessions, activeProfile.id],
  );

  const activeSession = useMemo(() => {
    const found = profileSessions.find((s) => s.id === appState.activeSessionId);
    if (found) return found;
    return profileSessions[profileSessions.length - 1] ?? null;
  }, [profileSessions, appState.activeSessionId]);

  const inspectedSession = useMemo(() => {
    if (inspectedSessionId) {
      const found = profileSessions.find((s) => s.id === inspectedSessionId);
      if (found) return found;
    }
    return activeSession;
  }, [inspectedSessionId, profileSessions, activeSession]);

  const activeSwings = activeSession?.swings ?? [];
  const latestClipForHdmi =
    activeSwings.find((s) => s.id === selectedSwingId) ??
    activeSwings[activeSwings.length - 1] ??
    null;
  const activeSummary = useMemo(
    () => computeSessionSummary(activeSwings),
    [activeSwings],
  );

  const personalBestEvMph = useMemo(() => {
    let best = 0;
    for (const s of profileSessions) {
      for (const sw of s.swings) {
        if (sw.metrics.exitVelocityMph > best) best = sw.metrics.exitVelocityMph;
      }
    }
    return best;
  }, [profileSessions]);

  const isLatestClipPr = Boolean(
    latestClipForHdmi &&
      latestClipForHdmi.metrics.exitVelocityMph > 0 &&
      personalBestEvMph > 0 &&
      latestClipForHdmi.metrics.exitVelocityMph >= personalBestEvMph - 0.05 &&
      profileSessions.reduce((acc, s) => acc + s.swings.length, 0) >= 2,
  );

  const derbyStandings = useMemo(() => {
    if (cageMode.mode !== 'derby') return [];
    const participants = appState.profiles.filter((p) =>
      cageMode.participantIds.length > 0
        ? cageMode.participantIds.includes(p.id)
        : true,
    );
    return computeDerbyStandings({
      profiles: participants,
      swingsByProfile: derbySwingsByProfile,
      swingsLimit: cageMode.swingsPerTurn,
      scoring: cageMode.derbyScoring,
    });
  }, [cageMode, appState.profiles, derbySwingsByProfile]);

  const rotationLabel = useMemo(() => {
    if (cageMode.mode === 'derby' || appState.captureSettings.derbyMode) return 'HR DERBY';
    if (
      (cageMode.mode === 'auto_rotate' || appState.captureSettings.autoRotateInterval !== 'off') &&
      appState.profiles.length > 1
    ) {
      const lineup =
        cageMode.mode === 'auto_rotate' && cageMode.participantIds.length >= 2
          ? appState.profiles.filter((p) => cageMode.participantIds.includes(p.id))
          : appState.profiles;
      const curIdx = lineup.findIndex((p) => p.id === activeProfile.id);
      const next = lineup[(curIdx + 1) % lineup.length];
      const nextFirst = next?.nickname?.trim() || next?.name.trim().split(/\s+/)[0] || next?.name || '';
      return `AUTO-ROTATE · NEXT: ${nextFirst.toUpperCase()}`;
    }
    return undefined;
  }, [cageMode, appState.captureSettings, appState.profiles, activeProfile.id]);

  const buildTvSnapshot = useCallback((): TvSessionSnapshotPayload => {
    const accentColor =
      activeProfile.accentColor ?? (activeProfile.bats === 'LHH' ? '#10B981' : '#38BDF8');
    const jerseyNumber =
      activeProfile.jerseyNumber ??
      String(((activeProfile.name.charCodeAt(0) + activeProfile.name.length) % 88) + 2);
    return {
      profileLabel: formatProfileForTv(activeProfile, tvPrivacy.maskPlayerName),
      bats: appState.calibration.handedness,
      batSpec: formatBatSpec(activeProfile),
      sessionLabel: activeSession?.label ?? 'Live Cage Session',
      teeLocation: activeSession?.teeLocation ?? 'Middle',
      summary: activeSummary,
      recentExitVelos: activeSwings.map((s) => s.metrics.exitVelocityMph),
      overlays,
      latestClipId: latestClipForHdmi?.id ?? null,
      updatedAtMs: Date.now(),
      accentColor,
      jerseyNumber,
      sessionSwingCount: activeSwings.length,
      personalBestEvMph,
      isPersonalRecord: isLatestClipPr,
      rotationLabel,
      derbyMode: appState.captureSettings.derbyMode || cageMode.mode === 'derby',
      activeProfileId: activeProfile.id,
      ballType: activeProfile.ballType,
      ageDivision: activeProfile.ageDivision,
      personalRecords: activeProfile.personalRecords,
      cageMode: cageMode.mode,
      upNextBanner:
        upNextBanner && upNextBanner.expiresAtMs > Date.now() ? upNextBanner : null,
      derbyLeaderboard: cageMode.mode === 'derby' ? derbyStandings : undefined,
    };
  }, [
    activeProfile,
    appState.calibration.handedness,
    activeSession,
    activeSummary,
    activeSwings,
    overlays,
    latestClipForHdmi,
    tvPrivacy.maskPlayerName,
    personalBestEvMph,
    isLatestClipPr,
    rotationLabel,
    appState.captureSettings.derbyMode,
    cageMode.mode,
    upNextBanner,
    derbyStandings,
  ]);

  const buildTvSnapshotRef = useRef(buildTvSnapshot);
  buildTvSnapshotRef.current = buildTvSnapshot;
  const latestClipRef = useRef(latestClipForHdmi);
  latestClipRef.current = latestClipForHdmi;
  const tvPrivacyRef = useRef(tvPrivacy);
  tvPrivacyRef.current = tvPrivacy;

  const pushClipToTv = useCallback((clip: SwingClip) => {
    const sync = tvSessionRef.current;
    if (!sync || sync.getState() !== 'paired') return;
    void sync
      .sendClip(clip, {
        includeVideoFrames: tvPrivacyRef.current.includeVideoFrames,
      })
      .finally(() => {
        setTvTransferProgress(null);
      });
  }, []);

  const connectToTv = useCallback(async (rawCode: string) => {
    const valid = normalizePairingCode(rawCode);
    if (!valid) {
      setTvConnState('error');
      setTvConnDetail('Enter a valid 8-character pairing code (XXXX-XXXX).');
      return;
    }

    if (tvSessionRef.current) {
      await tvSessionRef.current.disconnect();
      tvSessionRef.current = null;
    }

    setTvCode(valid);
    setTvTransferProgress(null);

    const sync = new TvSyncSession('phone', valid, {
      onStateChange: (next, detail) => {
        if (tvSessionRef.current !== sync) return;
        setTvConnState(next);
        if (detail) setTvConnDetail(detail);
        if (next === 'paired') {
          void sync.sendSession(buildTvSnapshotRef.current());
          if (latestLiveStatusRef.current) {
            void sync.sendStatus(latestLiveStatusRef.current);
          }
          if (latestClipRef.current) {
            void sync
              .sendClip(latestClipRef.current, {
                includeVideoFrames: tvPrivacyRef.current.includeVideoFrames,
              })
              .finally(() => setTvTransferProgress(null));
          }
        }
      },
      onDiagnosticsChange: (diag) => {
        if (tvSessionRef.current !== sync) return;
        setTvDiagnostics(diag);
      },
      onTransferProgress: (progress, direction) => {
        if (tvSessionRef.current !== sync || direction !== 'send') return;
        setTvTransferProgress(progress >= 1 ? null : Math.max(0, Math.min(1, progress)));
      },
      onSyncRequested: () => {
        if (tvSessionRef.current !== sync) return;
        void sync.sendSession(buildTvSnapshotRef.current());
        if (latestLiveStatusRef.current) {
          void sync.sendStatus(latestLiveStatusRef.current);
        }
        if (latestClipRef.current) {
          void sync
            .sendClip(latestClipRef.current, {
              includeVideoFrames: tvPrivacyRef.current.includeVideoFrames,
            })
            .finally(() => setTvTransferProgress(null));
        }
      },
    });

    tvSessionRef.current = sync;
    await sync.connect();
  }, []);

  const disconnectTv = useCallback(async () => {
    const sync = tvSessionRef.current;
    tvSessionRef.current = null;
    setTvTransferProgress(null);
    setTvCode(null);
    setTvDiagnostics(INITIAL_TV_DIAGNOSTICS);
    setTvConnState('disconnected');
    setTvConnDetail('Disconnected from Fire TV.');
    if (sync) await sync.disconnect();
  }, []);

  useEffect(() => {
    const hashCode = parsePairingCodeFromHash(window.location.hash);
    if (!hashCode) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    setTvPairOpen(true);
    void connectToTv(hashCode);
  }, [connectToTv]);

  useEffect(() => {
    return () => {
      const sync = tvSessionRef.current;
      tvSessionRef.current = null;
      if (sync) void sync.disconnect();
    };
  }, []);

  useEffect(() => {
    if (tvConnState !== 'paired' || !tvSessionRef.current) return;
    void tvSessionRef.current.sendSession(buildTvSnapshot());
  }, [tvConnState, buildTvSnapshot]);

  // Lazily hydrate real video/camera frames from IndexedDB
  useEffect(() => {
    const swings = activeSession?.swings ?? [];
    const target =
      swings.find((s) => s.id === selectedSwingId) ?? swings[swings.length - 1] ?? null;
    if (
      !target ||
      target.frames.length > 0 ||
      (target.sourceType !== 'camera' && target.sourceType !== 'video')
    ) {
      return;
    }

    let cancelled = false;
    setHydratingClipId(target.id);
    void loadClipFrames(target.id).then((frames) => {
      if (cancelled) return;
      setHydratingClipId((cur) => (cur === target.id ? null : cur));
      if (!frames || frames.length === 0) return;
      setAppState((prev) => ({
        ...prev,
        sessions: prev.sessions.map((s) => ({
          ...s,
          swings: s.swings.map((sw) =>
            sw.id === target.id ? { ...sw, frames, storedFrameCount: frames.length } : sw,
          ),
        })),
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [activeSession, selectedSwingId]);

  const ensureActiveSession = useCallback(
    (
      state: PersistedAppState,
      teeLocation: HittingSession['teeLocation'] = 'Middle',
      profileIdOverride?: string,
    ): { nextState: PersistedAppState; sessionId: string } => {
      const targetProfileId = profileIdOverride ?? state.activeProfileId;
      const existing = state.sessions.find(
        (s) =>
          (profileIdOverride ? true : s.id === state.activeSessionId) &&
          s.profileId === targetProfileId &&
          !s.endedAtIso,
      );
      if (existing) return { nextState: state, sessionId: existing.id };

      const newSession: HittingSession = {
        id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        profileId: targetProfileId,
        startedAtIso: new Date().toISOString(),
        endedAtIso: null,
        label: `${teeLocation} Tee Session`,
        teeLocation,
        fps: state.calibration.fps,
        swings: [],
        ignoredEventsCount: 0,
      };
      return {
        nextState: {
          ...state,
          sessions: [...state.sessions, newSession],
          activeSessionId:
            targetProfileId === state.activeProfileId ? newSession.id : state.activeSessionId,
        },
        sessionId: newSession.id,
      };
    },
    [],
  );

  const pendingCapturedClipIdRef = useRef<string | null>(null);

  const speakUpNext = useCallback((text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.05;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore speech synthesis errors on restricted devices
    }
  }, []);

  const showUpNextBanner = useCallback(
    (payload: UpNextBannerPayload, shouldSpeak: boolean) => {
      setUpNextBanner(payload);
      if (upNextTimerRef.current !== null) {
        window.clearTimeout(upNextTimerRef.current);
      }
      upNextTimerRef.current = window.setTimeout(() => {
        setUpNextBanner(null);
        upNextTimerRef.current = null;
      }, 5000);
      if (shouldSpeak) {
        speakUpNext(`Up next, number ${payload.nextJerseyNumber}, ${payload.nextPlayerName}`);
      }
    },
    [speakUpNext],
  );

  const showPostSwingToast = useCallback((toast: PostSwingToastData) => {
    setRecentToastClip(toast);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setRecentToastClip(null);
      toastTimerRef.current = null;
    }, 10000);
  }, []);

  const handleSwingCaptured = useCallback(
    (clip: SwingClip, event: ActivityEvent) => {
      setActivityEvents((prev) => [event, ...prev].slice(0, 30));
      setSelectedSwingId(clip.id);
      pendingCapturedClipIdRef.current = clip.id;
      if (
        (clip.sourceType === 'camera' || clip.sourceType === 'video') &&
        clip.frames.length > 0
      ) {
        const protectedIds = getFavoriteClipIds(appStateRef.current.sessions);
        void saveClipFrames(clip.id, clip.frames, {
          isFavorite: clip.isFavorite,
          protectedClipIds: protectedIds,
        }).then(() => refreshStorageStats());
      }

      const curState = appStateRef.current;
      const ownerId = curState.activeProfileId;
      const owner =
        curState.profiles.find((p) => p.id === ownerId) ?? curState.profiles[0];
      const taggedClip: SwingClip = {
        ...clip,
        profileId: owner.id,
        ballType: owner.ballType,
      };
      const ownerSession = curState.sessions.find(
        (s) => s.id === curState.activeSessionId && s.profileId === owner.id && !s.endedAtIso,
      );
      const nextSwingNum = ownerSession ? ownerSession.swings.length + 1 : 1;

      setAppState((prev) => {
        const { nextState, sessionId } = ensureActiveSession(prev);
        const sessions = nextState.sessions.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                fps: nextState.calibration.fps,
                swings: [
                  ...s.swings,
                  {
                    ...taggedClip,
                    profileId: nextState.activeProfileId,
                    swingNumber: s.swings.length + 1,
                  },
                ],
              }
            : s,
        );
        const profiles = recomputeAllProfileRecords(nextState.profiles, sessions);
        return { ...nextState, profiles, sessions };
      });

      showPostSwingToast({
        clipId: taggedClip.id,
        profileId: owner.id,
        swingNumber: nextSwingNum,
        exitVelo: taggedClip.metrics.exitVelocityMph,
        launchAngle: taggedClip.metrics.launchAngleDeg,
      });

      const modeCfg = cageModeRef.current;
      if (modeCfg.mode === 'derby') {
        setDerbySwingsByProfile((prev) => ({
          ...prev,
          [owner.id]: [...(prev[owner.id] ?? []), taggedClip],
        }));
      }

      const validParticipants = modeCfg.participantIds.filter((id) =>
        curState.profiles.some((p) => p.id === id),
      );
      if (
        (modeCfg.mode === 'auto_rotate' || modeCfg.mode === 'derby') &&
        validParticipants.length >= 2
      ) {
        const nextCount = turnSwingCountRef.current + 1;
        if (nextCount >= modeCfg.swingsPerTurn) {
          const curIdx = validParticipants.indexOf(owner.id);
          const nextIdx = curIdx >= 0 ? (curIdx + 1) % validParticipants.length : 0;
          const nextProfileId = validParticipants[nextIdx];
          const nextProfile = curState.profiles.find((p) => p.id === nextProfileId);
          setTurnSwingCount(0);
          if (nextProfile) {
            showUpNextBanner(
              {
                nextProfileId: nextProfile.id,
                nextPlayerName: nextProfile.nickname?.trim() || nextProfile.name.split(/\s+/)[0],
                nextJerseyNumber: nextProfile.jerseyNumber,
                nextAccentColor: nextProfile.accentColor,
                previousPlayerName: owner.nickname?.trim() || owner.name.split(/\s+/)[0],
                swingsCompleted: nextCount,
                swingsPerTurn: modeCfg.swingsPerTurn,
                expiresAtMs: Date.now() + 5000,
              },
              modeCfg.audioCalloutEnabled && !curState.captureSettings.audioMuted,
            );
            setAppState((prev) => {
              const target = prev.profiles.find((p) => p.id === nextProfile.id);
              if (!target) return prev;
              const pSessions = prev.sessions.filter((s) => s.profileId === nextProfile.id);
              const latest = pSessions[pSessions.length - 1];
              let nextSessions = prev.sessions;
              let nextSessionId = latest?.id ?? '';
              if (!latest) {
                const fresh: HittingSession = {
                  id: `sess-${Date.now()}`,
                  profileId: nextProfile.id,
                  startedAtIso: new Date().toISOString(),
                  endedAtIso: null,
                  label: 'Middle Tee Session',
                  teeLocation: 'Middle',
                  fps: prev.calibration.fps,
                  swings: [],
                  ignoredEventsCount: 0,
                };
                nextSessions = [...prev.sessions, fresh];
                nextSessionId = fresh.id;
              }
              return {
                ...prev,
                activeProfileId: nextProfile.id,
                sessions: nextSessions,
                activeSessionId: nextSessionId,
                calibration: applyProfileToCalibration(prev.calibration, target),
              };
            });
            setSelectedSwingId(null);
            setInspectedSessionId(null);
          }
        } else {
          setTurnSwingCount(nextCount);
        }
      }
    },
    [ensureActiveSession, refreshStorageStats, showPostSwingToast, showUpNextBanner],
  );

  const handleReassignSwing = useCallback((clipId: string, targetProfileId: string) => {
    setAppState((prev) => reassignSwingBetweenProfiles(prev, clipId, targetProfileId));
    setDerbySwingsByProfile((prev) => {
      let moved: SwingClip | null = null;
      const next: Record<string, SwingClip[]> = {};
      for (const [pid, list] of Object.entries(prev)) {
        const keep: SwingClip[] = [];
        for (const sw of list) {
          if (sw.id === clipId) {
            moved = { ...sw, profileId: targetProfileId };
          } else {
            keep.push(sw);
          }
        }
        next[pid] = keep;
      }
      if (moved) {
        next[targetProfileId] = [...(next[targetProfileId] ?? []), moved];
      }
      return moved ? next : prev;
    });
    setRecentToastClip((prev) =>
      prev && prev.clipId === clipId ? { ...prev, profileId: targetProfileId } : prev,
    );
  }, []);

  useEffect(() => {
    const pendingId = pendingCapturedClipIdRef.current;
    if (!pendingId) return;
    const found = activeSwings.find((s) => s.id === pendingId);
    if (!found) return;
    pendingCapturedClipIdRef.current = null;
    pushClipToTv(found);
  }, [activeSwings, pushClipToTv]);

  const handleSelectSwing = useCallback(
    (clipId: string) => {
      setSelectedSwingId(clipId);
      const found = activeSwings.find((s) => s.id === clipId);
      if (found) pushClipToTv(found);
    },
    [activeSwings, pushClipToTv],
  );

  const handleLiveStatusChange = useCallback((status: TvLiveStatusPayload) => {
    latestLiveStatusRef.current = status;
    if (hdmiOpenRef.current) {
      setHdmiLiveStatus(status);
    }
    const sync = tvSessionRef.current;
    if (sync && sync.getState() === 'paired') {
      void sync.sendStatus(status);
    }
  }, []);

  const handleNonSwingEvent = useCallback((event: ActivityEvent) => {
    setActivityEvents((prev) => [event, ...prev].slice(0, 30));
    setAppState((prev) => ({
      ...prev,
      sessions: prev.sessions.map((s) =>
        s.id === prev.activeSessionId
          ? { ...s, ignoredEventsCount: s.ignoredEventsCount + 1 }
          : s,
      ),
    }));
  }, []);

  const handleDiscardSwing = useCallback(
    (clipId: string): { clip: SwingClip; sessionId: string } | null => {
      const cur = appStateRef.current;
      const sess = cur.sessions.find((s) => s.id === cur.activeSessionId);
      const target = sess?.swings.find((sw) => sw.id === clipId);
      if (!sess || !target) return null;

      setAppState((prev) => ({
        ...prev,
        sessions: prev.sessions.map((s) =>
          s.id === sess.id
            ? {
                ...s,
                swings: s.swings
                  .filter((sw) => sw.id !== clipId)
                  .map((sw, idx) => ({ ...sw, swingNumber: idx + 1 })),
              }
            : s,
        ),
      }));
      setSelectedSwingId((curId) => (curId === clipId ? null : curId));
      return { clip: target, sessionId: sess.id };
    },
    [],
  );

  const handleCommitDiscardClip = useCallback(
    (clipId: string) => {
      void deleteClipFrames(clipId).then(() => refreshStorageStats());
    },
    [refreshStorageStats],
  );

  const handleRestoreSwing = useCallback((clip: SwingClip, sessionId: string) => {
    setAppState((prev) => ({
      ...prev,
      sessions: prev.sessions.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              swings: [...s.swings, clip].map((sw, idx) => ({
                ...sw,
                swingNumber: idx + 1,
              })),
            }
          : s,
      ),
    }));
    setSelectedSwingId(clip.id);
  }, []);

  const handleReassignLastSwing = useCallback((): {
    swingNumber: number;
    targetProfileName: string;
  } | null => {
    const cur = appStateRef.current;
    if (cur.profiles.length <= 1) return null;
    const srcSession = cur.sessions.find((s) => s.id === cur.activeSessionId);
    if (!srcSession || srcSession.swings.length === 0) return null;
    const movedClip = srcSession.swings[srcSession.swings.length - 1];
    const curIdx = cur.profiles.findIndex((p) => p.id === cur.activeProfileId);
    const targetProfile = cur.profiles[(curIdx + 1) % cur.profiles.length];

    setAppState((prev) => {
      const { nextState, sessionId: targetSessionId } = ensureActiveSession(
        prev,
        srcSession.teeLocation,
        targetProfile.id,
      );
      const nextSessions = nextState.sessions.map((s) => {
        if (s.id === srcSession.id) {
          return {
            ...s,
            swings: s.swings
              .filter((sw) => sw.id !== movedClip.id)
              .map((sw, idx) => ({ ...sw, swingNumber: idx + 1 })),
          };
        }
        if (s.id === targetSessionId) {
          const nextNum = s.swings.length + 1;
          return {
            ...s,
            swings: [...s.swings, { ...movedClip, swingNumber: nextNum }],
          };
        }
        return s;
      });
      return { ...nextState, sessions: nextSessions };
    });

    setSelectedSwingId((id) => (id === movedClip.id ? null : id));
    return {
      swingNumber: movedClip.swingNumber,
      targetProfileName: targetProfile.name,
    };
  }, [ensureActiveSession]);

  const handleToggleFavoriteSwing = useCallback(
    (clipId: string) => {
      let nextVal = false;
      setAppState((prev) => {
        const nextSessions = prev.sessions.map((s) => ({
          ...s,
          swings: s.swings.map((sw) => {
            if (sw.id !== clipId) return sw;
            nextVal = !sw.isFavorite;
            return { ...sw, isFavorite: nextVal };
          }),
        }));
        void setClipFavorite(clipId, nextVal).then(() =>
          refreshStorageStats(nextSessions),
        );
        return { ...prev, sessions: nextSessions };
      });
    },
    [refreshStorageStats],
  );

  const handlePruneOldClips = useCallback(async () => {
    const protectedIds = getFavoriteClipIds(appStateRef.current.sessions);
    const res = await pruneOldClipBlobs({
      keepNewestRegular: 0,
      protectedClipIds: protectedIds,
    });
    await refreshStorageStats();
    return res;
  }, [refreshStorageStats]);

  const handleUpdateCalibration = useCallback((next: CalibrationConfig) => {
    setAppState((prev) => ({ ...prev, calibration: next }));
  }, []);

  const handleSaveCalibrationPreset = useCallback(
    (name: string, config: CalibrationConfig) => {
      const cleanName = name.trim() || 'Basement Cage';
      setAppState((prev) => {
        const existingIdx = prev.calibrationPresets.findIndex(
          (p) => p.name.toLowerCase() === cleanName.toLowerCase(),
        );
        const entry: CalibrationPreset = {
          id:
            existingIdx >= 0
              ? prev.calibrationPresets[existingIdx].id
              : `preset-${Date.now()}`,
          name: cleanName,
          createdAtIso: new Date().toISOString(),
          teePoint: { ...config.teePoint },
          cameraDistanceM: config.cameraDistanceM,
          pixelsPerMeter: config.pixelsPerMeter,
          handedness: config.handedness,
          launchDirection: config.launchDirection,
          scaleReference: config.scaleReference ?? null,
          cameraRollDeg: config.cameraRollDeg ?? 0,
          ballColorMode: config.ballColorMode,
        };
        const nextPresets =
          existingIdx >= 0
            ? prev.calibrationPresets.map((p, i) => (i === existingIdx ? entry : p))
            : [...prev.calibrationPresets, entry];
        return { ...prev, calibrationPresets: nextPresets };
      });
    },
    [],
  );

  const handleDeleteCalibrationPreset = useCallback((presetId: string) => {
    setAppState((prev) => {
      if (prev.calibrationPresets.length <= 1) return prev;
      return {
        ...prev,
        calibrationPresets: prev.calibrationPresets.filter((p) => p.id !== presetId),
      };
    });
  }, []);

  const handleUpdateCaptureSettings = useCallback(
    (patch: Partial<CaptureSessionSettings>) => {
      setAppState((prev) => ({
        ...prev,
        captureSettings: { ...prev.captureSettings, ...patch },
      }));
    },
    [],
  );

  const handleUpdateTeeLocation = useCallback(
    (teeLocation: HittingSession['teeLocation']) => {
      setAppState((prev) => ({
        ...prev,
        sessions: prev.sessions.map((s) =>
          s.id === prev.activeSessionId ? { ...s, teeLocation } : s,
        ),
      }));
    },
    [],
  );

  const handleStartNewSession = useCallback(
    (teeLocation: HittingSession['teeLocation'] = 'Middle') => {
      const newSession: HittingSession = {
        id: `sess-${Date.now()}`,
        profileId: activeProfile.id,
        startedAtIso: new Date().toISOString(),
        endedAtIso: null,
        label: `${teeLocation} Tee Session`,
        teeLocation,
        fps: appState.calibration.fps,
        swings: [],
        ignoredEventsCount: 0,
      };
      setAppState((prev) => ({
        ...prev,
        sessions: [
          ...prev.sessions.map((s) =>
            s.id === prev.activeSessionId && !s.endedAtIso
              ? { ...s, endedAtIso: new Date().toISOString() }
              : s,
          ),
          newSession,
        ],
        activeSessionId: newSession.id,
      }));
      setInspectedSessionId(newSession.id);
      setSelectedSwingId(null);
    },
    [activeProfile.id, appState.calibration.fps],
  );

  const handleCompleteSession = useCallback(() => {
    if (!inspectedSession) return;
    setAppState((prev) => ({
      ...prev,
      sessions: prev.sessions.map((s) =>
        s.id === inspectedSession.id
          ? { ...s, endedAtIso: new Date().toISOString() }
          : s,
      ),
    }));
  }, [inspectedSession]);

  const handleSwitchProfile = useCallback((profileId: string) => {
    setAppState((prev) => {
      const target = prev.profiles.find((p) => p.id === profileId);
      if (!target) return prev;
      const pSessions = prev.sessions.filter((s) => s.profileId === profileId);
      const latest = pSessions[pSessions.length - 1];
      let nextSessions = prev.sessions;
      let nextSessionId = latest?.id ?? '';

      if (!latest) {
        const fresh: HittingSession = {
          id: `sess-${Date.now()}`,
          profileId,
          startedAtIso: new Date().toISOString(),
          endedAtIso: null,
          label: 'Middle Tee Session',
          teeLocation: 'Middle',
          fps: prev.calibration.fps,
          swings: [],
          ignoredEventsCount: 0,
        };
        nextSessions = [...prev.sessions, fresh];
        nextSessionId = fresh.id;
      }

      return {
        ...prev,
        activeProfileId: profileId,
        sessions: nextSessions,
        activeSessionId: nextSessionId,
        calibration: applyProfileToCalibration(prev.calibration, target),
      };
    });
    setSelectedSwingId(null);
    setInspectedSessionId(null);
  }, []);

  const handleSwitchSideToggle = useCallback((side: Handedness) => {
    setAppState((prev) => {
      const target = prev.profiles.find((p) => p.id === prev.activeProfileId);
      if (!target) return prev;
      const nextProfiles = prev.profiles.map((p) =>
        p.id === target.id ? { ...p, bats: side } : p,
      );
      return {
        ...prev,
        profiles: nextProfiles,
        calibration: applyProfileToCalibration(prev.calibration, { ...target, bats: side }, side),
      };
    });
  }, []);

  const handleSaveProfileDraft = useCallback(
    (draft: HitterProfileDraft, editingProfileId?: string) => {
      if (editingProfileId) {
        setAppState((prev) => {
          const updatedProfiles = prev.profiles.map((p) =>
            p.id === editingProfileId
              ? {
                  ...p,
                  ...draft,
                }
              : p,
          );
          const recomputed = recomputeAllProfileRecords(updatedProfiles, prev.sessions);
          const updatedActive = recomputed.find((p) => p.id === prev.activeProfileId);
          return {
            ...prev,
            profiles: recomputed,
            calibration:
              prev.activeProfileId === editingProfileId && updatedActive
                ? applyProfileToCalibration(prev.calibration, updatedActive)
                : prev.calibration,
          };
        });
        return;
      }

      const newProfile: PlayerProfile = {
        ...draft,
        id: `profile-${Date.now()}`,
        personalRecords: {
          maxExitVelo: 0,
          maxBatSpeed: 0,
          maxDistance: 0,
          bestBarrelStreak: 0,
        },
        createdAtIso: new Date().toISOString(),
      };
      const firstSession: HittingSession = {
        id: `sess-${Date.now()}`,
        profileId: newProfile.id,
        startedAtIso: new Date().toISOString(),
        endedAtIso: null,
        label: 'Initial Tee Session',
        teeLocation: 'Middle',
        fps: appStateRef.current.calibration.fps,
        swings: [],
        ignoredEventsCount: 0,
      };
      setAppState((prev) => ({
        ...prev,
        profiles: [...prev.profiles, newProfile],
        activeProfileId: newProfile.id,
        sessions: [...prev.sessions, firstSession],
        activeSessionId: firstSession.id,
        calibration: applyProfileToCalibration(prev.calibration, newProfile),
      }));
      setCageMode((prev) => ({
        ...prev,
        participantIds: prev.participantIds.includes(newProfile.id)
          ? prev.participantIds
          : [...prev.participantIds, newProfile.id],
      }));
      setSelectedSwingId(null);
      setInspectedSessionId(firstSession.id);
    },
    [],
  );

  const handleDeleteProfile = useCallback((profileId: string) => {
    setAppState((prev) => {
      if (prev.profiles.length <= 1) return prev;
      const remaining = prev.profiles.filter((p) => p.id !== profileId);
      const nextActiveId =
        prev.activeProfileId === profileId ? remaining[0].id : prev.activeProfileId;
      const nextActive = remaining.find((p) => p.id === nextActiveId) ?? remaining[0];
      const remainingSessions = prev.sessions.filter((s) => s.profileId !== profileId);
      const nextSessionsForActive = remainingSessions.filter(
        (s) => s.profileId === nextActiveId,
      );
      return {
        ...prev,
        profiles: remaining,
        activeProfileId: nextActiveId,
        sessions: remainingSessions,
        activeSessionId:
          nextSessionsForActive[nextSessionsForActive.length - 1]?.id ?? '',
        calibration: applyProfileToCalibration(prev.calibration, nextActive),
      };
    });
    setCageMode((prev) => ({
      ...prev,
      participantIds: prev.participantIds.filter((id) => id !== profileId),
    }));
  }, []);

  const handleExportBackupJson = useCallback(() => {
    const json = exportFullBackupJson(appStateRef.current);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `teeoptics-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const handleImportBackupJson = useCallback((jsonText: string) => {
    const restored = parseFullBackupJson(jsonText);
    if (!restored) {
      return { ok: false, message: 'Invalid backup file. Choose a TeeOptics JSON backup.' };
    }
    setAppState(restored);
    setCageMode((prev) => ({
      ...prev,
      participantIds: restored.profiles.map((p) => p.id),
    }));
    setSelectedSwingId(null);
    setInspectedSessionId(null);
    return {
      ok: true,
      message: `Restored ${restored.profiles.length} profile(s) and ${restored.sessions.length} session(s).`,
    };
  }, []);

  const handleUpdateCageMode = useCallback((next: CageModeConfig) => {
    setCageMode(next);
    setTurnSwingCount(0);
    if (next.mode === 'free_hit') {
      setUpNextBanner(null);
    }
  }, []);

  const handleResetDerby = useCallback(() => {
    setDerbySwingsByProfile({});
    setTurnSwingCount(0);
    setUpNextBanner(null);
  }, []);

  const navItems: { id: ActiveTab; label: string; icon: typeof Camera }[] = [
    { id: 'capture', label: 'Capture', icon: Camera },
    { id: 'replay', label: 'Replay', icon: Film },
    { id: 'session', label: 'Session', icon: BarChart3 },
    { id: 'progress', label: 'Progress', icon: User },
  ];

  const tvPaired = tvConnState === 'paired';

  return (
    <div className="min-h-dvh bg-[#0B0F14] text-[#F4F7FA] flex flex-col">
      {/* Strictly 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 h-[52px] md:h-[60px] bg-[#0B0F14]/95 backdrop-blur-md border-b border-[#24303F]">
        <div className="max-w-7xl mx-auto h-full px-3 sm:px-6 flex items-center justify-between gap-3 sm:gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('capture')}
            className="font-display text-2xl font-bold tracking-wide text-[#F4F7FA] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:text-amber-400"
          >
            TeeOptics
          </button>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium"
          >
            {navItems.map((item) => {
              const isCurrent = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={isCurrent ? 'page' : undefined}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    isCurrent
                      ? 'text-[#F4F7FA] border-amber-500'
                      : 'text-[#8FA1B3] border-transparent hover:text-[#F4F7FA]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTvPairOpen(true)}
              className={`min-h-[38px] md:min-h-[40px] px-2.5 sm:px-3.5 rounded-xl border text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                tvPaired
                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300 hover:bg-emerald-500/25'
                  : 'bg-[#131A22] border-[#24303F] text-[#F4F7FA] hover:bg-[#1A232E]'
              }`}
            >
              <Tv className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">{tvPaired ? 'Live' : 'TV'}</span>
              <span className="hidden sm:inline">{tvPaired ? 'TV Live' : 'Pair TV'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setHdmiLiveStatus(latestLiveStatusRef.current);
                setHdmiOpen(true);
              }}
              className="min-h-[38px] md:min-h-[40px] px-2.5 sm:px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Monitor className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">HDMI</span>
              <span className="hidden sm:inline">HDMI View</span>
            </button>
          </div>
        </div>
      </header>

      {/* Persistent 1-Tap Kid Switcher & Cage Mode Bar */}
      <PlayerSwitcherBar
        profiles={appState.profiles}
        activeProfile={activeProfile}
        activeHandedness={appState.calibration.handedness}
        cageMode={cageMode}
        turnSwingCount={turnSwingCount}
        onSwitchProfile={handleSwitchProfile}
        onAddHitter={() => setProfileModal({ open: true, editing: null })}
        onSwitchSideToggle={handleSwitchSideToggle}
        onUpdateCageMode={handleUpdateCageMode}
        onResetDerby={handleResetDerby}
      />

      {/* Main Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 pb-24 md:pb-10">
        {activeTab === 'capture' && (
          <CaptureStudio
            activeProfile={activeProfile}
            profiles={appState.profiles}
            calibration={appState.calibration}
            calibrationPresets={appState.calibrationPresets}
            captureSettings={appState.captureSettings}
            overlays={overlays}
            personalBestEvMph={personalBestEvMph}
            storageStats={storageStats}
            onUpdateCalibration={handleUpdateCalibration}
            onSaveCalibrationPreset={handleSaveCalibrationPreset}
            onDeleteCalibrationPreset={handleDeleteCalibrationPreset}
            onUpdateCaptureSettings={handleUpdateCaptureSettings}
            sessionSwings={activeSwings}
            activityEvents={activityEvents}
            onSwingCaptured={handleSwingCaptured}
            onNonSwingEvent={handleNonSwingEvent}
            onDiscardSwing={handleDiscardSwing}
            onCommitDiscardClip={handleCommitDiscardClip}
            onRestoreSwing={handleRestoreSwing}
            onReassignLastSwing={handleReassignLastSwing}
            onReassignSwing={handleReassignSwing}
            onSwitchSideToggle={handleSwitchSideToggle}
            onToggleFavoriteSwing={handleToggleFavoriteSwing}
            onSwitchProfile={handleSwitchProfile}
            onSelectSwingForReplay={(clipId) => {
              handleSelectSwing(clipId);
              setActiveTab('replay');
            }}
            onUpdateTeeLocation={handleUpdateTeeLocation}
            onStartNewSession={(loc) => handleStartNewSession(loc)}
            onPruneOldClips={handlePruneOldClips}
            teeLocation={activeSession?.teeLocation ?? 'Middle'}
            onLiveStatusChange={handleLiveStatusChange}
            tvPaired={tvPaired}
            onOpenTvPair={() => setTvPairOpen(true)}
            shortcutsDisabled={hdmiOpen || tvPairOpen || profileModal.open}
            disableEmbedded3D={hdmiOpen}
            upNextBanner={upNextBanner}
            cageMode={cageMode.mode}
            derbyStandings={derbyStandings}
            recentToastClip={recentToastClip}
            onDismissToast={() => setRecentToastClip(null)}
          />
        )}

        {activeTab === 'replay' && (
          <ReplayAnalyzer
            swings={activeSwings}
            selectedSwingId={selectedSwingId}
            onSelectSwing={handleSelectSwing}
            overlays={overlays}
            onUpdateOverlays={setOverlays}
            onOpenHdmi={() => {
              setHdmiLiveStatus(latestLiveStatusRef.current);
              setHdmiOpen(true);
            }}
            hydratingClipId={hydratingClipId}
            activeProfile={activeProfile}
            onToggleFavorite={handleToggleFavoriteSwing}
            profiles={appState.profiles}
            activeProfileId={activeProfile.id}
            onReassignSwing={handleReassignSwing}
          />
        )}

        {activeTab === 'session' && inspectedSession && (
          <SessionReportView
            profile={activeProfile}
            session={inspectedSession}
            allProfileSessions={profileSessions}
            onSelectSession={(sid) => setInspectedSessionId(sid)}
            onCompleteSession={handleCompleteSession}
            onStartNewSession={() => {
              handleStartNewSession('Middle');
              setActiveTab('capture');
            }}
            onInspectSwing={(clipId) => {
              handleSelectSwing(clipId);
              setActiveTab('replay');
            }}
            profiles={appState.profiles}
            onReassignSwing={handleReassignSwing}
            derbyStandings={derbyStandings}
          />
        )}

        {activeTab === 'progress' && (
          <ProfileProgressView
            profiles={appState.profiles}
            activeProfileId={activeProfile.id}
            sessions={appState.sessions}
            storageStats={storageStats}
            onPruneOldClips={handlePruneOldClips}
            onSwitchProfile={handleSwitchProfile}
            onOpenAddModal={() => setProfileModal({ open: true, editing: null })}
            onOpenEditModal={(profile) => setProfileModal({ open: true, editing: profile })}
            onDeleteProfile={handleDeleteProfile}
            onOpenSessionReport={(sid) => {
              setInspectedSessionId(sid);
              setActiveTab('session');
            }}
            onExportBackupJson={handleExportBackupJson}
            onImportBackupJson={handleImportBackupJson}
          />
        )}
      </main>

      {/* Mobile Fixed Bottom Tab Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 h-[60px] bg-[#0B0F14]/95 backdrop-blur-md border-t border-[#24303F] grid grid-cols-4 items-center pb-safe"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isCurrent = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              aria-current={isCurrent ? 'page' : undefined}
              className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                isCurrent ? 'text-amber-400' : 'text-[#8FA1B3]'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[11px] font-medium leading-none">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Full-Screen HDMI 10-Foot Broadcast Display Overlay */}
      {hdmiOpen && (
        <HdmiDisplayOverlay
          profile={activeProfile}
          clip={latestClipForHdmi}
          sessionSummary={activeSummary}
          overlays={overlays}
          liveStatus={hdmiLiveStatus}
          isPersonalRecord={isLatestClipPr}
          rotationLabel={rotationLabel}
          derbyMode={appState.captureSettings.derbyMode || cageMode.mode === 'derby'}
          sessionSwingCount={activeSwings.length}
          onClose={() => setHdmiOpen(false)}
        />
      )}

      {/* Fire TV Real-Time Pairing Modal */}
      <TvPairModal
        open={tvPairOpen}
        onClose={() => setTvPairOpen(false)}
        connState={tvConnState}
        connDetail={tvConnDetail}
        activeCode={tvCode}
        diagnostics={tvDiagnostics}
        transferProgress={tvTransferProgress}
        privacy={tvPrivacy}
        hasLatestClip={Boolean(latestClipForHdmi)}
        onChangePrivacy={setTvPrivacy}
        onConnect={(code) => void connectToTv(code)}
        onDisconnect={() => void disconnectTv()}
        onResendLatest={() => {
          if (latestClipForHdmi) pushClipToTv(latestClipForHdmi);
        }}
        onClearTv={() => {
          if (tvSessionRef.current) {
            void tvSessionRef.current.sendClearTv();
          }
        }}
      />

      {/* Fast Add / Edit Hitter Profile Modal */}
      <HitterProfileModal
        open={profileModal.open}
        initialProfile={profileModal.editing}
        suggestedColorIndex={appState.profiles.length}
        suggestedJerseyNumber={String(appState.profiles.length + 1)}
        onClose={() => setProfileModal({ open: false, editing: null })}
        onSave={handleSaveProfileDraft}
      />

      <OfflineIndicator />
    </div>
  );
}
