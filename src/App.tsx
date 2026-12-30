import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Camera, Film, Monitor, Tv, User } from 'lucide-react';
import type {
  ActivityEvent,
  CalibrationConfig,
  HittingSession,
  OverlaySettings,
  PlayerProfile,
  SwingClip,
  TvConnectionState,
  TvLiveStatusPayload,
  TvPrivacySettings,
  TvSessionSnapshotPayload,
  TvSyncDiagnostics,
} from './types/baseball';
import {
  loadPersistedState,
  savePersistedState,
  type PersistedAppState,
} from './store/storage';
import { loadClipFrames, saveClipFrames } from './store/clipStorage';
import { computeSessionSummary } from './engine/analytics';
import {
  formatProfileForTv,
  normalizePairingCode,
  parsePairingCodeFromHash,
  TvSyncSession,
} from './engine/tvSync';
import { CaptureStudio } from './components/CaptureStudio';
import { ReplayAnalyzer } from './components/ReplayAnalyzer';
import { SessionReportView } from './components/SessionReportView';
import { ProfileProgressView } from './components/ProfileProgressView';
import { HdmiDisplayOverlay } from './components/HdmiDisplayOverlay';
import { FireTvReceiver } from './components/FireTvReceiver';
import { TvPairModal } from './components/TvPairModal';
import { OfflineIndicator } from './components/PWAInstallButton';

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

