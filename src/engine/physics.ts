import type {
  BallStreakDetection,
  BattedBallType,
  FrameRateAssessment,
  MeasurementConfidence,
  Point2D,
  SwingMetrics,
} from '../types/baseball';

export const REGULATION_BASEBALL_DIAMETER_M = 0.0735; // 2.90 inches
export const INCHES_TO_METERS = 0.0254;
export const MPS_TO_MPH = 2.236936;
export const MPH_TO_MPS = 1 / MPS_TO_MPH;
export const METERS_TO_FEET = 3.28084;
export const DEFAULT_ROLLING_SHUTTER_MS = 12; // Typical mobile smartphone CMOS row readout (~10-16ms)

/**
 * Computes calibrated pixels-per-meter at the perpendicular tee plane.
 */
export function calibratePixelsPerMeter(
  referencePixels: number,
  referenceMeters: number,
): number {
  if (referencePixels <= 0 || referenceMeters <= 0) {
    throw new Error('Calibration reference dimensions must be positive');
  }
  return referencePixels / referenceMeters;
}

/**
 * Computes calibrated pixels-per-meter from two normalized on-screen taps
 * on a known physical object in the tee plane (e.g., 30" tee stem or 33" bat).
 */
export function computeScaleCalibrationPpm(
  p1: Point2D,
  p2: Point2D,
  referenceInches: number,
  frameWidthPx = 640,
  frameHeightPx = 360,
): number {
  if (referenceInches <= 0) {
    throw new Error('Reference length in inches must be positive');
  }
  const dxPx = (p2.x - p1.x) * frameWidthPx;
  const dyPx = (p2.y - p1.y) * frameHeightPx;
  const spanPx = Math.hypot(dxPx, dyPx);
  if (spanPx < 4) {
    throw new Error('Two calibration points must be at least 4 pixels apart');
  }
  const referenceMeters = referenceInches * INCHES_TO_METERS;
  return calibratePixelsPerMeter(spanPx, referenceMeters);
}

/**
 * Estimates pixels-per-meter from tripod distance assuming a standard ~66 deg horizontal phone FOV
 * at a given processing canvas width (default 640px).
 */
export function estimatePpmFromTripodDistance(
  cameraDistanceM: number,
  frameWidthPx = 640,
  horizontalFovDeg = 66,
): number {
  const clampedDist = Math.max(1.2, Math.min(8.0, cameraDistanceM));
  const halfFovRad = ((horizontalFovDeg / 2) * Math.PI) / 180;
  const visibleWidthM = 2 * clampedDist * Math.tan(halfFovRad);
  return frameWidthPx / visibleWidthM;
}

/**
 * Adjusts a frame capture timestamp (seconds) for CMOS top-to-bottom rolling shutter readout.
 * Objects near the top of the frame (smaller normalized y) are sampled earlier than objects near the bottom.
 */
export function correctRollingShutterTime(
  frameTimeSec: number,
  normalizedY: number,
  readoutMs = DEFAULT_ROLLING_SHUTTER_MS,
): number {
  const clampedY = Math.max(0, Math.min(1, normalizedY));
  return frameTimeSec + clampedY * (Math.max(0, readoutMs) / 1000);
}

/**
 * Quantifies mobile camera sensor constraints at a given FPS so coaches understand
 * motion blur, shutter speed, and velocity error margins.
 */
