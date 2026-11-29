import type {
  CalibrationConfig,
  CapturedFrame,
  Point2D,
} from '../types/baseball';
import { MPS_TO_MPH } from './physics';
import type { OpticalFrameObservation } from './activityClassifier';

export interface VisionFrameResult {
  observation: OpticalFrameObservation;
  detectedBarrelTip: Point2D | null;
  detectedBallPos: Point2D | null;
  blurStreakPx: number;
}

/**
 * Real-time Canvas ImageData computer vision pipeline for perpendicular tee capture.
 * Operates on a compact 320x180 luma/chroma grid so it stays well within mobile CPU budgets
 * at 30-120fps without blocking UI interactions.
 */
export class TeeVisionTracker {
  private readonly procW = 320;
  private readonly procH = 180;
  private prevLuma: Uint8ClampedArray | null = null;
  private prevBarrelTip: Point2D | null = null;
  private prevBallPos: Point2D | null = null;
  private offscreen: HTMLCanvasElement | null = null;
  private offCtx: CanvasRenderingContext2D | null = null;

  public reset(): void {
    this.prevLuma = null;
    this.prevBarrelTip = null;
    this.prevBallPos = null;
  }

  private ensureOffscreen(): CanvasRenderingContext2D | null {
    if (typeof document === 'undefined') return null;
    if (!this.offscreen) {
      this.offscreen = document.createElement('canvas');
      this.offscreen.width = this.procW;
      this.offscreen.height = this.procH;
      this.offCtx = this.offscreen.getContext('2d', { willReadFrequently: true });
    }
    return this.offCtx;
  }

  /**
   * Analyzes one video or canvas frame using ROI luma/saturation blob segmentation
   * and temporal frame differencing.
   */
  public analyzeSource(
    source: HTMLVideoElement | HTMLCanvasElement,
    config: CalibrationConfig,
    timestampMs: number,
  ): VisionFrameResult {
    const ctx = this.ensureOffscreen();
    if (!ctx) {
      return this.emptyResult(timestampMs);
    }

    ctx.drawImage(source, 0, 0, this.procW, this.procH);
    const img = ctx.getImageData(0, 0, this.procW, this.procH);
    const data = img.data;
    const luma = new Uint8ClampedArray(this.procW * this.procH);

    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      luma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }

    const teeCx = Math.round(config.teePoint.x * this.procW);
    const teeCy = Math.round(config.teePoint.y * this.procH);
    const teeRadius = 12;

    // 1. Check for bright, low-saturation baseball resting on tee ROI
    let brightWhiteCount = 0;
    let teeDiffSum = 0;
    let teePixels = 0;

    for (let y = Math.max(0, teeCy - teeRadius); y < Math.min(this.procH, teeCy + teeRadius); y++) {
      for (let x = Math.max(0, teeCx - teeRadius); x < Math.min(this.procW, teeCx + teeRadius); x++) {
        const idx = y * this.procW + x;
        const p = idx * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

        if (luma[idx] > 185 && sat < 0.25) {
          brightWhiteCount++;
        }
        if (this.prevLuma) {
          teeDiffSum += Math.abs(luma[idx] - this.prevLuma[idx]);
        }
        teePixels++;
      }
    }

    const teeBallPresent = brightWhiteCount >= 18;
    const teeMotionEnergy = teePixels > 0 ? Math.min(1, teeDiffSum / (teePixels * 45)) : 0;

    // 2. Measure batter-box motion energy & barrel leading-edge motion in pre-contact ROI
    const isLaunchRight = config.launchDirection === 'right';
    const boxXStart = isLaunchRight
      ? Math.max(0, Math.round((config.teePoint.x - 0.36) * this.procW))
      : Math.min(this.procW - 1, Math.round((config.teePoint.x + 0.04) * this.procW));
    const boxXEnd = isLaunchRight
      ? Math.min(this.procW - 1, Math.round((config.teePoint.x - 0.02) * this.procW))
      : Math.min(this.procW - 1, Math.round((config.teePoint.x + 0.36) * this.procW));
    const boxYStart = Math.max(0, Math.round((config.teePoint.y - 0.28) * this.procH));
    const boxYEnd = Math.min(this.procH - 1, Math.round((config.teePoint.y + 0.26) * this.procH));

    let boxDiffSum = 0;
    let boxPixels = 0;
    let activeMotionX = 0;
    let activeMotionY = 0;
    let activeMotionWeight = 0;
    let minMotionX = this.procW;
    let maxMotionX = 0;

    if (this.prevLuma) {
      for (let y = boxYStart; y <= boxYEnd; y += 2) {
        for (let x = boxXStart; x <= boxXEnd; x += 2) {
          const idx = y * this.procW + x;
          const diff = Math.abs(luma[idx] - this.prevLuma[idx]);
          boxDiffSum += diff;
          boxPixels++;
          if (diff > 32) {
            activeMotionX += x * diff;
            activeMotionY += y * diff;
            activeMotionWeight += diff;
            if (x < minMotionX) minMotionX = x;
            if (x > maxMotionX) maxMotionX = x;
          }
        }
      }
    }

