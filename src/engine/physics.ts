import type {
  BallColorMode,
  BallStreakDetection,
  BallType,
  BattedBallType,
  CalibrationConfig,
  FrameRateAssessment,
  Handedness,
  MeasurementConfidence,
  MeasurementConfidenceDetails,
  PlayerProfile,
  Point2D,
  SwingMetrics,
} from '../types/baseball';

export const REGULATION_BASEBALL_DIAMETER_M = 0.0735; // 2.90 inches
export const REGULATION_BASEBALL_MASS_KG = 0.145; // 5.125 oz
export const SOFTBALL_11_DIAMETER_M = 0.0889; // 11.0 in circumference / pi (3.50 in diameter)
export const SOFTBALL_11_MASS_KG = 0.167; // ~5.9 oz
export const SOFTBALL_12_DIAMETER_M = 0.097; // 12.0 in circumference / pi (3.82 in diameter)
export const SOFTBALL_12_MASS_KG = 0.191; // ~6.75 oz
export const INCHES_TO_METERS = 0.0254;
export const MPS_TO_MPH = 2.236936;
export const MPH_TO_MPS = 1 / MPS_TO_MPH;
export const METERS_TO_FEET = 3.28084;
export const DEFAULT_ROLLING_SHUTTER_MS = 12; // Typical mobile smartphone CMOS row readout (~10-16ms)

export interface BallPhysicsPreset {
  ballType: BallType;
  label: string;
  shortLabel: string;
  diameterM: number;
  massKg: number;
  dragCoefficient: number;
  ballColorMode: BallColorMode;
}

export const BALL_TYPE_PRESETS: Record<BallType, BallPhysicsPreset> = {
  baseball: {
    ballType: 'baseball',
    label: 'Baseball (9")',
    shortLabel: 'Baseball',
    diameterM: 0.0737,
    massKg: 0.145,
    dragCoefficient: 0.34,
    ballColorMode: 'white',
  },
  softball_11: {
    ballType: 'softball_11',
    label: '11" Softball',
    shortLabel: '11" SB',
    diameterM: 0.0889,
    massKg: 0.167,
    dragCoefficient: 0.4,
    ballColorMode: 'yellow',
  },
  softball_12: {
    ballType: 'softball_12',
    label: '12" Softball',
    shortLabel: '12" SB',
    diameterM: 0.0965,
    massKg: 0.191,
    dragCoefficient: 0.42,
    ballColorMode: 'yellow',
  },
};

export function getBallPhysicsPreset(ballType?: BallType): BallPhysicsPreset {
  if (ballType && ballType in BALL_TYPE_PRESETS) {
    return BALL_TYPE_PRESETS[ballType];
  }
  return BALL_TYPE_PRESETS.baseball;
}

export function resolveActiveHandedness(
  profile: Pick<PlayerProfile, 'handedness' | 'bats'>,
  switchOverride?: Handedness,
): Handedness {
  if (profile.handedness === 'R') return 'RHH';
  if (profile.handedness === 'L') return 'LHH';
  return switchOverride ?? profile.bats ?? 'RHH';
}

export function applyProfileToCalibration(
  calibration: CalibrationConfig,
  profile: PlayerProfile,
  switchOverride?: Handedness,
): CalibrationConfig {
  const activeBats = resolveActiveHandedness(profile, switchOverride);
  const preset = getBallPhysicsPreset(profile.ballType);
  return {
    ...calibration,
    handedness: activeBats,
    launchDirection: activeBats === 'RHH' ? 'right' : 'left',
    ballType: preset.ballType,
    ballDiameterM: preset.diameterM,
    ballMassKg: preset.massKg,
    dragCoefficient: preset.dragCoefficient,
    ballColorMode: preset.ballColorMode,
  };
}

export function defaultBallMassKgForDiameter(ballDiameterM: number): number {
  if (ballDiameterM >= 0.093) return SOFTBALL_12_MASS_KG;
  if (ballDiameterM >= 0.083) return SOFTBALL_11_MASS_KG;
  return REGULATION_BASEBALL_MASS_KG;
}

/**
 * Scales CMOS rolling-shutter readout duration by measured capture FPS so high-frame-rate
 * sensor modes (120/240fps) do not over-correct row timing beyond a single frame interval.
 */
export function computeEffectiveRollingShutterMs(
  fps: number,
  nominalReadoutMs = DEFAULT_ROLLING_SHUTTER_MS,
): number {
  if (nominalReadoutMs <= 0) return 0;
  const safeFps = Math.max(15, Math.min(480, fps));
  return Math.round(Math.min(nominalReadoutMs, (1000 / safeFps) * 0.78) * 100) / 100;
}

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

export interface PostImpactBallFrame {
  tSec: number;
  candidates: BallStreakDetection[];
  frameIndex?: number;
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
  measurementConfidence: 'high' | 'medium' | 'low';
  inlierCount: number;
  rmsResidualPx: number;
  reasons: string[];
  confidenceDetails: MeasurementConfidenceDetails;
  inlierPoints?: { x: number; y: number; tSec: number; frameIndex?: number }[];
  rollCorrected?: boolean;
}

export interface CarryDistanceOptions {
  ballDiameterM?: number;
  ballMassKg?: number;
  teeHeightM?: number;
  airDensityKgM3?: number;
  dragCoefficient?: number;
}

interface WorldCandidate {
  framePos: number;
  frameIndex?: number;
  rawX: number;
  rawY: number;
  tRawSec: number;
  tEff: number;
  xM: number;
  yM: number;
  streak: BallStreakDetection | null;
  confidence: number;
}

function streakAngleDiffDeg(aDeg: number, bDeg: number): number {
  let diff = Math.abs(aDeg - bDeg) % 180;
  if (diff > 90) diff = 180 - diff;
  return diff;
}

function worldToDirectedImageAngleDeg(
  vxWorld: number,
  vyWorld: number,
  dir: number,
  cosRoll: number,
  sinRoll: number,
): number {
  const imgVxWorld = dir * vxWorld;
  const imgVyWorld = vyWorld;
  const imgVx = imgVxWorld * cosRoll - imgVyWorld * sinRoll;
  const imgVy = imgVxWorld * sinRoll + imgVyWorld * cosRoll;
  return (Math.atan2(imgVy, dir * imgVx) * 180) / Math.PI;
}