export function getFrameRateAssessment(fps: number): FrameRateAssessment {
  const safeFps = Math.max(15, Math.min(480, fps));
  const frameIntervalMs = 1000 / safeFps;

  // 90 mph = 1584 inches/sec; 75 mph = 1320 inches/sec
  const ballTravelPerFrameInchesAt90Mph = (90 * 17.6 * 12) / safeFps;
  const batTravelPerFrameInchesAt75Mph = (75 * 17.6 * 12) / safeFps;

  if (safeFps < 45) {
    return {
      fps: safeFps,
      frameIntervalMs: round1(frameIntervalMs),
      ballTravelPerFrameInchesAt90Mph: round1(ballTravelPerFrameInchesAt90Mph),
      batTravelPerFrameInchesAt75Mph: round1(batTravelPerFrameInchesAt75Mph),
      expectedVelocityErrorMph: 4.5,
      tierLabel: 'Standard (Blur-Compensated)',
      recommendation:
        'At 30 fps a 90 mph ball moves ~53 in/frame. Place tripod 2.8m+ back and shoot in bright light so motion-blur streak length supplements centroid tracking.',
    };
  }
  if (safeFps < 100) {
    return {
      fps: safeFps,
      frameIntervalMs: round1(frameIntervalMs),
      ballTravelPerFrameInchesAt90Mph: round1(ballTravelPerFrameInchesAt90Mph),
      batTravelPerFrameInchesAt75Mph: round1(batTravelPerFrameInchesAt75Mph),
      expectedVelocityErrorMph: 2.4,
      tierLabel: 'Enhanced Mobile',
      recommendation:
        '60 fps captures 2–3 post-contact ball frames across a 2.5m field of view. Use bright overhead lighting for crisp barrel-edge contrast.',
    };
  }
  if (safeFps < 200) {
    return {
      fps: safeFps,
      frameIntervalMs: round1(frameIntervalMs),
      ballTravelPerFrameInchesAt90Mph: round1(ballTravelPerFrameInchesAt90Mph),
      batTravelPerFrameInchesAt75Mph: round1(batTravelPerFrameInchesAt75Mph),
      expectedVelocityErrorMph: 1.2,
      tierLabel: 'High-Speed Optimal',
      recommendation:
        '120 fps resolves barrel acceleration and launch vector with minimal rolling-shutter skew. Ideal for tripod tee sessions.',
    };
  }
  return {
    fps: safeFps,
    frameIntervalMs: round1(frameIntervalMs),
    ballTravelPerFrameInchesAt90Mph: round1(ballTravelPerFrameInchesAt90Mph),
    batTravelPerFrameInchesAt75Mph: round1(batTravelPerFrameInchesAt75Mph),
    expectedVelocityErrorMph: 0.7,
    tierLabel: 'Broadcast Slow-Mo',
    recommendation:
      '240 fps captures sub-millisecond barrel plane detail and exact ball deformation off the tee cup.',
  };
}

/**
 * Computes peak pre-contact bat barrel speed (mph) from normalized barrel-tip positions.
 * Supports true per-frame timestamps (preferred over uniform 1/fps) and optional
 * motion-blur streak length (in pixels) for <= 60fps mobile sensors.
 */
export function computeBatSpeedMph(
  barrelPoints: Point2D[],
  fps: number,
  pixelsPerMeter: number,
  frameWidthPx = 640,
  frameHeightPx = 360,
  blurStreakPx?: number,
  shutterDutyCycle = 0.45,
  timestampsSec?: number[],
): { batSpeedMph: number; errorMph: number; motionBlurCompensated: boolean } {
  const assessment = getFrameRateAssessment(fps);
  if (barrelPoints.length < 2 || pixelsPerMeter <= 0 || fps <= 0) {
    return {
      batSpeedMph: 0,
      errorMph: assessment.expectedVelocityErrorMph,
      motionBlurCompensated: false,
    };
  }

  const useTimestamps =
    Array.isArray(timestampsSec) && timestampsSec.length === barrelPoints.length;

  const segmentSpeeds: number[] = [];
  for (let i = 1; i < barrelPoints.length; i++) {
    const dt = useTimestamps ? timestampsSec[i] - timestampsSec[i - 1] : 1 / fps;
    if (!Number.isFinite(dt) || dt <= 0.001 || dt > 0.25) continue;

    const dxPx = (barrelPoints[i].x - barrelPoints[i - 1].x) * frameWidthPx;
    const dyPx = (barrelPoints[i].y - barrelPoints[i - 1].y) * frameHeightPx;
    const distM = Math.hypot(dxPx, dyPx) / pixelsPerMeter;
    const speedMph = (distM / dt) * MPS_TO_MPH;
    if (Number.isFinite(speedMph) && speedMph > 10 && speedMph < 125) {
      segmentSpeeds.push(speedMph);
    }
  }

  let centroidSpeed =
    segmentSpeeds.length > 0 ? Math.max(...segmentSpeeds.slice(-3)) : 0;

  let motionBlurCompensated = false;
  // At low mobile FPS (<= 60fps), elongated barrel blur length = v * t_exposure
  if (fps <= 60 && blurStreakPx && blurStreakPx > 14 && centroidSpeed > 0) {
    const exposureSec = shutterDutyCycle / fps;
    const blurSpeedMph = (blurStreakPx / pixelsPerMeter / exposureSec) * MPS_TO_MPH;
    if (blurSpeedMph > 25 && blurSpeedMph < 115) {
      centroidSpeed = centroidSpeed * 0.72 + blurSpeedMph * 0.28;
      motionBlurCompensated = true;
    }
  }

  return {
    batSpeedMph: round1(centroidSpeed),
    errorMph: assessment.expectedVelocityErrorMph,
    motionBlurCompensated,
  };
}

