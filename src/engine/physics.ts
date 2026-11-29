import type {
  BattedBallType,
  FrameRateAssessment,
  Point2D,
  SwingMetrics,
} from '../types/baseball';

export const REGULATION_BASEBALL_DIAMETER_M = 0.0735; // 2.90 inches
export const MPS_TO_MPH = 2.236936;
export const MPH_TO_MPS = 1 / MPS_TO_MPH;
export const METERS_TO_FEET = 3.28084;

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
 * Estimates pixels-per-meter from tripod distance assuming a standard ~68 deg horizontal phone FOV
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
 * Supports optional motion-blur streak length (in pixels) for <= 60fps mobile sensors.
 */
export function computeBatSpeedMph(
  barrelPoints: Point2D[],
  fps: number,
  pixelsPerMeter: number,
  frameWidthPx = 640,
  frameHeightPx = 360,
  blurStreakPx?: number,
  shutterDutyCycle = 0.45,
): { batSpeedMph: number; errorMph: number; motionBlurCompensated: boolean } {
  const assessment = getFrameRateAssessment(fps);
  if (barrelPoints.length < 2 || pixelsPerMeter <= 0 || fps <= 0) {
    return {
      batSpeedMph: 0,
      errorMph: assessment.expectedVelocityErrorMph,
      motionBlurCompensated: false,
    };
  }

  // Evaluate peak segment velocity over the final pre-contact frames
  const segmentSpeeds: number[] = [];
  for (let i = 1; i < barrelPoints.length; i++) {
    const dxPx = (barrelPoints[i].x - barrelPoints[i - 1].x) * frameWidthPx;
    const dyPx = (barrelPoints[i].y - barrelPoints[i - 1].y) * frameHeightPx;
    const distM = Math.hypot(dxPx, dyPx) / pixelsPerMeter;
    const speedMph = distM * fps * MPS_TO_MPH;
    if (Number.isFinite(speedMph) && speedMph > 10 && speedMph < 125) {
      segmentSpeeds.push(speedMph);
    }
  }

  let centroidSpeed =
    segmentSpeeds.length > 0
      ? Math.max(...segmentSpeeds.slice(-3))
      : 0;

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

/**
 * Computes ball exit velocity (mph), launch angle (deg), and drag-adjusted carry distance (ft)
 * from post-contact tracked ball coordinates.
 */
export function computeBallTrajectory(
  ballPoints: Point2D[],
  fps: number,
  pixelsPerMeter: number,
  launchDirection: 'right' | 'left',
  frameWidthPx = 640,
  frameHeightPx = 360,
): {
  exitVelocityMph: number;
  launchAngleDeg: number;
  estimatedDistanceFt: number;
  errorMph: number;
} {
  const assessment = getFrameRateAssessment(fps);
  if (ballPoints.length < 2 || pixelsPerMeter <= 0 || fps <= 0) {
    return {
      exitVelocityMph: 0,
      launchAngleDeg: 0,
      estimatedDistanceFt: 0,
      errorMph: assessment.expectedVelocityErrorMph,
    };
  }

  // Use first 2-4 post-contact points before aerodynamic drag slows the ball
  const sample = ballPoints.slice(0, Math.min(4, ballPoints.length));
  let totalVx = 0;
  let totalVy = 0;
  let count = 0;
  const dt = 1 / fps;

  for (let i = 1; i < sample.length; i++) {
    const rawDxPx = (sample[i].x - sample[i - 1].x) * frameWidthPx;
    const dxPx = launchDirection === 'right' ? rawDxPx : -rawDxPx;
    // Compensate tiny half-step gravity drop over dt so initial launch angle is true
    const dyPx = (sample[i - 1].y - sample[i].y) * frameHeightPx;
    const vxMps = dxPx / pixelsPerMeter / dt;
    const vyMps = dyPx / pixelsPerMeter / dt + 0.5 * 9.81 * dt * (2 * i - 1);
    if (vxMps > 4) {
      totalVx += vxMps;
      totalVy += vyMps;
      count++;
    }
  }

  if (count === 0) {
    return {
      exitVelocityMph: 0,
      launchAngleDeg: 0,
      estimatedDistanceFt: 0,
      errorMph: assessment.expectedVelocityErrorMph,
    };
  }

  const avgVx = totalVx / count;
  const avgVy = totalVy / count;
  const speedMps = Math.hypot(avgVx, avgVy);
  const exitVelocityMph = round1(Math.min(125, speedMps * MPS_TO_MPH));
  const launchAngleDeg = round1((Math.atan2(avgVy, avgVx) * 180) / Math.PI);
  const estimatedDistanceFt = estimateCarryDistanceFt(exitVelocityMph, launchAngleDeg);

  return {
    exitVelocityMph,
    launchAngleDeg,
    estimatedDistanceFt,
    errorMph: round1(assessment.expectedVelocityErrorMph * 1.1),
  };
}

/**
 * Estimates baseball carry distance (feet) with quadratic aerodynamic drag (Cd ~ 0.34)
 * starting from tee height (~0.95m).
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

  // Drag constant k = 0.5 * rho * Cd * A / m  (~0.0052 m^-1 for a baseball)
  const kDrag = 0.0052;
  const g = 9.81;
  const dt = 0.02;

  for (let step = 0; step < 600 && y > 0; step++) {
    const v = Math.hypot(vx, vy);
    const ax = -kDrag * v * vx;
    const ay = -g - kDrag * v * vy;
    vx += ax * dt;
    vy += ay * dt;
    x += vx * dt;
    y += vy * dt;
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
  );
  const ball = computeBallTrajectory(
    params.ballPoints,
    params.fps,
    params.pixelsPerMeter,
    params.launchDirection,
    width,
    height,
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

  // Biomechanical contact efficiency index (0-100) combining smash factor & launch window
  const angleDistanceFromIdeal = Math.abs(ball.launchAngleDeg - 18);
  const angleScore = Math.max(0, 100 - angleDistanceFromIdeal * 2.4);
  const smashScore = Math.max(0, Math.min(100, ((smashFactor - 0.9) / 0.34) * 100));
  const contactQualityScore = Math.round(angleScore * 0.45 + smashScore * 0.55);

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
    motionBlurCompensated: bat.motionBlurCompensated,
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
