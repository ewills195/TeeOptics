import type { Handedness } from '../types/baseball';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type KinematicsHandedness = 'R' | 'L' | Handedness;

export type KinematicsAction =
  | 'idle'
  | 'setting_ball'
  | 'getting_set'
  | 'practice_swing'
  | 'swing';

export type SwingPhaseId =
  | 'load'
  | 'stride'
  | 'slot'
  | 'contact'
  | 'extension'
  | 'finish';

export interface SwingPhaseInfo {
  id: SwingPhaseId;
  label: 'Load' | 'Stride' | 'Slot' | 'Contact' | 'Extension' | 'Finish';
  startT: number;
  endT: number;
  sampleT: number;
}

export interface SwingKinematicsParams {
  /** Normalized action progress in [0, 1]. For 'swing', contact occurs at t = 0.50. */
  t: number;
  action: KinematicsAction;
  handedness: KinematicsHandedness;
  launchDirection: 'right' | 'left';
  attackAngleDeg?: number;
  launchAngleDeg?: number;
  batSpeedMph?: number;
  exitVelocityMph?: number;
  teeHeightM?: number;
  idlePhase?: number;
}

export interface SwingJoints {
  pelvis: Vec3;
  spineMid: Vec3;
  chest: Vec3;
  neck: Vec3;
  head: Vec3;
  leadShoulder: Vec3;
  leadElbow: Vec3;
  leadWrist: Vec3;
  trailShoulder: Vec3;
  trailElbow: Vec3;
  trailWrist: Vec3;
  leadHip: Vec3;
  leadKnee: Vec3;
  leadAnkle: Vec3;
  leadToe: Vec3;
  trailHip: Vec3;
  trailKnee: Vec3;
  trailAnkle: Vec3;
  trailToe: Vec3;
  batKnob: Vec3;
  batSweetSpot: Vec3;
  batTip: Vec3;
}

export interface SwingPose {
  joints: SwingJoints;
  phase: SwingPhaseInfo;
  pelvisYawDeg: number;
  chestYawDeg: number;
  /** Hip-shoulder separation: pelvisYawDeg - chestYawDeg (positive = hips lead shoulders). */
  xFactorDeg: number;
  sideBendDeg: number;
  forwardTiltDeg: number;
  headYawDeg: number;
  dirX: 1 | -1;
  dirZ: 1 | -1;
  isOpenView: boolean;
  teeBallPos: Vec3;
  batLengthM: number;
  estimatedBarrelSpeedMph: number;
}

export const SWING_PHASES: readonly SwingPhaseInfo[] = [
  { id: 'load', label: 'Load', startT: 0.0, endT: 0.2, sampleT: 0.1 },
  { id: 'stride', label: 'Stride', startT: 0.2, endT: 0.38, sampleT: 0.32 },
  { id: 'slot', label: 'Slot', startT: 0.38, endT: 0.48, sampleT: 0.44 },
  { id: 'contact', label: 'Contact', startT: 0.48, endT: 0.52, sampleT: 0.5 },
  { id: 'extension', label: 'Extension', startT: 0.52, endT: 0.7, sampleT: 0.6 },
  { id: 'finish', label: 'Finish', startT: 0.7, endT: 1.0, sampleT: 0.86 },
] as const;

export const BAT_LENGTH_M = 0.84;
export const BAT_SWEET_SPOT_RATIO = 0.78;
const THIGH_LEN_M = 0.43;
const SHIN_LEN_M = 0.42;
const UPPER_ARM_LEN_M = 0.3;
const FOREARM_LEN_M = 0.27;
const HIP_HALF_WIDTH_M = 0.115;
const SHOULDER_HALF_WIDTH_M = 0.195;
const SPINE_LOWER_LEN_M = 0.22;
const SPINE_UPPER_LEN_M = 0.21;
const NECK_LEN_M = 0.095;
const HEAD_OFFSET_M = 0.115;
const HAND_GRIP_SPLIT_M = 0.075;
const FOOT_LEN_M = 0.21;