/**
 * Computes attack angle (bat/club vertical path angle in degrees) entering contact.
 * Positive = upward swing path through the zone (e.g. +8° to +16°),
 * Negative = chopping/downward swing path.
 */
export function computeAttackAngleDeg(
  barrelPoints: Point2D[],
  launchDirection: 'right' | 'left',
  frameWidthPx = 640,
  frameHeightPx = 360,
): number {
  if (barrelPoints.length < 2) return 0;
  const recent = barrelPoints.slice(-3);
  const start = recent[0];
  const end = recent[recent.length - 1];

  const rawDx = (end.x - start.x) * frameWidthPx;
  const dx = launchDirection === 'right' ? rawDx : -rawDx;
  // Image Y increases downward; upward swing means end.y < start.y -> positive dy
  const dy = (start.y - end.y) * frameHeightPx;

  if (Math.hypot(dx, dy) < 2) return 0;
  const angle = (Math.atan2(dy, Math.max(1, dx)) * 180) / Math.PI;
  return round1(Math.max(-35, Math.min(45, angle)));
}

export interface BallTrajectorySample {
  x: number;
  y: number;
  tSec: number;
  streak?: BallStreakDetection | null;
}

export interface ParabolicTrajectoryFit {
  exitVelocityMph: number;
  launchAngleDeg: number;
  estimatedDistanceFt: number;
  errorMph: number;
  residualPx: number;
  rollingShutterCorrected: boolean;
  motionBlurCompensated: boolean;
  pointsUsed: number;
}

/**
 * Gravity-constrained ordinary least-squares parabolic trajectory fit with rolling-shutter
 * row-time correction:
 *   x(t) = x0 + vx0 * t
 *   y(t) + 0.5 * g * t^2 = y0 + vy0 * t
 * Solving linear OLS on (t, x) and (t, y + 0.5*g*t^2) is numerically exact for >= 2 samples,
 * resilient to noise for 3–6 post-contact frames, and accounts for CMOS rolling shutter.
 */