function makeFailedFit(params: {
  fps: number;
  rollingShutterCorrected: boolean;
  rollCorrected: boolean;
  inlierCount: number;
  reason: string;
}): ParabolicTrajectoryFit {
  const assessment = getFrameRateAssessment(params.fps);
  const reasons = [params.reason];
  return {
    exitVelocityMph: 0,
    launchAngleDeg: 0,
    estimatedDistanceFt: 0,
    errorMph: assessment.expectedVelocityErrorMph,
    residualPx: 0,
    rollingShutterCorrected: params.rollingShutterCorrected,
    motionBlurCompensated: false,
    pointsUsed: params.inlierCount,
    measurementConfidence: 'low',
    inlierCount: params.inlierCount,
    rmsResidualPx: 0,
    reasons,
    confidenceDetails: {
      level: 'low',
      inlierCount: params.inlierCount,
      rmsResidualPx: 0,
      reasons,
    },
    inlierPoints: [],
    rollCorrected: params.rollCorrected,
  };
}

function buildConfidenceDetails(params: {
  fps: number;
  inlierCount: number;
  rmsResidualPx: number;
  extraReasons?: string[];
}): MeasurementConfidenceDetails {
  const reasons: string[] = [];
  let level: 'high' | 'medium' | 'low' = 'high';

  if (params.inlierCount < 2) {
    level = 'low';
    reasons.push('Fewer than 2 consistent post-impact ball frames tracked.');
  } else if (params.rmsResidualPx > 14) {
    level = 'low';
    reasons.push(`High trajectory residual (${params.rmsResidualPx} px RMS).`);
  } else if (params.inlierCount === 2 && params.fps < 50) {
    level = 'low';
    reasons.push('Only 2 inlier frames captured at low frame rate (<50 fps).');
  } else if (params.inlierCount >= 3 && params.rmsResidualPx <= 6.5 && params.fps >= 50) {
    level = 'high';
    reasons.push(
      `Clean multi-frame RANSAC parabolic fit (${params.inlierCount} inliers, ${params.rmsResidualPx} px RMS).`,
    );
  } else {
    level = 'medium';
    if (params.inlierCount === 2) {
      reasons.push('Only 2 post-impact inlier frames available for trajectory fit.');
    }
    if (params.rmsResidualPx > 6.5) {
      reasons.push(`Moderate trajectory residual (${params.rmsResidualPx} px RMS).`);
    }
    if (params.fps < 50) {
      reasons.push(`Low capture frame rate (${params.fps} fps) increases uncertainty.`);
    }
  }

  if (params.extraReasons && params.extraReasons.length > 0) {
    reasons.push(...params.extraReasons);
  }

  return {
    level,
    inlierCount: params.inlierCount,
    rmsResidualPx: params.rmsResidualPx,
    reasons,
  };
}

function imageToWorldPoint(
  normX: number,
  normY: number,
  originX: number,
  originY: number,
  frameWidthPx: number,
  frameHeightPx: number,
  pixelsPerMeter: number,
  dir: number,
  cosRoll: number,
  sinRoll: number,
): { xM: number; yM: number } {
  const imgDxM = ((normX - originX) * frameWidthPx) / pixelsPerMeter;
  const imgDyUpM = ((originY - normY) * frameHeightPx) / pixelsPerMeter;
  // Un-rotate clockwise camera roll (rollRad) back to world-level coordinates
  const wx = imgDxM * cosRoll + imgDyUpM * sinRoll;
  const wy = -imgDxM * sinRoll + imgDyUpM * cosRoll;
  return { xM: dir * wx, yM: wy };
}

function solveLinearParabolicOls(
  pts: { t: number; xM: number; yM: number }[],
  g: number,
): { x0: number; y0: number; vx: number; vy: number } | null {
  const n = pts.length;
  if (n < 2) return null;

  let sumT = 0;
  let sumT2 = 0;
  let sumX = 0;
  let sumTX = 0;
  let sumY = 0;
  let sumTY = 0;

  for (const p of pts) {
    const yAdj = p.yM + 0.5 * g * p.t * p.t;
    sumT += p.t;
    sumT2 += p.t * p.t;
    sumX += p.xM;
    sumTX += p.t * p.xM;
    sumY += yAdj;
    sumTY += p.t * yAdj;
  }

  const denom = n * sumT2 - sumT * sumT;
  if (Math.abs(denom) < 1e-12) return null;

  const vx = (n * sumTX - sumT * sumX) / denom;
  const x0 = (sumX - vx * sumT) / n;
  const vy = (n * sumTY - sumT * sumY) / denom;
  const y0 = (sumY - vy * sumT) / n;
  if (!Number.isFinite(vx) || !Number.isFinite(vy)) return null;
  return { x0, y0, vx, vy };
}

/**
 * Multi-Frame RANSAC Parabolic Solver + OLS Refit consuming top-K `ballCandidates` across
 * post-impact frames `[t_hit + 1 .. t_hit + 12]`.
 *
 * - Never derives final Exit Velocity from a single `(teePoint -> frame 1)` delta.
 * - Applies FPS-scaled rolling-shutter row timestamp compensation `t'_k = t_k + cy * t_readout`.
 * - Rejects bat/tee/sleeve outliers automatically via streak-orientation alignment
 *   (`|theta - atan2(vy, vx)| < 18°` when `aspectRatio > 1.8`).
 * - Rotates coordinates by `cameraRollDeg` so gravity acts strictly vertically and launch angle is roll-corrected.
 * - Refits `(vx, vy)` via OLS across all inliers and computes RK4 aerodynamic carry distance.
 */
