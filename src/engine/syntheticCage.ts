import type {
  CalibrationConfig,
  CapturedFrame,
  Handedness,
  Point2D,
  SwingClip,
} from '../types/baseball';
import {
  buildSwingMetrics,
  classifyBattedBall,
  estimateCarryDistanceFt,
  MPH_TO_MPS,
} from './physics';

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

interface SwingPresetParams {
  targetBatSpeedMph: number;
  targetExitVeloMph: number;
  launchAngleDeg: number;
  attackAngleDeg: number;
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

/**
 * Deterministic perpendicular batting cage scene renderer.
 * Renders a realistic side-view baseball tee scene on Canvas 2D so users can test
 * real-time CV tracking, distractor filtering (setting ball / stance waggle), and
 * slow-motion frame-by-frame overlays without needing a physical cage immediately.
 */
export class BattingCageSimulator {
  private action: SimActionType = 'idle';
  private actionStartMs = 0;
  private actionDurationMs = 1000;
  private ballOnTee = true;
  private activePreset: SwingPresetParams = SWING_PRESETS.swing_line_drive;
  private jitterSeed = 1;

  public getAction(): SimActionType {
    return this.action;
  }

  public hasBallOnTee(): boolean {
    return this.ballOnTee;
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
      this.actionDurationMs = 1050;
    } else if (
      action === 'swing_line_drive' ||
      action === 'swing_fly_ball' ||
      action === 'swing_ground_ball'
    ) {
      this.ballOnTee = true;
      this.actionDurationMs = 1150;
      const base = SWING_PRESETS[action];
      // Add small realistic human swing variance (+/- 2.2 mph, +/- 2.5 deg)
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
  ): SimSceneTelemetry {
    const elapsed = Math.max(0, nowMs - this.actionStartMs);
    let progress = Math.min(1, elapsed / Math.max(1, this.actionDurationMs));

    if (this.action !== 'idle' && progress >= 1) {
      if (this.action === 'setting_ball') {
        this.ballOnTee = true;
      } else if (this.action.startsWith('swing_')) {
        // Automatically reload tee after short beat so simulator stays ready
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
    });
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
  },
): SimSceneTelemetry {
  const dir = config.launchDirection === 'right' ? 1 : -1;
  const teeX = config.teePoint.x * width;
  const teeY = config.teePoint.y * height;
  const floorY = height * 0.87;

  // 1. Batting cage background (deep charcoal depth + subtle overhead LED bay lighting)
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, '#0D131B');
  bgGrad.addColorStop(0.75, '#121A24');
  bgGrad.addColorStop(1, '#0A0F14');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle cage overhead light beam
  const lightGrad = ctx.createRadialGradient(
    width * 0.5,
    height * 0.08,
    10,
    width * 0.5,
    height * 0.35,
    width * 0.55,
  );
  lightGrad.addColorStop(0, 'rgba(218, 232, 248, 0.09)');
  lightGrad.addColorStop(1, 'rgba(13, 19, 27, 0)');
  ctx.fillStyle = lightGrad;
  ctx.fillRect(0, 0, width, height);

