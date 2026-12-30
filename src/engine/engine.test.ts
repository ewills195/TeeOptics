import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSwingMetrics,
  calibratePixelsPerMeter,
  classifyBattedBall,
  computeAttackAngleDeg,
  computeBallTrajectory,
  computeBatSpeedMph,
  computeEffectiveRollingShutterMs,
  computeSmashFactor,
  estimateCarryDistanceFt,
  getFrameRateAssessment,
  REGULATION_BASEBALL_DIAMETER_M,
  REGULATION_BASEBALL_MASS_KG,
  SOFTBALL_11_DIAMETER_M,
  SOFTBALL_11_MASS_KG,
  SOFTBALL_12_DIAMETER_M,
  SOFTBALL_12_MASS_KG,
  solveMultiFrameBallTrajectory,
} from './physics';
import { TeeActivityClassifier } from './activityClassifier';
import { computeProfileProgress, computeSessionSummary } from './analytics';
import type { HittingSession, SwingClip } from '../types/baseball';

test('calibration and FPS assessment reflect mobile camera physics', () => {
  const ppm = calibratePixelsPerMeter(250, 1.0);
  assert.equal(ppm, 250);

  const fps30 = getFrameRateAssessment(30);
  const fps120 = getFrameRateAssessment(120);
  const fps240 = getFrameRateAssessment(240);

  assert.ok(fps30.ballTravelPerFrameInchesAt90Mph > 50);
  assert.ok(fps30.expectedVelocityErrorMph > fps120.expectedVelocityErrorMph);
  assert.ok(fps120.expectedVelocityErrorMph > fps240.expectedVelocityErrorMph);
  assert.equal(fps240.tierLabel, 'Broadcast Slow-Mo');
});

test('ball trajectory computes accurate exit velocity and launch angle for right and left launch directions', () => {
  const ppm = 200; // 200 px per meter
  const fps = 120;
  // Simulate 90 mph (~40.23 m/s) at 20 deg upward launch angle
  const speedMps = 40.23;
  const angleRad = (20 * Math.PI) / 180;
  const vx = speedMps * Math.cos(angleRad);
  const vy = speedMps * Math.sin(angleRad);
  const dt = 1 / fps;

  const rightPoints = [0, 1, 2, 3].map((i) => {
    const t = i * dt;
    const xM = vx * t;
    const yM = vy * t - 0.5 * 9.81 * t * t;
    return {
      x: 0.4 + (xM * ppm) / 640,
      y: 0.6 - (yM * ppm) / 360,
    };
  });

  const resRight = computeBallTrajectory(rightPoints, fps, ppm, 'right', 640, 360);
  assert.ok(Math.abs(resRight.exitVelocityMph - 90) < 1.5, `Expected ~90 mph, got ${resRight.exitVelocityMph}`);
  assert.ok(Math.abs(resRight.launchAngleDeg - 20) < 1.5, `Expected ~20 deg, got ${resRight.launchAngleDeg}`);
  assert.ok(resRight.estimatedDistanceFt > 250);

  // Mirror horizontally for left-going launch
  const leftPoints = rightPoints.map((p) => ({ x: 1 - p.x, y: p.y }));
  const resLeft = computeBallTrajectory(leftPoints, fps, ppm, 'left', 640, 360);
  assert.ok(Math.abs(resLeft.exitVelocityMph - 90) < 1.5);
  assert.ok(Math.abs(resLeft.launchAngleDeg - 20) < 1.5);
});

