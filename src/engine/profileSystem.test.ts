import test from 'node:test';
import assert from 'node:assert/strict';
import type { PlayerProfile, SwingClip } from '../types/baseball';
import { applyProfileToCalibration } from './physics';
import {
  computeDerbyStandings,
  computePersonalRecords,
  computeSessionSummary,
  formatBatSpec,
} from './analytics';
import {
  DEFAULT_CALIBRATION,
  DEFAULT_CAPTURE_SETTINGS,
  exportFullBackupJson,
  migratePersistedState,
  parseFullBackupJson,
  reassignSwingBetweenProfiles,
  type PersistedAppState,
} from '../store/storage';

function makeClip(params: {
  id: string;
  swingNumber: number;
  timestampIso: string;
  ev: number;
  bat: number;
  la: number;
  dist: number;
  sweetSpot: boolean;
  profileId?: string;
}): SwingClip {
  return {
    id: params.id,
    swingNumber: params.swingNumber,
    timestampIso: params.timestampIso,
    handedness: 'RHH',
    launchDirection: 'right',
    teePoint: { x: 0.48, y: 0.56 },
    contactFrameIndex: 13,
    frames: [],
    barrelTrail: [],
    ballTrail: [],
    profileId: params.profileId,
    metrics: {
      batSpeedMph: params.bat,
      batSpeedErrorMph: 1.2,
      exitVelocityMph: params.ev,
      exitVelocityErrorMph: 1.4,
      launchAngleDeg: params.la,
      attackAngleDeg: 9.5,
      smashFactor: Math.round((params.ev / params.bat) * 100) / 100,
      estimatedDistanceFt: params.dist,
      battedBallType: params.la >= 10 && params.la <= 25 ? 'Line Drive' : 'Ground Ball',
      isSweetSpot: params.sweetSpot,
      contactQualityScore: 85,
      capturedFps: 120,
      motionBlurCompensated: false,
      measurementConfidence: 'high',
    },
  };
}

