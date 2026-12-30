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
  SOFTBALL_11_DIAMETER_M,
} from './physics';
import { isBaseballColoredPixel, TeeVisionTracker } from './visionTracker';
import { TeeActivityClassifier } from './activityClassifier';
import {
  mapMediaTimestampsToRealTimeSec,
  probeMp4Buffer,
  resolveSlowMoTiming,
} from './slowMoDecoder';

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
  assert.ok(Array.isArray(probed.sampleTimestampsSec) && probed.sampleTimestampsSec.length === 300);
});

function drawRect(
  buf: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number,
): void {
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(height - 1, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(width - 1, Math.ceil(x1)); x++) {
      const p = (y * width + x) * 4;
      buf[p] = r;
      buf[p + 1] = g;
      buf[p + 2] = b;
    }
  }
}

test('bright silver bat barrel sweeping through launch cone loses cleanly to baseball and emits top-K candidates', () => {
  const tracker = new TeeVisionTracker(320, 180);
  const w = 320;
  const h = 180;
  const teeX = Math.round(TEST_CONFIG.teePoint.x * w);
  const teeY = Math.round(TEST_CONFIG.teePoint.y * h);
  const config: CalibrationConfig = {
    ...TEST_CONFIG,
    netBoundaryX: 0.78, // Exclude bright hitting-net ripple beyond x=0.78
  };

  // Establish stationary background + ball on tee
  for (let i = 0; i < 3; i++) {
    const f = makeRgbaFrame(w, h, 35);
    drawDisc(f, w, h, teeX, teeY, 4, 240, 240, 240);
    tracker.analyzeRgbaBuffer(f, w, h, config, i * 8.33);
  }
  const allocsAfterWarmup = tracker.getScratchAllocationCount();

  // Hit frame containing:
  // 1) Large misaligned silver bat barrel (elongated steep vertical sweep, >22 deg off radial -> hard-rejected)
  // 2) Large aligned bright silver sleeve/barrel (huge area & thick minor axis -> penalized)
  // 3) Small crisp baseball moving along ~15 deg launch vector -> MUST win cleanly
  // 4) Bright hitting-net ripple beyond netBoundaryX -> ignored completely
  const fHit = makeRgbaFrame(w, h, 35);
  // Misaligned steep silver bat barrel
  drawStreak(fHit, w, h, teeX + 18, teeY - 2, teeX + 26, teeY - 36, 4, 245);
  // Oversized thick aligned silver barrel/sleeve further out
  drawRect(fHit, w, h, teeX + 75, teeY - 34, teeX + 115, teeY - 10, 245, 245, 245);
  // Actual baseball (radius ~3.7 px at 320w)
  const ballX = teeX + 46;
  const ballY = teeY - 12;
  drawDisc(fHit, w, h, ballX, ballY, 4, 242, 242, 242);
  // Hitting-net ripple beyond netBoundaryX (0.78 * 320 = 249.6)
  drawDisc(fHit, w, h, 285, teeY - 15, 5, 250, 250, 250);

  const res = tracker.analyzeRgbaBuffer(fHit, w, h, config, 3 * 8.33);
  // Zero-GC: scratch buffers must not reallocate across steady-state frames
  assert.equal(tracker.getScratchAllocationCount(), allocsAfterWarmup);
  assert.ok(res.ballStreak !== null, 'Baseball candidate should be detected');
  assert.ok(Array.isArray(res.ballCandidates) && res.ballCandidates.length >= 1 && res.ballCandidates.length <= 4);

  // Winner must be the baseball, NOT the bat barrel, sleeve, or net ripple
  const winX = res.ballStreak!.cx * w;
  const winY = res.ballStreak!.cy * h;
  assert.ok(
    Math.hypot(winX - ballX, winY - ballY) < 4,
    `Expected baseball near (${ballX}, ${ballY}), got (${winX.toFixed(1)}, ${winY.toFixed(1)})`,
  );
  // Ensure no candidate came from beyond netBoundaryX
  for (const cand of res.ballCandidates) {
    assert.ok(cand.cx <= 0.79, `Net ripple beyond netBoundaryX should be ignored, got cx=${cand.cx}`);
  }
});