test('bat speed, attack angle, smash factor, and blur compensation work together', () => {
  const ppm = 200;
  const fps = 60;
  // 75 mph = 33.53 m/s at +10 deg upward attack angle
  const v = 33.53;
  const rad = (10 * Math.PI) / 180;
  const dt = 1 / fps;

  const barrelPoints = [0, 1, 2, 3].map((i) => {
    const t = i * dt;
    return {
      x: 0.25 + (v * Math.cos(rad) * t * ppm) / 640,
      y: 0.65 - (v * Math.sin(rad) * t * ppm) / 360,
    };
  });

  const batNoBlur = computeBatSpeedMph(barrelPoints, fps, ppm, 640, 360);
  assert.ok(Math.abs(batNoBlur.batSpeedMph - 75) < 1.5);
  assert.equal(batNoBlur.motionBlurCompensated, false);

  const batWithBlur = computeBatSpeedMph(barrelPoints, fps, ppm, 640, 360, 48);
  assert.equal(batWithBlur.motionBlurCompensated, true);

  const attackAngle = computeAttackAngleDeg(barrelPoints, 'right', 640, 360);
  assert.ok(Math.abs(attackAngle - 10) < 1.0);

  const smash = computeSmashFactor(90, 75);
  assert.equal(smash, 1.2);
  assert.equal(classifyBattedBall(16), 'Line Drive');
  assert.equal(classifyBattedBall(4), 'Ground Ball');
  assert.equal(classifyBattedBall(32), 'Fly Ball');
  assert.equal(classifyBattedBall(58), 'Pop Up');
  assert.ok(estimateCarryDistanceFt(95, 26) > 310);

  const fullMetrics = buildSwingMetrics({
    barrelPoints,
    ballPoints: [
      { x: 0.5, y: 0.55 },
      { x: 0.69, y: 0.45 },
      { x: 0.88, y: 0.36 },
    ],
    fps: 60,
    pixelsPerMeter: 200,
    launchDirection: 'right',
  });
  assert.ok(fullMetrics.exitVelocityMph > 60);
  assert.ok(fullMetrics.contactQualityScore >= 0 && fullMetrics.contactQualityScore <= 100);
});

test('activity classifier ignores setting ball, stance waggles, and practice swings while accepting real tee swings', () => {
  const clf = new TeeActivityClassifier();
  let t = 0;

  // 1. Hand sets ball on tee
  let placedEvent = false;
  for (let i = 0; i < 6; i++) {
    t += 33;
    const dec = clf.processFrame({
      timestampMs: t,
      teeBallPresent: i >= 2,
      teeMotionEnergy: i < 3 ? 0.18 : 0.02,
      batterBoxMotionEnergy: 0.05,
      barrelSpeedMph: 8,
      ballExitSpeedMph: 0,
      forwardBallTrajectory: false,
    });
    assert.equal(dec.acceptedSwing, false);
    if (dec.eventTriggered && dec.state === 'setting_ball') placedEvent = true;
  }
  assert.equal(placedEvent, true, 'Should identify setting ball on tee');
  assert.equal(clf.isArmed(), true, 'Should be armed once ball settles on tee');

  // 2. Batter gets into stance and waggles bat while ball sits still
  let stanceIgnored = false;
  for (let i = 0; i < 10; i++) {
    t += 33;
    const dec = clf.processFrame({
      timestampMs: t,
      teeBallPresent: true,
      teeMotionEnergy: 0.01,
      batterBoxMotionEnergy: 0.25,
      barrelSpeedMph: 16,
      ballExitSpeedMph: 0,
      forwardBallTrajectory: false,
    });
    assert.equal(dec.acceptedSwing, false);
    if (dec.eventTriggered && dec.state === 'getting_set') stanceIgnored = true;
  }
  // Wait 1.6s cooldown and trigger stance again to verify it triggers cleanly after ball placement
  t += 1600;
  for (let i = 0; i < 10; i++) {
    t += 33;
    const dec = clf.processFrame({
      timestampMs: t,
      teeBallPresent: true,
      teeMotionEnergy: 0.01,
      batterBoxMotionEnergy: 0.25,
      barrelSpeedMph: 16,
      ballExitSpeedMph: 0,
      forwardBallTrajectory: false,
    });
    assert.equal(dec.acceptedSwing, false);
    if (dec.eventTriggered && dec.state === 'getting_set') stanceIgnored = true;
  }
  assert.equal(stanceIgnored, true, 'Should identify and ignore stance setup movement');

  // 3. Practice swing (fast barrel, ball stays on tee)
  t += 1600;
  const practiceDec = clf.processFrame({
    timestampMs: t,
    teeBallPresent: true,
    teeMotionEnergy: 0.04,
    batterBoxMotionEnergy: 0.3,
    barrelSpeedMph: 62,
    ballExitSpeedMph: 0,
    forwardBallTrajectory: false,
  });
  assert.equal(practiceDec.acceptedSwing, false);
  assert.equal(practiceDec.state, 'practice_swing');

  // 4. Genuine swing with barrel acceleration followed by ball departure
  t += 400;
  clf.processFrame({
    timestampMs: t,
    teeBallPresent: true,
    teeMotionEnergy: 0.08,
    batterBoxMotionEnergy: 0.4,
    barrelSpeedMph: 74,
    ballExitSpeedMph: 0,
    forwardBallTrajectory: false,
  });
  t += 16;
  const swingDec = clf.processFrame({
    timestampMs: t,
    teeBallPresent: false,
    teeMotionEnergy: 0.42,
    batterBoxMotionEnergy: 0.45,
    barrelSpeedMph: 76,
    ballExitSpeedMph: 91,
    forwardBallTrajectory: true,
  });
  assert.equal(swingDec.acceptedSwing, true);
  assert.equal(swingDec.state, 'swing_detected');
});

