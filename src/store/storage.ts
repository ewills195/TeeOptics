import type {
  AgeDivision,
  BallType,
  BatSpec,
  CalibrationConfig,
  CalibrationPreset,
  CaptureSessionSettings,
  Handedness,
  HittingSession,
  PlayerProfile,
  ProfileHandedness,
  SwingClip,
  TargetLaunchAngleRange,
} from '../types/baseball';
import {
  applyProfileToCalibration,
  BALL_TYPE_PRESETS,
  classifyBattedBall,
  computeSmashFactor,
  estimateCarryDistanceFt,
  estimatePpmFromTripodDistance,
  isSweetSpotContact,
} from '../engine/physics';
import { recomputeAllProfileRecords } from '../engine/analytics';

const STORAGE_KEY = 'teeoptics_state_v1';

export const PROFILE_ACCENT_COLORS = [
  '#F59E0B',
  '#38BDF8',
  '#10B981',
  '#F43F5E',
  '#A855F7',
  '#FB923C',
  '#22D3EE',
  '#84CC16',
] as const;

export const DEFAULT_TARGET_LAUNCH_ANGLE: TargetLaunchAngleRange = {
  min: 8,
  max: 22,
};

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
  ballType: 'baseball',
  ballDiameterM: BALL_TYPE_PRESETS.baseball.diameterM,
  ballMassKg: BALL_TYPE_PRESETS.baseball.massKg,
  dragCoefficient: BALL_TYPE_PRESETS.baseball.dragCoefficient,
  ballColorMode: BALL_TYPE_PRESETS.baseball.ballColorMode,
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
  handedness: Handedness,
  fps = 120,
  profileId?: string,
  ballType: BallType = 'baseball',
): SwingClip {
  const smashFactor = computeSmashFactor(exitVelocityMph, batSpeedMph);
  const battedBallType = classifyBattedBall(launchAngleDeg);
  const sweetSpot = isSweetSpotContact(launchAngleDeg, smashFactor);
  const launchDirection = handedness === 'RHH' ? 'right' : 'left';
  const dir = launchDirection === 'right' ? 1 : -1;
  const rad = (launchAngleDeg * Math.PI) / 180;
  const preset = BALL_TYPE_PRESETS[ballType];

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
    profileId,
    ballType,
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
      estimatedDistanceFt: estimateCarryDistanceFt(exitVelocityMph, launchAngleDeg, {
        ballDiameterM: preset.diameterM,
        ballMassKg: preset.massKg,
        dragCoefficient: preset.dragCoefficient,
      }),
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

function parseLegacyBatSpec(raw: unknown): { batSpec?: BatSpec; batSpecLabel?: string } {
  if (raw && typeof raw === 'object') {
    const obj = raw as { lengthIn?: unknown; weightOz?: unknown };
    const lengthIn = typeof obj.lengthIn === 'number' && Number.isFinite(obj.lengthIn) ? obj.lengthIn : undefined;
    const weightOz = typeof obj.weightOz === 'number' && Number.isFinite(obj.weightOz) ? obj.weightOz : undefined;
    if (lengthIn && weightOz && lengthIn > 0 && weightOz > 0) {
      return {
        batSpec: { lengthIn, weightOz },
        batSpecLabel: `${lengthIn}" / ${weightOz} oz`,
      };
    }
    return {};
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const label = raw.trim();
    const match = /(\d+(?:\.\d+)?)\s*(?:"|in)?\s*\/\s*(\d+(?:\.\d+)?)\s*oz/i.exec(label);
    if (match) {
      const lengthIn = Number(match[1]);
      const weightOz = Number(match[2]);
      if (Number.isFinite(lengthIn) && Number.isFinite(weightOz) && lengthIn > 0 && weightOz > 0) {
        return { batSpec: { lengthIn, weightOz }, batSpecLabel: label };
      }
    }
    return { batSpecLabel: label };
  }
  return {};
}

function mapLegacyAgeDivision(raw: Record<string, unknown>): AgeDivision {
  const div = raw.ageDivision;
  if (div === '6U' || div === '8U' || div === '10U' || div === '12U' || div === '14U+') {
    return div;
  }
  const ageGroup = raw.ageGroup;
  if (ageGroup === 'Youth (10-12U)') return '12U';
  if (ageGroup === 'High School' || ageGroup === 'Collegiate' || ageGroup === 'Adult / Pro') {
    return '14U+';
  }
  return '12U';
}

function normalizeProfile(raw: unknown, index: number): PlayerProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `profile-migrated-${index + 1}`;
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : `Player ${index + 1}`;

  const rawHand = r.handedness;
  const rawBats = r.bats;
  let handedness: ProfileHandedness = 'R';
  if (rawHand === 'R' || rawHand === 'L' || rawHand === 'S') {
    handedness = rawHand;
  } else if (rawBats === 'LHH') {
    handedness = 'L';
  } else {
    handedness = 'R';
  }

  const bats: Handedness =
    handedness === 'L'
      ? 'LHH'
      : handedness === 'R'
        ? 'RHH'
        : rawBats === 'LHH'
          ? 'LHH'
          : 'RHH';

  const ballType: BallType =
    r.ballType === 'softball_11' || r.ballType === 'softball_12' || r.ballType === 'baseball'
      ? r.ballType
      : 'baseball';

  const jerseyNumber =
    typeof r.jerseyNumber === 'string' && r.jerseyNumber.trim()
      ? r.jerseyNumber.trim()
      : typeof r.jerseyNumber === 'number'
        ? String(r.jerseyNumber)
        : String(index + 1);

  const accentColor =
    typeof r.accentColor === 'string' && r.accentColor.trim()
      ? r.accentColor.trim()
      : PROFILE_ACCENT_COLORS[index % PROFILE_ACCENT_COLORS.length];

  const { batSpec, batSpecLabel } = parseLegacyBatSpec(r.batSpec);
  const effectiveLabel =
    typeof r.batSpecLabel === 'string' && r.batSpecLabel.trim()
      ? r.batSpecLabel.trim()
      : batSpecLabel;

  const rawTargetLa = r.targetLaunchAngle as Partial<TargetLaunchAngleRange> | undefined;
  const targetLaunchAngle: TargetLaunchAngleRange =
    rawTargetLa &&
    typeof rawTargetLa.min === 'number' &&
    Number.isFinite(rawTargetLa.min) &&
    typeof rawTargetLa.max === 'number' &&
    Number.isFinite(rawTargetLa.max) &&
    rawTargetLa.min < rawTargetLa.max
      ? { min: rawTargetLa.min, max: rawTargetLa.max }
      : { ...DEFAULT_TARGET_LAUNCH_ANGLE };

  const ageGroup =
    r.ageGroup === 'Youth (10-12U)' ||
    r.ageGroup === 'High School' ||
    r.ageGroup === 'Collegiate' ||
    r.ageGroup === 'Adult / Pro'
      ? r.ageGroup
      : undefined;

  return {
    id,
    name,
    nickname: typeof r.nickname === 'string' && r.nickname.trim() ? r.nickname.trim() : undefined,
    jerseyNumber,
    accentColor,
    handedness,
    bats,
    ballType,
    ageDivision: mapLegacyAgeDivision(r),
    ageGroup,
    batSpec,
    batSpecLabel: effectiveLabel,
    heightLabel: typeof r.heightLabel === 'string' && r.heightLabel.trim() ? r.heightLabel.trim() : undefined,
    targetLaunchAngle,
    personalRecords: {
      maxExitVelo: 0,
      maxBatSpeed: 0,
      maxDistance: 0,
      bestBarrelStreak: 0,
    },
    createdAtIso: typeof r.createdAtIso === 'string' ? r.createdAtIso : new Date().toISOString(),
  };
}

export function migratePersistedState(raw: unknown): PersistedAppState {
  if (!raw || typeof raw !== 'object') return createSeedState();
  const obj = raw as Partial<PersistedAppState> & Record<string, unknown>;
  if (!Array.isArray(obj.profiles) || obj.profiles.length === 0) {
    return createSeedState();
  }

  const migratedProfiles = obj.profiles
    .map((p, idx) => normalizeProfile(p, idx))
    .filter((p): p is PlayerProfile => p !== null);

  if (migratedProfiles.length === 0) {
    return createSeedState();
  }

  const activeProfileId =
    typeof obj.activeProfileId === 'string' &&
    migratedProfiles.some((p) => p.id === obj.activeProfileId)
      ? obj.activeProfileId
      : migratedProfiles[0].id;

  const activeProfile =
    migratedProfiles.find((p) => p.id === activeProfileId) ?? migratedProfiles[0];

  const profileById = new Map(migratedProfiles.map((p) => [p.id, p]));
  const rawSessions = Array.isArray(obj.sessions) ? obj.sessions : [];
  const sessions: HittingSession[] = rawSessions
    .filter((s): s is HittingSession => Boolean(s && typeof s === 'object' && typeof s.id === 'string'))
    .map((s) => {
      const owner = profileById.get(s.profileId);
      const swings: SwingClip[] = Array.isArray(s.swings)
        ? s.swings.map((sw, idx) => ({
            ...sw,
            swingNumber: typeof sw.swingNumber === 'number' ? sw.swingNumber : idx + 1,
            profileId: sw.profileId ?? s.profileId,
            ballType: sw.ballType ?? owner?.ballType ?? 'baseball',
          }))
        : [];
      return {
        ...s,
        swings,
      };
    });

  const activeSessionId =
    typeof obj.activeSessionId === 'string' &&
    sessions.some((s) => s.id === obj.activeSessionId)
      ? obj.activeSessionId
      : sessions.find((s) => s.profileId === activeProfileId)?.id ?? '';

  const baseCalibration: CalibrationConfig =
    obj.calibration && typeof obj.calibration === 'object'
      ? { ...DEFAULT_CALIBRATION, ...obj.calibration }
      : { ...DEFAULT_CALIBRATION };

  const calibration =
    !obj.calibration?.ballType || !obj.calibration?.ballColorMode
      ? applyProfileToCalibration(baseCalibration, activeProfile)
      : baseCalibration;

  const profilesWithRecords = recomputeAllProfileRecords(migratedProfiles, sessions);

  const calibrationPresets =
    Array.isArray(obj.calibrationPresets) && obj.calibrationPresets.length > 0
      ? obj.calibrationPresets
      : DEFAULT_CALIBRATION_PRESETS.map((p) => ({ ...p, teePoint: { ...p.teePoint } }));

  const captureSettings: CaptureSessionSettings = {
    ...DEFAULT_CAPTURE_SETTINGS,
    ...(obj.captureSettings && typeof obj.captureSettings === 'object' ? obj.captureSettings : {}),
  };

  return {
    profiles: profilesWithRecords,
    activeProfileId,
    sessions,
    activeSessionId,
    calibration,
    calibrationPresets,
    captureSettings,
  };
}

export function createSeedState(): PersistedAppState {
  const maya: PlayerProfile = {
    id: 'profile-maya',
    name: 'Maya Reyes',
    jerseyNumber: '12',
    accentColor: PROFILE_ACCENT_COLORS[0],
    handedness: 'R',
    bats: 'RHH',
    ballType: 'baseball',
    ageDivision: '12U',
    ageGroup: 'Youth (10-12U)',
    batSpec: { lengthIn: 31, weightOz: 21 },
    batSpecLabel: '31" / 21 oz (-10)',
    heightLabel: `5'2"`,
    targetLaunchAngle: { ...DEFAULT_TARGET_LAUNCH_ANGLE },
    personalRecords: {
      maxExitVelo: 0,
      maxBatSpeed: 0,
      maxDistance: 0,
      bestBarrelStreak: 0,
    },
    createdAtIso: '2026-10-25T16:00:00.000Z',
  };

  const devon: PlayerProfile = {
    id: 'profile-devon',
    name: 'Devon Brooks',
    jerseyNumber: '7',
    accentColor: PROFILE_ACCENT_COLORS[1],
    handedness: 'L',
    bats: 'LHH',
    ballType: 'softball_11',
    ageDivision: '10U',
    ageGroup: 'Youth (10-12U)',
    batSpec: { lengthIn: 30, weightOz: 19 },
    batSpecLabel: '30" / 19 oz (-11)',
    heightLabel: `4'10"`,
    targetLaunchAngle: { ...DEFAULT_TARGET_LAUNCH_ANGLE },
    personalRecords: {
      maxExitVelo: 0,
      maxBatSpeed: 0,
      maxDistance: 0,
      bestBarrelStreak: 0,
    },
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
        makeHistoricalSwing('m1-1', 1, '2026-11-03T17:16:00.000Z', 56.2, 65.4, 8.2, 4.1, 'RHH', 60, maya.id, 'baseball'),
        makeHistoricalSwing('m1-2', 2, '2026-11-03T17:18:00.000Z', 57.1, 67.1, 13.5, 7.2, 'RHH', 60, maya.id, 'baseball'),
        makeHistoricalSwing('m1-3', 3, '2026-11-03T17:20:00.000Z', 56.8, 66.2, 5.4, 1.8, 'RHH', 60, maya.id, 'baseball'),
        makeHistoricalSwing('m1-4', 4, '2026-11-03T17:23:00.000Z', 57.9, 68.8, 16.4, 9.1, 'RHH', 60, maya.id, 'baseball'),
        makeHistoricalSwing('m1-5', 5, '2026-11-03T17:26:00.000Z', 57.4, 67.6, 11.2, 6.0, 'RHH', 60, maya.id, 'baseball'),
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
        makeHistoricalSwing('m2-1', 1, '2026-11-12T17:32:00.000Z', 58.5, 68.9, 14.2, 8.5, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m2-2', 2, '2026-11-12T17:35:00.000Z', 59.4, 70.8, 18.1, 10.4, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m2-3', 3, '2026-11-12T17:38:00.000Z', 59.9, 71.6, 21.0, 11.8, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m2-4', 4, '2026-11-12T17:41:00.000Z', 58.8, 69.2, 12.6, 7.9, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m2-5', 5, '2026-11-12T17:44:00.000Z', 60.1, 72.2, 17.5, 10.1, 'RHH', 120, maya.id, 'baseball'),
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
        makeHistoricalSwing('m3-1', 1, '2026-11-21T16:42:00.000Z', 60.2, 71.8, 15.0, 9.2, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m3-2', 2, '2026-11-21T16:45:00.000Z', 61.1, 73.4, 17.8, 10.6, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m3-3', 3, '2026-11-21T16:48:00.000Z', 61.8, 74.9, 19.4, 11.2, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m3-4', 4, '2026-11-21T16:51:00.000Z', 60.6, 72.0, 26.2, 13.5, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m3-5', 5, '2026-11-21T16:54:00.000Z', 62.0, 75.3, 16.9, 10.4, 'RHH', 120, maya.id, 'baseball'),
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
        makeHistoricalSwing('m4-1', 1, '2026-11-28T16:22:00.000Z', 60.8, 72.7, 14.8, 9.4, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m4-2', 2, '2026-11-28T16:24:00.000Z', 61.9, 74.8, 18.2, 11.1, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m4-3', 3, '2026-11-28T16:26:00.000Z', 59.6, 69.1, 4.6, -1.8, 'RHH', 120, maya.id, 'baseball'),
        makeHistoricalSwing('m4-4', 4, '2026-11-28T16:29:00.000Z', 62.4, 76.1, 17.1, 10.8, 'RHH', 120, maya.id, 'baseball'),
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
        makeHistoricalSwing('d1-1', 1, '2026-11-15T19:04:00.000Z', 49.2, 57.4, 15.2, 9.8, 'LHH', 120, devon.id, 'softball_11'),
        makeHistoricalSwing('d1-2', 2, '2026-11-15T19:07:00.000Z', 50.4, 59.8, 19.6, 11.4, 'LHH', 120, devon.id, 'softball_11'),
        makeHistoricalSwing('d1-3', 3, '2026-11-15T19:10:00.000Z', 49.9, 58.7, 22.4, 12.1, 'LHH', 120, devon.id, 'softball_11'),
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
        makeHistoricalSwing('d2-1', 1, '2026-11-25T19:12:00.000Z', 50.9, 60.4, 16.5, 10.5, 'LHH', 240, devon.id, 'softball_11'),
        makeHistoricalSwing('d2-2', 2, '2026-11-25T19:16:00.000Z', 51.6, 62.1, 18.8, 11.2, 'LHH', 240, devon.id, 'softball_11'),
        makeHistoricalSwing('d2-3', 3, '2026-11-25T19:19:00.000Z', 51.1, 61.2, 24.1, 12.9, 'LHH', 240, devon.id, 'softball_11'),
      ],
    },
  ];

  const profiles = recomputeAllProfileRecords([maya, devon], sessions);

  return {
    profiles,
    activeProfileId: maya.id,
    sessions,
    activeSessionId: 'sess-maya-active',
    calibration: applyProfileToCalibration(DEFAULT_CALIBRATION, profiles[0]),
    calibrationPresets: DEFAULT_CALIBRATION_PRESETS.map((p) => ({ ...p, teePoint: { ...p.teePoint } })),
    captureSettings: { ...DEFAULT_CAPTURE_SETTINGS },
  };
}

