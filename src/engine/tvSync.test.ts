import test from 'node:test';
import assert from 'node:assert/strict';
import type { CapturedFrame, PlayerProfile, SwingClip } from '../types/baseball';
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
    bats: 'RHH',
    ageGroup: 'High School',
    batSpec: '33" / 30 oz BBCOR',
    heightLabel: `5'10"`,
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