const DEG_TO_RAD = Math.PI / 180;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function vAdd(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function vSub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function vScale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

function vDot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function vCross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function vLen(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

function vNorm(a: Vec3, fallback: Vec3 = { x: 0, y: 1, z: 0 }): Vec3 {
  const l = vLen(a);
  if (l < 1e-6) return { ...fallback };
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

function vLerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  };
}

function samplePiecewise(t: number, knots: readonly [number, number][]): number {
  if (t <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [t0, v0] = knots[i - 1];
    const [t1, v1] = knots[i];
    if (t <= t1) {
      const local = (t - t0) / Math.max(1e-6, t1 - t0);
      return lerp(v0, v1, smoothstep(local));
    }
  }
  return knots[knots.length - 1][1];
}

function samplePiecewiseLinear(t: number, knots: readonly [number, number][]): number {
  if (t <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [t0, v0] = knots[i - 1];
    const [t1, v1] = knots[i];
    if (t <= t1) {
      const local = (t - t0) / Math.max(1e-6, t1 - t0);
      return lerp(v0, v1, local);
    }
  }
  return knots[knots.length - 1][1];
}

function samplePiecewiseVec3(t: number, knots: readonly [number, Vec3][]): Vec3 {
  if (t <= knots[0][0]) return { ...knots[0][1] };
  for (let i = 1; i < knots.length; i++) {
    const [t0, v0] = knots[i - 1];
    const [t1, v1] = knots[i];
    if (t <= t1) {
      const local = (t - t0) / Math.max(1e-6, t1 - t0);
      return vLerp(v0, v1, smoothstep(local));
    }
  }
  return { ...knots[knots.length - 1][1] };
}

function rotY(v: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: v.x * c + v.z * s, y: v.y, z: -v.x * s + v.z * c };
}

function rotX(v: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: v.x, y: v.y * c - v.z * s, z: v.y * s + v.z * c };
}

function rotZ(v: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c, z: v.z };
}

/** Rotate local vector by R_y(yaw) * R_x(forwardTilt) * R_z(sideBend). */
function applyTorsoEuler(local: Vec3, yawRad: number, tiltRad: number, sideBendRad: number): Vec3 {
  return rotY(rotX(rotZ(local, sideBendRad), tiltRad), yawRad);
}

/**
 * Analytical 3D 2-bone IK solver.
 * Places the mid-joint (knee or elbow) along the pole plane while honoring fixed segment lengths.
 */
function solveTwoBoneIK(
  root: Vec3,
  target: Vec3,
  len1: number,
  len2: number,
  poleHint: Vec3,
): { mid: Vec3; end: Vec3 } {
  const diff = vSub(target, root);
  const rawDist = vLen(diff);
  const minDist = Math.abs(len1 - len2) + 0.015;
  const maxDist = len1 + len2 - 0.004;
  const dist = clamp(rawDist, minDist, maxDist);
  const dir = vNorm(diff, { x: 0, y: -1, z: 0 });

  // Law of cosines for root -> mid angle
  const cosAngle = clamp(
    (len1 * len1 + dist * dist - len2 * len2) / (2 * len1 * dist),
    -1,
    1,
  );
  const along = len1 * cosAngle;
  const perp = Math.sqrt(Math.max(0, len1 * len1 - along * along));

  // Project poleHint perpendicular to bone axis
  const poleProj = vSub(poleHint, vScale(dir, vDot(poleHint, dir)));
  const ortho =
    vLen(poleProj) > 1e-4
      ? vNorm(poleProj)
      : vNorm(vCross(dir, Math.abs(dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }));

  const mid = vAdd(root, vAdd(vScale(dir, along), vScale(ortho, perp)));
  const end = vAdd(root, vScale(dir, dist));
  return { mid, end };
}

function normalizeHand(h: KinematicsHandedness): 'R' | 'L' {
  return h === 'L' || h === 'LHH' ? 'L' : 'R';
}

export function getSwingPhase(t: number): SwingPhaseInfo {
  const c = clamp(t, 0, 1);
  for (let i = 0; i < SWING_PHASES.length; i++) {
    const p = SWING_PHASES[i];
    if (c < p.endT || i === SWING_PHASES.length - 1) return p;
  }
  return SWING_PHASES[SWING_PHASES.length - 1];
}