function makeProfile(overrides: Partial<PlayerProfile> & { id: string; name: string }): PlayerProfile {
  return {
    jerseyNumber: '12',
    accentColor: '#F59E0B',
    handedness: 'R',
    bats: 'RHH',
    ballType: 'baseball',
    ageDivision: '12U',
    batSpec: { lengthIn: 31, weightOz: 21 },
    targetLaunchAngle: { min: 8, max: 22 },
    personalRecords: {
      maxExitVelo: 0,
      maxBatSpeed: 0,
      maxDistance: 0,
      bestBarrelStreak: 0,
    },
    createdAtIso: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

test('applyProfileToCalibration updates ball diameter, mass, drag, color gate, handedness, and launch direction immediately', () => {
  const rhBaseball = makeProfile({
    id: 'p-baseball',
    name: 'Alex',
    jerseyNumber: '12',
    accentColor: '#F59E0B',
    handedness: 'R',
    bats: 'RHH',
    ballType: 'baseball',
  });

  const lhSoftball11 = makeProfile({
    id: 'p-sb11',
    name: 'Mia',
    jerseyNumber: '7',
    accentColor: '#38BDF8',
    handedness: 'L',
    bats: 'LHH',
    ballType: 'softball_11',
  });

  const sb12Switch = makeProfile({
    id: 'p-sb12',
    name: 'Sam',
    jerseyNumber: '22',
    accentColor: '#10B981',
    handedness: 'S',
    bats: 'RHH',
    ballType: 'softball_12',
  });

  const calBase = applyProfileToCalibration(DEFAULT_CALIBRATION, rhBaseball);
  assert.equal(calBase.handedness, 'RHH');
  assert.equal(calBase.launchDirection, 'right');
  assert.equal(calBase.ballType, 'baseball');
  assert.equal(calBase.ballDiameterM, 0.0737);
  assert.equal(calBase.ballMassKg, 0.145);
  assert.equal(calBase.dragCoefficient, 0.34);
  assert.equal(calBase.ballColorMode, 'white');

  const calSb11 = applyProfileToCalibration(calBase, lhSoftball11);
  assert.equal(calSb11.handedness, 'LHH');
  assert.equal(calSb11.launchDirection, 'left');
  assert.equal(calSb11.ballType, 'softball_11');
  assert.equal(calSb11.ballDiameterM, 0.0889);
  assert.equal(calSb11.ballMassKg, 0.167);
  assert.equal(calSb11.dragCoefficient, 0.4);
  assert.equal(calSb11.ballColorMode, 'yellow');

  // Switch hitter toggles seamlessly to left side while keeping 12" softball physics
  const calSb12Left = applyProfileToCalibration(calSb11, sb12Switch, 'LHH');
  assert.equal(calSb12Left.handedness, 'LHH');
  assert.equal(calSb12Left.launchDirection, 'left');
  assert.equal(calSb12Left.ballType, 'softball_12');
  assert.equal(calSb12Left.ballDiameterM, 0.0965);
  assert.equal(calSb12Left.ballMassKg, 0.191);
  assert.equal(calSb12Left.dragCoefficient, 0.42);
  assert.equal(calSb12Left.ballColorMode, 'yellow');
});

test('migratePersistedState preserves legacy profiles and historical swings while deriving personalRecords', () => {
  const legacyState = {
    profiles: [
      {
        id: 'legacy-1',
        name: 'Jordan Legacy',
        bats: 'LHH',
        ageGroup: 'Youth (10-12U)',
        batSpec: '30" / 20 oz (-10)',
        heightLabel: `4'11"`,
        createdAtIso: '2026-09-01T10:00:00.000Z',
      },
    ],
    activeProfileId: 'legacy-1',
    sessions: [
      {
        id: 'sess-legacy',
        profileId: 'legacy-1',
        startedAtIso: '2026-09-02T10:00:00.000Z',
        endedAtIso: '2026-09-02T10:30:00.000Z',
        label: 'Legacy Session',
        teeLocation: 'Middle',
        fps: 120,
        ignoredEventsCount: 2,
        swings: [
          makeClip({
            id: 'l-1',
            swingNumber: 1,
            timestampIso: '2026-09-02T10:01:00.000Z',
            ev: 64.5,
            bat: 53.0,
            la: 14.0,
            dist: 190,
            sweetSpot: true,
          }),
          makeClip({
            id: 'l-2',
            swingNumber: 2,
            timestampIso: '2026-09-02T10:02:00.000Z',
            ev: 69.2,
            bat: 56.1,
            la: 16.5,
            dist: 215,
            sweetSpot: true,
          }),
        ],
      },
    ],
    activeSessionId: 'sess-legacy',
    calibration: {
      teePoint: { x: 0.48, y: 0.56 },
      cameraDistanceM: 2.5,
      pixelsPerMeter: 195,
      handedness: 'LHH',
      fps: 120,
      launchDirection: 'left',
      ballDiameterM: 0.0735,
    },
  };

  const migrated = migratePersistedState(legacyState);
  assert.equal(migrated.profiles.length, 1);
  const p = migrated.profiles[0];
  assert.equal(p.handedness, 'L');
  assert.equal(p.ballType, 'baseball');
  assert.equal(p.ageDivision, '12U');
  assert.deepEqual(p.batSpec, { lengthIn: 30, weightOz: 20 });
  assert.equal(formatBatSpec(p), '30" / 20 oz');
  assert.deepEqual(p.targetLaunchAngle, { min: 8, max: 22 });
  assert.equal(p.personalRecords.maxExitVelo, 69.2);
  assert.equal(p.personalRecords.maxBatSpeed, 56.1);
  assert.equal(p.personalRecords.maxDistance, 215);
  assert.equal(p.personalRecords.bestBarrelStreak, 2);
  assert.equal(migrated.sessions[0].swings.length, 2);
  assert.equal(migrated.sessions[0].swings[0].profileId, 'legacy-1');
  assert.equal(migrated.calibration.ballType, 'baseball');
  assert.equal(migrated.calibration.ballColorMode, 'white');
});

test('reassignSwingBetweenProfiles moves a swing and recalculates both kids PRs and averages accurately', () => {
  const kidA = makeProfile({ id: 'kid-a', name: 'Kid A', jerseyNumber: '1' });
  const kidB = makeProfile({
    id: 'kid-b',
    name: 'Kid B',
    jerseyNumber: '2',
    handedness: 'L',
    bats: 'LHH',
    ballType: 'softball_11',
  });

  const aSwings = [
    makeClip({
      id: 'a-1',
      swingNumber: 1,
      timestampIso: '2026-12-01T10:01:00.000Z',
      ev: 60,
      bat: 50,
      la: 15,
      dist: 175,
      sweetSpot: true,
      profileId: 'kid-a',
    }),
    makeClip({
      id: 'a-2-wrong-kid',
      swingNumber: 2,
      timestampIso: '2026-12-01T10:02:00.000Z',
      ev: 88,
      bat: 70,
      la: 18,
      dist: 295,
      sweetSpot: true,
      profileId: 'kid-a',
    }),
  ];
  const bSwings = [
    makeClip({
      id: 'b-1',
      swingNumber: 1,
      timestampIso: '2026-12-01T10:00:00.000Z',
      ev: 52,
      bat: 44,
      la: 4,
      dist: 110,
      sweetSpot: false,
      profileId: 'kid-b',
    }),
  ];

  const initial: PersistedAppState = {
    profiles: [
      { ...kidA, personalRecords: computePersonalRecords(aSwings) },
      { ...kidB, personalRecords: computePersonalRecords(bSwings) },
    ],
    activeProfileId: 'kid-a',
    sessions: [
      {
        id: 'sess-a',
        profileId: 'kid-a',
        startedAtIso: '2026-12-01T10:00:00.000Z',
        endedAtIso: null,
        label: 'A Session',
        teeLocation: 'Middle',
        fps: 120,
        swings: aSwings,
        ignoredEventsCount: 0,
      },
      {
        id: 'sess-b',
        profileId: 'kid-b',
        startedAtIso: '2026-12-01T10:00:00.000Z',
        endedAtIso: null,
        label: 'B Session',
        teeLocation: 'Middle',
        fps: 120,
        swings: bSwings,
        ignoredEventsCount: 0,
      },
    ],
    activeSessionId: 'sess-a',
    calibration: DEFAULT_CALIBRATION,
    calibrationPresets: [],
    captureSettings: DEFAULT_CAPTURE_SETTINGS,
  };

  assert.equal(initial.profiles[0].personalRecords.maxExitVelo, 88);
  assert.equal(initial.profiles[1].personalRecords.maxExitVelo, 52);

  const updated = reassignSwingBetweenProfiles(initial, 'a-2-wrong-kid', 'kid-b');
  const nextA = updated.profiles.find((p) => p.id === 'kid-a')!;
  const nextB = updated.profiles.find((p) => p.id === 'kid-b')!;
  const nextSessA = updated.sessions.find((s) => s.id === 'sess-a')!;
  const nextSessB = updated.sessions.find((s) => s.id === 'sess-b')!;

  assert.equal(nextSessA.swings.length, 1);
  assert.equal(nextSessA.swings[0].swingNumber, 1);
  assert.equal(nextSessB.swings.length, 2);
  assert.equal(nextSessB.swings[1].id, 'a-2-wrong-kid');
  assert.equal(nextSessB.swings[1].profileId, 'kid-b');
  assert.equal(nextSessB.swings[1].swingNumber, 2);

  // Kid A PRs drop back to 60 mph / 175 ft / streak 1
  assert.equal(nextA.personalRecords.maxExitVelo, 60);
  assert.equal(nextA.personalRecords.maxBatSpeed, 50);
  assert.equal(nextA.personalRecords.maxDistance, 175);
  assert.equal(nextA.personalRecords.bestBarrelStreak, 1);

  // Kid B PRs jump up to 88 mph / 295 ft / streak 1
  assert.equal(nextB.personalRecords.maxExitVelo, 88);
  assert.equal(nextB.personalRecords.maxBatSpeed, 70);
  assert.equal(nextB.personalRecords.maxDistance, 295);
  assert.equal(nextB.personalRecords.bestBarrelStreak, 1);

  // Session averages match accurately
  assert.equal(computeSessionSummary(nextSessA.swings).avgExitVeloMph, 60);
  assert.equal(computeSessionSummary(nextSessB.swings).avgExitVeloMph, 70);

  // Backup JSON export & restore round-trip cleanly
  const backupJson = exportFullBackupJson(updated);
  const restored = parseFullBackupJson(backupJson);
  assert.ok(restored !== null);
  assert.equal(restored.profiles.find((p) => p.id === 'kid-b')?.personalRecords.maxExitVelo, 88);
  assert.equal(parseFullBackupJson('not json'), null);
});

test('computeDerbyStandings scores age-fair vs raw accurately', () => {
  const younger = makeProfile({
    id: 'young',
    name: 'Younger',
    ageDivision: '8U', // benchmark 48 mph / 150 ft
    jerseyNumber: '4',
  });
  const older = makeProfile({
    id: 'older',
    name: 'Older',
    ageDivision: '14U+', // benchmark 82 mph / 310 ft
    jerseyNumber: '18',
  });

  const swingsByProfile: Record<string, SwingClip[]> = {
    young: [
      makeClip({
        id: 'y1',
        swingNumber: 1,
        timestampIso: '2026-12-01T10:00:00.000Z',
        ev: 52, // above 8U benchmark!
        bat: 45,
        la: 16,
        dist: 160,
        sweetSpot: true,
      }),
    ],
    older: [
      makeClip({
        id: 'o1',
        swingNumber: 1,
        timestampIso: '2026-12-01T10:00:00.000Z',
        ev: 74, // below 14U+ benchmark
        bat: 62,
        la: 15,
        dist: 245,
        sweetSpot: true,
      }),
    ],
  };

  const ageFair = computeDerbyStandings({
    profiles: [younger, older],
    swingsByProfile,
    swingsLimit: 5,
    scoring: 'age_fair',
  });
  assert.equal(ageFair[0].profileId, 'young');

  const raw = computeDerbyStandings({
    profiles: [younger, older],
    swingsByProfile,
    swingsLimit: 5,
    scoring: 'raw',
  });
  assert.equal(raw[0].profileId, 'older');
});
