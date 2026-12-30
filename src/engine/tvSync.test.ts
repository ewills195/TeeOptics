import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  CapturedFrame,
  PlayerProfile,
  SwingClip,
  TvSessionSnapshotPayload,
} from '../types/baseball';
import {
  buildPairingUrl,
  decodeClipBinary,
  encodeClipBinary,
  formatPairingCodeInput,
  formatProfileForTv,
  generatePairingCode,
  normalizePairingCode,
  PAIRING_ALPHABET,
  parsePairingCodeFromHash,
  prepareClipForTvTransfer,
  splitPairingCode,
  TvSyncSession,
} from './tvSync';

function makeSampleClip(frameCount: number, contactFrameIndex: number): SwingClip {
  const frames: CapturedFrame[] = Array.from({ length: frameCount }, (_, i) => ({
    dataUrl: `data:image/jpeg;base64,frame_${i}`,
    telemetry: {
      frameIndex: i,
      timestampMs: (i - contactFrameIndex) * 8,
      barrelTip: { x: 0.3 + i * 0.01, y: 0.6 },
      batKnob: null,
      ballPos: i >= contactFrameIndex ? { x: 0.5 + (i - contactFrameIndex) * 0.03, y: 0.5 } : { x: 0.5, y: 0.55 },
      instantBatSpeedMph: 74,
      instantBatAngleDeg: 10,
      teeEnergy: 0.1,
      batterBoxEnergy: 0.2,
    },
  }));

  return {
    id: 'clip-test-1',
    swingNumber: 7,
    timestampIso: '2026-12-28T20:00:00.000Z',
    handedness: 'RHH',
    launchDirection: 'right',
    teePoint: { x: 0.48, y: 0.56 },
    contactFrameIndex,
    frames,
    barrelTrail: [{ x: 0.35, y: 0.62 }, { x: 0.48, y: 0.56 }],
    ballTrail: [{ x: 0.48, y: 0.56 }, { x: 0.72, y: 0.42 }],
    sourceType: 'video',
    storedFrameCount: frameCount,
    metrics: {
      batSpeedMph: 74.2,
      batSpeedErrorMph: 1.2,
      exitVelocityMph: 91.5,
      exitVelocityErrorMph: 1.4,
      launchAngleDeg: 17.3,
      attackAngleDeg: 9.8,
      smashFactor: 1.23,
      estimatedDistanceFt: 312,
      battedBallType: 'Line Drive',
      isSweetSpot: true,
      contactQualityScore: 92,
      capturedFps: 120,
      motionBlurCompensated: false,
      measurementConfidence: 'high',
      rollingShutterCorrected: true,
      magnusLiftIncluded: true,
    },
  };
}

test('generatePairingCode produces unambiguous 8-char XXXX-XXXX codes from PAIRING_ALPHABET', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const code = generatePairingCode();
    assert.match(code, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    for (const ch of code.replace('-', '')) {
      assert.equal(PAIRING_ALPHABET.includes(ch), true, `Unexpected char: ${ch}`);
    }
    seen.add(code);
  }
  assert.ok(seen.size >= 38, 'Generated codes should have high entropy');
});

test('normalizePairingCode, formatPairingCodeInput, and splitPairingCode handle edge cases', () => {
  assert.equal(normalizePairingCode(' k7m4 9p2x '), 'K7M4-9P2X');
  assert.equal(normalizePairingCode('k7m49p2x'), 'K7M4-9P2X');
  // Ambiguous chars 0, 1, O, I should be rejected
  assert.equal(normalizePairingCode('0O1I-ABCD'), null);
  assert.equal(normalizePairingCode('SHORT'), null);
  assert.equal(normalizePairingCode('TOOLONG-999'), null);

  assert.equal(formatPairingCodeInput('k7m0o4-9p1i2xzz'), 'K7M4-9P2X');

  const split = splitPairingCode('K7M4-9P2X');
  assert.equal(split.roomId, 'cage-K7M4');
  assert.equal(split.password, '9P2X:K7M4');
  assert.throws(() => splitPairingCode('BAD'));
});