test('bottom-strip foot motion does not perturb flickerGain and 15% LED flicker works for white and yellow balls', () => {
  const w = 320;
  const h = 180;
  const teeX = Math.round(TEST_CONFIG.teePoint.x * w);
  const teeY = Math.round(TEST_CONFIG.teePoint.y * h);

  // A) White ball with huge bright shoes/foot stride sweeping across bottom 10% strip
  const whiteTracker = new TeeVisionTracker(w, h);
  const baseFrame = makeRgbaFrame(w, h, 80);
  drawDisc(baseFrame, w, h, teeX, teeY, 6, 238, 238, 238);
  const baseRes = whiteTracker.analyzeRgbaBuffer(baseFrame, w, h, { ...TEST_CONFIG, ballColorMode: 'white' }, 0);

  const footFrame = makeRgbaFrame(w, h, 80);
  drawDisc(footFrame, w, h, teeX, teeY, 6, 238, 238, 238);
  // Paint bright white shoe/stride block across entire bottom 10% strip
  drawRect(footFrame, w, h, 0, Math.floor(h * 0.9), w - 1, h - 1, 255, 255, 255);
  const footRes = whiteTracker.analyzeRgbaBuffer(footFrame, w, h, { ...TEST_CONFIG, ballColorMode: 'white' }, 16.67);
  assert.ok(
    Math.abs(footRes.globalLumaMean - baseRes.globalLumaMean) < 1.0,
    `Bottom-strip foot motion must not perturb ambient luma: base=${baseRes.globalLumaMean}, foot=${footRes.globalLumaMean}`,
  );
  assert.equal(footRes.flickerCompensated, false);

  // B) Optic-yellow ball under 15% LED flicker trough (raw RGB dimmed by 0.85x)
  const yellowTracker = new TeeVisionTracker(w, h);
  const brightYellow = makeRgbaFrame(w, h, 90);
  drawDisc(brightYellow, w, h, teeX, teeY, 6, 220, 210, 55);
  const y0 = yellowTracker.analyzeRgbaBuffer(brightYellow, w, h, { ...TEST_CONFIG, ballColorMode: 'yellow' }, 0);
  assert.equal(y0.observation.teeBallPresent, true);

  // Dim frame by 15% (ambient 90 -> 76.5, ball RGB 220,210,55 -> 187,178,47)
  const dimYellow = makeRgbaFrame(w, h, 76);
  drawDisc(dimYellow, w, h, teeX, teeY, 6, 187, 178, 47);
  const y1 = yellowTracker.analyzeRgbaBuffer(dimYellow, w, h, { ...TEST_CONFIG, ballColorMode: 'yellow' }, 16.67);
  assert.equal(y1.flickerCompensated, true);
  assert.equal(y1.observation.teeBallPresent, true, 'Flicker-compensated gain must preserve yellow ball detection');

  // Direct RGB gate check: raw dim yellow (148, 138, 40) fails without gain, passes with gain=1.18
  assert.equal(isBaseballColoredPixel(148, 138, 40, 160, 168, 1.0, 'yellow'), false);
  assert.equal(isBaseballColoredPixel(148, 138, 40, 170, 168, 1.18, 'yellow'), true);
  // White mode rejects pure yellow pixel; yellow mode rejects pure neutral white pixel
  assert.equal(isBaseballColoredPixel(220, 210, 55, 200, 168, 1.0, 'white'), false);
  assert.equal(isBaseballColoredPixel(220, 220, 220, 220, 168, 1.0, 'yellow'), false);
});