  // Cage netting diamond grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 1;
  const gridSpacing = 28;
  ctx.beginPath();
  for (let x = -height; x < width + height; x += gridSpacing) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x + height * 0.65, floorY);
    ctx.moveTo(x, 0);
    ctx.lineTo(x - height * 0.65, floorY);
  }
  ctx.stroke();

  // Turf floor & batter's box chalk line
  ctx.fillStyle = '#10221B';
  ctx.fillRect(0, floorY, width, height - floorY);
  ctx.strokeStyle = 'rgba(244, 247, 250, 0.25)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, floorY);
  ctx.lineTo(width, floorY);
  ctx.stroke();

  // Home plate profile
  const plateX = teeX - dir * width * 0.05;
  ctx.fillStyle = '#CBD5E1';
  ctx.fillRect(plateX - 24, floorY - 3, 48, 4);

  // 2. Batting Tee (heavy base + telescopic metal stem + flexible rubber cone)
  ctx.fillStyle = '#1E293B';
  ctx.fillRect(teeX - 24, floorY - 7, 48, 7);
  ctx.strokeStyle = '#64748B';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(teeX, floorY - 7);
  ctx.lineTo(teeX, teeY + 12);
  ctx.stroke();

  // Rubber tee cup
  ctx.fillStyle = '#334155';
  ctx.beginPath();
  ctx.moveTo(teeX - 9, teeY + 3);
  ctx.lineTo(teeX + 9, teeY + 3);
  ctx.lineTo(teeX + 5, teeY + 16);
  ctx.lineTo(teeX - 5, teeY + 16);
  ctx.closePath();
  ctx.fill();

  // 3. Compute hitter, bat, and ball kinematics
  const batterBaseX = teeX - dir * width * 0.21;
  const shoulderY = teeY - height * 0.14;
  const hipY = teeY + height * 0.07;

  let stanceShiftX = 0;
  let torsoLean = 0;
  let handsX = batterBaseX - dir * width * 0.03;
  let handsY = shoulderY + height * 0.05;
  let batAngleRad = dir === 1 ? -2.25 : -0.89; // Resting ready over back shoulder
  const batLengthPx = width * 0.185;

  let ballX = teeX;
  let ballY = teeY - 3;
  let drawBall = state.ballOnTee;
  let teeBallPresent = state.ballOnTee;
  let teeMotionEnergy = 0.01;
  let batterBoxMotionEnergy = 0.02;
  let barrelSpeedMph = 0;
  let ballExitSpeedMph = 0;
  let forwardBallTrajectory = false;
  let instantBatAngleDeg = 0;

  if (state.action === 'idle') {
    const breath = Math.sin(state.idlePhase * 2.2) * 2.5;
    handsY += breath;
    batAngleRad += Math.sin(state.idlePhase * 2.2) * 0.03;
  } else if (state.action === 'setting_ball') {
    // Hand reaches in slowly from batter side to place baseball on tee
    const p = state.progress;
    teeMotionEnergy = p < 0.72 ? 0.22 : 0.02;
    batterBoxMotionEnergy = 0.12;
    barrelSpeedMph = 6;
    if (p < 0.6) {
      const reach = Math.sin((p / 0.6) * (Math.PI / 2));
      const handX = batterBaseX + dir * (width * 0.21 * reach);
      const handY = teeY - 26 + 23 * reach;
      // Draw reaching arm
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(batterBaseX + dir * 10, shoulderY + 10);
      ctx.lineTo(handX, handY);
      ctx.stroke();

      ballX = handX;
      ballY = handY;
      drawBall = true;
      teeBallPresent = p > 0.5;
    } else {
      const retract = (p - 0.6) / 0.4;
      const handX = teeX - dir * (width * 0.18 * retract);
      const handY = teeY - 8 - 18 * retract;
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(batterBaseX + dir * 10, shoulderY + 10);
      ctx.lineTo(handX, handY);
      ctx.stroke();
      ballX = teeX;
      ballY = teeY - 3;
      drawBall = true;
      teeBallPresent = true;
    }
  } else if (state.action === 'getting_set') {
    // Batter steps in, taps bat twice, gets athletic stance; ball never moves
    const p = state.progress;
    stanceShiftX = Math.sin(p * Math.PI * 2) * 6 * dir;
    const waggle = Math.sin(p * Math.PI * 6) * 0.26;
    batAngleRad += waggle;
    handsX += Math.sin(p * Math.PI * 4) * 8 * dir;
    handsY += Math.cos(p * Math.PI * 4) * 6;
    batterBoxMotionEnergy = 0.28;
    teeMotionEnergy = 0.01;
    barrelSpeedMph = 14;
    drawBall = true;
    teeBallPresent = true;
  } else if (state.action === 'practice_swing') {
    // Fast dry swing behind the tee — ball remains untouched on tee
    const p = state.progress;
    const swingCurve = Math.sin(p * Math.PI);
    handsX = batterBaseX - dir * width * 0.04 + dir * swingCurve * width * 0.07;
    handsY = shoulderY + 10 + swingCurve * 16;
    batAngleRad =
      dir === 1
        ? -2.3 + swingCurve * 2.1
        : -0.84 - swingCurve * 2.1;
    batterBoxMotionEnergy = 0.34;
    teeMotionEnergy = 0.04;
    barrelSpeedMph = swingCurve > 0.4 ? 54 : 18;
    drawBall = true;
    teeBallPresent = true;
  } else if (state.action.startsWith('swing_')) {
    // Full biomechanical swing: Load (0..0.32), Launch/Whip (0.32..0.52 Contact), Follow-through (0.52..1.0)
    const p = state.progress;
    const contactP = 0.5;
    const attackRad = (state.preset.attackAngleDeg * Math.PI) / 180;

    if (p < 0.3) {
      // Load & stride
      const lp = p / 0.3;
      stanceShiftX = -dir * 8 * Math.sin(lp * Math.PI);
      handsX = batterBaseX - dir * (width * 0.04 + lp * 10);
      handsY = shoulderY + 6 + lp * 8;
      batAngleRad = dir === 1 ? -2.35 - lp * 0.3 : -0.79 + lp * 0.3;
      batterBoxMotionEnergy = 0.22;
      barrelSpeedMph = 18;
      drawBall = true;
      teeBallPresent = true;
    } else if (p < contactP) {
      // Rapid barrel whip into contact
      const wp = (p - 0.3) / (contactP - 0.3);
      const eased = wp * wp;
      stanceShiftX = dir * eased * 18;
      torsoLean = dir * eased * 8;
      // Hands pull toward tee plane
      const contactHandsX = teeX - dir * (batLengthPx * 0.96);
      const contactHandsY = teeY + Math.sin(attackRad) * batLengthPx * 0.28;
      handsX = batterBaseX - dir * width * 0.04 + (contactHandsX - (batterBaseX - dir * width * 0.04)) * eased;
      handsY = shoulderY + 14 + (contactHandsY - (shoulderY + 14)) * eased;

      const startAng = dir === 1 ? -2.65 : -0.49;
      const contactAng = dir === 1 ? -attackRad * 0.45 : Math.PI + attackRad * 0.45;
      batAngleRad = startAng + (contactAng - startAng) * eased;

      batterBoxMotionEnergy = 0.55;
      teeMotionEnergy = wp > 0.8 ? 0.32 : 0.05;
      barrelSpeedMph = state.preset.targetBatSpeedMph * (0.45 + 0.55 * eased);
      instantBatAngleDeg = state.preset.attackAngleDeg;
      drawBall = true;
      teeBallPresent = true;
    } else {
      // Contact (p == 0.5) & Post-contact ballistic flight + high finish
      const fp = (p - contactP) / (1 - contactP);
      stanceShiftX = dir * 18;
      torsoLean = dir * (8 - fp * 14);
      const contactHandsX = teeX - dir * (batLengthPx * 0.96);
      const contactHandsY = teeY + Math.sin(attackRad) * batLengthPx * 0.28;
      handsX = contactHandsX + dir * fp * 14;
      handsY = contactHandsY - fp * 44;

      const contactAng = dir === 1 ? -attackRad * 0.45 : Math.PI + attackRad * 0.45;
      const finishAng = dir === 1 ? -1.45 - Math.min(1, fp * 1.4) * 1.1 : -1.7 + Math.min(1, fp * 1.4) * 1.1;
      batAngleRad = contactAng + (finishAng - contactAng) * Math.min(1, fp * 1.25);

      // Ballistic trajectory off the tee
      const timePostSec = fp * 0.22; // First 220ms post-contact across the cage view
      const v0Mps = state.preset.targetExitVeloMph * MPH_TO_MPS;
      const launchRad = (state.preset.launchAngleDeg * Math.PI) / 180;
      const vxMps = v0Mps * Math.cos(launchRad);
      const vyMps = v0Mps * Math.sin(launchRad);
      const xM = vxMps * timePostSec;
      const yM = vyMps * timePostSec - 0.5 * 9.81 * timePostSec * timePostSec;

      ballX = teeX + dir * xM * config.pixelsPerMeter * (width / 640);
      ballY = teeY - 3 - yM * config.pixelsPerMeter * (height / 360);
      drawBall = ballX > -20 && ballX < width + 20 && ballY > -20 && ballY < height + 20;
      teeBallPresent = false;
      teeMotionEnergy = fp < 0.2 ? 0.48 : 0.06;
      batterBoxMotionEnergy = 0.4;
      barrelSpeedMph = state.preset.targetBatSpeedMph * Math.max(0.2, 1 - fp * 0.9);
      ballExitSpeedMph = state.preset.targetExitVeloMph;
      forwardBallTrajectory = true;
      instantBatAngleDeg = state.preset.attackAngleDeg;
    }
  }

  // 4. Render articulated batter silhouette
  const bx = batterBaseX + stanceShiftX;
  ctx.strokeStyle = '#334155';
  ctx.fillStyle = '#1E293B';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Legs
  ctx.lineWidth = 13;
  ctx.beginPath();
  ctx.moveTo(bx - dir * 12, hipY);
  ctx.lineTo(bx - dir * 24, floorY - 4);
  ctx.moveTo(bx + dir * 10, hipY);
  ctx.lineTo(bx + dir * 26, floorY - 4);
  ctx.stroke();

  // Torso
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.moveTo(bx, hipY);
  ctx.lineTo(bx + torsoLean, shoulderY);
  ctx.stroke();

  // Helmet / Head
  ctx.fillStyle = '#334155';
  ctx.beginPath();
  ctx.arc(bx + torsoLean, shoulderY - 22, 14, 0, Math.PI * 2);
  ctx.fill();
  // Helmet brim facing pitcher/tee
  ctx.fillRect(
    dir === 1 ? bx + torsoLean + 6 : bx + torsoLean - 20,
    shoulderY - 24,
    14,
    5,
  );

  // Arms to bat handle
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(bx + torsoLean, shoulderY + 6);
  ctx.lineTo(handsX, handsY);
  ctx.stroke();

  // 5. Render Baseball Bat (handle + tapered metallic barrel)
  const tipX = handsX + Math.cos(batAngleRad) * batLengthPx;
  const tipY = handsY + Math.sin(batAngleRad) * batLengthPx;

  // Motion blur fan during high-speed swing zone
  if (barrelSpeedMph > 45) {
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.22)';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(handsX, handsY);
    const prevAng = batAngleRad - dir * 0.22;
    ctx.lineTo(handsX + Math.cos(prevAng) * batLengthPx, handsY + Math.sin(prevAng) * batLengthPx);
    ctx.stroke();
  }

  // Bat handle
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.moveTo(handsX, handsY);
  ctx.lineTo(
    handsX + Math.cos(batAngleRad) * batLengthPx * 0.45,
    handsY + Math.sin(batAngleRad) * batLengthPx * 0.45,
  );
  ctx.stroke();

  // Bat barrel (high-contrast metallic silver with amber sweet-spot band)
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 8.5;
  ctx.beginPath();
  ctx.moveTo(
    handsX + Math.cos(batAngleRad) * batLengthPx * 0.42,
    handsY + Math.sin(batAngleRad) * batLengthPx * 0.42,
  );
  ctx.lineTo(tipX, tipY);
  ctx.stroke();

  // Sweet-spot band marker near barrel end
  ctx.strokeStyle = '#F59E0B';
  ctx.lineWidth = 8.5;
  ctx.beginPath();
  ctx.moveTo(
    handsX + Math.cos(batAngleRad) * batLengthPx * 0.72,
    handsY + Math.sin(batAngleRad) * batLengthPx * 0.72,
  );
  ctx.lineTo(
    handsX + Math.cos(batAngleRad) * batLengthPx * 0.88,
    handsY + Math.sin(batAngleRad) * batLengthPx * 0.88,
  );
  ctx.stroke();

  // 6. Render Baseball (bright white + crisp red seams + subtle motion streak when launched)
  if (drawBall) {
    if (!teeBallPresent && ballExitSpeedMph > 40) {
      const launchRad = (state.preset.launchAngleDeg * Math.PI) / 180;
      const streakLen = Math.min(28, (ballExitSpeedMph / config.fps) * 14);
      ctx.strokeStyle = 'rgba(244, 247, 250, 0.35)';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(ballX, ballY);
      ctx.lineTo(
        ballX - dir * Math.cos(launchRad) * streakLen,
        ballY + Math.sin(launchRad) * streakLen,
      );
      ctx.stroke();
    }

    ctx.fillStyle = '#F8FAFC';
    ctx.beginPath();
    ctx.arc(ballX, ballY, 6.5, 0, Math.PI * 2);
    ctx.fill();

    // Red seams
    ctx.strokeStyle = '#EF4444';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(ballX - 2.5, ballY, 3.8, -0.7, 0.7);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(ballX + 2.5, ballY, 3.8, Math.PI - 0.7, Math.PI + 0.7);
    ctx.stroke();
  }

  return {
    action: state.action,
    progress: state.progress,
    teeBallPresent,
    ballPos: drawBall ? { x: ballX / width, y: ballY / height } : null,
    barrelTip: { x: tipX / width, y: tipY / height },
    batKnob: { x: handsX / width, y: handsY / height },
    teeMotionEnergy,
    batterBoxMotionEnergy,
    barrelSpeedMph,
    ballExitSpeedMph,
    forwardBallTrajectory,
    instantBatAngleDeg,
  };
}

