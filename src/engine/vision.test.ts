import test from 'node:test';
import assert from 'node:assert/strict';
import type { CalibrationConfig } from '../types/baseball';
import {
  buildSwingMetrics,
  computeScaleCalibrationPpm,
  correctRollingShutterTime,
  estimateCarryDistanceFt,
  fitParabolicBallTrajectory,
  REGULATION_BASEBALL_DIAMETER_M,
} from './physics';
import { TeeVisionTracker } from './visionTracker';
import { TeeActivityClassifier } from './activityClassifier';
import { probeMp4Buffer } from './slowMoDecoder';

const TEST_CONFIG: CalibrationConfig = {
  teePoint: { x: 0.35, y: 0.6 },
  cameraDistanceM: 2.5,
  pixelsPerMeter: 200,
  handedness: 'RHH',
  fps: 120,
  launchDirection: 'right',
  ballDiameterM: REGULATION_BASEBALL_DIAMETER_M,
  rollingShutterReadoutMs: 12,
};

function makeRgbaFrame(width: number, height: number, bgLuma = 40): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    buf[p] = bgLuma;
    buf[p + 1] = bgLuma;
    buf[p + 2] = bgLuma;
    buf[p + 3] = 255;
  }
  return buf;
}

function drawDisc(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  r = 242,
  g = 242,
  b = 242,
): void {
  const r2 = radius * radius;
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(height - 1, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(width - 1, Math.ceil(cx + radius)); x++) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) {
        const p = (y * width + x) * 4;
        buf[p] = r;
        buf[p + 1] = g;
        buf[p + 2] = b;
      }
    }
  }
}

function drawStreak(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  halfThickness: number,
  val = 235,
): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) * 2));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    drawDisc(buf, width, height, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, halfThickness, val, val, val);
  }
}

test('two-tap scale calibration computes exact pixels per meter from 30" tee stem', () => {
  // 30 inches = 0.762 m. If vertical span is 152.4 px on 360px height (dy = 152.4 / 360), ppm = 200 px/m.
  const ppm = computeScaleCalibrationPpm(
    { x: 0.48, y: 0.5 },
    { x: 0.48, y: 0.5 + 152.4 / 360 },
    30,
    640,
    360,
  );
  assert.ok(Math.abs(ppm - 200) < 0.2, `Expected ~200 px/m, got ${ppm}`);
});

test('parabolic fit with rolling-shutter correction recovers exact velocity and launch angle', () => {
  const ppm = 200;
  const readoutMs = 12;
  const speedMps = 40.23; // 90 mph
  const angleDeg = 22;
  const rad = (angleDeg * Math.PI) / 180;
  const vx = speedMps * Math.cos(rad);
  const vy = speedMps * Math.sin(rad);

  // Generate observations where each point's position reflects its true rolling-shutter sample time
  const samples = [0, 1 / 120, 2 / 120, 3 / 120, 4 / 120].map((frameT) => {
    // Solve fixed-point y for rolling shutter sampling time t_eff = frameT + y * readoutSec
    let yNorm = 0.65;
    for (let iter = 0; iter < 4; iter++) {
      const tEff = correctRollingShutterTime(frameT, yNorm, readoutMs) - correctRollingShutterTime(0, 0.65, readoutMs);
      const yM = vy * tEff - 0.5 * 9.81 * tEff * tEff;
      yNorm = 0.65 - (yM * ppm) / 360;
    }
    const tEff = correctRollingShutterTime(frameT, yNorm, readoutMs) - correctRollingShutterTime(0, 0.65, readoutMs);
    const xM = vx * tEff;
    return {
      x: 0.3 + (xM * ppm) / 640,
      y: yNorm,
      tSec: frameT,
    };
  });

  const fit = fitParabolicBallTrajectory({
    samples,
    fps: 120,
    pixelsPerMeter: ppm,
    launchDirection: 'right',
    frameWidthPx: 640,
    frameHeightPx: 360,
    rollingShutterMs: readoutMs,
  });

  assert.equal(fit.rollingShutterCorrected, true);
  assert.ok(Math.abs(fit.exitVelocityMph - 90) < 0.8, `Expected ~90 mph, got ${fit.exitVelocityMph}`);
  assert.ok(Math.abs(fit.launchAngleDeg - 22) < 0.8, `Expected ~22 deg, got ${fit.launchAngleDeg}`);
  assert.ok(fit.residualPx < 1.0, `Expected near-zero residual, got ${fit.residualPx}`);

  // Magnus lift carry for 95 mph @ 26 deg should produce realistic ~340-390 ft carry
  const carry = estimateCarryDistanceFt(95, 26);
  assert.ok(carry > 335 && carry < 410, `Expected realistic Magnus carry 335-410ft, got ${carry}ft`);
});