test('non-16:9 4:3 aspect ratio scaling, 11-inch optic-yellow softball, and 720p ROI crop work accurately', () => {
  // 4:3 frame (480x360) with default referenceWidthPx=640 => refH MUST preserve 480x360 aspect ratio (480)
  const w = 480;
  const h = 360;
  const tracker = new TeeVisionTracker(w, h);
  const softballConfig: CalibrationConfig = {
    teePoint: { x: 0.35, y: 0.6 },
    cameraDistanceM: 2.5,
    pixelsPerMeter: 200,
    handedness: 'RHH',
    fps: 120,
    launchDirection: 'right',
    ballDiameterM: SOFTBALL_11_DIAMETER_M, // 0.0889m (11" optic-yellow softball)
    ballColorMode: 'yellow',
  };

  const teeX = Math.round(softballConfig.teePoint.x * w);
  const teeY = Math.round(softballConfig.teePoint.y * h);
  // Expected diameter at 480px width (scaleToProc=0.75): 0.0889 * 200 * 0.75 = 13.3px => radius ~6.7px
  const f0 = makeRgbaFrame(w, h, 35);
  drawDisc(f0, w, h, teeX, teeY, 7, 230, 225, 45);
  const r0 = tracker.analyzeRgbaBuffer(f0, w, h, softballConfig, 0);
  assert.equal(r0.observation.teeBallPresent, true);

  // Move ball equal pixels right and up (+60, -60) => TRUE 45 deg launch angle on 4:3 square pixels!
  const f1 = makeRgbaFrame(w, h, 35);
  drawDisc(f1, w, h, teeX + 60, teeY - 60, 7, 230, 225, 45);
  const r1 = tracker.analyzeRgbaBuffer(f1, w, h, softballConfig, 16.67);
  assert.equal(r1.observation.forwardBallTrajectory, true);
  assert.ok(r1.ballStreak !== null);
  assert.ok(
    Math.abs(r1.ballStreak!.angleDeg - 45) < 4,
    `Expected ~45 deg on 4:3 square pixels (no vertical squash), got ${r1.ballStreak!.angleDeg}`,
  );
  // Distance in proc px = hypot(60, 60) = 84.85 px -> ref px (640/480) = 113.14 px -> /200 = 0.5657m -> /0.01667s = 33.93 m/s = 75.9 mph
  assert.ok(
    Math.abs(r1.observation.ballExitSpeedMph - 75.9) < 5.0,
    `Expected ~75.9 mph on 4:3 aspect ratio, got ${r1.observation.ballExitSpeedMph}`,
  );

  // Verify high-res ROI rect helper on 1280x720 vs sub-720p
  assert.equal(tracker.computeHighResRoiRect(640, 360, softballConfig), null);
  const roi720 = tracker.computeHighResRoiRect(1280, 720, softballConfig);
  assert.ok(roi720 !== null && roi720.sw <= 640 && roi720.sh <= 360 && roi720.sx >= 0 && roi720.sy >= 0);
});

test('pre-impact barrel window extends slightly past teePoint.x and rejects floor/leg stride motion', () => {
  const w = 320;
  const h = 180;
  const tracker = new TeeVisionTracker(w, h);
  const teeX = Math.round(TEST_CONFIG.teePoint.x * w);
  const teeY = Math.round(TEST_CONFIG.teePoint.y * h);

  // Frame 0: ball on tee
  const f0 = makeRgbaFrame(w, h, 35);
  drawDisc(f0, w, h, teeX, teeY, 5, 240, 240, 240);
  tracker.analyzeRgbaBuffer(f0, w, h, TEST_CONFIG, 0);

  // Frame 1: ONLY low floor/leg motion below tee (dyNorm > 0.18) -> must NOT trigger barrel tip
  const fLeg = makeRgbaFrame(w, h, 35);
  drawDisc(fLeg, w, h, teeX, teeY, 5, 240, 240, 240);
  drawRect(fLeg, w, h, teeX - 80, teeY + Math.round(h * 0.19), teeX - 20, teeY + Math.round(h * 0.22), 200, 200, 200);
  const rLeg = tracker.analyzeRgbaBuffer(fLeg, w, h, TEST_CONFIG, 8.33);
  assert.equal(rLeg.detectedBarrelTip, null, 'Low floor/leg stride motion should be rejected');

  // Frame 2: barrel sweeping slightly past teePoint.x (+0.02 * width) at tee height -> captured!
  const fBat = makeRgbaFrame(w, h, 35);
  drawDisc(fBat, w, h, teeX, teeY, 5, 240, 240, 240);
  drawRect(fBat, w, h, teeX - 18, teeY - 6, teeX + Math.round(w * 0.025), teeY + 6, 220, 220, 220);
  const rBat = tracker.analyzeRgbaBuffer(fBat, w, h, TEST_CONFIG, 16.67);
  assert.ok(rBat.detectedBarrelTip !== null, 'Pre-impact barrel sweeping slightly past teePoint.x should be detected');
  assert.ok(rBat.detectedBarrelTip!.x >= TEST_CONFIG.teePoint.x - 0.03);
});