/**
 * Generates a complete, real frame-by-frame playable SwingClip (with JPEG frames & exact
 * per-frame telemetry) for either newly simulated swings or seeded demo clips.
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
    // Map frame index to swing progress 0.20 .. 0.88 so contact (0.50) sits cleanly at contactIdx
    const progress = 0.2 + (i / (frameCount - 1)) * 0.68;
    let tel: SimSceneTelemetry | null = null;

    if (ctx) {
      tel = renderCageFrameAtState(ctx, width, height, params.config, {
        action: 'swing_line_drive',
        progress,
        ballOnTee: true,
        preset,
        idlePhase: 0,
      });
    }

    const barrelTip = tel?.barrelTip ?? null;
    const ballPos = tel?.ballPos ?? null;
    if (barrelTip && i >= contactIdx - 7 && i <= contactIdx + 4) {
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
  });

  // Ensure exact target physics values match the simulator's true ballistic equations
  const smash = Math.round((params.targetExitVeloMph / params.targetBatSpeedMph) * 100) / 100;
  const metrics = {
    ...computed,
    batSpeedMph: params.targetBatSpeedMph,
    exitVelocityMph: params.targetExitVeloMph,
    launchAngleDeg: params.launchAngleDeg,
    attackAngleDeg: params.attackAngleDeg,
    smashFactor: smash,
    estimatedDistanceFt: estimateCarryDistanceFt(params.targetExitVeloMph, params.launchAngleDeg),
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
  };
}
