import type {
  BallType,
  CalibrationConfig,
  CapturedFrame,
  Handedness,
  PlayerProfile,
  Point2D,
  SwingClip,
} from '../types/baseball';
import {
  buildSwingMetrics,
  classifyBattedBall,
  estimateCarryDistanceFt,
  getBallPhysicsPreset,
  MPH_TO_MPS,
} from './physics';
import {
  BAT_SWEET_SPOT_RATIO,
  computeSwingPose,
  frameIndexToSwingProgress,
  type KinematicsAction,
  type Vec3,
} from './swingKinematics';

export interface BatterVisualOptions {
  accentColor?: string;
  jerseyNumber?: string;
  ballType?: BallType;
}

export type SimActionType =
  | 'idle'
  | 'setting_ball'
  | 'getting_set'
  | 'practice_swing'
  | 'swing_line_drive'
  | 'swing_fly_ball'
  | 'swing_ground_ball';

export interface SimSceneTelemetry {
  action: SimActionType;
  progress: number; // 0..1
  teeBallPresent: boolean;
  ballPos: Point2D | null;
  barrelTip: Point2D | null;
  batKnob: Point2D | null;
  teeMotionEnergy: number;
  batterBoxMotionEnergy: number;
  barrelSpeedMph: number;
  ballExitSpeedMph: number;
  forwardBallTrajectory: boolean;
  instantBatAngleDeg: number;
}

export interface SwingPresetParams {
  targetBatSpeedMph: number;
  targetExitVeloMph: number;
  launchAngleDeg: number;
  attackAngleDeg: number;
}

export interface SimPlayerContext {
  ageGroup?: PlayerProfile['ageGroup'];
  accentColor?: string;
  jerseyNumber?: string;
}

const SWING_PRESETS: Record<
  'swing_line_drive' | 'swing_fly_ball' | 'swing_ground_ball',
  SwingPresetParams
> = {
  swing_line_drive: {
    targetBatSpeedMph: 74.5,
    targetExitVeloMph: 91.2,
    launchAngleDeg: 16.5,
    attackAngleDeg: 10.5,
  },
  swing_fly_ball: {
    targetBatSpeedMph: 72.8,
    targetExitVeloMph: 88.4,
    launchAngleDeg: 30.2,
    attackAngleDeg: 16.2,
  },
  swing_ground_ball: {
    targetBatSpeedMph: 70.1,
    targetExitVeloMph: 81.5,
    launchAngleDeg: 3.8,
    attackAngleDeg: -3.5,
  },
};

function getAgeVelocityScale(ageGroup?: PlayerProfile['ageGroup']): number {
  switch (ageGroup) {
    case 'Youth (10-12U)':
      return 0.66;
    case 'High School':
      return 0.88;
    case 'Collegiate':
      return 0.96;
    case 'Adult / Pro':
    default:
      return 1.0;
  }
}