export function solveMultiFrameBallTrajectory(params: {
  frames: PostImpactBallFrame[];
  teePoint?: Point2D;
  fps: number;
  pixelsPerMeter: number;
  launchDirection: 'right' | 'left';
  frameWidthPx?: number;
  frameHeightPx?: number;
  rollingShutterMs?: number;
  cameraRollDeg?: number;
  ballDiameterM?: number;
  ballMassKg?: number;
  shutterDutyCycle?: number;
}): ParabolicTrajectoryFit {
  const {
    frames,
    teePoint,
    fps,
    pixelsPerMeter,
    launchDirection,
    frameWidthPx = 640,
    frameHeightPx = 360,
    cameraRollDeg = 0,
    ballDiameterM = REGULATION_BASEBALL_DIAMETER_M,
    ballMassKg,
    shutterDutyCycle = 0.45,
  } = params;

  const effectiveReadoutMs =
    params.rollingShutterMs !== undefined
      ? params.rollingShutterMs
      : computeEffectiveRollingShutterMs(fps);
  const useRollingShutter = effectiveReadoutMs > 0;
  const rollCorrected = Math.abs(cameraRollDeg) > 0.05;

  const validFrames = frames
    .filter((f) => Number.isFinite(f.tSec) && f.candidates.length > 0)
    .slice()
    .sort((a, b) => a.tSec - b.tSec)
    .slice(0, 12);

  if (pixelsPerMeter <= 0 || fps <= 0 || validFrames.length < 2) {
    return makeFailedFit({
      fps,
      rollingShutterCorrected: useRollingShutter,
      rollCorrected,
      inlierCount: validFrames.length,
      reason:
        'Fewer than 2 post-impact ball frames tracked — cannot reliably compute EV from a single frame delta.',
    });
  }

  const g = 9.81;
  const dir = launchDirection === 'right' ? 1 : -1;
  const rollRad = (cameraRollDeg * Math.PI) / 180;
  const cosRoll = Math.cos(rollRad);
  const sinRoll = Math.sin(rollRad);

  const originX = teePoint ? teePoint.x : validFrames[0].candidates[0].cx;
  const originY = teePoint ? teePoint.y : validFrames[0].candidates[0].cy;
  const tBase = validFrames[0].tSec;

  const frameGroups: WorldCandidate[][] = validFrames.map((frame, framePos) =>
    frame.candidates.map((cand) => {
      const world = imageToWorldPoint(
        cand.cx,
        cand.cy,
        originX,
        originY,
        frameWidthPx,
        frameHeightPx,
        pixelsPerMeter,
        dir,
        cosRoll,
        sinRoll,
      );
      const tEff =
        (useRollingShutter
          ? correctRollingShutterTime(frame.tSec, cand.cy, effectiveReadoutMs)
          : frame.tSec) - tBase;
      return {
        framePos,
        frameIndex: frame.frameIndex,
        rawX: cand.cx,
        rawY: cand.cy,
        tRawSec: frame.tSec,
        tEff,
        xM: world.xM,
        yM: world.yM,
        streak: cand,
        confidence: cand.confidence ?? 0.5,
      };
    }),
  );

  // Guard against degenerate identical timestamps across frames
  const tSpan =
    frameGroups[frameGroups.length - 1][0].tRawSec - frameGroups[0][0].tRawSec;
  if (tSpan <= 0.0005) {
    return makeFailedFit({
      fps,
      rollingShutterCorrected: useRollingShutter,
      rollCorrected,
      inlierCount: 1,
      reason: 'Post-impact frames share identical timestamps — insufficient temporal baseline.',
    });
  }

  const inlierThresholdPx = Math.max(10, Math.min(22, ballDiameterM * pixelsPerMeter * 0.95));
  const threshSq = inlierThresholdPx * inlierThresholdPx;

  let bestScore = -Infinity;
  let bestInliers: WorldCandidate[] = [];
  let rejectedOrientationCount = 0;

  const orientationAligned = (
    cand: WorldCandidate,
    vx: number,
    vyAtBase: number,
  ): boolean => {
    const s = cand.streak;
    if (!s || s.aspectRatio <= 1.8) return true;
    const instVy = vyAtBase - g * cand.tEff;
    const trajAngleImgDeg = worldToDirectedImageAngleDeg(vx, instVy, dir, cosRoll, sinRoll);
    return streakAngleDiffDeg(s.angleDeg, trajAngleImgDeg) < 18;
  };

  // Deterministic exhaustive pair RANSAC across distinct post-impact frames
  for (let i = 0; i < frameGroups.length - 1; i++) {
    for (let j = i + 1; j < frameGroups.length; j++) {
      for (const p1 of frameGroups[i]) {
        for (const p2 of frameGroups[j]) {
          const dt = p2.tEff - p1.tEff;
          if (dt <= 0.0005 || dt > 0.35) continue;

          const vx = (p2.xM - p1.xM) / dt;
          if (vx < 5 || vx > 60) continue;

          const vy1 = (p2.yM - p1.yM + 0.5 * g * dt * dt) / dt;
          const vyBase = vy1 + g * p1.tEff;
          const speed = Math.hypot(vx, vyBase);
          if (speed < 8 || speed > 62) continue;

          const launchDeg = (Math.atan2(vyBase, vx) * 180) / Math.PI;
          if (launchDeg < -35 || launchDeg > 75) continue;

          const x0 = p1.xM - vx * p1.tEff;
          const y0 = p1.yM - vyBase * p1.tEff + 0.5 * g * p1.tEff * p1.tEff;

          // Seed pair itself must satisfy streak-orientation alignment when elongated
          if (!orientationAligned(p1, vx, vyBase) || !orientationAligned(p2, vx, vyBase)) {
            rejectedOrientationCount++;
            continue;
          }

          // Optional teePoint back-projection sanity check
          let teePenalty = 0;
          if (teePoint) {
            const tauHit = -x0 / vx;
            const yAtTee = y0 + vyBase * tauHit - 0.5 * g * tauHit * tauHit;
            if (Math.abs(yAtTee) > 0.45 || tauHit < -0.18 || tauHit > 0.015) {
              continue;
            }
            teePenalty = Math.abs(yAtTee) * 10;
          }

          const currentInliers: WorldCandidate[] = [];
          let msacErr = 0;
          let confSum = 0;

          for (const group of frameGroups) {
            let bestCand: WorldCandidate | null = null;
            let bestErrSq = threshSq;
            for (const cand of group) {
              if (!orientationAligned(cand, vx, vyBase)) continue;
              const predX = x0 + vx * cand.tEff;
              const predY = y0 + vyBase * cand.tEff - 0.5 * g * cand.tEff * cand.tEff;
              const errPx = Math.hypot(cand.xM - predX, cand.yM - predY) * pixelsPerMeter;
              const errSq = errPx * errPx;
              if (errSq < bestErrSq) {
                bestErrSq = errSq;
                bestCand = cand;
              }
            }
            if (bestCand) {
              currentInliers.push(bestCand);
              msacErr += bestErrSq;
              confSum += bestCand.confidence;
            } else {
              msacErr += threshSq;
            }
          }

          if (currentInliers.length < 2) continue;

          // Maximize inlier count first, then minimize MSAC error + tee offset, tie-break by confidence
          const score =
            currentInliers.length * 10000 -
            (msacErr / Math.max(1, frameGroups.length)) * 12 +
            confSum * 4 -
            teePenalty;

          if (score > bestScore) {
            bestScore = score;
            bestInliers = currentInliers;
          }
        }
      }
    }
  }

  if (bestInliers.length < 2) {
    return makeFailedFit({
      fps,
      rollingShutterCorrected: useRollingShutter,
      rollCorrected,
      inlierCount: bestInliers.length,
      reason:
        rejectedOrientationCount > 0
          ? 'All trajectory candidates were rejected due to streak-orientation mismatch or implausible speed.'
          : 'Could not find a consistent parabolic trajectory across post-impact frames.',
    });
  }

  // OLS Refit across all inliers, with one re-verification pass for orientation & residual tightness
  const refTime = bestInliers[0].tEff;
  let activeInliers = bestInliers;
  let ols = solveLinearParabolicOls(
    activeInliers.map((p) => ({ t: p.tEff - refTime, xM: p.xM, yM: p.yM })),
    g,
  );
  if (!ols) {
    return makeFailedFit({
      fps,
      rollingShutterCorrected: useRollingShutter,
      rollCorrected,
      inlierCount: activeInliers.length,
      reason: 'Degenerate timestamps prevented parabolic OLS refit.',
    });
  }

  if (activeInliers.length >= 3) {
    const filtered = activeInliers.filter((p) => {
      const tau = p.tEff - refTime;
      if (!orientationAligned(p, ols!.vx, ols!.vy + g * refTime)) return false;
      const predX = ols!.x0 + ols!.vx * tau;
      const predY = ols!.y0 + ols!.vy * tau - 0.5 * g * tau * tau;
      const errPx = Math.hypot(p.xM - predX, p.yM - predY) * pixelsPerMeter;
      return errPx <= inlierThresholdPx * 1.1;
    });
    if (filtered.length >= 2 && filtered.length < activeInliers.length) {
      const refit = solveLinearParabolicOls(
        filtered.map((p) => ({ t: p.tEff - refTime, xM: p.xM, yM: p.yM })),
        g,
      );
      if (refit && refit.vx >= 5) {
        activeInliers = filtered;
        ols = refit;
      }
    }
  }

  let { vx, vy: vyAtRef } = ols;
  if (vx <= 4) {
    return makeFailedFit({
      fps,
      rollingShutterCorrected: useRollingShutter,
      rollCorrected,
      inlierCount: activeInliers.length,
      reason: 'Fitted forward horizontal velocity was below physical tee-hit threshold.',
    });
  }

  // Recover sub-frame impact timing offset when teePoint is known so vy accounts for gravity since contact
  let vyImpact = vyAtRef;
  if (teePoint && ols.x0 > 0) {
    const tauImpact = Math.max(-2.0 / Math.max(15, fps), Math.min(0, -ols.x0 / vx));
    vyImpact = vyAtRef - g * tauImpact;
  }

  // Compute RMS fit residual in pixels across OLS inliers
  let sqErrPx = 0;
  for (const p of activeInliers) {
    const tau = p.tEff - refTime;
    const predX = ols.x0 + vx * tau;
    const predY = ols.y0 + vyAtRef * tau - 0.5 * g * tau * tau;
    const errPx = Math.hypot(p.xM - predX, p.yM - predY) * pixelsPerMeter;
    sqErrPx += errPx * errPx;
  }
  const rmsResidualPx = round1(Math.sqrt(sqErrPx / activeInliers.length));

  // Optional streak-length blend ONLY when <= 60fps and only 2 inliers exist
  let motionBlurCompensated = false;
  let speedMps = Math.hypot(vx, vyImpact);
  if (fps <= 60 && activeInliers.length === 2) {
    const streakSamples = activeInliers
      .map((p) => p.streak)
      .filter((s): s is BallStreakDetection => Boolean(s && s.aspectRatio >= 1.8 && s.lengthPx > 14));
    if (streakSamples.length > 0) {
      const bestStreak = streakSamples.reduce((a, b) => (b.confidence > a.confidence ? b : a));
      const ballDiamPx = ballDiameterM * pixelsPerMeter;
      const travelPx = Math.max(0, bestStreak.lengthPx - ballDiamPx);
      const exposureSec = shutterDutyCycle / fps;
      const streakSpeedMps = travelPx / pixelsPerMeter / exposureSec;
      if (streakSpeedMps > 12 && streakSpeedMps < 55) {
        speedMps = speedMps * 0.72 + streakSpeedMps * 0.28;
        const angleRad = Math.atan2(vyImpact, vx);
        vx = speedMps * Math.cos(angleRad);
        vyImpact = speedMps * Math.sin(angleRad);
        motionBlurCompensated = true;
      }
    }
  }

  const exitVelocityMph = round1(Math.min(125, speedMps * MPS_TO_MPH));
  const launchAngleDeg = round1((Math.atan2(vyImpact, vx) * 180) / Math.PI);
  const estimatedDistanceFt = estimateCarryDistanceFt(exitVelocityMph, launchAngleDeg, {
    ballDiameterM,
    ballMassKg,
  });

  const confidenceDetails = buildConfidenceDetails({
    fps,
    inlierCount: activeInliers.length,
    rmsResidualPx,
  });
  const assessment = getFrameRateAssessment(fps);
  const residualPenalty = Math.min(4.0, rmsResidualPx * 0.12);
  const multiPointFactor =
    activeInliers.length >= 4 ? 0.8 : activeInliers.length === 3 ? 0.92 : 1.1;
  const errorMph = round1(assessment.expectedVelocityErrorMph * multiPointFactor + residualPenalty);

  return {
    exitVelocityMph,
    launchAngleDeg,
    estimatedDistanceFt,
    errorMph,
    residualPx: rmsResidualPx,
    rollingShutterCorrected: useRollingShutter,
    motionBlurCompensated,
    pointsUsed: activeInliers.length,
    measurementConfidence: confidenceDetails.level,
    inlierCount: activeInliers.length,
    rmsResidualPx,
    reasons: confidenceDetails.reasons,
    confidenceDetails,
    inlierPoints: activeInliers.map((p) => ({
      x: p.rawX,
      y: p.rawY,
      tSec: p.tRawSec,
      frameIndex: p.frameIndex,
    })),
    rollCorrected,
  };
}