export default function App() {
  // Mount standalone volatile-RAM TV receiver when `?mode=tv` is present
  // so the Fire TV never reads or writes phone localStorage / IndexedDB.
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

  // Persist profiles, sessions & calibration on change
  useEffect(() => {
    savePersistedState(appState);
  }, [appState]);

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

  const buildTvSnapshot = useCallback((): TvSessionSnapshotPayload => {
    return {
      profileLabel: formatProfileForTv(activeProfile, tvPrivacy.maskPlayerName),
      bats: activeProfile.bats,
      batSpec: activeProfile.batSpec,
      sessionLabel: activeSession?.label ?? 'Live Cage Session',
      teeLocation: activeSession?.teeLocation ?? 'Middle',
      summary: activeSummary,
      recentExitVelos: activeSwings.map((s) => s.metrics.exitVelocityMph),
      overlays,
      latestClipId: latestClipForHdmi?.id ?? null,
      updatedAtMs: Date.now(),
    };
  }, [activeProfile, activeSession, activeSummary, activeSwings, overlays, latestClipForHdmi, tvPrivacy.maskPlayerName]);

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
    if (sync) {
      await sync.disconnect();
    }
  }, []);

  // Auto-pair when opened via TV QR code (`#pair=XXXX-XXXX`), then immediately strip the secret hash
  useEffect(() => {
    const hashCode = parsePairingCodeFromHash(window.location.hash);
    if (!hashCode) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    setTvPairOpen(true);
    void connectToTv(hashCode);
  }, [connectToTv]);

  // Clean up TV sync session on unmount
  useEffect(() => {
    return () => {
      const sync = tvSessionRef.current;
      tvSessionRef.current = null;
      if (sync) {
        void sync.disconnect();
      }
    };
  }, []);

  // Push updated session snapshots whenever paired and summary/profile/overlays/privacy change
  useEffect(() => {
    if (tvConnState !== 'paired' || !tvSessionRef.current) return;
    void tvSessionRef.current.sendSession(buildTvSnapshot());
  }, [tvConnState, buildTvSnapshot]);

  // Lazily hydrate real video/camera frames from IndexedDB when selected after a page reload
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
    ): { nextState: PersistedAppState; sessionId: string } => {
      const existing = state.sessions.find(
        (s) => s.id === state.activeSessionId && s.profileId === state.activeProfileId && !s.endedAtIso,
      );
      if (existing) return { nextState: state, sessionId: existing.id };

      const newSession: HittingSession = {
        id: `sess-${Date.now()}`,
        profileId: state.activeProfileId,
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
          activeSessionId: newSession.id,
        },
        sessionId: newSession.id,
      };
    },
    [],
  );

  const pendingCapturedClipIdRef = useRef<string | null>(null);

  const handleSwingCaptured = useCallback(
    (clip: SwingClip, event: ActivityEvent) => {
      setActivityEvents((prev) => [event, ...prev].slice(0, 30));
      setSelectedSwingId(clip.id);
      pendingCapturedClipIdRef.current = clip.id;
      if (
        (clip.sourceType === 'camera' || clip.sourceType === 'video') &&
        clip.frames.length > 0
      ) {
        void saveClipFrames(clip.id, clip.frames);
      }
      setAppState((prev) => {
        const { nextState, sessionId } = ensureActiveSession(prev);
        const sessions = nextState.sessions.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                fps: nextState.calibration.fps,
                swings: [...s.swings, { ...clip, swingNumber: s.swings.length + 1 }],
              }
            : s,
        );
        return { ...nextState, sessions };
      });
    },
    [ensureActiveSession],
  );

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
      if (found) {
        pushClipToTv(found);
      }
    },
    [activeSwings, pushClipToTv],
  );

  const handleLiveStatusChange = useCallback((status: TvLiveStatusPayload) => {
    latestLiveStatusRef.current = status;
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

  const handleUpdateCalibration = useCallback((next: CalibrationConfig) => {
    setAppState((prev) => ({ ...prev, calibration: next }));
  }, []);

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
        calibration: {
          ...prev.calibration,
          handedness: target.bats,
          launchDirection: target.bats === 'RHH' ? 'right' : 'left',
        },
      };
    });
    setSelectedSwingId(null);
    setInspectedSessionId(null);
  }, []);

  const handleCreateProfile = useCallback(
    (input: Omit<PlayerProfile, 'id' | 'createdAtIso'>) => {
      const newProfile: PlayerProfile = {
        ...input,
        id: `profile-${Date.now()}`,
        createdAtIso: new Date().toISOString(),
      };
      const firstSession: HittingSession = {
        id: `sess-${Date.now()}`,
        profileId: newProfile.id,
        startedAtIso: new Date().toISOString(),
        endedAtIso: null,
        label: 'Initial Tee Session',
        teeLocation: 'Middle',
        fps: appState.calibration.fps,
        swings: [],
        ignoredEventsCount: 0,
      };
      setAppState((prev) => ({
        ...prev,
        profiles: [...prev.profiles, newProfile],
        activeProfileId: newProfile.id,
        sessions: [...prev.sessions, firstSession],
        activeSessionId: firstSession.id,
        calibration: {
          ...prev.calibration,
          handedness: newProfile.bats,
          launchDirection: newProfile.bats === 'RHH' ? 'right' : 'left',
        },
      }));
      setSelectedSwingId(null);
      setInspectedSessionId(firstSession.id);
    },
    [appState.calibration.fps],
  );

  const handleDeleteProfile = useCallback((profileId: string) => {
    setAppState((prev) => {
      if (prev.profiles.length <= 1) return prev;
      const remaining = prev.profiles.filter((p) => p.id !== profileId);
      const nextActive =
        prev.activeProfileId === profileId ? remaining[0].id : prev.activeProfileId;
      const remainingSessions = prev.sessions.filter((s) => s.profileId !== profileId);
      const nextSessionsForActive = remainingSessions.filter(
        (s) => s.profileId === nextActive,
      );
      return {
        ...prev,
        profiles: remaining,
        activeProfileId: nextActive,
        sessions: remainingSessions,
        activeSessionId:
          nextSessionsForActive[nextSessionsForActive.length - 1]?.id ?? '',
      };
    });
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
      {/* Strictly 3-Zone Top Bar (52px mobile / 60px desktop) */}
      <header className="sticky top-0 z-30 h-[52px] md:h-[60px] bg-[#0B0F14]/95 backdrop-blur-md border-b border-[#24303F]">
        <div className="max-w-7xl mx-auto h-full px-3 sm:px-6 flex items-center justify-between gap-3 sm:gap-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('capture')}
            className="font-display text-2xl font-bold tracking-wide text-[#F4F7FA] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:text-amber-400"
          >
            TeeOptics
          </button>

          {/* Zone 2: 4 clean single-line navigation links */}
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

          {/* Zone 3: Fire TV Live Pairing + HDMI External Display Output */}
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
              onClick={() => setHdmiOpen(true)}
              className="min-h-[38px] md:min-h-[40px] px-2.5 sm:px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Monitor className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">HDMI</span>
              <span className="hidden sm:inline">HDMI View</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 sm:py-6 pb-24 md:pb-10">
        {activeTab === 'capture' && (
          <CaptureStudio
            activeProfile={activeProfile}
            calibration={appState.calibration}
            onUpdateCalibration={handleUpdateCalibration}
            sessionSwings={activeSwings}
            activityEvents={activityEvents}
            onSwingCaptured={handleSwingCaptured}
            onNonSwingEvent={handleNonSwingEvent}
            onSelectSwingForReplay={(clipId) => {
              handleSelectSwing(clipId);
              setActiveTab('replay');
            }}
            onUpdateTeeLocation={handleUpdateTeeLocation}
            onStartNewSession={(loc) => handleStartNewSession(loc)}
            teeLocation={activeSession?.teeLocation ?? 'Middle'}
            onLiveStatusChange={handleLiveStatusChange}
            tvPaired={tvPaired}
            onOpenTvPair={() => setTvPairOpen(true)}
          />
        )}

        {activeTab === 'replay' && (
          <ReplayAnalyzer
            swings={activeSwings}
            selectedSwingId={selectedSwingId}
            onSelectSwing={handleSelectSwing}
            overlays={overlays}
            onUpdateOverlays={setOverlays}
            onOpenHdmi={() => setHdmiOpen(true)}
            hydratingClipId={hydratingClipId}
            activeProfile={activeProfile}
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
          />
        )}

        {activeTab === 'progress' && (
          <ProfileProgressView
            profiles={appState.profiles}
            activeProfileId={activeProfile.id}
            sessions={appState.sessions}
            onSwitchProfile={handleSwitchProfile}
            onCreateProfile={handleCreateProfile}
            onDeleteProfile={handleDeleteProfile}
            onOpenSessionReport={(sid) => {
              setInspectedSessionId(sid);
              setActiveTab('session');
            }}
          />
        )}
      </main>

      {/* Mobile Fixed Bottom Tab Bar (60px height; combined sticky with 52px header = 112px / 844px = 13.2% < 15% cap) */}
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

      {/* Full-Screen HDMI External Display Broadcast Overlay */}
      {hdmiOpen && (
        <HdmiDisplayOverlay
          profile={activeProfile}
          clip={latestClipForHdmi}
          sessionSummary={activeSummary}
          recentExitVelos={activeSwings.map((s) => s.metrics.exitVelocityMph)}
          overlays={overlays}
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

      <OfflineIndicator />
    </div>
  );
}
