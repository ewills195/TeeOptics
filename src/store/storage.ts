import type {
  CalibrationConfig,
  CalibrationPreset,
  CaptureSessionSettings,
  HittingSession,
  PlayerProfile,
  SwingClip,
} from '../types/baseball';
import {
  classifyBattedBall,
  computeSmashFactor,
  estimateCarryDistanceFt,
  estimatePpmFromTripodDistance,
  isSweetSpotContact,
  REGULATION_BASEBALL_DIAMETER_M,
} from '../engine/physics';

const STORAGE_KEY = 'teeoptics_state_v1';

export interface PersistedAppState {
  profiles: PlayerProfile[];
  activeProfileId: string;
  sessions: HittingSession[];
  activeSessionId: string;
  calibration: CalibrationConfig;
  calibrationPresets: CalibrationPreset[];
  captureSettings: CaptureSessionSettings;
}

export const DEFAULT_CALIBRATION: CalibrationConfig = {
  teePoint: { x: 0.48, y: 0.56 },
  cameraDistanceM: 2.5,
  pixelsPerMeter: Math.round(estimatePpmFromTripodDistance(2.5, 640)),
  handedness: 'RHH',
  fps: 120,
  launchDirection: 'right',
  ballDiameterM: REGULATION_BASEBALL_DIAMETER_M,
  scaleReference: null,
  rollingShutterReadoutMs: 12,
};

export const DEFAULT_CAPTURE_SETTINGS: CaptureSessionSettings = {
  replayHoldSec: 4.5,
  audioMuted: false,
  autoRotateInterval: 'off',
  derbyMode: false,
  showCvDebugOverlays: false,
};

export const DEFAULT_CALIBRATION_PRESETS: CalibrationPreset[] = [
  {
    id: 'preset-basement-cage',
    name: 'Basement Cage',
    createdAtIso: '2026-11-01T16:00:00.000Z',
    teePoint: { ...DEFAULT_CALIBRATION.teePoint },
    cameraDistanceM: DEFAULT_CALIBRATION.cameraDistanceM,
    pixelsPerMeter: DEFAULT_CALIBRATION.pixelsPerMeter,
    handedness: DEFAULT_CALIBRATION.handedness,
    launchDirection: DEFAULT_CALIBRATION.launchDirection,
    scaleReference: null,
    cameraRollDeg: 0,
    ballColorMode: 'white',
  },
];

function makeHistoricalSwing(
  id: string,
  swingNumber: number,
  timestampIso: string,
  batSpeedMph: number,
  exitVelocityMph: number,
  launchAngleDeg: number,
  attackAngleDeg: number,
  handedness: 'RHH' | 'LHH',
  fps = 120,
): SwingClip {
  const smashFactor = computeSmashFactor(exitVelocityMph, batSpeedMph);
  const battedBallType = classifyBattedBall(launchAngleDeg);
  const sweetSpot = isSweetSpotContact(launchAngleDeg, smashFactor);
  const launchDirection = handedness === 'RHH' ? 'right' : 'left';
  const dir = launchDirection === 'right' ? 1 : -1;
  const rad = (launchAngleDeg * Math.PI) / 180;

  return {
    id,
    swingNumber,
    timestampIso,
    handedness,
    launchDirection,
    teePoint: { x: 0.48, y: 0.56 },
    contactFrameIndex: 13,
    frames: [],
    sourceType: 'historical',
    storedFrameCount: 0,
    barrelTrail: [
      { x: 0.48 - dir * 0.22, y: 0.62 },
      { x: 0.48 - dir * 0.14, y: 0.6 },
      { x: 0.48 - dir * 0.06, y: 0.58 },
      { x: 0.48, y: 0.56 },
    ],
    ballTrail: [
      { x: 0.48, y: 0.56 },
      { x: 0.48 + dir * 0.14 * Math.cos(rad), y: 0.56 - 0.14 * Math.sin(rad) * 1.4 },
      { x: 0.48 + dir * 0.28 * Math.cos(rad), y: 0.56 - 0.28 * Math.sin(rad) * 1.4 },
    ],
    metrics: {
      batSpeedMph,
      batSpeedErrorMph: fps >= 120 ? 1.2 : 2.4,
      exitVelocityMph,
      exitVelocityErrorMph: fps >= 120 ? 1.4 : 2.6,
      launchAngleDeg,
      attackAngleDeg,
      smashFactor,
      estimatedDistanceFt: estimateCarryDistanceFt(exitVelocityMph, launchAngleDeg),
      battedBallType,
      isSweetSpot: sweetSpot,
      contactQualityScore: Math.round(
        Math.min(99, Math.max(48, (smashFactor / 1.24) * 58 + (1 - Math.abs(launchAngleDeg - 18) / 45) * 42)),
      ),
      capturedFps: fps,
      motionBlurCompensated: fps <= 60,
      measurementConfidence: 'high',
      magnusLiftIncluded: true,
    },
  };
}