    const batterBoxMotionEnergy = boxPixels > 0 ? Math.min(1, boxDiffSum / (boxPixels * 32)) : 0;
    let detectedBarrelTip: Point2D | null = null;
    let barrelSpeedMph = 0;
    let blurStreakPx = 0;

    if (activeMotionWeight > 1200) {
      detectedBarrelTip = {
        x: activeMotionX / activeMotionWeight / this.procW,
        y: activeMotionY / activeMotionWeight / this.procH,
      };
      blurStreakPx = Math.max(0, (maxMotionX - minMotionX) * 2); // Scale to 640px canonical width

      if (this.prevBarrelTip) {
        const dxPx = (detectedBarrelTip.x - this.prevBarrelTip.x) * 640;
        const dyPx = (detectedBarrelTip.y - this.prevBarrelTip.y) * 360;
        const distM = Math.hypot(dxPx, dyPx) / Math.max(40, config.pixelsPerMeter);
        barrelSpeedMph = Math.min(115, distM * config.fps * MPS_TO_MPH);
      }
    }

    // 3. Track post-contact ball inside the forward launch cone
    const coneXStart = isLaunchRight
      ? Math.min(this.procW - 1, teeCx + 8)
      : Math.max(0, teeCx - Math.round(0.45 * this.procW));
    const coneXEnd = isLaunchRight
      ? Math.min(this.procW - 1, teeCx + Math.round(0.45 * this.procW))
      : Math.max(0, teeCx - 8);
    const coneYStart = Math.max(0, teeCy - Math.round(0.42 * this.procH));
    const coneYEnd = Math.min(this.procH - 1, teeCy + Math.round(0.28 * this.procH));

    let ballXSum = 0;
    let ballYSum = 0;
    let ballWeight = 0;

    if (!teeBallPresent && this.prevLuma) {
      for (let y = coneYStart; y <= coneYEnd; y += 2) {
        for (let x = coneXStart; x <= coneXEnd; x += 2) {
          const idx = y * this.procW + x;
          const diff = luma[idx] - this.prevLuma[idx];
          if (diff > 28 && luma[idx] > 175) {
            const p = idx * 4;
            const maxC = Math.max(data[p], data[p + 1], data[p + 2]);
            const minC = Math.min(data[p], data[p + 1], data[p + 2]);
            const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
            if (sat < 0.28) {
              ballXSum += x * diff;
              ballYSum += y * diff;
              ballWeight += diff;
            }
          }
        }
      }
    }

    let detectedBallPos: Point2D | null = teeBallPresent ? { ...config.teePoint } : null;
    let ballExitSpeedMph = 0;
    let forwardBallTrajectory = false;

    if (ballWeight > 350) {
      const bx = ballXSum / ballWeight / this.procW;
      const by = ballYSum / ballWeight / this.procH;
      detectedBallPos = { x: bx, y: by };

      const refPos = this.prevBallPos ?? config.teePoint;
      const rawDxPx = (bx - refPos.x) * 640;
      const directedDxPx = isLaunchRight ? rawDxPx : -rawDxPx;
      const dyPx = (refPos.y - by) * 360;

      if (directedDxPx > 12) {
        forwardBallTrajectory = true;
        const distM = Math.hypot(directedDxPx, dyPx) / Math.max(40, config.pixelsPerMeter);
        ballExitSpeedMph = Math.min(125, distM * config.fps * MPS_TO_MPH);
      }
    }

    this.prevLuma = luma;
    this.prevBarrelTip = detectedBarrelTip;
    this.prevBallPos = detectedBallPos;

    return {
      observation: {
        timestampMs,
        teeBallPresent,
        teeMotionEnergy,
        batterBoxMotionEnergy,
        barrelSpeedMph,
        ballExitSpeedMph,
        forwardBallTrajectory,
      },
      detectedBarrelTip,
      detectedBallPos,
      blurStreakPx,
    };
  }

  /**
   * Captures a compact JPEG snapshot of the current video/canvas frame for the circular clip buffer.
   */
  public captureFrameImage(
    source: HTMLVideoElement | HTMLCanvasElement,
    width = 640,
    height = 360,
  ): string {
    if (typeof document === 'undefined') return '';
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(source, 0, 0, width, height);
    return c.toDataURL('image/jpeg', 0.72);
  }

  private emptyResult(timestampMs: number): VisionFrameResult {
    return {
      observation: {
        timestampMs,
        teeBallPresent: false,
        teeMotionEnergy: 0,
        batterBoxMotionEnergy: 0,
        barrelSpeedMph: 0,
        ballExitSpeedMph: 0,
        forwardBallTrajectory: false,
      },
      detectedBarrelTip: null,
      detectedBallPos: null,
      blurStreakPx: 0,
    };
  }
}

/**
 * Circular frame ring buffer for automatic pre-contact + post-contact clip extraction.
 */
export class SwingFrameRingBuffer {
  private frames: CapturedFrame[] = [];
  private readonly maxFrames: number;

  constructor(maxFrames = 75) {
    this.maxFrames = maxFrames;
  }

  public push(frame: CapturedFrame): void {
    this.frames.push(frame);
    if (this.frames.length > this.maxFrames) {
      this.frames.shift();
    }
  }

  public snapshot(): CapturedFrame[] {
    return this.frames.slice();
  }

  public clear(): void {
    this.frames = [];
  }
}