export function fitParabolicBallTrajectory(params: {
  samples: BallTrajectorySample[];
  fps: number;
  pixelsPerMeter: number;
  launchDirection: 'right' | 'left';
  frameWidthPx?: number;
  frameHeightPx?: number;
  rollingShutterMs?: number;
  shutterDutyCycle?: number;
}): ParabolicTrajectoryFit {
  const {
    samples,
    fps,
    pixelsPerMeter,
    launchDirection,
    frameWidthPx = 640,
    frameHeightPx = 360,
    rollingShutterMs = DEFAULT_ROLLING_SHUTTER_MS,
    shutterDutyCycle = 0.45,
  } = params;

  const assessment = getFrameRateAssessment(fps);
  if (samples.length < 2 || pixelsPerMeter <= 0 || fps <= 0) {
    return {
      exitVelocityMph: 0,
      launchAngleDeg: 0,
      estimatedDistanceFt: 0,
      errorMph: assessment.expectedVelocityErrorMph,
      residualPx: 0,
      rollingShutterCorrected: false,
      motionBlurCompensated: false,
      pointsUsed: 0,
    };
  }

  const g = 9.81;
  const dir = launchDirection === 'right' ? 1 : -1;
  // Cap to early ballistic flight (first 6 points) before quadratic drag curves vx significantly
  const rawSlice = samples.slice(0, Math.min(6, samples.length));
  const useRollingShutter = rollingShutterMs > 0;

  // Apply rolling-shutter row-readout correction to each point's timestamp
  const origin = rawSlice[0];
  const tOrigin = useRollingShutter
    ? correctRollingShutterTime(origin.tSec, origin.y, rollingShutterMs)
    : origin.tSec;

  const pts: { t: number; xM: number; yM: number; yAdjM: number; streak?: BallStreakDetection | null }[] = [];
  for (let i = 0; i < rawSlice.length; i++) {
    const s = rawSlice[i];
    const tEff =
      (useRollingShutter ? correctRollingShutterTime(s.tSec, s.y, rollingShutterMs) : s.tSec) -
      tOrigin;
    if (i > 0 && (tEff <= pts[pts.length - 1].t + 0.0005 || tEff > 0.35)) {
      continue;
    }
    const xM = (dir * (s.x - origin.x) * frameWidthPx) / pixelsPerMeter;
    const yM = ((origin.y - s.y) * frameHeightPx) / pixelsPerMeter;
    // Reject obvious backward outliers after t = 0
    if (i > 0 && xM < -0.08) continue;
    pts.push({
      t: tEff,
      xM,
      yM,
      yAdjM: yM + 0.5 * g * tEff * tEff,
      streak: s.streak,
    });
  }

  if (pts.length < 2) {
    return {
      exitVelocityMph: 0,
      launchAngleDeg: 0,
      estimatedDistanceFt: 0,
      errorMph: assessment.expectedVelocityErrorMph,
      residualPx: 0,
      rollingShutterCorrected: useRollingShutter,
      motionBlurCompensated: false,
      pointsUsed: pts.length,
    };
  }

  // Linear OLS for x(t) = x0 + vx * t and yAdj(t) = y0 + vy * t
  const n = pts.length;
  let sumT = 0;
  let sumT2 = 0;
  let sumX = 0;
  let sumTX = 0;
  let sumY = 0;
  let sumTY = 0;

  for (const p of pts) {
    sumT += p.t;
    sumT2 += p.t * p.t;
    sumX += p.xM;
    sumTX += p.t * p.xM;
    sumY += p.yAdjM;
    sumTY += p.t * p.yAdjM;
  }

  const denom = n * sumT2 - sumT * sumT;
  if (Math.abs(denom) < 1e-12) {
    return {
      exitVelocityMph: 0,
      launchAngleDeg: 0,
      estimatedDistanceFt: 0,
      errorMph: assessment.expectedVelocityErrorMph,
      residualPx: 0,
      rollingShutterCorrected: useRollingShutter,
      motionBlurCompensated: false,
      pointsUsed: pts.length,
    };
  }

  let vx = (n * sumTX - sumT * sumX) / denom;
  const x0 = (sumX - vx * sumT) / n;
  let vy = (n * sumTY - sumT * sumY) / denom;
  const y0 = (sumY - vy * sumT) / n;

  if (vx <= 4) {
    return {
      exitVelocityMph: 0,
      launchAngleDeg: 0,
      estimatedDistanceFt: 0,
      errorMph: assessment.expectedVelocityErrorMph,
      residualPx: 0,
      rollingShutterCorrected: useRollingShutter,
      motionBlurCompensated: false,
      pointsUsed: pts.length,
    };
  }

  // Compute RMS fit residual in pixels to measure trajectory cleanliness
  let sqErrPx = 0;
  for (const p of pts) {
    const predX = x0 + vx * p.t;
    const predY = y0 + vy * p.t - 0.5 * g * p.t * p.t;
    const errM = Math.hypot(p.xM - predX, p.yM - predY);
    const errPx = errM * pixelsPerMeter;
    sqErrPx += errPx * errPx;
  }
  const residualPx = round1(Math.sqrt(sqErrPx / n));

  // Supplement with elongated motion-blur streak speed when only 2 points exist at <= 60fps
  let motionBlurCompensated = false;
  let speedMps = Math.hypot(vx, vy);
  const streakSamples = pts
    .map((p) => p.streak)
    .filter((s): s is BallStreakDetection => Boolean(s && s.aspectRatio >= 1.8 && s.lengthPx > 14));

  if (fps <= 60 && streakSamples.length > 0) {
    const bestStreak = streakSamples.reduce((a, b) => (b.confidence > a.confidence ? b : a));
    // Subtract nominal baseball diameter in px from total streak length to get pure travel during exposure
    const ballDiamPx = REGULATION_BASEBALL_DIAMETER_M * pixelsPerMeter;
    const travelPx = Math.max(0, bestStreak.lengthPx - ballDiamPx);
    const exposureSec = shutterDutyCycle / fps;
    const streakSpeedMps = travelPx / pixelsPerMeter / exposureSec;
    if (streakSpeedMps > 12 && streakSpeedMps < 55) {
      const weight = pts.length === 2 ? 0.32 : 0.18;
      speedMps = speedMps * (1 - weight) + streakSpeedMps * weight;
      const angleRad = Math.atan2(vy, vx);
      vx = speedMps * Math.cos(angleRad);
      vy = speedMps * Math.sin(angleRad);
      motionBlurCompensated = true;
    }
  }

  const exitVelocityMph = round1(Math.min(125, speedMps * MPS_TO_MPH));
  const launchAngleDeg = round1((Math.atan2(vy, vx) * 180) / Math.PI);
  const estimatedDistanceFt = estimateCarryDistanceFt(exitVelocityMph, launchAngleDeg);

  // Error tightens slightly with more cleanly fitted points, widens if residual is noisy
  const residualPenalty = Math.min(4.0, residualPx * 0.12);
  const multiPointFactor = pts.length >= 4 ? 0.85 : pts.length === 3 ? 0.95 : 1.1;
  const errorMph = round1(assessment.expectedVelocityErrorMph * multiPointFactor + residualPenalty);

  return {
    exitVelocityMph,
    launchAngleDeg,
    estimatedDistanceFt,
    errorMph,
    residualPx,
    rollingShutterCorrected: useRollingShutter,
    motionBlurCompensated,
    pointsUsed: pts.length,
  };
}