/**
 * Piecewise linear mapping so frame 0 -> 0.0, contactFrameIndex -> 0.50 EXACTLY,
 * and last frame -> 1.0.
 */
export function frameIndexToSwingProgress(
  frameIndex: number,
  contactFrameIndex: number,
  totalFrames: number,
): number {
  const maxIdx = Math.max(1, totalFrames - 1);
  const safeContact = clamp(contactFrameIndex, 1, Math.max(1, maxIdx - 1));
  const safeFrame = clamp(frameIndex, 0, maxIdx);
  if (safeFrame <= safeContact) {
    return (safeFrame / safeContact) * 0.5;
  }
  return 0.5 + ((safeFrame - safeContact) / (maxIdx - safeContact)) * 0.5;
}

/** Inverse of frameIndexToSwingProgress. */
export function swingProgressToFrameIndex(
  progress: number,
  contactFrameIndex: number,
  totalFrames: number,
): number {
  const maxIdx = Math.max(1, totalFrames - 1);
  const safeContact = clamp(contactFrameIndex, 1, Math.max(1, maxIdx - 1));
  const p = clamp(progress, 0, 1);
  if (p <= 0.5) {
    return Math.round((p / 0.5) * safeContact);
  }
  return Math.round(safeContact + ((p - 0.5) / 0.5) * (maxIdx - safeContact));
}

function mirrorPosePoint(p: Vec3, dirX: 1 | -1, dirZ: 1 | -1): Vec3 {
  return { x: p.x * dirX, y: p.y, z: p.z * dirZ };
}

/**
 * Computes the complete 3D rotational biomechanics skeleton in world meters.
 * Canonical frame before mirroring: +X pitcher, +Y up (turf = 0), +Z toward home plate / open camera.
 */