export function loadPersistedState(): PersistedAppState {
  if (typeof window === 'undefined') return createSeedState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createSeedState();
    const parsed: unknown = JSON.parse(raw);
    return migratePersistedState(parsed);
  } catch {
    return createSeedState();
  }
}

/**
 * Moves a captured swing from one hitter's session to another hitter's latest session,
 * renumbers both sessions' swings, and recomputes personalRecords for every profile.
 */
export function reassignSwingBetweenProfiles(
  state: PersistedAppState,
  clipId: string,
  targetProfileId: string,
): PersistedAppState {
  const targetProfile = state.profiles.find((p) => p.id === targetProfileId);
  if (!targetProfile) return state;

  const sourceSession = state.sessions.find((s) => s.swings.some((sw) => sw.id === clipId));
  if (!sourceSession || sourceSession.profileId === targetProfileId) {
    return state;
  }

  const clipToMove = sourceSession.swings.find((sw) => sw.id === clipId);
  if (!clipToMove) return state;

  // Remove clip from source session and renumber remaining swings cleanly
  let nextSessions = state.sessions.map((s) => {
    if (s.id !== sourceSession.id) return s;
    const remaining = s.swings
      .filter((sw) => sw.id !== clipId)
      .map((sw, idx) => ({ ...sw, swingNumber: idx + 1 }));
    return { ...s, swings: remaining };
  });

  // Find target profile's latest open session, else latest session, else create a new one
  const targetSessions = nextSessions.filter((s) => s.profileId === targetProfileId);
  const openTarget = targetSessions.slice().reverse().find((s) => !s.endedAtIso);
  const chosenTarget = openTarget ?? targetSessions[targetSessions.length - 1];

  const movedClip: SwingClip = {
    ...clipToMove,
    profileId: targetProfileId,
  };

  if (chosenTarget) {
    nextSessions = nextSessions.map((s) => {
      if (s.id !== chosenTarget.id) return s;
      const nextSwings = [
        ...s.swings,
        { ...movedClip, swingNumber: s.swings.length + 1 },
      ];
      return { ...s, swings: nextSwings };
    });
  } else {
    const freshSession: HittingSession = {
      id: `sess-${Date.now()}-reassigned`,
      profileId: targetProfileId,
      startedAtIso: clipToMove.timestampIso,
      endedAtIso: null,
      label: `${sourceSession.teeLocation} Tee Session`,
      teeLocation: sourceSession.teeLocation,
      fps: sourceSession.fps,
      swings: [{ ...movedClip, swingNumber: 1 }],
      ignoredEventsCount: 0,
    };
    nextSessions = [...nextSessions, freshSession];
  }

  const nextProfiles = recomputeAllProfileRecords(state.profiles, nextSessions);

  return {
    ...state,
    profiles: nextProfiles,
    sessions: nextSessions,
  };
}