/**
 * Computes ball exit velocity (mph), launch angle (deg), and aerodynamic carry distance (ft)
 * from post-contact tracked ball coordinates. Uses parabolic least-squares fitting and optional
 * real per-frame timestamps + rolling-shutter correction.
 */
export function computeBallTrajectory(
  ballPoints: Point2D[],
  fps: number,
  pixelsPerMeter: number,
  launchDirection: 'right' | 'left',
  frameWidthPx = 640,
  frameHeightPx = 360,
  timestampsSec?: number[],
  rollingShutterMs = 0,
  streaks?: (BallStreakDetection | null)[],
): {
  exitVelocityMph: number;
  launchAngleDeg: number;
  estimatedDistanceFt: number;
  errorMph: number;
  residualPx?: number;
  rollingShutterCorrected?: boolean;
  motionBlurCompensated?: boolean;
} {
  if (ballPoints.length < 2 || pixelsPerMeter <= 0 || fps <= 0) {
    const assessment = getFrameRateAssessment(fps);
    return {
      exitVelocityMph: 0,
      launchAngleDeg: 0,
      estimatedDistanceFt: 0,
      errorMph: assessment.expectedVelocityErrorMph,
    };
  }

  const useTimestamps =
    Array.isArray(timestampsSec) && timestampsSec.length === ballPoints.length;
  const dt = 1 / fps;

  const samples: BallTrajectorySample[] = ballPoints.map((pt, idx) => ({
    x: pt.x,
    y: pt.y,
    tSec: useTimestamps ? timestampsSec[idx] : idx * dt,
    streak: streaks?.[idx] ?? null,
  }));

  const fit = fitParabolicBallTrajectory({
    samples,
    fps,
    pixelsPerMeter,
    launchDirection,
    frameWidthPx,
    frameHeightPx,
    rollingShutterMs,
  });

  return {
    exitVelocityMph: fit.exitVelocityMph,
    launchAngleDeg: fit.launchAngleDeg,
    estimatedDistanceFt: fit.estimatedDistanceFt,
    errorMph: fit.errorMph,
    residualPx: fit.residualPx,
    rollingShutterCorrected: fit.rollingShutterCorrected,
    motionBlurCompensated: fit.motionBlurCompensated,
  };
}