test('session summary and longitudinal profile progress compute trends accurately', () => {
  const makeSwing = (idx: number, ev: number, bat: number, la: number): SwingClip => ({
    id: `s-${idx}`,
    swingNumber: idx,
    timestampIso: `2026-11-20T12:0${idx}:00.000Z`,
    handedness: 'RHH',
    launchDirection: 'right',
    teePoint: { x: 0.46, y: 0.54 },
    contactFrameIndex: 10,
    frames: [],
    barrelTrail: [],
    ballTrail: [],
    metrics: {
      batSpeedMph: bat,
      batSpeedErrorMph: 1.2,
      exitVelocityMph: ev,
      exitVelocityErrorMph: 1.4,
      launchAngleDeg: la,
      attackAngleDeg: 9.5,
      smashFactor: computeSmashFactor(ev, bat),
      estimatedDistanceFt: estimateCarryDistanceFt(ev, la),
      battedBallType: classifyBattedBall(la),
      isSweetSpot: la >= 8 && la <= 32 && computeSmashFactor(ev, bat) >= 1.15,
      contactQualityScore: 86,
      capturedFps: 120,
      motionBlurCompensated: false,
    },
  });

  const swings = [
    makeSwing(1, 86, 72, 14),
    makeSwing(2, 88, 73, 17),
    makeSwing(3, 92, 75, 19),
    makeSwing(4, 94, 76, 21),
  ];

  const summary = computeSessionSummary(swings);
  assert.equal(summary.swingCount, 4);
  assert.equal(summary.peakExitVeloMph, 94);
  assert.equal(summary.avgExitVeloMph, 90);
  assert.equal(summary.sweetSpotPct, 100);
  assert.equal(summary.exitVeloDeltaEarlyToLate, 6);
  assert.ok(summary.insights.length >= 2);

  const sessions: HittingSession[] = [
    {
      id: 'sess-1',
      profileId: 'p1',
      startedAtIso: '2026-11-10T18:00:00.000Z',
      endedAtIso: '2026-11-10T18:30:00.000Z',
      label: 'Middle Tee',
      teeLocation: 'Middle',
      fps: 120,
      swings: swings.slice(0, 2),
      ignoredEventsCount: 5,
    },
    {
      id: 'sess-2',
      profileId: 'p1',
      startedAtIso: '2026-11-24T18:00:00.000Z',
      endedAtIso: '2026-11-24T18:30:00.000Z',
      label: 'Inside Tee',
      teeLocation: 'Inside',
      fps: 120,
      swings: swings.slice(2, 4),
      ignoredEventsCount: 3,
    },
  ];

  const progress = computeProfileProgress(sessions);
  assert.equal(progress.totalSessions, 2);
  assert.equal(progress.totalSwings, 4);
  assert.equal(progress.exitVeloTrendMph, 6);
  assert.equal(progress.allTimePeakExitVelo, 94);
});