test('buildPairingUrl stores pairing code exclusively in URL fragment (#pair=) and parses cleanly', () => {
  const built = buildPairingUrl('https://ewills195.github.io/TeeOptics/?mode=tv', 'k7m4-9p2x');
  assert.equal(built, 'https://ewills195.github.io/TeeOptics/#pair=K7M4-9P2X');
  const parsedUrl = new URL(built);
  assert.equal(parsedUrl.search, '');
  assert.equal(parsePairingCodeFromHash(parsedUrl.hash), 'K7M4-9P2X');
  assert.equal(parsePairingCodeFromHash('#other=1&pair=k7m49p2x'), 'K7M4-9P2X');
  assert.equal(parsePairingCodeFromHash('#pair=INVALID!'), null);
  assert.equal(parsePairingCodeFromHash(''), null);
});

test('formatProfileForTv masks player name to initials when enabled', () => {
  const profile: PlayerProfile = {
    id: 'p1',
    name: 'Maya Reyes',
    jerseyNumber: '12',
    accentColor: '#F59E0B',
    handedness: 'R',
    bats: 'RHH',
    ballType: 'baseball',
    ageDivision: '12U',
    ageGroup: 'High School',
    batSpec: { lengthIn: 31, weightOz: 21 },
    batSpecLabel: '31" / 21 oz (-10)',
    heightLabel: `5'2"`,
    targetLaunchAngle: { min: 8, max: 22 },
    personalRecords: {
      maxExitVelo: 76.1,
      maxBatSpeed: 62.4,
      maxDistance: 242,
      bestBarrelStreak: 3,
    },
    createdAtIso: '2026-10-25T16:00:00.000Z',
  };
  assert.equal(formatProfileForTv(profile, false), 'Maya Reyes');
  assert.equal(formatProfileForTv(profile, true), 'M.R.');
});

test('prepareClipForTvTransfer strips frames when disabled and preserves contact frame when subsampling', () => {
  const clip = makeSampleClip(60, 27);

  const metricsOnly = prepareClipForTvTransfer(clip, false, 32);
  assert.equal(metricsOnly.frames.length, 0);
  assert.equal(metricsOnly.storedFrameCount, 0);
  assert.equal(metricsOnly.metrics.exitVelocityMph, 91.5);

  const subsampled = prepareClipForTvTransfer(clip, true, 32);
  assert.equal(subsampled.frames.length, 32);
  assert.equal(subsampled.storedFrameCount, 32);
  // Contact frame timestampMs=0 must still exist at contactFrameIndex!
  const contactFrame = subsampled.frames[subsampled.contactFrameIndex];
  assert.ok(contactFrame, 'contactFrameIndex must be valid');
  assert.equal(contactFrame.telemetry.timestampMs, 0);
  // Endpoints preserved
  assert.equal(subsampled.frames[0].dataUrl, clip.frames[0].dataUrl);
  assert.equal(
    subsampled.frames[subsampled.frames.length - 1].dataUrl,
    clip.frames[clip.frames.length - 1].dataUrl,
  );
  // Re-indexed frameIndex values are sequential
  subsampled.frames.forEach((f, idx) => {
    assert.equal(f.telemetry.frameIndex, idx);
  });
});

test('encodeClipBinary and decodeClipBinary round-trip cleanly and reject malformed payloads', () => {
  const clip = makeSampleClip(6, 3);
  const bytes = encodeClipBinary(clip);
  const decoded = decodeClipBinary(bytes);
  assert.ok(decoded !== null);
  assert.equal(decoded.id, clip.id);
  assert.equal(decoded.metrics.exitVelocityMph, clip.metrics.exitVelocityMph);
  assert.equal(decoded.frames.length, 6);

  // Reject empty, garbage JSON, and structurally invalid objects without throwing
  assert.equal(decodeClipBinary(new Uint8Array(0)), null);
  assert.equal(decodeClipBinary(new TextEncoder().encode('{not valid json')), null);
  assert.equal(decodeClipBinary(new TextEncoder().encode('{"hello":"world"}')), null);
});