export function getSwingPresetsForAgeGroup(
  ageGroup?: PlayerProfile['ageGroup'],
): Record<'swing_line_drive' | 'swing_fly_ball' | 'swing_ground_ball', SwingPresetParams> {
  const scale = getAgeVelocityScale(ageGroup);
  const scalePreset = (p: SwingPresetParams): SwingPresetParams => ({
    targetBatSpeedMph: Math.round(p.targetBatSpeedMph * scale * 10) / 10,
    targetExitVeloMph: Math.round(p.targetExitVeloMph * scale * 10) / 10,
    launchAngleDeg: p.launchAngleDeg,
    attackAngleDeg: p.attackAngleDeg,
  });
  return {
    swing_line_drive: scalePreset(SWING_PRESETS.swing_line_drive),
    swing_fly_ball: scalePreset(SWING_PRESETS.swing_fly_ball),
    swing_ground_ball: scalePreset(SWING_PRESETS.swing_ground_ball),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function mapActionToKinematics(action: SimActionType): KinematicsAction {
  if (action === 'setting_ball') return 'setting_ball';
  if (action === 'getting_set') return 'getting_set';
  if (action === 'practice_swing') return 'practice_swing';
  if (action.startsWith('swing_')) return 'swing';
  return 'idle';
}

interface ProjectedPt {
  x: number;
  y: number;
  s: number;
  z: number;
}

/** Draw a tapered 2D capsule limb between two projected 3D joints. */
function drawTaperedLimb(
  ctx: CanvasRenderingContext2D,
  a: ProjectedPt,
  b: ProjectedPt,
  rA: number,
  rB: number,
  fillStyle: string | CanvasGradient,
  outlineStyle?: string,
  outlineWidth = 1,
): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.8) {
    ctx.fillStyle = fillStyle;
    ctx.beginPath();
    ctx.arc(a.x, a.y, Math.max(rA, rB), 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  const nx = -dy / dist;
  const ny = dx / dist;

  ctx.fillStyle = fillStyle;
  ctx.beginPath();
  ctx.moveTo(a.x + nx * rA, a.y + ny * rA);
  ctx.lineTo(b.x + nx * rB, b.y + ny * rB);
  ctx.arc(b.x, b.y, rB, Math.atan2(ny, nx), Math.atan2(-ny, -nx), false);
  ctx.lineTo(a.x - nx * rA, a.y - ny * rA);
  ctx.arc(a.x, a.y, rA, Math.atan2(-ny, -nx), Math.atan2(ny, nx), false);
  ctx.closePath();
  ctx.fill();

  if (outlineStyle) {
    ctx.strokeStyle = outlineStyle;
    ctx.lineWidth = outlineWidth;
    ctx.stroke();
  }
}

/** Darken or lighten a hex color slightly for back/front limb Z-depth shading. */
function shadeHex(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = clamp(Math.round(parseInt(clean.slice(0, 2), 16) * factor), 0, 255);
  const g = clamp(Math.round(parseInt(clean.slice(2, 4), 16) * factor), 0, 255);
  const b = clamp(Math.round(parseInt(clean.slice(4, 6), 16) * factor), 0, 255);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Deterministic perpendicular batting cage scene renderer.
 * Renders a broadcast-stylized side-view baseball tee scene projected from the
 * shared 3D rotational biomechanics engine (`swingKinematics.ts`) with full
 * Z-depth limb sorting, hip-shoulder separation, and exact ballistic ball flight.
 */
export class BattingCageSimulator {
  private action: SimActionType = 'idle';
  private actionStartMs = 0;
  private actionDurationMs = 1000;
  private ballOnTee = true;
  private activePreset: SwingPresetParams = SWING_PRESETS.swing_line_drive;
  private jitterSeed = 1;
  private playerContext: SimPlayerContext = {};

  public setPlayerContext(opts: SimPlayerContext): void {
    this.playerContext = { ...opts };
  }

  public getPlayerContext(): SimPlayerContext {
    return this.playerContext;
  }

  public getAction(): SimActionType {
    return this.action;
  }

  public hasBallOnTee(): boolean {
    return this.ballOnTee;
  }

  public getActivePreset(): SwingPresetParams {
    return this.activePreset;
  }

  public trigger(action: SimActionType, nowMs: number): void {
    this.action = action;
    this.actionStartMs = nowMs;
    this.jitterSeed = (this.jitterSeed * 1664525 + 1013904223) % 10000;

    if (action === 'setting_ball') {
      this.ballOnTee = false;
      this.actionDurationMs = 1250;
    } else if (action === 'getting_set') {
      this.ballOnTee = true;
      this.actionDurationMs = 1400;
    } else if (action === 'practice_swing') {
      this.ballOnTee = true;
      this.actionDurationMs = 1100;
    } else if (
      action === 'swing_line_drive' ||
      action === 'swing_fly_ball' ||
      action === 'swing_ground_ball'
    ) {
      this.ballOnTee = true;
      this.actionDurationMs = 1250;
      const presets = getSwingPresetsForAgeGroup(this.playerContext.ageGroup);
      const base = presets[action];
      const v1 = ((this.jitterSeed % 100) / 100 - 0.5) * 4.4;
      const v2 = (((this.jitterSeed * 7) % 100) / 100 - 0.5) * 5.0;
      this.activePreset = {
        targetBatSpeedMph: Math.round((base.targetBatSpeedMph + v1 * 0.7) * 10) / 10,
        targetExitVeloMph: Math.round((base.targetExitVeloMph + v1) * 10) / 10,
        launchAngleDeg: Math.round((base.launchAngleDeg + v2) * 10) / 10,
        attackAngleDeg: Math.round((base.attackAngleDeg + v2 * 0.4) * 10) / 10,
      };
    } else {
      this.actionDurationMs = 1000;
    }
  }

  public renderFrame(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    config: CalibrationConfig,
    nowMs: number,
    visualOptions?: BatterVisualOptions,
  ): SimSceneTelemetry {
    const elapsed = Math.max(0, nowMs - this.actionStartMs);
    let progress = Math.min(1, elapsed / Math.max(1, this.actionDurationMs));

    if (this.action !== 'idle' && progress >= 1) {
      if (this.action === 'setting_ball') {
        this.ballOnTee = true;
      } else if (this.action.startsWith('swing_')) {
        this.ballOnTee = true;
      }
      this.action = 'idle';
      progress = 0;
    }

    return renderCageFrameAtState(ctx, width, height, config, {
      action: this.action,
      progress,
      ballOnTee: this.ballOnTee,
      preset: this.activePreset,
      idlePhase: nowMs / 1000,
      accentColor: this.playerContext.accentColor,
      jerseyNumber: this.playerContext.jerseyNumber,
      ageGroup: this.playerContext.ageGroup,
    }, visualOptions);
  }
}

export function renderCageFrameAtState(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  config: CalibrationConfig,
  state: {
    action: SimActionType;
    progress: number;
    ballOnTee: boolean;
    preset: SwingPresetParams;
    idlePhase: number;
    accentColor?: string;
    jerseyNumber?: string;
    ageGroup?: PlayerProfile['ageGroup'];
  },
  visualOptions?: BatterVisualOptions,
): SimSceneTelemetry {
  const dir = config.launchDirection === 'right' ? 1 : -1;
  const teeX = config.teePoint.x * width;
  const teeY = config.teePoint.y * height;
  const floorY = height * 0.87;
  const accentColor = state.accentColor || '#38BDF8';
  const jerseyNumber = state.jerseyNumber || '12';

  // Consistent metric-to-screen perspective projection anchored at tee ball (0, teeHeightM, 0)
  const scalePxPerM = (height * 0.31) / 0.88;
  const teeHeightM = clamp((floorY - teeY) / scalePxPerM, 0.62, 1.15);
  const camDistM = Math.max(2.65, config.cameraDistanceM);
  const eyeY = 1.12;
  const eyeScreenY = floorY - eyeY * scalePxPerM;

  const proj = (p: Vec3): ProjectedPt => {
    const s = camDistM / Math.max(0.95, camDistM - p.z);
    return {
      x: teeX + p.x * scalePxPerM * s,
      y: eyeScreenY + (eyeY - p.y) * scalePxPerM * s,
      s,
      z: p.z,
    };
  };

  // Compute 3D biomechanical pose
  const kinAction = mapActionToKinematics(state.action);
  const pose = computeSwingPose({
    t: state.progress,
    action: kinAction,
    handedness: config.handedness,
    launchDirection: config.launchDirection,
    attackAngleDeg: state.preset.attackAngleDeg,
    launchAngleDeg: state.preset.launchAngleDeg,
    batSpeedMph: state.preset.targetBatSpeedMph,
    exitVelocityMph: state.preset.targetExitVeloMph,
    teeHeightM,
    idlePhase: state.idlePhase,
  });

  // 1. Batting cage background (deep charcoal depth + overhead LED bay lighting)
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, '#090E15');
  bgGrad.addColorStop(0.72, '#101823');
  bgGrad.addColorStop(1, '#080C11');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Overhead bay light cone
  const lightGrad = ctx.createRadialGradient(
    width * 0.48,
    height * 0.06,
    8,
    width * 0.48,
    height * 0.38,
    width * 0.6,
  );
  lightGrad.addColorStop(0, 'rgba(218, 232, 248, 0.11)');
  lightGrad.addColorStop(0.55, 'rgba(148, 163, 184, 0.03)');
  lightGrad.addColorStop(1, 'rgba(9, 14, 21, 0)');
  ctx.fillStyle = lightGrad;
  ctx.fillRect(0, 0, width, height);

  // Back cage diamond netting grid
  const turfTopY = proj({ x: 0, y: 0, z: -1.45 }).y;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, turfTopY + 2);
  ctx.clip();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
  ctx.lineWidth = 1;
  const gridSpacing = Math.max(20, Math.round(width * 0.045));
  ctx.beginPath();
  for (let x = -height; x < width + height; x += gridSpacing) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x + height * 0.62, turfTopY);
    ctx.moveTo(x, 0);
    ctx.lineTo(x - height * 0.62, turfTopY);
  }
  ctx.stroke();
  ctx.restore();

  // Horizontal perspective turf floor
  const turfGrad = ctx.createLinearGradient(0, turfTopY, 0, height);
  turfGrad.addColorStop(0, '#0B1914');
  turfGrad.addColorStop(0.35, '#10261D');
  turfGrad.addColorStop(1, '#091611');
  ctx.fillStyle = turfGrad;
  ctx.fillRect(0, turfTopY, width, height - turfTopY);

  // Perspective turf striping & batter's box chalk
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let xm = -2.2; xm <= 2.4; xm += 0.4) {
    const a = proj({ x: xm, y: 0, z: -1.45 });
    const b = proj({ x: xm, y: 0, z: 0.7 });
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  ctx.stroke();

  // Back wall seam line
  ctx.strokeStyle = 'rgba(244, 247, 250, 0.16)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, turfTopY);
  ctx.lineTo(width, turfTopY);
  ctx.stroke();

  // Perspective batter's box chalk outline on the active batter's Z-side
  const boxZNear = -0.36 * pose.dirZ;
  const boxZFar = -1.32 * pose.dirZ;
  const bx1 = proj({ x: -0.78 * dir, y: 0.002, z: boxZNear });
  const bx2 = proj({ x: 0.34 * dir, y: 0.002, z: boxZNear });
  const bx3 = proj({ x: 0.34 * dir, y: 0.002, z: boxZFar });
  const bx4 = proj({ x: -0.78 * dir, y: 0.002, z: boxZFar });
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.24)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(bx1.x, bx1.y);
  ctx.lineTo(bx2.x, bx2.y);
  ctx.lineTo(bx3.x, bx3.y);
  ctx.lineTo(bx4.x, bx4.y);
  ctx.closePath();
  ctx.stroke();

  // Home plate on the ground plane
  const hpFront = proj({ x: 0.05 * dir, y: 0.003, z: 0 });
  const hpBack = proj({ x: -0.38 * dir, y: 0.003, z: 0 });
  ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
  ctx.fillRect(
    Math.min(hpFront.x, hpBack.x),
    hpFront.y - 2,
    Math.max(24, Math.abs(hpFront.x - hpBack.x)),
    4.5,
  );

  // Soft ground contact shadow under batter's pelvis
  const shadowCenter = proj({ x: pose.joints.pelvis.x, y: 0.002, z: pose.joints.pelvis.z });
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
  ctx.beginPath();
  ctx.ellipse(
    shadowCenter.x,
    shadowCenter.y,
    0.42 * scalePxPerM * shadowCenter.s,
    0.095 * scalePxPerM * shadowCenter.s,
    0,
    0,
    Math.PI * 2,
  );
  ctx.fill();
  ctx.restore();

  // 2. Telemetry & ball kinematics (preserving exact ballistic equations for CV tracking)
  let ballX = teeX;
  let ballY = teeY;
  let drawBall = state.ballOnTee;
  let teeBallPresent = state.ballOnTee;
  let teeMotionEnergy = 0.01;
  let batterBoxMotionEnergy = 0.02;
  let barrelSpeedMph = pose.estimatedBarrelSpeedMph;
  let ballExitSpeedMph = 0;
  let forwardBallTrajectory = false;
  let instantBatAngleDeg = 0;

  if (state.action === 'setting_ball') {
    const p = state.progress;
    teeMotionEnergy = p < 0.72 ? 0.22 : 0.02;
    batterBoxMotionEnergy = 0.12;
    barrelSpeedMph = 6;
    const handPt = proj(pose.joints.leadWrist);
    if (p < 0.55) {
      ballX = handPt.x;
      ballY = handPt.y;
      drawBall = true;
      teeBallPresent = p > 0.48;
    } else {
      ballX = teeX;
      ballY = teeY;
      drawBall = true;
      teeBallPresent = true;
    }
  } else if (state.action === 'getting_set') {
    batterBoxMotionEnergy = 0.28;
    teeMotionEnergy = 0.01;
    barrelSpeedMph = Math.max(12, pose.estimatedBarrelSpeedMph);
    drawBall = true;
    teeBallPresent = true;
  } else if (state.action === 'practice_swing') {
    const swingCurve = Math.sin(state.progress * Math.PI);
    batterBoxMotionEnergy = 0.34;
    teeMotionEnergy = 0.04;
    barrelSpeedMph = swingCurve > 0.4 ? Math.max(52, pose.estimatedBarrelSpeedMph) : 18;
    drawBall = true;
    teeBallPresent = true;
  } else if (state.action.startsWith('swing_')) {
    const p = state.progress;
    const contactP = 0.5;
    if (p < 0.38) {
      batterBoxMotionEnergy = 0.22;
      teeMotionEnergy = 0.02;
      drawBall = true;
      teeBallPresent = true;
    } else if (p < contactP) {
      batterBoxMotionEnergy = 0.55;
      teeMotionEnergy = p > 0.46 ? 0.32 : 0.05;
      instantBatAngleDeg = state.preset.attackAngleDeg;
      drawBall = true;
      teeBallPresent = true;
    } else {
      const fp = (p - contactP) / (1 - contactP);
      const timePostSec = fp * 0.22;
      const v0Mps = state.preset.targetExitVeloMph * MPH_TO_MPS;
      const launchRad = (state.preset.launchAngleDeg * Math.PI) / 180;
      const vxMps = v0Mps * Math.cos(launchRad);
      const vyMps = v0Mps * Math.sin(launchRad);
      const xM = vxMps * timePostSec;
      const yM = vyMps * timePostSec - 0.5 * 9.81 * timePostSec * timePostSec;

      ballX = teeX + dir * xM * config.pixelsPerMeter * (width / 640);
      ballY = teeY - yM * config.pixelsPerMeter * (height / 360);
      drawBall = ballX > -20 && ballX < width + 20 && ballY > -20 && ballY < height + 20;
      teeBallPresent = false;
      teeMotionEnergy = fp < 0.2 ? 0.48 : 0.06;
      batterBoxMotionEnergy = 0.4;
      barrelSpeedMph = Math.max(
        state.preset.targetBatSpeedMph * Math.max(0.2, 1 - fp * 0.9),
        pose.estimatedBarrelSpeedMph,
      );
      ballExitSpeedMph = state.preset.targetExitVeloMph;
      forwardBallTrajectory = true;
      instantBatAngleDeg = state.preset.attackAngleDeg;
    }
  }

  // Draw Batting Tee (behind foreground limbs if closed view, or cleanly at Z=0)
  const drawTee = () => {
    const base = proj({ x: 0, y: 0, z: 0 });
    const cupBottom = teeY + Math.max(10, 0.055 * scalePxPerM);
    const baseW = Math.max(32, 0.3 * scalePxPerM);
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(base.x - baseW / 2, base.y - 6, baseW, 6.5);
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = Math.max(4, 0.032 * scalePxPerM);
    ctx.beginPath();
    ctx.moveTo(base.x, base.y - 6);
    ctx.lineTo(teeX, cupBottom);
    ctx.stroke();

    // Rubber tee cup cone
    ctx.fillStyle = '#334155';
    ctx.beginPath();
    ctx.moveTo(teeX - 7.5, teeY + 3.5);
    ctx.lineTo(teeX + 7.5, teeY + 3.5);
    ctx.lineTo(teeX + 4.5, cupBottom + 2);
    ctx.lineTo(teeX - 4.5, cupBottom + 2);
    ctx.closePath();
    ctx.fill();
  };

  // Build projected skeleton map
  const j = pose.joints;
  const pPelvis = proj(j.pelvis);
  const pChest = proj(j.chest);
  const pNeck = proj(j.neck);
  const pHead = proj(j.head);
  const pLeadShoulder = proj(j.leadShoulder);
  const pLeadElbow = proj(j.leadElbow);
  const pLeadWrist = proj(j.leadWrist);
  const pTrailShoulder = proj(j.trailShoulder);
  const pTrailElbow = proj(j.trailElbow);
  const pTrailWrist = proj(j.trailWrist);
  const pLeadHip = proj(j.leadHip);
  const pLeadKnee = proj(j.leadKnee);
  const pLeadAnkle = proj(j.leadAnkle);
  const pLeadToe = proj(j.leadToe);
  const pTrailHip = proj(j.trailHip);
  const pTrailKnee = proj(j.trailKnee);
  const pTrailAnkle = proj(j.trailAnkle);
  const pTrailToe = proj(j.trailToe);
  const pBatKnob = proj(j.batKnob);
  const pBatSweetSpot = proj(j.batSweetSpot);
  const pBatTip = proj(j.batTip);

  // Subtle curved motion-sweep arc through the hitting zone
  const drawMotionSweep = () => {
    if (
      (kinAction !== 'swing' && kinAction !== 'practice_swing') ||
      barrelSpeedMph < 32 ||
      state.progress < 0.34
    ) {
      return;
    }
    const trailSpan = Math.min(0.11, state.progress - 0.3);
    const steps = 6;
    const tips: ProjectedPt[] = [];
    const midPts: ProjectedPt[] = [];
    for (let i = 0; i <= steps; i++) {
      const st = state.progress - trailSpan * (1 - i / steps);
      const sp = computeSwingPose({
        t: st,
        action: kinAction,
        handedness: config.handedness,
        launchDirection: config.launchDirection,
        attackAngleDeg: state.preset.attackAngleDeg,
        launchAngleDeg: state.preset.launchAngleDeg,
        batSpeedMph: state.preset.targetBatSpeedMph,
        exitVelocityMph: state.preset.targetExitVeloMph,
        teeHeightM,
      });
      tips.push(proj(sp.joints.batTip));
      midPts.push(proj(sp.joints.batSweetSpot));
    }

    ctx.save();
    const grad = ctx.createLinearGradient(
      tips[0].x,
      tips[0].y,
      tips[tips.length - 1].x,
      tips[tips.length - 1].y,
    );
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.0)');
    grad.addColorStop(0.55, 'rgba(245, 158, 11, 0.20)');
    grad.addColorStop(1, 'rgba(253, 224, 71, 0.38)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(tips[0].x, tips[0].y);
    for (let i = 1; i < tips.length; i++) ctx.lineTo(tips[i].x, tips[i].y);
    for (let i = midPts.length - 1; i >= 0; i--) ctx.lineTo(midPts[i].x, midPts[i].y);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(tips[0].x, tips[0].y);
    for (let i = 1; i < tips.length; i++) ctx.lineTo(tips[i].x, tips[i].y);
    ctx.stroke();
    ctx.restore();
  };

  // Z-depth sorted athletic body draw list (ascending Z: farthest first, closest on top)
  const drawables: Array<{ depthZ: number; draw: () => void }> = [];

  const drawLeg = (
    hip: ProjectedPt,
    knee: ProjectedPt,
    ankle: ProjectedPt,
    toe: ProjectedPt,
    isBackLimb: boolean,
  ) => {
    const pantTop = isBackLimb ? '#6B7A8D' : '#B8C4D4';
    const pantBot = isBackLimb ? '#556375' : '#94A3B8';
    const sockCol = isBackLimb ? '#1E293B' : '#334155';
    const cleatCol = isBackLimb ? '#0F172A' : '#1E293B';
    const stripeCol = shadeHex(accentColor, isBackLimb ? 0.55 : 0.9);
    const s = knee.s;

    // Tapered thigh & calf
    drawTaperedLimb(ctx, hip, knee, 0.088 * scalePxPerM * s, 0.066 * scalePxPerM * s, pantTop, 'rgba(15,23,42,0.45)', 1);
    drawTaperedLimb(ctx, knee, ankle, 0.062 * scalePxPerM * s, 0.042 * scalePxPerM * s, pantBot, 'rgba(15,23,42,0.45)', 1);

    // Subtle uniform pants stripe
    ctx.strokeStyle = stripeCol;
    ctx.lineWidth = Math.max(1.5, 0.012 * scalePxPerM * s);
    ctx.beginPath();
    ctx.moveTo(hip.x, hip.y);
    ctx.lineTo(knee.x, knee.y);
    ctx.lineTo(ankle.x, ankle.y);
    ctx.stroke();

    // High sock cuff near ankle
    drawTaperedLimb(
      ctx,
      { x: ankle.x + (knee.x - ankle.x) * 0.25, y: ankle.y + (knee.y - ankle.y) * 0.25, s, z: ankle.z },
      ankle,
      0.044 * scalePxPerM * s,
      0.038 * scalePxPerM * s,
      sockCol,
    );

    // Athletic cleat with bright accent sole
    drawTaperedLimb(ctx, ankle, toe, 0.036 * scalePxPerM * s, 0.024 * scalePxPerM * s, cleatCol, 'rgba(226,232,240,0.22)', 0.9);
    ctx.strokeStyle = isBackLimb ? '#475569' : '#CBD5E1';
    ctx.lineWidth = Math.max(1.4, 0.012 * scalePxPerM * s);
    ctx.beginPath();
    ctx.moveTo(ankle.x, ankle.y + 0.022 * scalePxPerM * s);
    ctx.lineTo(toe.x, toe.y + 0.016 * scalePxPerM * s);
    ctx.stroke();
  };

  const drawArm = (
    shoulder: ProjectedPt,
    elbow: ProjectedPt,
    wrist: ProjectedPt,
    isBackLimb: boolean,
  ) => {
    const sleeveCol = shadeHex(accentColor, isBackLimb ? 0.56 : 0.92);
    const skinCol = isBackLimb ? '#7A5C48' : '#C69774';
    const gloveCol = isBackLimb ? '#1E293B' : '#F8FAFC';
    const s = elbow.s;

    // Upper sleeve
    const midUpper: ProjectedPt = {
      x: shoulder.x + (elbow.x - shoulder.x) * 0.62,
      y: shoulder.y + (elbow.y - shoulder.y) * 0.62,
      s,
      z: (shoulder.z + elbow.z) * 0.5,
    };
    drawTaperedLimb(ctx, shoulder, elbow, 0.056 * scalePxPerM * s, 0.044 * scalePxPerM * s, skinCol, 'rgba(15,23,42,0.4)', 1);
    drawTaperedLimb(ctx, shoulder, midUpper, 0.064 * scalePxPerM * s, 0.055 * scalePxPerM * s, sleeveCol, 'rgba(15,23,42,0.45)', 1);

    // Forearm
    drawTaperedLimb(ctx, elbow, wrist, 0.042 * scalePxPerM * s, 0.032 * scalePxPerM * s, skinCol, 'rgba(15,23,42,0.4)', 1);

    // Batting glove gripping bat handle
    ctx.fillStyle = gloveCol;
    ctx.strokeStyle = shadeHex(accentColor, isBackLimb ? 0.65 : 1.0);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(wrist.x, wrist.y, Math.max(4, 0.036 * scalePxPerM * wrist.s), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  // Determine which limb is closer to the camera in Z
  const leadLegZ = (j.leadHip.z + j.leadKnee.z + j.leadAnkle.z) / 3;
  const trailLegZ = (j.trailHip.z + j.trailKnee.z + j.trailAnkle.z) / 3;
  const leadArmZ = (j.leadShoulder.z + j.leadElbow.z + j.leadWrist.z) / 3;
  const trailArmZ = (j.trailShoulder.z + j.trailElbow.z + j.trailWrist.z) / 3;
  const torsoZ = (j.pelvis.z + j.chest.z) / 2;
  const batZ = (j.batKnob.z + j.batTip.z) / 2;

  drawables.push({
    depthZ: 0,
    draw: drawTee,
  });

  drawables.push({
    depthZ: leadLegZ,
    draw: () => drawLeg(pLeadHip, pLeadKnee, pLeadAnkle, pLeadToe, leadLegZ < trailLegZ),
  });

  drawables.push({
    depthZ: trailLegZ,
    draw: () => drawLeg(pTrailHip, pTrailKnee, pTrailAnkle, pTrailToe, trailLegZ <= leadLegZ),
  });

  drawables.push({
    depthZ: leadArmZ,
    draw: () => drawArm(pLeadShoulder, pLeadElbow, pLeadWrist, leadArmZ < torsoZ),
  });

  drawables.push({
    depthZ: trailArmZ,
    draw: () => drawArm(pTrailShoulder, pTrailElbow, pTrailWrist, trailArmZ < torsoZ),
  });

  // Shaped athletic torso jersey (naturally widens/narrows as chest rotates from side-on to open!)
  drawables.push({
    depthZ: torsoZ,
    draw: () => {
      const s = pChest.s;
      const minSidePad = 0.095 * scalePxPerM * s;
      // Ensure torso always reads with athletic chest depth even when strictly side-on
      const shDx = pLeadShoulder.x - pTrailShoulder.x;
      const shMidX = (pLeadShoulder.x + pTrailShoulder.x) / 2;
      const shMidY = (pLeadShoulder.y + pTrailShoulder.y) / 2;
      const shHalf = Math.max(minSidePad, Math.abs(shDx) / 2 + 0.045 * scalePxPerM * s);
      const shSign = shDx >= 0 ? 1 : -1;

      const hipDx = pLeadHip.x - pTrailHip.x;
      const hipMidX = (pLeadHip.x + pTrailHip.x) / 2;
      const hipMidY = (pLeadHip.y + pTrailHip.y) / 2;
      const hipHalf = Math.max(0.08 * scalePxPerM * pPelvis.s, Math.abs(hipDx) / 2 + 0.04 * scalePxPerM * pPelvis.s);
      const hipSign = hipDx >= 0 ? 1 : -1;

      const lShX = shMidX + shSign * shHalf;
      const tShX = shMidX - shSign * shHalf;
      const lHipX = hipMidX + hipSign * hipHalf;
      const tHipX = hipMidX - hipSign * hipHalf;

      // Neck base
      drawTaperedLimb(
        ctx,
        pChest,
        pNeck,
        0.056 * scalePxPerM * s,
        0.044 * scalePxPerM * s,
        '#B6896A',
      );

      // Jersey body polygon with subtle 3D shading gradient
      const torsoGrad = ctx.createLinearGradient(tShX, shMidY, lShX, hipMidY);
      torsoGrad.addColorStop(0, shadeHex(accentColor, 0.68));
      torsoGrad.addColorStop(0.55, accentColor);
      torsoGrad.addColorStop(1, shadeHex(accentColor, 0.85));

      ctx.fillStyle = torsoGrad;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(tShX, shMidY - 0.03 * scalePxPerM * s);
      ctx.quadraticCurveTo(shMidX, shMidY - 0.065 * scalePxPerM * s, lShX, shMidY - 0.03 * scalePxPerM * s);
      ctx.lineTo(lHipX, hipMidY + 0.01 * scalePxPerM * pPelvis.s);
      ctx.lineTo(tHipX, hipMidY + 0.01 * scalePxPerM * pPelvis.s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Athletic waist belt line
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = Math.max(3, 0.038 * scalePxPerM * pPelvis.s);
      ctx.beginPath();
      ctx.moveTo(tHipX + 2, hipMidY + 0.005 * scalePxPerM * pPelvis.s);
      ctx.lineTo(lHipX - 2, hipMidY + 0.005 * scalePxPerM * pPelvis.s);
      ctx.stroke();

      // Subtle jersey number when chest/back width is sufficiently open to view
      const chestWidthPx = Math.abs(lShX - tShX);
      if (jerseyNumber && chestWidthPx > 24) {
        ctx.save();
        ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
        const fontPx = clamp(Math.round(chestWidthPx * 0.42), 9, 18);
        ctx.font = `700 ${fontPx}px "JetBrains Mono", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const cx = (shMidX + hipMidX) / 2;
        const cy = shMidY + (hipMidY - shMidY) * 0.44;
        ctx.fillText(jerseyNumber, cx, cy);
        ctx.restore();
      }
    },
  });

  // Detailed Batting Helmet with visor brim & pitcher-facing ear flap
  drawables.push({
    depthZ: j.head.z + 0.02,
    draw: () => {
      const r = Math.max(8, 0.118 * scalePxPerM * pHead.s);
      // Jaw/face silhouette peeking under visor
      ctx.fillStyle = '#C49573';
      ctx.beginPath();
      ctx.arc(pHead.x + dir * r * 0.24, pHead.y + r * 0.24, r * 0.68, 0, Math.PI * 2);
      ctx.fill();

      // Helmet shell
      const helmGrad = ctx.createRadialGradient(
        pHead.x - dir * r * 0.25,
        pHead.y - r * 0.35,
        r * 0.1,
        pHead.x,
        pHead.y,
        r * 1.15,
      );
      helmGrad.addColorStop(0, '#475569');
      helmGrad.addColorStop(0.55, '#1E293B');
      helmGrad.addColorStop(1, '#0F172A');
      ctx.fillStyle = helmGrad;
      ctx.beginPath();
      ctx.arc(pHead.x, pHead.y - r * 0.08, r * 1.05, 0, Math.PI * 2);
      ctx.fill();

      // Glossy helmet highlight stripe in player accent color
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = Math.max(1.5, r * 0.16);
      ctx.beginPath();
      ctx.arc(pHead.x, pHead.y - r * 0.08, r * 0.9, dir === 1 ? -2.3 : -1.9, dir === 1 ? -1.1 : -0.7);
      ctx.stroke();

      // Helmet visor brim always points toward pitcher (dirX)
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.moveTo(pHead.x + dir * r * 0.45, pHead.y - r * 0.22);
      ctx.lineTo(pHead.x + dir * r * 1.55, pHead.y - r * 0.14);
      ctx.lineTo(pHead.x + dir * r * 1.48, pHead.y + r * 0.08);
      ctx.lineTo(pHead.x + dir * r * 0.55, pHead.y + r * 0.08);
      ctx.closePath();
      ctx.fill();

      // Ear flap on the pitcher-facing (lead) side for open view; cheek edge for closed view
      if (pose.isOpenView) {
        ctx.fillStyle = '#1E293B';
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.2)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(
          pHead.x + dir * r * 0.08 - r * 0.42,
          pHead.y + r * 0.08,
          r * 0.68,
          r * 0.72,
          r * 0.24,
        );
        ctx.fill();
        ctx.stroke();
      } else {
        // Closed view shows back of helmet with thin ear-flap silhouette toward pitcher
        ctx.fillStyle = '#0F172A';
        ctx.beginPath();
        ctx.ellipse(pHead.x + dir * r * 0.72, pHead.y + r * 0.36, r * 0.22, r * 0.34, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    },
  });

  // Tapered baseball bat + sweet-spot band + motion-sweep arc
  drawables.push({
    depthZ: batZ,
    draw: () => {
      drawMotionSweep();

      const dx = pBatTip.x - pBatKnob.x;
      const dy = pBatTip.y - pBatKnob.y;
      const segAt = (ratio: number): ProjectedPt => ({
        x: pBatKnob.x + dx * ratio,
        y: pBatKnob.y + dy * ratio,
        s: pBatKnob.s + (pBatTip.s - pBatKnob.s) * ratio,
        z: pBatKnob.z + (pBatTip.z - pBatKnob.z) * ratio,
      });

      const pGripEnd = segAt(0.32);
      const pTaperEnd = segAt(0.5);
      const pSweetStart = segAt(BAT_SWEET_SPOT_RATIO - 0.08);
      const pSweetEnd = segAt(BAT_SWEET_SPOT_RATIO + 0.08);

      const sAvg = (pBatKnob.s + pBatTip.s) * 0.5;
      // Handle grip (dark taped)
      drawTaperedLimb(ctx, pBatKnob, pGripEnd, 2.2 * pBatKnob.s, 2.5 * sAvg, '#1E293B', '#475569', 0.8);
      // Bat knob cap
      ctx.fillStyle = '#94A3B8';
      ctx.beginPath();
      ctx.arc(pBatKnob.x, pBatKnob.y, Math.max(2.6, 3.6 * pBatKnob.s), 0, Math.PI * 2);
      ctx.fill();

      // Taper & metallic alloy barrel
      drawTaperedLimb(ctx, pGripEnd, pTaperEnd, 2.5 * sAvg, 4.4 * sAvg, '#94A3B8');
      drawTaperedLimb(ctx, pTaperEnd, pBatTip, 4.4 * sAvg, 5.1 * pBatTip.s, '#E2E8F0', '#475569', 0.7);

      // Amber sweet-spot barrel band
      drawTaperedLimb(ctx, pSweetStart, pSweetEnd, 4.8 * sAvg, 5.0 * sAvg, '#F59E0B');

      // Barrel end cap
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(pBatTip.x, pBatTip.y, Math.max(2.8, 4.3 * pBatTip.s), 0, Math.PI * 2);
      ctx.fill();
    },
  });

  // Sort back-to-front by Z depth and paint
  drawables.sort((a, b) => a.depthZ - b.depthZ);
  for (const item of drawables) {
    item.draw();
  }

  // 3. Render Ball on top (size & color match baseball vs 11"/12" optic-yellow softball)
  const effectiveBallType: BallType =
    visualOptions?.ballType ??
    config.ballType ??
    (config.ballDiameterM >= 0.093
      ? 'softball_12'
      : config.ballDiameterM >= 0.083
        ? 'softball_11'
        : 'baseball');
  const isYellowBall =
    config.ballColorMode === 'yellow' ||
    effectiveBallType === 'softball_11' ||
    effectiveBallType === 'softball_12';
  const ballRadius =
    effectiveBallType === 'softball_12'
      ? 8.6
      : effectiveBallType === 'softball_11'
        ? 7.8
        : 6.5;

  if (drawBall) {
    if (!teeBallPresent && ballExitSpeedMph > 40) {
      const launchRad = (state.preset.launchAngleDeg * Math.PI) / 180;
      const streakLen = Math.min(28, (ballExitSpeedMph / config.fps) * 14);
      ctx.strokeStyle = isYellowBall
        ? 'rgba(239, 254, 22, 0.35)'
        : 'rgba(244, 247, 250, 0.35)';
      ctx.lineWidth = ballRadius * 1.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ballX, ballY);
      ctx.lineTo(
        ballX - dir * Math.cos(launchRad) * streakLen,
        ballY + Math.sin(launchRad) * streakLen,
      );
      ctx.stroke();
    }

    ctx.fillStyle = isYellowBall ? '#EFFE16' : '#F8FAFC';
    ctx.beginPath();
    ctx.arc(ballX, ballY, ballRadius, 0, Math.PI * 2);
    ctx.fill();

    // Red seams
    const seamOffset = ballRadius * 0.38;
    const seamRadius = ballRadius * 0.58;
    ctx.strokeStyle = '#EF4444';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(ballX - seamOffset, ballY, seamRadius, -0.7, 0.7);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(ballX + seamOffset, ballY, seamRadius, Math.PI - 0.7, Math.PI + 0.7);
    ctx.stroke();
  }

  return {
    action: state.action,
    progress: state.progress,
    teeBallPresent,
    ballPos: drawBall ? { x: ballX / width, y: ballY / height } : null,
    barrelTip: { x: pBatSweetSpot.x / width, y: pBatSweetSpot.y / height },
    batKnob: { x: pBatKnob.x / width, y: pBatKnob.y / height },
    teeMotionEnergy,
    batterBoxMotionEnergy,
    barrelSpeedMph,
    ballExitSpeedMph,
    forwardBallTrajectory,
    instantBatAngleDeg,
  };
}

/**
 * Generates a complete, real frame-by-frame playable SwingClip (with exact
 * per-frame telemetry synced to `swingKinematics.ts`) for simulated swings or seeded clips.
 */
export function generatePlayableSwingClip(params: {
  id: string;
  swingNumber: number;
  timestampIso: string;
  config: CalibrationConfig;
  handedness: Handedness;
  targetBatSpeedMph: number;
  targetExitVeloMph: number;
  launchAngleDeg: number;
  attackAngleDeg: number;
  frameCount?: number;
  accentColor?: string;
  jerseyNumber?: string;
  ageGroup?: PlayerProfile['ageGroup'];
  visualOptions?: BatterVisualOptions;
  profileId?: string;
}): SwingClip {
  const frameCount = params.frameCount ?? 26;
  const contactIdx = Math.floor(frameCount * 0.5);
  const width = 480;
  const height = 270;
  const frames: CapturedFrame[] = [];
  const barrelTrail: Point2D[] = [];
  const ballTrail: Point2D[] = [];

  const preset: SwingPresetParams = {
    targetBatSpeedMph: params.targetBatSpeedMph,
    targetExitVeloMph: params.targetExitVeloMph,
    launchAngleDeg: params.launchAngleDeg,
    attackAngleDeg: params.attackAngleDeg,
  };

  const canCanvas = typeof document !== 'undefined';
  const canvas = canCanvas ? document.createElement('canvas') : null;
  const ctx = canvas ? canvas.getContext('2d') : null;
  if (canvas) {
    canvas.width = width;
    canvas.height = height;
  }

  const dtMs = 1000 / Math.max(30, params.config.fps);

  for (let i = 0; i < frameCount; i++) {
    // Exact piecewise mapping: frame 0 -> 0.0, contactIdx -> 0.50 EXACTLY, last frame -> 1.0
    const progress = frameIndexToSwingProgress(i, contactIdx, frameCount);
    let tel: SimSceneTelemetry | null = null;

    if (ctx) {
      tel = renderCageFrameAtState(ctx, width, height, params.config, {
        action:
          params.launchAngleDeg >= 25
            ? 'swing_fly_ball'
            : params.launchAngleDeg < 10
              ? 'swing_ground_ball'
              : 'swing_line_drive',
        progress,
        ballOnTee: true,
        preset,
        idlePhase: 0,
        accentColor: params.accentColor,
        jerseyNumber: params.jerseyNumber,
        ageGroup: params.ageGroup,
      }, params.visualOptions);
    }

    const barrelTip = tel?.barrelTip ?? null;
    const ballPos = tel?.ballPos ?? null;
    if (barrelTip && i >= contactIdx - 5 && i <= contactIdx + 4) {
      barrelTrail.push(barrelTip);
    }
    if (ballPos && i >= contactIdx) {
      ballTrail.push(ballPos);
    }

    frames.push({
      dataUrl: '',
      telemetry: {
        frameIndex: i,
        timestampMs: Math.round((i - contactIdx) * dtMs),
        barrelTip,
        batKnob: tel?.batKnob ?? null,
        ballPos,
        instantBatSpeedMph: tel ? Math.round(tel.barrelSpeedMph * 10) / 10 : null,
        instantBatAngleDeg: tel ? Math.round(tel.instantBatAngleDeg * 10) / 10 : null,
        teeEnergy: tel?.teeMotionEnergy ?? 0,
        batterBoxEnergy: tel?.batterBoxMotionEnergy ?? 0,
      },
    });
  }

  const ballPreset = getBallPhysicsPreset(params.visualOptions?.ballType ?? params.config.ballType);

  // Build exact physics metrics consistent with the rendered clip
  const computed = buildSwingMetrics({
    barrelPoints:
      barrelTrail.length >= 2
        ? barrelTrail.slice(0, Math.min(6, barrelTrail.length))
        : [
            { x: 0.28, y: 0.62 },
            { x: 0.46, y: 0.54 },
          ],
    ballPoints:
      ballTrail.length >= 2
        ? ballTrail.slice(0, Math.min(4, ballTrail.length))
        : [
            { x: 0.46, y: 0.54 },
            { x: 0.68, y: 0.45 },
          ],
    fps: params.config.fps,
    pixelsPerMeter: params.config.pixelsPerMeter,
    launchDirection: params.config.launchDirection,
    frameWidthPx: 640,
    frameHeightPx: 360,
    ballDiameterM: params.config.ballDiameterM ?? ballPreset.diameterM,
    ballMassKg: params.config.ballMassKg ?? ballPreset.massKg,
    dragCoefficient: params.config.dragCoefficient ?? ballPreset.dragCoefficient,
  });

  const smash = Math.round((params.targetExitVeloMph / params.targetBatSpeedMph) * 100) / 100;
  const metrics = {
    ...computed,
    batSpeedMph: params.targetBatSpeedMph,
    exitVelocityMph: params.targetExitVeloMph,
    launchAngleDeg: params.launchAngleDeg,
    attackAngleDeg: params.attackAngleDeg,
    smashFactor: smash,
    estimatedDistanceFt: estimateCarryDistanceFt(params.targetExitVeloMph, params.launchAngleDeg, {
      ballDiameterM: params.config.ballDiameterM ?? ballPreset.diameterM,
      ballMassKg: params.config.ballMassKg ?? ballPreset.massKg,
      dragCoefficient: params.config.dragCoefficient ?? ballPreset.dragCoefficient,
    }),
    battedBallType: classifyBattedBall(params.launchAngleDeg),
    isSweetSpot: params.launchAngleDeg >= 8 && params.launchAngleDeg <= 32 && smash >= 1.15,
    measurementConfidence: 'high' as const,
  };

  return {
    id: params.id,
    swingNumber: params.swingNumber,
    timestampIso: params.timestampIso,
    metrics,
    handedness: params.handedness,
    launchDirection: params.config.launchDirection,
    teePoint: { ...params.config.teePoint },
    contactFrameIndex: contactIdx,
    frames,
    barrelTrail,
    ballTrail,
    sourceType: 'simulator',
    storedFrameCount: frames.length,
    profileId: params.profileId,
    ballType: params.visualOptions?.ballType ?? params.config.ballType ?? 'baseball',
  };
}