export function createSeedState(): PersistedAppState {
  const maya: PlayerProfile = {
    id: 'profile-maya',
    name: 'Maya Reyes',
    bats: 'RHH',
    ageGroup: 'High School',
    batSpec: '33" / 30 oz BBCOR',
    heightLabel: `5'10"`,
    createdAtIso: '2026-10-25T16:00:00.000Z',
  };

  const devon: PlayerProfile = {
    id: 'profile-devon',
    name: 'Devon Brooks',
    bats: 'LHH',
    ageGroup: 'Collegiate',
    batSpec: '33.5" / 30.5 oz Wood',
    heightLabel: `6'1"`,
    createdAtIso: '2026-11-01T18:00:00.000Z',
  };

  const sessions: HittingSession[] = [
    {
      id: 'sess-maya-1',
      profileId: maya.id,
      startedAtIso: '2026-11-03T17:15:00.000Z',
      endedAtIso: '2026-11-03T17:42:00.000Z',
      label: 'Baseline Middle Tee',
      teeLocation: 'Middle',
      fps: 60,
      ignoredEventsCount: 11,
      swings: [
        makeHistoricalSwing('m1-1', 1, '2026-11-03T17:16:00.000Z', 69.2, 82.4, 8.2, 4.1, 'RHH', 60),
        makeHistoricalSwing('m1-2', 2, '2026-11-03T17:18:00.000Z', 70.1, 84.1, 13.5, 7.2, 'RHH', 60),
        makeHistoricalSwing('m1-3', 3, '2026-11-03T17:20:00.000Z', 69.8, 83.2, 5.4, 1.8, 'RHH', 60),
        makeHistoricalSwing('m1-4', 4, '2026-11-03T17:23:00.000Z', 70.9, 85.8, 16.4, 9.1, 'RHH', 60),
        makeHistoricalSwing('m1-5', 5, '2026-11-03T17:26:00.000Z', 70.4, 84.6, 11.2, 6.0, 'RHH', 60),
      ],
    },
    {
      id: 'sess-maya-2',
      profileId: maya.id,
      startedAtIso: '2026-11-12T17:30:00.000Z',
      endedAtIso: '2026-11-12T18:05:00.000Z',
      label: 'Attack Angle Drill',
      teeLocation: 'Inside',
      fps: 120,
      ignoredEventsCount: 9,
      swings: [
        makeHistoricalSwing('m2-1', 1, '2026-11-12T17:32:00.000Z', 71.5, 85.9, 14.2, 8.5, 'RHH', 120),
        makeHistoricalSwing('m2-2', 2, '2026-11-12T17:35:00.000Z', 72.4, 87.8, 18.1, 10.4, 'RHH', 120),
        makeHistoricalSwing('m2-3', 3, '2026-11-12T17:38:00.000Z', 72.9, 88.6, 21.0, 11.8, 'RHH', 120),
        makeHistoricalSwing('m2-4', 4, '2026-11-12T17:41:00.000Z', 71.8, 86.2, 12.6, 7.9, 'RHH', 120),
        makeHistoricalSwing('m2-5', 5, '2026-11-12T17:44:00.000Z', 73.1, 89.2, 17.5, 10.1, 'RHH', 120),
      ],
    },
    {
      id: 'sess-maya-3',
      profileId: maya.id,
      startedAtIso: '2026-11-21T16:40:00.000Z',
      endedAtIso: '2026-11-21T17:10:00.000Z',
      label: 'High-Intent Cage Work',
      teeLocation: 'Middle',
      fps: 120,
      ignoredEventsCount: 14,
      swings: [
        makeHistoricalSwing('m3-1', 1, '2026-11-21T16:42:00.000Z', 73.2, 88.8, 15.0, 9.2, 'RHH', 120),
        makeHistoricalSwing('m3-2', 2, '2026-11-21T16:45:00.000Z', 74.1, 90.4, 17.8, 10.6, 'RHH', 120),
        makeHistoricalSwing('m3-3', 3, '2026-11-21T16:48:00.000Z', 74.8, 91.9, 19.4, 11.2, 'RHH', 120),
        makeHistoricalSwing('m3-4', 4, '2026-11-21T16:51:00.000Z', 73.6, 89.0, 26.2, 13.5, 'RHH', 120),
        makeHistoricalSwing('m3-5', 5, '2026-11-21T16:54:00.000Z', 75.0, 92.3, 16.9, 10.4, 'RHH', 120),
      ],
    },
    {
      id: 'sess-maya-active',
      profileId: maya.id,
      startedAtIso: '2026-11-28T16:20:00.000Z',
      endedAtIso: null,
      label: 'Live Cage Session',
      teeLocation: 'Middle',
      fps: 120,
      ignoredEventsCount: 4,
      swings: [
        makeHistoricalSwing('m4-1', 1, '2026-11-28T16:22:00.000Z', 73.8, 89.7, 14.8, 9.4, 'RHH', 120),
        makeHistoricalSwing('m4-2', 2, '2026-11-28T16:24:00.000Z', 74.9, 91.8, 18.2, 11.1, 'RHH', 120),
        makeHistoricalSwing('m4-3', 3, '2026-11-28T16:26:00.000Z', 72.6, 86.1, 4.6, -1.8, 'RHH', 120),
        makeHistoricalSwing('m4-4', 4, '2026-11-28T16:29:00.000Z', 75.4, 93.1, 17.1, 10.8, 'RHH', 120),
      ],
    },
    {
      id: 'sess-devon-1',
      profileId: devon.id,
      startedAtIso: '2026-11-15T19:00:00.000Z',
      endedAtIso: '2026-11-15T19:35:00.000Z',
      label: 'Opposite Field Tee',
      teeLocation: 'Outside',
      fps: 120,
      ignoredEventsCount: 8,
      swings: [
        makeHistoricalSwing('d1-1', 1, '2026-11-15T19:04:00.000Z', 77.2, 93.4, 15.2, 9.8, 'LHH', 120),
        makeHistoricalSwing('d1-2', 2, '2026-11-15T19:07:00.000Z', 78.4, 95.8, 19.6, 11.4, 'LHH', 120),
        makeHistoricalSwing('d1-3', 3, '2026-11-15T19:10:00.000Z', 77.9, 94.7, 22.4, 12.1, 'LHH', 120),
      ],
    },
    {
      id: 'sess-devon-2',
      profileId: devon.id,
      startedAtIso: '2026-11-25T19:10:00.000Z',
      endedAtIso: '2026-11-25T19:45:00.000Z',
      label: 'Middle-In Barrel Work',
      teeLocation: 'Inside',
      fps: 240,
      ignoredEventsCount: 6,
      swings: [
        makeHistoricalSwing('d2-1', 1, '2026-11-25T19:12:00.000Z', 78.9, 96.4, 16.5, 10.5, 'LHH', 240),
        makeHistoricalSwing('d2-2', 2, '2026-11-25T19:16:00.000Z', 79.6, 98.1, 18.8, 11.2, 'LHH', 240),
        makeHistoricalSwing('d2-3', 3, '2026-11-25T19:19:00.000Z', 79.1, 97.2, 24.1, 12.9, 'LHH', 240),
      ],
    },
  ];

  return {
    profiles: [maya, devon],
    activeProfileId: maya.id,
    sessions,
    activeSessionId: 'sess-maya-active',
    calibration: DEFAULT_CALIBRATION,
    calibrationPresets: DEFAULT_CALIBRATION_PRESETS.map((p) => ({ ...p, teePoint: { ...p.teePoint } })),
    captureSettings: { ...DEFAULT_CAPTURE_SETTINGS },
  };
}