test('TvSyncSession broadcasts active-player switch, UP NEXT banner, and derby leaderboard payloads', async () => {
  const originalBC = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  const channels = new Map<string, Set<MockBroadcastChannel>>();

  class MockBroadcastChannel {
    public readonly name: string;
    public onmessage: ((ev: { data: unknown }) => void) | null = null;
    private closed = false;

    constructor(name: string) {
      this.name = name;
      let set = channels.get(name);
      if (!set) {
        set = new Set();
        channels.set(name, set);
      }
      set.add(this);
    }

    public postMessage(data: unknown): void {
      if (this.closed) return;
      const peers = channels.get(this.name);
      if (!peers) return;
      for (const peer of peers) {
        if (peer !== this && !peer.closed) {
          peer.onmessage?.({ data });
        }
      }
    }

    public close(): void {
      this.closed = true;
      channels.get(this.name)?.delete(this);
    }
  }

  (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = MockBroadcastChannel;

  const receivedSnapshots: TvSessionSnapshotPayload[] = [];
  const code = 'K7M4-9P2X';

  const tv = new TvSyncSession('tv', code, {
    onSession: (snap) => {
      receivedSnapshots.push(snap);
    },
  });
  const phone = new TvSyncSession('phone', code);

  try {
    await tv.connect();
    await phone.connect();

    const expiresAtMs = Date.now() + 5000;
    const switchSnapshot: TvSessionSnapshotPayload = {
      profileLabel: 'Devon Brooks',
      bats: 'LHH',
      batSpec: '30" / 19 oz',
      sessionLabel: 'Sibling Rotation',
      teeLocation: 'Middle',
      summary: {
        swingCount: 5,
        avgExitVeloMph: 60.5,
        peakExitVeloMph: 62.1,
        avgBatSpeedMph: 50.8,
        peakBatSpeedMph: 51.6,
        avgLaunchAngleDeg: 18.2,
        avgAttackAngleDeg: 11.1,
        avgSmashFactor: 1.19,
        sweetSpotPct: 80,
        exitVeloStdDev: 1.4,
        battedBallCounts: {
          'Ground Ball': 0,
          'Line Drive': 4,
          'Fly Ball': 1,
          'Pop Up': 0,
        },
        earlyAvgExitVelo: 59.8,
        lateAvgExitVelo: 61.2,
        exitVeloDeltaEarlyToLate: 1.4,
        launchAngleDeltaEarlyToLate: 1.2,
        insights: [],
      },
      recentExitVelos: [58.7, 60.4, 62.1],
      overlays: {
        showBatPath: true,
        showLaunchVector: true,
        showAttackAngle: true,
        showMetricsHud: true,
        showTripodGrid: true,
      },
      latestClipId: 'clip-d2',
      updatedAtMs: Date.now(),
      activeProfileId: 'profile-devon',
      jerseyNumber: '7',
      accentColor: '#38BDF8',
      ballType: 'softball_11',
      ageDivision: '10U',
      personalRecords: {
        maxExitVelo: 62.1,
        maxBatSpeed: 51.6,
        maxDistance: 175,
        bestBarrelStreak: 4,
      },
      cageMode: 'derby',
      upNextBanner: {
        nextProfileId: 'profile-devon',
        nextPlayerName: 'Devon',
        nextJerseyNumber: '7',
        nextAccentColor: '#38BDF8',
        previousPlayerName: 'Maya',
        swingsCompleted: 5,
        swingsPerTurn: 5,
        expiresAtMs,
      },
      derbyLeaderboard: [
        {
          profileId: 'profile-devon',
          name: 'Devon',
          jerseyNumber: '7',
          accentColor: '#38BDF8',
          ageDivision: '10U',
          swingsTaken: 5,
          swingsLimit: 5,
          barrels: 4,
          maxExitVeloMph: 62.1,
          maxDistanceFt: 175,
          points: 465.2,
        },
      ],
    };

    await phone.sendSession(switchSnapshot);

    assert.equal(receivedSnapshots.length, 1);
    const rx = receivedSnapshots[0];
    assert.equal(rx.activeProfileId, 'profile-devon');
    assert.equal(rx.jerseyNumber, '7');
    assert.equal(rx.accentColor, '#38BDF8');
    assert.equal(rx.ballType, 'softball_11');
    assert.equal(rx.ageDivision, '10U');
    assert.equal(rx.personalRecords?.maxExitVelo, 62.1);
    assert.equal(rx.cageMode, 'derby');
    assert.equal(rx.upNextBanner?.nextPlayerName, 'Devon');
    assert.equal(rx.upNextBanner?.nextJerseyNumber, '7');
    assert.equal(rx.upNextBanner?.swingsPerTurn, 5);
    assert.equal(rx.upNextBanner?.expiresAtMs, expiresAtMs);
    assert.equal(rx.derbyLeaderboard?.length, 1);
    assert.equal(rx.derbyLeaderboard?.[0].points, 465.2);
  } finally {
    await phone.disconnect();
    await tv.disconnect();
    (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = originalBC;
  }
});