test('buildSwingMetrics reports unmeasured confidence instead of fabricating fallback numbers', () => {
  const empty = buildSwingMetrics({
    barrelPoints: [],
    ballPoints: [],
    fps: 60,
    pixelsPerMeter: 200,
    launchDirection: 'right',
  });
  assert.equal(empty.batSpeedMph, 0);
  assert.equal(empty.exitVelocityMph, 0);
  assert.equal(empty.measurementConfidence, 'unmeasured');
});

test('TeeVisionTracker suppresses 60/120Hz indoor LED flicker without false ball detections', () => {
  const tracker = new TeeVisionTracker(320, 180);
  const w = 320;
  const h = 180;
  const teeX = Math.round(TEST_CONFIG.teePoint.x * w);
  const teeY = Math.round(TEST_CONFIG.teePoint.y * h);

  // Alternate global room lighting intensity (simulating strong indoor LED flicker)
  const lumas = [70, 95, 68, 96, 70];
  let compensatedCount = 0;
  for (let i = 0; i < lumas.length; i++) {
    const frame = makeRgbaFrame(w, h, lumas[i]);
    drawDisc(frame, w, h, teeX, teeY, 6, 238, 238, 238);
    const res = tracker.analyzeRgbaBuffer(frame, w, h, TEST_CONFIG, i * 16.67);
    if (res.flickerCompensated) compensatedCount++;
    assert.equal(res.observation.teeBallPresent, true, `Frame ${i} should keep tee ball locked`);
    assert.equal(res.observation.forwardBallTrajectory, false, `Frame ${i} should not falsely trigger ball flight`);
  }
  assert.ok(compensatedCount >= 2, `Expected LED flicker compensation to activate, got ${compensatedCount}`);
});

test('TeeVisionTracker detects elongated motion-blurred ball streak in launch cone using real dt', () => {
  const tracker = new TeeVisionTracker(320, 180);
  const w = 320;
  const h = 180;
  const teeX = Math.round(TEST_CONFIG.teePoint.x * w);
  const teeY = Math.round(TEST_CONFIG.teePoint.y * h);

  // Frame 0 & 1: stationary ball on tee
  for (let i = 0; i < 2; i++) {
    const f = makeRgbaFrame(w, h, 35);
    drawDisc(f, w, h, teeX, teeY, 6, 240, 240, 240);
    const r = tracker.analyzeRgbaBuffer(f, w, h, TEST_CONFIG, i * 16.67);
    assert.equal(r.observation.teeBallPresent, true);
  }

  // Frame 2 (16.67ms later): ball leaves tee and forms an elongated ~20 deg upward streak in forward cone
  const fHit = makeRgbaFrame(w, h, 35);
  const sx1 = teeX + 36;
  const sy1 = teeY - 13;
  const sx2 = teeX + 64;
  const sy2 = teeY - 23;
  drawStreak(fHit, w, h, sx1, sy1, sx2, sy2, 4, 240);

  const hitRes = tracker.analyzeRgbaBuffer(fHit, w, h, TEST_CONFIG, 33.34);
  assert.equal(hitRes.observation.teeBallPresent, false);
  assert.equal(hitRes.observation.forwardBallTrajectory, true);
  assert.ok(hitRes.ballStreak !== null, 'Should detect elongated ball streak');
  assert.ok(hitRes.ballStreak!.aspectRatio > 1.8, `Expected aspectRatio > 1.8, got ${hitRes.ballStreak!.aspectRatio}`);
  assert.ok(
    Math.abs(hitRes.ballStreak!.angleDeg - 20) < 6,
    `Expected streak angle near 20 deg, got ${hitRes.ballStreak!.angleDeg}`,
  );
  assert.ok(
    hitRes.observation.ballExitSpeedMph > 55 && hitRes.observation.ballExitSpeedMph < 115,
    `Expected realistic exit speed, got ${hitRes.observation.ballExitSpeedMph}`,
  );
});

test('TeeActivityClassifier enforces 2.8s post-hit lockout before accepting another swing', () => {
  const clf = new TeeActivityClassifier(2800);
  let t = 0;
  // Arm tee
  for (let i = 0; i < 5; i++) {
    t += 16;
    clf.processFrame({
      timestampMs: t,
      teeBallPresent: true,
      teeMotionEnergy: 0.01,
      batterBoxMotionEnergy: 0.02,
      barrelSpeedMph: 0,
      ballExitSpeedMph: 0,
      forwardBallTrajectory: false,
    });
  }
  assert.equal(clf.isArmed(), true);

  // Trigger swing #1
  t += 16;
  clf.processFrame({
    timestampMs: t,
    teeBallPresent: true,
    teeMotionEnergy: 0.05,
    batterBoxMotionEnergy: 0.4,
    barrelSpeedMph: 74,
    ballExitSpeedMph: 0,
    forwardBallTrajectory: false,
  });
  t += 16;
  const hit1 = clf.processFrame({
    timestampMs: t,
    teeBallPresent: false,
    teeMotionEnergy: 0.45,
    batterBoxMotionEnergy: 0.45,
    barrelSpeedMph: 75,
    ballExitSpeedMph: 90,
    forwardBallTrajectory: true,
  });
  assert.equal(hit1.acceptedSwing, true);
  assert.ok((hit1.cooldownRemainingMs ?? 0) >= 2700);

  // 1.5s later is still inside 2.8s lockout -> must NOT arm or trigger
  const midLock = clf.processFrame({
    timestampMs: t + 1500,
    teeBallPresent: true,
    teeMotionEnergy: 0.01,
    batterBoxMotionEnergy: 0.02,
    barrelSpeedMph: 0,
    ballExitSpeedMph: 0,
    forwardBallTrajectory: false,
  });
  assert.ok((midLock.cooldownRemainingMs ?? 0) > 1000);
  assert.equal(clf.isArmed(), false);
});