/**
 * Gravity-constrained ordinary least-squares parabolic trajectory fit with rolling-shutter
 * row-time correction, optional camera-roll correction, streak-orientation filtering, and
 * structured confidence output.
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
  cameraRollDeg?: number;
  ballDiameterM?: number;
  ballMassKg?: number;
}): ParabolicTrajectoryFit {
  const {
    samples,
    fps,
    pixelsPerMeter,
    launchDirection,
    frameWidthPx = 640,
    frameHeightPx = 360,
    shutterDutyCycle = 0.45,
    cameraRollDeg = 0,
    ballDiameterM = REGULATION_BASEBALL_DIAMETER_M,
    ballMassKg,
  } = params;

  const effectiveReadoutMs =
    params.rollingShutterMs !== undefined
      ? params.rollingShutterMs
      : computeEffectiveRollingShutterMs(fps);
  const useRollingShutter = effectiveReadoutMs > 0;
  const rollCorrected = Math.abs(cameraRollDeg) > 0.05;

  if (samples.length < 2 || pixelsPerMeter <= 0 || fps <= 0) {
    return makeFailedFit({
      fps,
      rollingShutterCorrected: useRollingShutter,
      rollCorrected,
      inlierCount: 0,
      reason: 'Insufficient trajectory samples for parabolic fitting.',
    });
  }

  const g = 9.81;
  const dir = launchDirection === 'right' ? 1 : -1;
  const rollRad = (cameraRollDeg * Math.PI) / 180;
  const cosRoll = Math.cos(rollRad);
  const sinRoll = Math.sin(rollRad);

  // Cap to early ballistic flight (first 12 points) before quadratic drag curves vx strongly
  const rawSlice = samples.slice(0, Math.min(12, samples.length));
  const origin = rawSlice[0];
  const tOrigin = useRollingShutter
    ? correctRollingShutterTime(origin.tSec, origin.y, effectiveReadoutMs)
    : origin.tSec;

  const pts: {
    t: number;
    xM: number;
    yM: number;
    rawX: number;
    rawY: number;
    tSec: number;
    streak?: BallStreakDetection | null;
  }[] = [];
  for (let i = 0; i < rawSlice.length; i++) {
    const s = rawSlice[i];
    const tEff =
      (useRollingShutter ? correctRollingShutterTime(s.tSec, s.y, effectiveReadoutMs) : s.tSec) -
      tOrigin;
    if (i > 0 && (tEff <= pts[pts.length - 1].t + 0.0005 || tEff > 0.35)) {
      continue;
    }
    const world = imageToWorldPoint(
      s.x,
      s.y,
      origin.x,
      origin.y,
      frameWidthPx,
      frameHeightPx,
      pixelsPerMeter,
      dir,
      cosRoll,
      sinRoll,
    );
    if (i > 0 && world.xM < -0.08) continue;
    pts.push({
      t: tEff,
      xM: world.xM,
      yM: world.yM,
      rawX: s.x,
      rawY: s.y,
      tSec: s.tSec,
      streak: s.streak,
    });
  }

  if (pts.length < 2) {
    return makeFailedFit({
      fps,
      rollingShutterCorrected: useRollingShutter,
      rollCorrected,
      inlierCount: pts.length,
      reason: 'Fewer than 2 monotonically advancing trajectory points.',
    });
  }

  let ols = solveLinearParabolicOls(pts, g);
  if (!ols || ols.vx <= 4) {
    return makeFailedFit({
      fps,
      rollingShutterCorrected: useRollingShutter,
      rollCorrected,
      inlierCount: pts.length,
      reason: 'Fitted horizontal ball speed was too low or degenerate.',
    });
  }

  // Reject misaligned elongated streaks (|theta - atan2(vy, vx)| >= 18 deg when aspectRatio > 1.8)
  const filtered = pts.filter((p) => {
    const s = p.streak;
    if (!s || s.aspectRatio <= 1.8) return true;
    const instVy = ols!.vy - g * p.t;
    const trajAngleImgDeg = worldToDirectedImageAngleDeg(ols!.vx, instVy, dir, cosRoll, sinRoll);
    return streakAngleDiffDeg(s.angleDeg, trajAngleImgDeg) < 18;
  });

  let activePts = pts;
  if (filtered.length >= 2 && filtered.length < pts.length) {
    const refit = solveLinearParabolicOls(filtered, g);
    if (refit && refit.vx > 4) {
      activePts = filtered;
      ols = refit;
    }
  }

  let { vx, vy } = ols;
  const { x0, y0 } = ols;

  let sqErrPx = 0;
  for (const p of activePts) {
    const predX = x0 + vx * p.t;
    const predY = y0 + vy * p.t - 0.5 * g * p.t * p.t;
    const errPx = Math.hypot(p.xM - predX, p.yM - predY) * pixelsPerMeter;
    sqErrPx += errPx * errPx;
  }
  const rmsResidualPx = round1(Math.sqrt(sqErrPx / activePts.length));

  // Supplement with elongated motion-blur streak speed when only 2 points exist at <= 60fps
  let motionBlurCompensated = false;
  let speedMps = Math.hypot(vx, vy);
  const streakSamples = activePts
    .map((p) => p.streak)
    .filter((s): s is BallStreakDetection => Boolean(s && s.aspectRatio >= 1.8 && s.lengthPx > 14));

  if (fps <= 60 && streakSamples.length > 0) {
    const bestStreak = streakSamples.reduce((a, b) => (b.confidence > a.confidence ? b : a));
    const ballDiamPx = ballDiameterM * pixelsPerMeter;
    const travelPx = Math.max(0, bestStreak.lengthPx - ballDiamPx);
    const exposureSec = shutterDutyCycle / fps;
    const streakSpeedMps = travelPx / pixelsPerMeter / exposureSec;
    if (streakSpeedMps > 12 && streakSpeedMps < 55) {
      const weight = activePts.length === 2 ? 0.32 : 0.18;
      speedMps = speedMps * (1 - weight) + streakSpeedMps * weight;
      const angleRad = Math.atan2(vy, vx);
      vx = speedMps * Math.cos(angleRad);
      vy = speedMps * Math.sin(angleRad);
      motionBlurCompensated = true;
    }
  }

  const exitVelocityMph = round1(Math.min(125, speedMps * MPS_TO_MPH));
  const launchAngleDeg = round1((Math.atan2(vy, vx) * 180) / Math.PI);
  const estimatedDistanceFt = estimateCarryDistanceFt(exitVelocityMph, launchAngleDeg, {
    ballDiameterM,
    ballMassKg,
  });

  const confidenceDetails = buildConfidenceDetails({
    fps,
    inlierCount: activePts.length,
    rmsResidualPx,
  });
  const assessment = getFrameRateAssessment(fps);
  const residualPenalty = Math.min(4.0, rmsResidualPx * 0.12);
  const multiPointFactor =
    activePts.length >= 4 ? 0.85 : activePts.length === 3 ? 0.95 : 1.1;
  const errorMph = round1(assessment.expectedVelocityErrorMph * multiPointFactor + residualPenalty);

  return {
    exitVelocityMph,
    launchAngleDeg,
    estimatedDistanceFt,
    errorMph,
    residualPx: rmsResidualPx,
    rollingShutterCorrected: useRollingShutter,
    motionBlurCompensated,
    pointsUsed: activePts.length,
    measurementConfidence: confidenceDetails.level,
    inlierCount: activePts.length,
    rmsResidualPx,
    reasons: confidenceDetails.reasons,
    confidenceDetails,
    inlierPoints: activePts.map((p) => ({ x: p.rawX, y: p.rawY, tSec: p.tSec })),
    rollCorrected,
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
  options?: {
    cameraRollDeg?: number;
    ballDiameterM?: number;
    ballMassKg?: number;
  },
): {
  exitVelocityMph: number;
  launchAngleDeg: number;
  estimatedDistanceFt: number;
  errorMph: number;
  residualPx?: number;
  rollingShutterCorrected?: boolean;
  motionBlurCompensated?: boolean;
  measurementConfidence?: 'high' | 'medium' | 'low';
  inlierCount?: number;
  rmsResidualPx?: number;
  reasons?: string[];
} {
  if (ballPoints.length < 2 || pixelsPerMeter <= 0 || fps <= 0) {
    const assessment = getFrameRateAssessment(fps);
    return {
      exitVelocityMph: 0,
      launchAngleDeg: 0,
      estimatedDistanceFt: 0,
      errorMph: assessment.expectedVelocityErrorMph,
      measurementConfidence: 'low',
      inlierCount: ballPoints.length,
      rmsResidualPx: 0,
      reasons: ['Fewer than 2 ball positions available.'],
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
    cameraRollDeg: options?.cameraRollDeg,
    ballDiameterM: options?.ballDiameterM,
    ballMassKg: options?.ballMassKg,
  });

  return {
    exitVelocityMph: fit.exitVelocityMph,
    launchAngleDeg: fit.launchAngleDeg,
    estimatedDistanceFt: fit.estimatedDistanceFt,
    errorMph: fit.errorMph,
    residualPx: fit.residualPx,
    rollingShutterCorrected: fit.rollingShutterCorrected,
    motionBlurCompensated: fit.motionBlurCompensated,
    measurementConfidence: fit.measurementConfidence,
    inlierCount: fit.inlierCount,
    rmsResidualPx: fit.rmsResidualPx,
    reasons: fit.reasons,
  };
}

/**
 * Estimates ball carry distance (feet) using 4th-order Runge-Kutta (RK4) 2D aerodynamic
 * trajectory integration with quadratic drag AND backspin Magnus lift, parameterized by
 * ball mass & diameter (supports baseballs and 11"/12" softballs).
 */