export function loadPersistedState(): PersistedAppState {
  if (typeof window === 'undefined') return createSeedState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createSeedState();
    const parsed = JSON.parse(raw) as Partial<PersistedAppState>;
    if (!parsed || !Array.isArray(parsed.profiles) || parsed.profiles.length === 0) {
      return createSeedState();
    }
    const seed = createSeedState();
    return {
      profiles: parsed.profiles,
      activeProfileId: parsed.activeProfileId ?? parsed.profiles[0].id,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : seed.sessions,
      activeSessionId: parsed.activeSessionId ?? seed.activeSessionId,
      calibration: parsed.calibration ?? DEFAULT_CALIBRATION,
      calibrationPresets:
        Array.isArray(parsed.calibrationPresets) && parsed.calibrationPresets.length > 0
          ? parsed.calibrationPresets
          : seed.calibrationPresets,
      captureSettings: {
        ...DEFAULT_CAPTURE_SETTINGS,
        ...(parsed.captureSettings ?? {}),
      },
    };
  } catch {
    return createSeedState();
  }
}

/**
 * Saves profiles, calibration, and session telemetry to localStorage.
 * Strips heavy raw JPEG frame arrays before serializing so localStorage never overflows 5MB quota
 * (the active in-memory clips keep all frames, and historical clips reconstruct smoothly on demand).
 */
export function savePersistedState(state: PersistedAppState): void {
  if (typeof window === 'undefined') return;
  try {
    const compactSessions: HittingSession[] = state.sessions.map((session) => ({
      ...session,
      swings: session.swings.map((swing) => ({
        ...swing,
        storedFrameCount:
          swing.frames.length > 0 ? swing.frames.length : swing.storedFrameCount ?? 0,
        frames: [],
      })),
    }));
    const payload: PersistedAppState = {
      ...state,
      sessions: compactSessions,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota exceptions gracefully
  }
}