function stripFramesForPersistence(state: PersistedAppState): PersistedAppState {
  const compactSessions: HittingSession[] = state.sessions.map((session) => ({
    ...session,
    swings: session.swings.map((swing) => ({
      ...swing,
      storedFrameCount:
        swing.frames.length > 0 ? swing.frames.length : swing.storedFrameCount ?? 0,
      frames: [],
    })),
  }));
  return {
    ...state,
    sessions: compactSessions,
  };
}

/**
 * Saves profiles, calibration, and session telemetry to localStorage.
 * Strips heavy raw JPEG frame arrays before serializing so localStorage never overflows 5MB quota
 * (the active in-memory clips keep all frames, and historical clips reconstruct smoothly on demand).
 */
export function savePersistedState(state: PersistedAppState): void {
  if (typeof window === 'undefined') return;
  try {
    const payload = stripFramesForPersistence(state);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota exceptions gracefully
  }
}

export function exportFullBackupJson(state: PersistedAppState): string {
  const compact = stripFramesForPersistence(state);
  return JSON.stringify(
    {
      version: 2,
      exportedAtIso: new Date().toISOString(),
      state: compact,
    },
    null,
    2,
  );
}

export function parseFullBackupJson(jsonText: string): PersistedAppState | null {
  try {
    const parsed: unknown = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as { version?: unknown; state?: unknown; profiles?: unknown };
    const candidate = obj.state && typeof obj.state === 'object' ? obj.state : parsed;
    const c = candidate as { profiles?: unknown };
    if (!Array.isArray(c.profiles) || c.profiles.length === 0) {
      return null;
    }
    return migratePersistedState(candidate);
  } catch {
    return null;
  }
}
