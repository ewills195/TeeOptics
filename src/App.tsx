import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Camera, Film, Monitor, User } from 'lucide-react';
import type {
  ActivityEvent,
  CalibrationConfig,
  HittingSession,
  OverlaySettings,
  PlayerProfile,
  SwingClip,
} from './types/baseball';
import {
  loadPersistedState,
  savePersistedState,
  type PersistedAppState,
} from './store/storage';
import { loadClipFrames, saveClipFrames } from './store/clipStorage';
import { computeSessionSummary } from './engine/analytics';
import { CaptureStudio } from './components/CaptureStudio';
import { ReplayAnalyzer } from './components/ReplayAnalyzer';
import { SessionReportView } from './components/SessionReportView';
import { ProfileProgressView } from './components/ProfileProgressView';
import { HdmiDisplayOverlay } from './components/HdmiDisplayOverlay';
import { OfflineIndicator } from './components/PWAInstallButton';

type ActiveTab = 'capture' | 'replay' | 'session' | 'progress';

const DEFAULT_OVERLAYS: OverlaySettings = {
  showBatPath: true,
  showLaunchVector: true,
  showAttackAngle: true,
  showMetricsHud: true,
  showTripodGrid: true,
};

export default function App() {
  const [appState, setAppState] = useState<PersistedAppState>(() => loadPersistedState());
  const [activeTab, setActiveTab] = useState<ActiveTab>('capture');
  const [selectedSwingId, setSelectedSwingId] = useState<string | null>(null);
  const [inspectedSessionId, setInspectedSessionId] = useState<string | null>(null);
  const [overlays, setOverlays] = useState<OverlaySettings>(DEFAULT_OVERLAYS);
  const [hdmiOpen, setHdmiOpen] = useState<boolean>(false);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [hydratingClipId, setHydratingClipId] = useState<string | null>(null);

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

  const handleSwingCaptured = useCallback(
    (clip: SwingClip, event: ActivityEvent) => {
      setActivityEvents((prev) => [event, ...prev].slice(0, 30));
      setSelectedSwingId(clip.id);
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

  const activeSwings = activeSession?.swings ?? [];
  const latestClipForHdmi =
    activeSwings.find((s) => s.id === selectedSwingId) ??
    activeSwings[activeSwings.length - 1] ??
    null;
  const activeSummary = useMemo(
    () => computeSessionSummary(activeSwings),
    [activeSwings],
  );

  const navItems: { id: ActiveTab; label: string; icon: typeof Camera }[] = [
    { id: 'capture', label: 'Capture', icon: Camera },
    { id: 'replay', label: 'Replay', icon: Film },
    { id: 'session', label: 'Session', icon: BarChart3 },
    { id: 'progress', label: 'Progress', icon: User },
  ];

  return (
    <div className="min-h-dvh bg-[#0B0F14] text-[#F4F7FA] flex flex-col">
      {/* Strictly 3-Zone Top Bar (52px mobile / 60px desktop) */}
      <header className="sticky top-0 z-30 h-[52px] md:h-[60px] bg-[#0B0F14]/95 backdrop-blur-md border-b border-[#24303F]">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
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

          {/* Zone 3: 1 Primary Action (HDMI External Display Output) */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setHdmiOpen(true)}
              className="min-h-[38px] md:min-h-[40px] px-3.5 md:px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Monitor className="w-3.5 h-3.5" />
              HDMI View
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
              setSelectedSwingId(clipId);
              setActiveTab('replay');
            }}
            onUpdateTeeLocation={handleUpdateTeeLocation}
            onStartNewSession={(loc) => handleStartNewSession(loc)}
            teeLocation={activeSession?.teeLocation ?? 'Middle'}
          />
        )}

        {activeTab === 'replay' && (
          <ReplayAnalyzer
            swings={activeSwings}
            selectedSwingId={selectedSwingId}
            onSelectSwing={setSelectedSwingId}
            overlays={overlays}
            onUpdateOverlays={setOverlays}
            onOpenHdmi={() => setHdmiOpen(true)}
            hydratingClipId={hydratingClipId}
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
              setSelectedSwingId(clipId);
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

      <OfflineIndicator />
    </div>
  );
}