test('multi-frame RANSAC recovers EV within ±1.5 mph under sub-frame impact offset and rejects single-frame EV', () => {
  const ppm = 200;
  const teePoint = { x: 0.25, y: 0.65 };
  const trueEvMph = 92;
  const trueAngleDeg = 18;
  const speedMps = trueEvMph / 2.236936;
  const rad = (trueAngleDeg * Math.PI) / 180;
  const vx = speedMps * Math.cos(rad);
  const vy = speedMps * Math.sin(rad);

  for (const fps of [120, 60] as const) {
    const dt = 1 / fps;
    const halfFrameOffsetSec = dt * 0.5; // Ball struck halfway between frame 0 and frame 1!
    const readoutMs = computeEffectiveRollingShutterMs(fps, 12);
    const frameCount = fps === 120 ? 8 : 5;

    const frames = Array.from({ length: frameCount }, (_, idx) => {
      const frameT = (idx + 1) * dt;
      // Solve fixed-point y for rolling-shutter sampling time
      let yNorm = teePoint.y;
      for (let iter = 0; iter < 5; iter++) {
        const flightT = halfFrameOffsetSec + idx * dt + yNorm * (readoutMs / 1000) - teePoint.y * (readoutMs / 1000);
        const yM = vy * flightT - 0.5 * 9.81 * flightT * flightT;
        yNorm = teePoint.y - (yM * ppm) / 360;
      }
      const flightT = halfFrameOffsetSec + idx * dt + (yNorm - teePoint.y) * (readoutMs / 1000);
      const xM = vx * flightT;
      const ballX = teePoint.x + (xM * ppm) / 640;

      // Inject a bright bat/tee outlier with higher naive confidence so RANSAC must reject it
      const outlier = {
        x1: teePoint.x + 0.08,
        y1: teePoint.y - 0.05,
        x2: teePoint.x + 0.08,
        y2: teePoint.y - 0.2,
        cx: teePoint.x + 0.08,
        cy: teePoint.y - 0.12,
        lengthPx: 38,
        angleDeg: 85, // Steep bat sweep perpendicular to trajectory
        aspectRatio: 3.1,
        pixelCount: 160,
        confidence: 0.95,
      };
      const trueBall = {
        x1: ballX - 0.015,
        y1: yNorm + 0.008,
        x2: ballX + 0.015,
        y2: yNorm - 0.008,
        cx: ballX,
        cy: yNorm,
        lengthPx: fps === 60 ? 28 : 16,
        angleDeg: trueAngleDeg,
        aspectRatio: fps === 60 ? 2.1 : 1.5,
        pixelCount: 28,
        confidence: 0.82,
      };

      return {
        tSec: frameT,
        frameIndex: idx,
        candidates: [outlier, trueBall],
      };
    });

    const fit = solveMultiFrameBallTrajectory({
      frames,
      teePoint,
      fps,
      pixelsPerMeter: ppm,
      launchDirection: 'right',
      frameWidthPx: 640,
      frameHeightPx: 360,
      rollingShutterMs: readoutMs,
    });

    assert.equal(fit.measurementConfidence, 'high', `Expected high confidence at ${fps}fps, got ${fit.measurementConfidence}`);
    assert.equal(fit.inlierCount, frameCount);
    assert.ok(
      Math.abs(fit.exitVelocityMph - trueEvMph) <= 1.5,
      `At ${fps}fps expected ~${trueEvMph} mph (±1.5), got ${fit.exitVelocityMph}`,
    );
    assert.ok(
      Math.abs(fit.launchAngleDeg - trueAngleDeg) <= 1.5,
      `At ${fps}fps expected ~${trueAngleDeg} deg (±1.5), got ${fit.launchAngleDeg}`,
    );
  }

  // Single-frame (teePoint -> frame 1) delta MUST be refused by buildSwingMetrics
  const singleFrameMetrics = buildSwingMetrics({
    barrelPoints: [
      { x: 0.15, y: 0.65 },
      { x: 0.24, y: 0.64 },
    ],
    ballPoints: [teePoint, { x: 0.31, y: 0.61 }],
    teePoint,
    fps: 120,
    pixelsPerMeter: ppm,
    launchDirection: 'right',
  });
  assert.equal(singleFrameMetrics.exitVelocityMph, 0);
  assert.equal(singleFrameMetrics.measurementConfidence, 'low');
  assert.ok((singleFrameMetrics.confidenceReasons?.length ?? 0) > 0);
});

test('RANSAC rejects misaligned elongated streaks (|theta - atan2(vy, vx)| >= 18 deg when aspectRatio > 1.8)', () => {
  const ppm = 200;
  const dt = 1 / 120;
  const vx = 38;
  const vy = 12;
  const trueAngle = (Math.atan2(vy, vx) * 180) / Math.PI;

  const frames = [0, 1, 2, 3].map((i) => {
    const t = (i + 1) * dt;
    const xM = vx * t;
    const yM = vy * t - 0.5 * 9.81 * t * t;
    const cx = 0.25 + (xM * ppm) / 640;
    const cy = 0.6 - (yM * ppm) / 360;
    // On frame 2, put a misaligned elongated bat streak right on top of the ball path (>18 deg off)
    const misaligned =
      i === 2
        ? [
            {
              x1: cx,
              y1: cy,
              x2: cx,
              y2: cy,
              cx,
              cy,
              lengthPx: 30,
              angleDeg: trueAngle + 35,
              aspectRatio: 2.5,
              pixelCount: 40,
              confidence: 0.99,
            },
          ]
        : [
            {
              x1: cx,
              y1: cy,
              x2: cx,
              y2: cy,
              cx,
              cy,
              lengthPx: 22,
              angleDeg: trueAngle,
              aspectRatio: 2.2,
              pixelCount: 30,
              confidence: 0.85,
            },
          ];
    return { tSec: t, frameIndex: i, candidates: misaligned };
  });

  const fit = solveMultiFrameBallTrajectory({
    frames,
    fps: 120,
    pixelsPerMeter: ppm,
    launchDirection: 'right',
    rollingShutterMs: 0,
  });
  assert.equal(fit.inlierCount, 3, 'Frame 2 misaligned elongated streak must be rejected');
  assert.equal(fit.measurementConfidence, 'high');
});