export function computeSwingPose(params: SwingKinematicsParams): SwingPose {
  const t = clamp(params.t, 0, 1);
  const hand = normalizeHand(params.handedness);
  const dirX: 1 | -1 = params.launchDirection === 'right' ? 1 : -1;
  const isOpenView =
    (params.launchDirection === 'right' && hand === 'R') ||
    (params.launchDirection === 'left' && hand === 'L');
  const dirZ: 1 | -1 = isOpenView ? 1 : -1;

  const attackAngleDeg = clamp(params.attackAngleDeg ?? 10.5, -18, 28);
  const batSpeedMph = clamp(params.batSpeedMph ?? 74, 20, 115);
  const teeHeightM = clamp(params.teeHeightM ?? 0.88, 0.58, 1.22);
  const idlePhase = params.idlePhase ?? 0;

  const teeBallPos: Vec3 = { x: 0, y: teeHeightM, z: 0 };
  const alphaRad = attackAngleDeg * DEG_TO_RAD;
  const betaRad = clamp(20 + attackAngleDeg * 0.22 + (0.88 - teeHeightM) * 14, 15, 29) * DEG_TO_RAD;

  // Inclined hitting plane orthonormal basis:
  // U_fwd = ball/barrel direction through contact at exact attackAngleDeg
  // U_out = bat shaft direction at contact (across plate in +Z, slightly downward -Y)
  // N_plane = normal tilted upward above swing plane
  const uFwd: Vec3 = { x: Math.cos(alphaRad), y: Math.sin(alphaRad), z: 0 };
  const vUp: Vec3 = { x: -Math.sin(alphaRad), y: Math.cos(alphaRad), z: 0 };
  const uOut: Vec3 = vNorm({
    x: -Math.sin(betaRad) * vUp.x,
    y: -Math.sin(betaRad) * vUp.y,
    z: Math.cos(betaRad),
  });
  const nPlane: Vec3 = vNorm({
    x: Math.cos(betaRad) * vUp.x,
    y: Math.cos(betaRad) * vUp.y,
    z: Math.sin(betaRad),
  });

  // Exact hand position at contact so batSweetSpot === teeBallPos (0, teeHeightM, 0)
  const sweetSpotDist = BAT_LENGTH_M * BAT_SWEET_SPOT_RATIO;
  const contactKnob: Vec3 = vSub(teeBallPos, vScale(uOut, sweetSpotDist));

  // Target lateral side-bend visibly differentiates grounder (~16°), line drive (~24°), fly ball (~28°)
  const targetSideBendDeg = clamp(18 + attackAngleDeg * 0.62 + (0.88 - teeHeightM) * 18, 12, 29);

  let effectiveT = t;
  let isPractice = false;
  if (params.action === 'idle') {
    effectiveT = 0;
  } else if (params.action === 'practice_swing') {
    isPractice = true;
    effectiveT = t;
  }

  // Default 6-phase rotational kinematic curves for 'swing' (and 'practice_swing')
  let pelvisYawDeg = samplePiecewise(effectiveT, [
    [0.0, 0],
    [0.2, -14],
    [0.38, 38],
    [0.44, 58],
    [0.5, 74],
    [0.7, 86],
    [1.0, 92],
  ]);

  let chestYawDeg = samplePiecewise(effectiveT, [
    [0.0, 0],
    [0.2, -18],
    [0.38, -4],
    [0.44, 18],
    [0.5, 54],
    [0.7, 96],
    [1.0, 118],
  ]);

  let sideBendDeg = samplePiecewise(effectiveT, [
    [0.0, 2],
    [0.2, 4],
    [0.38, 8],
    [0.44, targetSideBendDeg * 0.68],
    [0.5, targetSideBendDeg],
    [0.7, targetSideBendDeg * 0.72],
    [1.0, 6],
  ]);

  let forwardTiltDeg = samplePiecewise(effectiveT, [
    [0.0, 13],
    [0.2, 16],
    [0.38, 17],
    [0.5, 19],
    [0.7, 14],
    [1.0, 6],
  ]);

  let headYawDeg = samplePiecewise(effectiveT, [
    [0.0, 74],
    [0.2, 72],
    [0.38, 56],
    [0.56, 48],
    [0.78, 82],
    [1.0, 92],
  ]);

  // Center of mass (pelvis) & feet in canonical coordinates
  let pelvis: Vec3 = samplePiecewiseVec3(effectiveT, [
    [0.0, { x: -0.34, y: 0.85, z: -0.94 }],
    [0.2, { x: -0.42, y: 0.83, z: -0.96 }],
    [0.38, { x: -0.28, y: 0.8, z: -0.94 }],
    [0.44, { x: -0.24, y: 0.8, z: -0.93 }],
    [0.5, { x: -0.21, y: 0.82, z: -0.92 }],
    [0.7, { x: -0.18, y: 0.84, z: -0.92 }],
    [1.0, { x: -0.16, y: 0.86, z: -0.93 }],
  ]);

  // Lead foot (strides and plants closed by t=0.38, then braces firm at t=0.50)
  const leadFootPos = samplePiecewiseVec3(effectiveT, [
    [0.0, { x: -0.06, y: 0.055, z: -0.94 }],
    [0.14, { x: -0.1, y: 0.075, z: -0.95 }],
    [0.24, { x: -0.02, y: 0.115, z: -0.95 }],
    [0.34, { x: 0.1, y: 0.085, z: -0.96 }],
    [0.38, { x: 0.12, y: 0.055, z: -0.96 }],
    [1.0, { x: 0.12, y: 0.055, z: -0.96 }],
  ]);
  const leadToeYawRad =
    samplePiecewise(effectiveT, [
      [0.0, 12],
      [0.2, 4],
      [0.38, 16],
      [0.5, 28],
      [1.0, 32],
    ]) * DEG_TO_RAD;
  const leadToe: Vec3 = {
    x: leadFootPos.x + Math.sin(leadToeYawRad) * FOOT_LEN_M,
    y: Math.max(0.02, leadFootPos.y - 0.032),
    z: leadFootPos.z + Math.cos(leadToeYawRad) * FOOT_LEN_M,
  };

  // Trail foot (stays anchored at toe while heel lifts & pivots forward from Launch -> Finish)
  const trailToe: Vec3 = { x: -0.58, y: 0.02, z: -0.74 };
  const trailPivotDeg = samplePiecewise(effectiveT, [
    [0.0, 0],
    [0.38, 8],
    [0.44, 34],
    [0.5, 62],
    [0.7, 86],
    [1.0, 96],
  ]);
  const trailHeelLift = samplePiecewise(effectiveT, [
    [0.0, 0],
    [0.36, 0.01],
    [0.44, 0.06],
    [0.5, 0.095],
    [0.7, 0.12],
    [1.0, 0.125],
  ]);
  const trailPivotRad = trailPivotDeg * DEG_TO_RAD;
  // Heel pivots behind trailToe around Y toward -X (so knee/hips drive into pitcher)
  const trailAnkle: Vec3 = {
    x: trailToe.x - Math.sin(trailPivotRad) * (FOOT_LEN_M * 0.92),
    y: 0.055 + trailHeelLift,
    z: trailToe.z - Math.cos(trailPivotRad) * (FOOT_LEN_M * 0.92),
  };

  // Hands & bat orientation (inclined rotational plane — NEVER overhead -90°)
  const stanceKnob: Vec3 = { x: -0.45, y: 1.29, z: -0.78 };
  const loadKnob: Vec3 = { x: -0.52, y: 1.32, z: -0.84 };
  const strideKnob: Vec3 = { x: -0.49, y: 1.28, z: -0.82 };
  const slotKnob: Vec3 = {
    x: lerp(-0.34, contactKnob.x - 0.14, 0.55),
    y: lerp(1.13, contactKnob.y - 0.02, 0.5),
    z: lerp(-0.74, contactKnob.z - 0.1, 0.5),
  };
  const extKnob: Vec3 = {
    x: contactKnob.x + uFwd.x * 0.24,
    y: clamp(contactKnob.y + uFwd.y * 0.24 + 0.09, 1.05, 1.48),
    z: contactKnob.z + 0.22,
  };
  const finishKnob: Vec3 = { x: -0.05, y: 1.44, z: -0.86 };

  let batKnob = samplePiecewiseVec3(effectiveT, [
    [0.0, stanceKnob],
    [0.2, loadKnob],
    [0.38, strideKnob],
    [0.44, slotKnob],
    [0.5, contactKnob],
    [0.7, extKnob],
    [1.0, finishKnob],
  ]);

  // Smooth bat direction in the inclined plane (zero wood-chopping overhead pass)
  // Stance / Load ready vector tilted ~45° behind helmet in X/Y/Z
  const readyBatDir = vNorm({ x: -0.44, y: 0.74, z: -0.51 });
  const loadBatDir = vNorm({ x: -0.54, y: 0.68, z: -0.5 });

  // Azimuth phi in the inclined (U_out, U_fwd) plane (0° = contact straight across plate)
  const phiDeg = samplePiecewiseLinear(effectiveT, [
    [0.34, -156],
    [0.38, -146],
    [0.44, -102],
    [0.5, 0],
    [0.6, 56],
    [0.7, 108],
    [0.84, 168],
    [1.0, 206],
  ]);
  const planeLift = samplePiecewise(effectiveT, [
    [0.34, 0.3],
    [0.38, 0.2],
    [0.43, 0.02],
    [0.45, 0.0],
    [0.5, 0.0],
    [0.62, 0.08],
    [0.7, 0.2],
    [0.86, 0.5],
    [1.0, 0.6],
  ]);

  const phiRad = phiDeg * DEG_TO_RAD;
  const planeBatDir = vNorm(
    vAdd(
      vAdd(vScale(uOut, Math.cos(phiRad)), vScale(uFwd, Math.sin(phiRad))),
      vScale(nPlane, planeLift),
    ),
  );

  let batDir: Vec3;
  if (effectiveT <= 0.2) {
    batDir = vNorm(vLerp(readyBatDir, loadBatDir, smoothstep(effectiveT / 0.2)));
  } else if (effectiveT <= 0.38) {
    const blend = smoothstep((effectiveT - 0.2) / 0.18);
    // Blend behind the rear shoulder (through -X, -Z) — never overhead +Y!
    const midDir = vNorm(vLerp(loadBatDir, planeBatDir, blend));
    batDir = midDir;
  } else {
    batDir = planeBatDir;
  }

  // Exact contact lock at t = 0.50 so sweetSpot === teeBallPos to floating-point precision
  if (params.action === 'swing' && Math.abs(effectiveT - 0.5) < 0.002) {
    batKnob = { ...contactKnob };
    batDir = { ...uOut };
  }

  // Estimated instantaneous barrel speed (mph) matching swing kinematic acceleration curve
  let estimatedBarrelSpeedMph = 0;
  if (params.action === 'swing' || params.action === 'practice_swing') {
    const speedScale = isPractice ? 0.72 : 1.0;
    estimatedBarrelSpeedMph =
      batSpeedMph *
      speedScale *
      samplePiecewise(effectiveT, [
        [0.0, 0.02],
        [0.2, 0.14],
        [0.36, 0.3],
        [0.44, 0.76],
        [0.5, 1.0],
        [0.62, 0.84],
        [0.75, 0.46],
        [1.0, 0.1],
      ]);
  }

  // Handle non-swing actions cleanly
  let overrideLeadWrist: Vec3 | null = null;
  let overrideTrailWrist: Vec3 | null = null;

  if (params.action === 'idle') {
    const breath = Math.sin(idlePhase * 2.2);
    pelvis = vAdd(pelvis, { x: 0, y: breath * 0.008, z: 0 });
    batKnob = vAdd(batKnob, { x: breath * 0.006, y: breath * 0.015, z: 0 });
    batDir = vNorm(vAdd(batDir, { x: breath * 0.02, y: 0, z: breath * 0.015 }));
    estimatedBarrelSpeedMph = 0;
  } else if (params.action === 'getting_set') {
    // Athletic foot settle + rhythmic double bat waggle near back shoulder
    const waggle = Math.sin(t * Math.PI * 4);
    const shift = Math.sin(t * Math.PI * 2);
    pelvisYawDeg = shift * 5;
    chestYawDeg = shift * 4 - 4;
    sideBendDeg = 3;
    forwardTiltDeg = 14 + shift * 1.5;
    pelvis = { x: -0.34 + shift * 0.025, y: 0.84 + Math.cos(t * Math.PI * 4) * 0.012, z: -0.94 };
    batKnob = {
      x: -0.45 + waggle * 0.04,
      y: 1.29 + Math.cos(t * Math.PI * 4) * 0.03,
      z: -0.78 - Math.abs(waggle) * 0.03,
    };
    batDir = vNorm({
      x: -0.46 + waggle * 0.14,
      y: 0.72 + Math.cos(t * Math.PI * 4) * 0.08,
      z: -0.52,
    });
    estimatedBarrelSpeedMph = 12 + Math.abs(waggle) * 4;
  } else if (params.action === 'setting_ball') {
    // Lead hand reaches smoothly to tee cup while trail hand casually rests bat on trail shoulder
    const reach =
      t < 0.55
        ? smoothstep(t / 0.55)
        : 1 - smoothstep((t - 0.55) / 0.45);
    pelvisYawDeg = lerp(0, 18, reach);
    chestYawDeg = lerp(0, 22, reach);
    sideBendDeg = 4;
    forwardTiltDeg = lerp(13, 25, reach);
    pelvis = { x: lerp(-0.34, -0.2, reach), y: lerp(0.85, 0.82, reach), z: lerp(-0.94, -0.78, reach) };
    batKnob = { x: -0.44, y: 1.18, z: -0.78 };
    batDir = vNorm({ x: -0.52, y: 0.7, z: -0.49 });
    overrideTrailWrist = { ...batKnob };
    overrideLeadWrist = vLerp(
      { x: -0.18, y: 1.16, z: -0.66 },
      { x: teeBallPos.x - 0.04, y: teeBallPos.y + 0.02, z: teeBallPos.z - 0.04 },
      reach,
    );
    estimatedBarrelSpeedMph = 5;
  } else if (isPractice) {
    // Shift dry practice swing behind the tee so barrel never contacts the ball
    pelvis = vAdd(pelvis, { x: -0.24, y: 0.01, z: -0.1 });
    batKnob = vAdd(batKnob, { x: -0.24, y: 0.06, z: -0.1 });
  }

  // Spine & torso joint chain
  const pelvisYawRad = pelvisYawDeg * DEG_TO_RAD;
  const chestYawRad = chestYawDeg * DEG_TO_RAD;
  const forwardTiltRad = forwardTiltDeg * DEG_TO_RAD;
  const sideBendRad = sideBendDeg * DEG_TO_RAD;

  const spineMid = vAdd(
    pelvis,
    applyTorsoEuler({ x: 0, y: SPINE_LOWER_LEN_M, z: 0 }, lerp(pelvisYawRad, chestYawRad, 0.45), forwardTiltRad * 0.55, sideBendRad * 0.45),
  );
  const chest = vAdd(
    spineMid,
    applyTorsoEuler({ x: 0, y: SPINE_UPPER_LEN_M, z: 0 }, chestYawRad, forwardTiltRad, sideBendRad),
  );
  const neck = vAdd(
    chest,
    applyTorsoEuler({ x: 0, y: NECK_LEN_M, z: 0 }, chestYawRad, forwardTiltRad * 0.55, sideBendRad * 0.3),
  );
  const head = vAdd(
    neck,
    applyTorsoEuler({ x: 0, y: HEAD_OFFSET_M, z: 0 }, headYawDeg * DEG_TO_RAD, forwardTiltRad * 0.3, 0),
  );

  // Hips & Shoulders (lead = +X local, trail = -X local)
  const leadHip = vAdd(pelvis, rotY({ x: HIP_HALF_WIDTH_M, y: -0.02, z: 0 }, pelvisYawRad));
  const trailHip = vAdd(pelvis, rotY({ x: -HIP_HALF_WIDTH_M, y: -0.02, z: 0 }, pelvisYawRad));
  const leadShoulder = vAdd(
    chest,
    applyTorsoEuler({ x: SHOULDER_HALF_WIDTH_M, y: 0.02, z: 0 }, chestYawRad, forwardTiltRad, sideBendRad),
  );
  const trailShoulder = vAdd(
    chest,
    applyTorsoEuler({ x: -SHOULDER_HALF_WIDTH_M, y: 0.02, z: 0 }, chestYawRad, forwardTiltRad, sideBendRad),
  );

  // Leg IK (athletic stance -> lead foot plant/firm post -> trail knee drive)
  const leadKneePole = vNorm({
    x: lerp(0.08, 0.25, smoothstep(clamp((effectiveT - 0.35) / 0.15, 0, 1))),
    y: 0.12,
    z: 1.0,
  });
  const trailKneePole = vNorm({
    x: lerp(0.05, 0.9, smoothstep(clamp((effectiveT - 0.34) / 0.2, 0, 1))),
    y: 0.06,
    z: 0.72,
  });

  // Slightly lift lead hip during firm post brace at contact (straighter front leg)
  const leadLegTarget = { ...leadFootPos };
  const leadLegIK = solveTwoBoneIK(leadHip, leadLegTarget, THIGH_LEN_M, SHIN_LEN_M, leadKneePole);
  const trailLegIK = solveTwoBoneIK(trailHip, trailAnkle, THIGH_LEN_M, SHIN_LEN_M, trailKneePole);

  // Bat geometry
  const batSweetSpot = vAdd(batKnob, vScale(batDir, sweetSpotDist));
  const batTip = vAdd(batKnob, vScale(batDir, BAT_LENGTH_M));

  // Hand grip targets on bat handle
  const leadWristTarget = overrideLeadWrist ?? { ...batKnob };
  const trailWristTarget = overrideTrailWrist ?? vAdd(batKnob, vScale(batDir, HAND_GRIP_SPLIT_M));

  // Arm IK poles:
  // - Lead elbow stays outward/down early, rotates toward pitcher through extension
  // - Trail elbow slots TIGHT into the back ribcage during Launch/Slot (0.38..0.52)
  const slotWeight =
    params.action === 'swing' || params.action === 'practice_swing'
      ? Math.sin(clamp((effectiveT - 0.32) / 0.28, 0, 1) * Math.PI)
      : 0;
  const leadElbowPole = vNorm({
    x: lerp(0.35, 0.55, smoothstep(clamp((effectiveT - 0.44) / 0.2, 0, 1))),
    y: -0.78,
    z: lerp(0.45, -0.1, slotWeight),
  });
  const trailElbowPole = vNorm({
    x: lerp(-0.55, 0.2, slotWeight),
    y: -0.92,
    z: lerp(-0.22, 0.38, slotWeight),
  });

  const leadArmIK = solveTwoBoneIK(
    leadShoulder,
    leadWristTarget,
    UPPER_ARM_LEN_M,
    FOREARM_LEN_M,
    leadElbowPole,
  );
  const trailArmIK = solveTwoBoneIK(
    trailShoulder,
    trailWristTarget,
    UPPER_ARM_LEN_M,
    FOREARM_LEN_M,
    trailElbowPole,
  );

  // Mirror all canonical joints into world space for handedness & launchDirection
  const m = (p: Vec3): Vec3 => mirrorPosePoint(p, dirX, dirZ);

  const joints: SwingJoints = {
    pelvis: m(pelvis),
    spineMid: m(spineMid),
    chest: m(chest),
    neck: m(neck),
    head: m(head),
    leadShoulder: m(leadShoulder),
    leadElbow: m(leadArmIK.mid),
    leadWrist: m(overrideLeadWrist ?? leadWristTarget),
    trailShoulder: m(trailShoulder),
    trailElbow: m(trailArmIK.mid),
    trailWrist: m(overrideTrailWrist ?? trailWristTarget),
    leadHip: m(leadHip),
    leadKnee: m(leadLegIK.mid),
    leadAnkle: m(leadLegIK.end),
    leadToe: m(leadToe),
    trailHip: m(trailHip),
    trailKnee: m(trailLegIK.mid),
    trailAnkle: m(trailLegIK.end),
    trailToe: m(trailToe),
    batKnob: m(batKnob),
    batSweetSpot: m(batSweetSpot),
    batTip: m(batTip),
  };

  return {
    joints,
    phase: getSwingPhase(t),
    pelvisYawDeg,
    chestYawDeg,
    xFactorDeg: Math.round((pelvisYawDeg - chestYawDeg) * 10) / 10,
    sideBendDeg: Math.round(sideBendDeg * 10) / 10,
    forwardTiltDeg: Math.round(forwardTiltDeg * 10) / 10,
    headYawDeg: Math.round(headYawDeg * 10) / 10,
    dirX,
    dirZ,
    isOpenView,
    teeBallPos: { x: 0, y: teeHeightM, z: 0 },
    batLengthM: BAT_LENGTH_M,
    estimatedBarrelSpeedMph: Math.round(estimatedBarrelSpeedMph * 10) / 10,
  };
}

/**
 * Samples the 3D bat path across the hitting zone for ribbon rendering and diagnostics.
 */
export function sampleBatPath3D(
  params: Omit<SwingKinematicsParams, 't' | 'action'>,
  options?: { startT?: number; endT?: number; steps?: number },
): Array<{ t: number; batKnob: Vec3; batSweetSpot: Vec3; batTip: Vec3 }> {
  const startT = clamp(options?.startT ?? 0.36, 0, 1);
  const endT = clamp(options?.endT ?? 0.72, startT + 0.01, 1);
  const steps = Math.max(4, options?.steps ?? 48);
  const out: Array<{ t: number; batKnob: Vec3; batSweetSpot: Vec3; batTip: Vec3 }> = [];

  for (let i = 0; i <= steps; i++) {
    const t = startT + ((endT - startT) * i) / steps;
    const pose = computeSwingPose({ ...params, action: 'swing', t });
    out.push({
      t,
      batKnob: pose.joints.batKnob,
      batSweetSpot: pose.joints.batSweetSpot,
      batTip: pose.joints.batTip,
    });
  }
  return out;
}