// Helper to construct minimal valid ISO BMFF boxes for MP4 prober testing
function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

test('probeMp4Buffer detects 240fps Android Slow-Mo metadata inside a 30fps playback container', () => {
  // hdlr box ('vide')
  const hdlrPayload = new Uint8Array(24);
  hdlrPayload.set([0x76, 0x69, 0x64, 0x65], 8); // 'vide'
  const hdlr = makeBox('hdlr', hdlrPayload);

  // mdhd box: timescale = 90000, duration = 900000 (10s playback)
  const mdhdPayload = new Uint8Array(24);
  const mdhdView = new DataView(mdhdPayload.buffer);
  mdhdView.setUint32(12, 90000, false);
  mdhdView.setUint32(16, 900000, false);
  const mdhd = makeBox('mdhd', mdhdPayload);

  // stts box: 300 samples, delta = 3000 -> 90000/3000 = 30 fps playback
  const sttsPayload = new Uint8Array(16);
  const sttsView = new DataView(sttsPayload.buffer);
  sttsView.setUint32(4, 1, false);
  sttsView.setUint32(8, 300, false);
  sttsView.setUint32(12, 3000, false);
  const stts = makeBox('stts', sttsPayload);

  // stsd box with 'avc1' + 1280x720
  const stsdPayload = new Uint8Array(48);
  const stsdView = new DataView(stsdPayload.buffer);
  stsdView.setUint32(4, 1, false);
  stsdView.setUint32(8, 40, false);
  stsdPayload.set([0x61, 0x76, 0x63, 0x31], 12); // 'avc1'
  stsdView.setUint16(32, 1280, false);
  stsdView.setUint16(34, 720, false);
  const stsd = makeBox('stsd', stsdPayload);

  const stbl = makeBox('stbl', concatBytes(stts, stsd));
  const minf = makeBox('minf', stbl);
  const mdia = makeBox('mdia', concatBytes(hdlr, mdhd, minf));
  const trak = makeBox('trak', mdia);

  // Android `meta` -> `keys` ('com.android.capture.fps') + `ilst` (float32 240.0)
  const keyNameBytes = new TextEncoder().encode('com.android.capture.fps');
  const keyEntry = new Uint8Array(8 + keyNameBytes.length);
  const keyEntryView = new DataView(keyEntry.buffer);
  keyEntryView.setUint32(0, keyEntry.length, false);
  keyEntry.set([0x6d, 0x64, 0x74, 0x61], 4); // 'mdta'
  keyEntry.set(keyNameBytes, 8);

  const keysHeader = new Uint8Array(8);
  new DataView(keysHeader.buffer).setUint32(4, 1, false);
  const keys = makeBox('keys', concatBytes(keysHeader, keyEntry));

  const dataPayload = new Uint8Array(12);
  const dataView = new DataView(dataPayload.buffer);
  dataView.setUint32(0, 23, false); // type 23 = float32
  dataView.setFloat32(8, 240.0, false);
  const dataBox = makeBox('data', dataPayload);

  const itemBox = new Uint8Array(8 + dataBox.length);
  const itemView = new DataView(itemBox.buffer);
  itemView.setUint32(0, itemBox.length, false);
  itemView.setUint32(4, 1, false); // 1-based key index
  itemBox.set(dataBox, 8);

  const ilst = makeBox('ilst', itemBox);
  const metaFullBoxHeader = new Uint8Array(4); // version+flags
  const meta = makeBox('meta', concatBytes(metaFullBoxHeader, keys, ilst));

  const moov = makeBox('moov', concatBytes(trak, meta));
  const mp4 = concatBytes(makeBox('ftyp', new Uint8Array(12)), moov);

  const probed = probeMp4Buffer(
    mp4.buffer.slice(mp4.byteOffset, mp4.byteOffset + mp4.byteLength) as ArrayBuffer,
  );
  assert.equal(probed.foundVideoTrack, true);
  assert.equal(probed.playbackFps, 30);
  assert.equal(probed.detectedNativeFps, 240);
  assert.equal(probed.slowMoFactor, 8);
  assert.equal(probed.sampleCount, 300);
  assert.equal(probed.width, 1280);
  assert.equal(probed.height, 720);
  assert.equal(probed.codec, 'avc1');
});