export function estimateCarryDistanceFt(
  exitVelocityMph: number,
  launchAngleDeg: number,
  options?: CarryDistanceOptions,
): number {
  if (exitVelocityMph <= 15) return 0;
  const v0 = exitVelocityMph * MPH_TO_MPS;
  const rad = (launchAngleDeg * Math.PI) / 180;
  let vx = v0 * Math.cos(rad);
  let vy = v0 * Math.sin(rad);
  let x = 0;
  let y = options?.teeHeightM ?? 0.95; // Tee height in meters

  const ballDiameterM =
    options?.ballDiameterM && options.ballDiameterM > 0.03
      ? options.ballDiameterM
      : REGULATION_BASEBALL_DIAMETER_M;
  const ballMassKg =
    options?.ballMassKg && options.ballMassKg > 0.02
      ? options.ballMassKg
      : defaultBallMassKgForDiameter(ballDiameterM);
  const airDensity = options?.airDensityKgM3 ?? 1.225;
  const cd = options?.dragCoefficient ?? 0.34;
  const radiusM = ballDiameterM / 2;
  const areaM2 = Math.PI * radiusM * radiusM;
  const aeroBase = (0.5 * airDensity * areaM2) / ballMassKg;
  const g = 9.81;
  const dt = 0.01;

  // Estimate realistic tee-hit backspin rate (rad/s)
  const backspinRpm =
    launchAngleDeg < 5
      ? -300
      : Math.min(
          2900,
          900 +
            Math.max(0, launchAngleDeg - 5) * 48 +
            Math.max(0, exitVelocityMph - 70) * 14,
        );
  let omega = (backspinRpm * 2 * Math.PI) / 60;

  const accel = (vxS: number, vyS: number, omegaS: number): { ax: number; ay: number } => {
    const v = Math.hypot(vxS, vyS);
    if (v < 0.5) return { ax: 0, ay: -g };
    const spinParam = (radiusM * Math.abs(omegaS)) / v;
    const clMag = spinParam > 0.001 ? Math.min(0.32, 1 / (2.32 + 0.4 / spinParam)) : 0;
    const cl = omegaS >= 0 ? clMag : -clMag;
    const dragAccel = aeroBase * cd * v;
    const liftAccel = aeroBase * cl * v;
    return {
      ax: -dragAccel * vxS - liftAccel * vyS,
      ay: -g - dragAccel * vyS + liftAccel * vxS,
    };
  };

  for (let step = 0; step < 1200 && y > 0; step++) {
    const v = Math.hypot(vx, vy);
    if (v < 0.5) break;

    const prevX = x;
    const prevY = y;
    const w0 = omega;
    const wMid = omega * Math.exp(-0.015 * dt);
    const wEnd = omega * Math.exp(-0.03 * dt);

    // RK4 stages
    const a1 = accel(vx, vy, w0);
    const k1vx = a1.ax;
    const k1vy = a1.ay;
    const k1x = vx;
    const k1y = vy;

    const vx2 = vx + 0.5 * dt * k1vx;
    const vy2 = vy + 0.5 * dt * k1vy;
    const a2 = accel(vx2, vy2, wMid);
    const k2vx = a2.ax;
    const k2vy = a2.ay;
    const k2x = vx2;
    const k2y = vy2;

    const vx3 = vx + 0.5 * dt * k2vx;
    const vy3 = vy + 0.5 * dt * k2vy;
    const a3 = accel(vx3, vy3, wMid);
    const k3vx = a3.ax;
    const k3vy = a3.ay;
    const k3x = vx3;
    const k3y = vy3;

    const vx4 = vx + dt * k3vx;
    const vy4 = vy + dt * k3vy;
    const a4 = accel(vx4, vy4, wEnd);
    const k4vx = a4.ax;
    const k4vy = a4.ay;
    const k4x = vx4;
    const k4y = vy4;

    vx += (dt / 6) * (k1vx + 2 * k2vx + 2 * k3vx + k4vx);
    vy += (dt / 6) * (k1vy + 2 * k2vy + 2 * k3vy + k4vy);
    x += (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
    y += (dt / 6) * (k1y + 2 * k2y + 2 * k3y + k4y);
    omega = wEnd;

    // Linear ground-impact interpolation for sub-step accuracy
    if (y <= 0 && prevY > 0 && prevY - y > 1e-9) {
      const frac = prevY / (prevY - y);
      x = prevX + frac * (x - prevX);
      y = 0;
      break;
    }
  }

  return Math.max(0, Math.round(x * METERS_TO_FEET));
}

export interface BallFlightPoint {
  t: number;
  x: number;
  y: number;
  z: number;
  speedMps: number;
}

/**
 * Integrates 3D baseball trajectory with 4th-order Runge-Kutta (RK4) using quadratic
 * aerodynamic drag and backspin Magnus lift (matching estimateCarryDistanceFt constants).
 * Forward direction is +X, vertical is +Y, lateral spray is +Z.
 */
export function simulateBallFlightRK4(params: {
  exitVelocityMph: number;
  launchAngleDeg: number;
  sprayAngleDeg?: number;
  startHeightM?: number;
  maxDurationSec?: number;
  dt?: number;
}): BallFlightPoint[] {
  const {
    exitVelocityMph,
    launchAngleDeg,
    sprayAngleDeg = 0,
    startHeightM = 0.88,
    maxDurationSec = 3.5,
    dt = 0.01,
  } = params;

  const groundRadiusM = REGULATION_BASEBALL_DIAMETER_M / 2;
  if (exitVelocityMph <= 5) {
    return [{ t: 0, x: 0, y: Math.max(groundRadiusM, startHeightM), z: 0, speedMps: 0 }];
  }

  const v0 = exitVelocityMph * MPH_TO_MPS;
  const laRad = (launchAngleDeg * Math.PI) / 180;
  const sprayRad = (sprayAngleDeg * Math.PI) / 180;
  const horizSpeed = v0 * Math.cos(laRad);

  let x = 0;
  let y = Math.max(groundRadiusM, startHeightM);
  let z = 0;
  let vx = horizSpeed * Math.cos(sprayRad);
  let vy = v0 * Math.sin(laRad);
  let vz = horizSpeed * Math.sin(sprayRad);

  const aeroBase = 0.01792;
  const cd = 0.34;
  const g = 9.81;

  const backspinRpm =
    launchAngleDeg < 5
      ? -300
      : Math.min(
          2900,
          900 + Math.max(0, launchAngleDeg - 5) * 48 + Math.max(0, exitVelocityMph - 70) * 14,
        );
  let omega = (backspinRpm * 2 * Math.PI) / 60;

  // Backspin axis perpendicular to horizontal launch direction (in XZ plane)
  const ux = Math.cos(sprayRad);
  const uz = Math.sin(sprayRad);

  const computeAccel = (
    cvx: number,
    cvy: number,
    cvz: number,
    curOmega: number,
  ): [number, number, number] => {
    const v = Math.hypot(cvx, cvy, cvz);
    if (v < 0.1) return [0, -g, 0];

    const vHoriz = cvx * ux + cvz * uz;
    const spinParam = (groundRadiusM * Math.abs(curOmega)) / v;
    const clMag = spinParam > 0.001 ? Math.min(0.32, 1 / (2.32 + 0.4 / spinParam)) : 0;
    const cl = curOmega >= 0 ? clMag : -clMag;

    const dragAccel = aeroBase * cd * v;
    const liftAccel = aeroBase * cl * v;

    const ax = -dragAccel * cvx - liftAccel * cvy * ux;
    const ay = -g - dragAccel * cvy + liftAccel * vHoriz;
    const az = -dragAccel * cvz - liftAccel * cvy * uz;
    return [ax, ay, az];
  };

  const points: BallFlightPoint[] = [
    { t: 0, x, y, z, speedMps: Math.hypot(vx, vy, vz) },
  ];

  const safeDt = Math.max(0.002, Math.min(0.05, dt));
  const maxSteps = Math.ceil(maxDurationSec / safeDt);
  let t = 0;

  for (let step = 0; step < maxSteps; step++) {
    const [a1x, a1y, a1z] = computeAccel(vx, vy, vz, omega);
    const k1 = [vx, vy, vz, a1x, a1y, a1z] as const;

    const vx2 = vx + 0.5 * safeDt * k1[3];
    const vy2 = vy + 0.5 * safeDt * k1[4];
    const vz2 = vz + 0.5 * safeDt * k1[5];
    const omega2 = omega * (1 - 0.015 * safeDt);
    const [a2x, a2y, a2z] = computeAccel(vx2, vy2, vz2, omega2);
    const k2 = [vx2, vy2, vz2, a2x, a2y, a2z] as const;

    const vx3 = vx + 0.5 * safeDt * k2[3];
    const vy3 = vy + 0.5 * safeDt * k2[4];
    const vz3 = vz + 0.5 * safeDt * k2[5];
    const [a3x, a3y, a3z] = computeAccel(vx3, vy3, vz3, omega2);
    const k3 = [vx3, vy3, vz3, a3x, a3y, a3z] as const;

    const vx4 = vx + safeDt * k3[3];
    const vy4 = vy + safeDt * k3[4];
    const vz4 = vz + safeDt * k3[5];
    const omega4 = omega * (1 - 0.03 * safeDt);
    const [a4x, a4y, a4z] = computeAccel(vx4, vy4, vz4, omega4);
    const k4 = [vx4, vy4, vz4, a4x, a4y, a4z] as const;

    const nx = x + (safeDt / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
    const ny = y + (safeDt / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    const nz = z + (safeDt / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
    const nvx = vx + (safeDt / 6) * (k1[3] + 2 * k2[3] + 2 * k3[3] + k4[3]);
    const nvy = vy + (safeDt / 6) * (k1[4] + 2 * k2[4] + 2 * k3[4] + k4[4]);
    const nvz = vz + (safeDt / 6) * (k1[5] + 2 * k2[5] + 2 * k3[5] + k4[5]);

    t += safeDt;
    omega = omega4;

    if (ny <= groundRadiusM) {
      const frac = y > groundRadiusM ? (y - groundRadiusM) / Math.max(1e-6, y - ny) : 0;
      points.push({
        t: t - safeDt + safeDt * frac,
        x: x + (nx - x) * frac,
        y: groundRadiusM,
        z: z + (nz - z) * frac,
        speedMps: Math.hypot(vx + (nvx - vx) * frac, vy + (nvy - vy) * frac, vz + (nvz - vz) * frac),
      });
      break;
    }

    x = nx;
    y = ny;
    z = nz;
    vx = nvx;
    vy = nvy;
    vz = nvz;
    points.push({ t, x, y, z, speedMps: Math.hypot(vx, vy, vz) });

    if (Math.hypot(vx, vy, vz) < 0.5) break;
  }

  return points;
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

function pointToSyntheticCandidate(pt: Point2D, streak?: BallStreakDetection | null): BallStreakDetection {
  if (streak) return streak;
  return {
    x1: pt.x,
    y1: pt.y,
    x2: pt.x,
    y2: pt.y,
    cx: pt.x,
    cy: pt.y,
    lengthPx: 8,
    angleDeg: 0,
    aspectRatio: 1,
    pixelCount: 12,
    confidence: 0.75,
  };
}

export function buildSwingMetrics(params: {
  barrelPoints: Point2D[];
  ballPoints: Point2D[];
  postImpactFrames?: PostImpactBallFrame[];
  teePoint?: Point2D;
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
  cameraRollDeg?: number;
  ballDiameterM?: number;
  ballMassKg?: number;
  dragCoefficient?: number;
}): SwingMetrics {
  const width = params.frameWidthPx ?? 640;
  const height = params.frameHeightPx ?? 360;
  const effectiveShutterMs = computeEffectiveRollingShutterMs(
    params.fps,
    params.rollingShutterMs ?? DEFAULT_ROLLING_SHUTTER_MS,
  );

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

  // Build post-impact multi-frame candidate list; never derive EV from a single (teePoint -> frame 1) delta
  let solverFrames: PostImpactBallFrame[];
  if (params.postImpactFrames && params.postImpactFrames.length > 0) {
    solverFrames = params.postImpactFrames;
  } else {
    const dt = 1 / Math.max(15, params.fps);
    const useTs =
      Array.isArray(params.ballTimestampsSec) &&
      params.ballTimestampsSec.length === params.ballPoints.length;
    const rawPts = params.ballPoints.map((pt, idx) => ({
      pt,
      tSec: useTs ? params.ballTimestampsSec![idx] : idx * dt,
      streak: params.ballStreaks?.[idx] ?? null,
    }));

    // Strip leading teePoint so a single post-impact frame can never fabricate EV via tee->frame1
    if (
      params.teePoint &&
      rawPts.length > 0 &&
      Math.hypot(rawPts[0].pt.x - params.teePoint.x, rawPts[0].pt.y - params.teePoint.y) < 1e-4
    ) {
      rawPts.shift();
    }

    solverFrames = rawPts.map((entry, idx) => ({
      tSec: entry.tSec,
      frameIndex: idx,
      candidates: [pointToSyntheticCandidate(entry.pt, entry.streak)],
    }));
  }

  const ball = solveMultiFrameBallTrajectory({
    frames: solverFrames,
    teePoint: params.teePoint,
    fps: params.fps,
    pixelsPerMeter: params.pixelsPerMeter,
    launchDirection: params.launchDirection,
    frameWidthPx: width,
    frameHeightPx: height,
    rollingShutterMs: effectiveShutterMs,
    cameraRollDeg: params.cameraRollDeg,
    ballDiameterM: params.ballDiameterM,
    ballMassKg: params.ballMassKg,
  });

  const attackAngleDeg = computeAttackAngleDeg(
    params.barrelPoints,
    params.launchDirection,
    width,
    height,
  );

  const smashFactor = computeSmashFactor(ball.exitVelocityMph, bat.batSpeedMph);
  const battedBallType = classifyBattedBall(ball.launchAngleDeg);
  const sweetSpot = isSweetSpotContact(ball.launchAngleDeg, smashFactor);

  // Explicit confidence assessment — never disguise unmeasured or low-confidence swings
  let measurementConfidence: MeasurementConfidence = ball.measurementConfidence;
  const reasons = [...ball.reasons];

  if (ball.exitVelocityMph <= 0 && bat.batSpeedMph <= 0) {
    measurementConfidence = 'unmeasured';
    reasons.splice(0, reasons.length, 'Insufficient tracked ball and barrel frames to compute speeds.');
  } else if (ball.exitVelocityMph <= 0) {
    measurementConfidence = 'low';
    if (reasons.length === 0) {
      reasons.push('Ball streak was not cleanly tracked in the forward launch cone.');
    }
  } else if (bat.batSpeedMph <= 0) {
    measurementConfidence = 'low';
    reasons.push('Pre-contact barrel frames were missed; exit velocity only.');
  }

  const confidenceDetails: MeasurementConfidenceDetails = {
    level: measurementConfidence === 'unmeasured' ? 'low' : measurementConfidence,
    inlierCount: ball.inlierCount,
    rmsResidualPx: ball.rmsResidualPx,
    reasons,
  };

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

  const estimatedDistanceFt =
    ball.exitVelocityMph > 0 && params.dragCoefficient !== undefined
      ? estimateCarryDistanceFt(ball.exitVelocityMph, ball.launchAngleDeg, {
          ballDiameterM: params.ballDiameterM,
          ballMassKg: params.ballMassKg,
          dragCoefficient: params.dragCoefficient,
        })
      : ball.estimatedDistanceFt;

  return {
    batSpeedMph: bat.batSpeedMph,
    batSpeedErrorMph: bat.errorMph,
    exitVelocityMph: ball.exitVelocityMph,
    exitVelocityErrorMph: ball.errorMph,
    launchAngleDeg: ball.launchAngleDeg,
    attackAngleDeg,
    smashFactor,
    estimatedDistanceFt,
    battedBallType,
    isSweetSpot: sweetSpot,
    contactQualityScore,
    capturedFps: params.fps,
    motionBlurCompensated: Boolean(bat.motionBlurCompensated || ball.motionBlurCompensated),
    measurementConfidence,
    measurementConfidenceDetails: confidenceDetails,
    inlierCount: ball.inlierCount,
    rmsResidualPx: ball.rmsResidualPx,
    confidenceReasons: reasons,
    measurementNotes: reasons.join(' '),
    rollingShutterCorrected: Boolean(ball.rollingShutterCorrected),
    magnusLiftIncluded: true,
    trajectoryResidualPx: ball.rmsResidualPx,
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