/**
 * Estimates baseball carry distance (feet) using 2D aerodynamic trajectory integration with
 * quadratic drag (Cd ~ 0.34) AND backspin Magnus lift (spin rate estimated from launch angle
 * & exit velocity for tee hits, ~1200-2800 rpm), starting from tee height (~0.95m).
 */
export function estimateCarryDistanceFt(
  exitVelocityMph: number,
  launchAngleDeg: number,
): number {
  if (exitVelocityMph <= 15) return 0;
  const v0 = exitVelocityMph * MPH_TO_MPS;
  const rad = (launchAngleDeg * Math.PI) / 180;
  let vx = v0 * Math.cos(rad);
  let vy = v0 * Math.sin(rad);
  let x = 0;
  let y = 0.95; // Tee height in meters

  // Standard sea-level baseball constants: m = 0.145 kg, r = 0.03675 m, rho = 1.225 kg/m^3
  // Area A = pi * r^2 = 0.004243 m^2; 0.5 * rho * A / m = 0.01792 m^-1
  const aeroBase = 0.01792;
  const cd = 0.34;
  const radiusM = REGULATION_BASEBALL_DIAMETER_M / 2;
  const g = 9.81;
  const dt = 0.01;

  // Estimate realistic tee-hit backspin rate (rad/s):
  // Ground balls (<8°) often have slight topspin or low backspin; line drives & fly balls (12°–38°)
  // carry 1400–2800 rpm backspin depending on launch angle & exit velocity.
  const backspinRpm =
    launchAngleDeg < 5
      ? -300
      : Math.min(2900, 900 + Math.max(0, launchAngleDeg - 5) * 48 + Math.max(0, exitVelocityMph - 70) * 14);
  let omega = (backspinRpm * 2 * Math.PI) / 60; // rad/s (positive = backspin = upward lift)

  for (let step = 0; step < 1200 && y > 0; step++) {
    const v = Math.hypot(vx, vy);
    if (v < 0.5) break;

    // Spin parameter S = r * |omega| / v; empirical baseball lift coefficient Cl = 1 / (2.32 + 0.4 / S)
    const spinParam = (radiusM * Math.abs(omega)) / v;
    const clMag = spinParam > 0.001 ? Math.min(0.32, 1 / (2.32 + 0.4 / spinParam)) : 0;
    const cl = omega >= 0 ? clMag : -clMag;

    // Drag opposes velocity; Magnus lift acts perpendicular to velocity (rotated +90 deg for backspin)
    const dragAccel = aeroBase * cd * v;
    const liftAccel = aeroBase * cl * v;

    const ax = -dragAccel * vx - liftAccel * vy;
    const ay = -g - dragAccel * vy + liftAccel * vx;

    vx += ax * dt;
    vy += ay * dt;
    x += vx * dt;
    y += vy * dt;

    // Gentle aerodynamic spin decay (~3% per second)
    omega *= 1 - 0.03 * dt;
  }

  return Math.max(0, Math.round(x * METERS_TO_FEET));
}

/**
 * Off a stationary tee (v_pitch = 0), ideal collision efficiency (1 + q) yields
 * Smash Factor = EV / Bat Speed around 1.18 - 1.24 for sweet-spot contact.
 */
export function computeSmashFactor(
  exitVelocityMph: number,
  batSpeedMph: number,
): number {
  if (batSpeedMph <= 10 || exitVelocityMph <= 10) return 0;
  return Math.round((exitVelocityMph / batSpeedMph) * 100) / 100;
}

export function classifyBattedBall(launchAngleDeg: number): BattedBallType {
  if (launchAngleDeg < 10) return 'Ground Ball';
  if (launchAngleDeg < 25) return 'Line Drive';
  if (launchAngleDeg < 50) return 'Fly Ball';
  return 'Pop Up';
}

export function isSweetSpotContact(
  launchAngleDeg: number,
  smashFactor: number,
): boolean {
  return launchAngleDeg >= 8 && launchAngleDeg <= 32 && smashFactor >= 1.15;
}