test('camera roll correction and RK4 aerodynamic carry handle baseball vs 11"/12" softballs', () => {
  const ppm = 200;
  const dt = 1 / 120;
  const rollDeg = 6; // Clockwise camera tilt
  const rollRad = (rollDeg * Math.PI) / 180;
  const speedMps = 40;
  const trueWorldAngleDeg = 20;
  const rad = (trueWorldAngleDeg * Math.PI) / 180;
  const vxW = speedMps * Math.cos(rad);
  const vyW = speedMps * Math.sin(rad);

  const makeRolledFrames = (dir: 1 | -1) =>
    [1, 2, 3, 4].map((i) => {
      const t = i * dt;
      const wx = dir * vxW * t;
      const wy = vyW * t - 0.5 * 9.81 * t * t;
      // Rotate world vector by +rollRad to simulate CW-tilted camera sensor
      const imgDx = wx * Math.cos(rollRad) - wy * Math.sin(rollRad);
      const imgDyUp = wx * Math.sin(rollRad) + wy * Math.cos(rollRad);
      return {
        tSec: t,
        frameIndex: i,
        candidates: [
          {
            x1: 0,
            y1: 0,
            x2: 0,
            y2: 0,
            cx: 0.5 + (imgDx * ppm) / 640,
            cy: 0.6 - (imgDyUp * ppm) / 360,
            lengthPx: 14,
            angleDeg: 0,
            aspectRatio: 1.3,
            pixelCount: 25,
            confidence: 0.85,
          },
        ],
      };
    });

  const rightFit = solveMultiFrameBallTrajectory({
    frames: makeRolledFrames(1),
    fps: 120,
    pixelsPerMeter: ppm,
    launchDirection: 'right',
    rollingShutterMs: 0,
    cameraRollDeg: rollDeg,
  });
  const leftFit = solveMultiFrameBallTrajectory({
    frames: makeRolledFrames(-1),
    fps: 120,
    pixelsPerMeter: ppm,
    launchDirection: 'left',
    rollingShutterMs: 0,
    cameraRollDeg: rollDeg,
  });
  assert.equal(rightFit.rollCorrected, true);
  assert.ok(Math.abs(rightFit.launchAngleDeg - 20) < 0.8, `Right roll-corrected LA expected ~20, got ${rightFit.launchAngleDeg}`);
  assert.ok(Math.abs(leftFit.launchAngleDeg - 20) < 0.8, `Left roll-corrected LA expected ~20, got ${leftFit.launchAngleDeg}`);

  // RK4 drag + Magnus carry: larger lower-density softball experiences greater drag deceleration than baseball
  const baseballCarry = estimateCarryDistanceFt(90, 26, {
    ballDiameterM: REGULATION_BASEBALL_DIAMETER_M,
    ballMassKg: REGULATION_BASEBALL_MASS_KG,
  });
  const softball11Carry = estimateCarryDistanceFt(90, 26, {
    ballDiameterM: SOFTBALL_11_DIAMETER_M,
    ballMassKg: SOFTBALL_11_MASS_KG,
  });
  const softball12Carry = estimateCarryDistanceFt(90, 26, {
    ballDiameterM: SOFTBALL_12_DIAMETER_M,
    ballMassKg: SOFTBALL_12_MASS_KG,
  });
  assert.ok(baseballCarry > softball11Carry && softball11Carry > softball12Carry,
    `Expected baseball (${baseballCarry}ft) > 11" (${softball11Carry}ft) > 12" (${softball12Carry}ft)`);
});