test('probeMp4Buffer extracts stts + ctts timestamps and resolveSlowMoTiming supports 1x/4x/8x OEM overrides', () => {
  const hdlrPayload = new Uint8Array(24);
  hdlrPayload.set([0x76, 0x69, 0x64, 0x65], 8);
  const hdlr = makeBox('hdlr', hdlrPayload);

  // timescale = 90000, 4 samples with delta = 3000 (30fps)
  const mdhdPayload = new Uint8Array(24);
  const mdhdView = new DataView(mdhdPayload.buffer);
  mdhdView.setUint32(12, 90000, false);
  mdhdView.setUint32(16, 12000, false);
  const mdhd = makeBox('mdhd', mdhdPayload);

  const sttsPayload = new Uint8Array(16);
  const sttsView = new DataView(sttsPayload.buffer);
  sttsView.setUint32(4, 1, false);
  sttsView.setUint32(8, 4, false);
  sttsView.setUint32(12, 3000, false);
  const stts = makeBox('stts', sttsPayload);

  // ctts version 0 with valid B-frame reordering offsets [3000, 9000, 0, 0]
  const cttsPayload = new Uint8Array(40);
  const cttsView = new DataView(cttsPayload.buffer);
  cttsView.setUint32(4, 4, false);
  const offsets = [3000, 9000, 0, 0];
  offsets.forEach((off, i) => {
    cttsView.setUint32(8 + i * 8, 1, false);
    cttsView.setUint32(12 + i * 8, off, false);
  });
  const ctts = makeBox('ctts', cttsPayload);

  const stbl = makeBox('stbl', concatBytes(stts, ctts));
  const minf = makeBox('minf', stbl);
  const mdia = makeBox('mdia', concatBytes(hdlr, mdhd, minf));
  const trak = makeBox('trak', mdia);
  const moov = makeBox('moov', trak);
  const mp4 = concatBytes(makeBox('ftyp', new Uint8Array(12)), moov);

  // No capture.fps metadata tag (typical Android OEM slow-mo muxed at 30fps)
  const probed = probeMp4Buffer(
    mp4.buffer.slice(mp4.byteOffset, mp4.byteOffset + mp4.byteLength) as ArrayBuffer,
  );
  assert.equal(probed.playbackFps, 30);
  assert.equal(probed.detectedNativeFps, 30);
  // DTS [0, 3000, 6000, 9000] + CTS [3000, 9000, 0, 0] => PTS [3000, 12000, 6000, 9000] sorted [3000, 6000, 9000, 12000]
  assert.deepEqual(probed.sampleTimestampsSec, [0, 0.033333, 0.066667, 0.1]);

  const r1x = resolveSlowMoTiming({ probe: probed, rateOverride: '1x' });
  const r4x = resolveSlowMoTiming({ probe: probed, rateOverride: '4x' });
  const r8x = resolveSlowMoTiming({ probe: probed, rateOverride: '8x' });
  assert.equal(r1x.nativeFps, 30);
  assert.equal(r4x.nativeFps, 120);
  assert.equal(r4x.slowMoFactor, 4);
  assert.equal(r8x.nativeFps, 240);
  assert.equal(r8x.slowMoFactor, 8);

  const realTimes = mapMediaTimestampsToRealTimeSec([0, 0.033333, 0.066667], r4x.slowMoFactor);
  assert.ok(Math.abs(realTimes[1] - 0.008333) < 0.0001);
});