export function buildSwingMetrics(params: {
  barrelPoints: Point2D[];
  ballPoints: Point2D[];
  fps: number;
  pixelsPerMeter: number;
  launchDirection: 'right' | 'left';
  frameWidthPx?: number;
  frameHeightPx?: number;
  blurStreakPx?: number;
  barrelTimestampsSec?: number[];
  ballTimestampsSec?: number[];
  ballStreaks?: (BallStreakDetection | null)[];
  rollingShutterMs?: number;
}): SwingMetrics {
  const width = params.frameWidthPx ?? 640;
  const height = params.frameHeightPx ?? 360;

  const bat = computeBatSpeedMph(
    params.barrelPoints,
    params.fps,
    params.pixelsPerMeter,
    width,
    height,
    params.blurStreakPx,
    0.45,
    params.barrelTimestampsSec,
  );
  const ball = computeBallTrajectory(
    params.ballPoints,
    params.fps,
    params.pixelsPerMeter,
    params.launchDirection,
    width,
    height,
    params.ballTimestampsSec,
    params.rollingShutterMs ?? DEFAULT_ROLLING_SHUTTER_MS,
    params.ballStreaks,
  );
  const attackAngleDeg = computeAttackAngleDeg(
    params.barrelPoints,
    params.launchDirection,
    width,
    height,
  );

  const smashFactor = computeSmashFactor(ball.exitVelocityMph, bat.batSpeedMph);
  const battedBallType = classifyBattedBall(ball.launchAngleDeg);
  const sweetSpot = isSweetSpotContact(ball.launchAngleDeg, smashFactor);

  // Explicit confidence assessment — never disguise unmeasured swings as verified telemetry
  let measurementConfidence: MeasurementConfidence = 'high';
  const notes: string[] = [];

  if (ball.exitVelocityMph <= 0 && bat.batSpeedMph <= 0) {
    measurementConfidence = 'unmeasured';
    notes.push('Insufficient tracked ball and barrel frames to compute speeds.');
  } else if (ball.exitVelocityMph <= 0) {
    measurementConfidence = 'low';
    notes.push('Ball streak was not cleanly tracked in the forward launch cone.');
  } else if (bat.batSpeedMph <= 0) {
    measurementConfidence = 'low';
    notes.push('Pre-contact barrel frames were missed; exit velocity only.');
  } else if (
    params.ballPoints.length < 3 ||
    (ball.residualPx !== undefined && ball.residualPx > 14) ||
    params.fps < 50
  ) {
    measurementConfidence = 'medium';
    if (params.fps < 50) notes.push('Low FPS capture — blur-assisted estimate.');
    if (params.ballPoints.length < 3) notes.push('Only 2 ball frames tracked in launch cone.');
    if (ball.residualPx !== undefined && ball.residualPx > 14) {
      notes.push(`Elevated parabolic fit residual (${ball.residualPx} px).`);
    }
  } else {
    notes.push('Multi-frame parabolic trajectory fit with rolling-shutter correction.');
  }

  // Biomechanical contact efficiency index (0-100) combining smash factor & launch window
  const angleDistanceFromIdeal = Math.abs(ball.launchAngleDeg - 18);
  const angleScore = Math.max(0, 100 - angleDistanceFromIdeal * 2.4);
  const smashScore =
    smashFactor > 0
      ? Math.max(0, Math.min(100, ((smashFactor - 0.9) / 0.34) * 100))
      : 0;
  const contactQualityScore =
    ball.exitVelocityMph > 0
      ? Math.round(angleScore * 0.45 + smashScore * 0.55)
      : 0;

  return {
    batSpeedMph: bat.batSpeedMph,
    batSpeedErrorMph: bat.errorMph,
    exitVelocityMph: ball.exitVelocityMph,
    exitVelocityErrorMph: ball.errorMph,
    launchAngleDeg: ball.launchAngleDeg,
    attackAngleDeg,
    smashFactor,
    estimatedDistanceFt: ball.estimatedDistanceFt,
    battedBallType,
    isSweetSpot: sweetSpot,
    contactQualityScore,
    capturedFps: params.fps,
    motionBlurCompensated: Boolean(bat.motionBlurCompensated || ball.motionBlurCompensated),
    measurementConfidence,
    measurementNotes: notes.join(' '),
    rollingShutterCorrected: Boolean(ball.rollingShutterCorrected),
    magnusLiftIncluded: true,
    trajectoryResidualPx: ball.residualPx ?? 0,
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
