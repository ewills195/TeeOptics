import type {
  BallStreakDetection,
  CalibrationConfig,
  CapturedFrame,
  Point2D,
} from '../types/baseball';
import { MPS_TO_MPH, REGULATION_BASEBALL_DIAMETER_M } from './physics';
import type { OpticalFrameObservation } from './activityClassifier';

export interface VisionFrameResult {
  observation: OpticalFrameObservation;
  detectedBarrelTip: Point2D | null;
  detectedBallPos: Point2D | null;
  detectedTeeBallPos: Point2D | null;
  ballStreak: BallStreakDetection | null;
  blurStreakPx: number;
  globalLumaMean: number;
  flickerCompensated: boolean;
  /** True elapsed time in seconds between this frame and previous analyzed frame */
  dtSec: number;
  candidateCount: number;
}

/**
 * Upgraded optical computer vision pipeline for perpendicular baseball tee capture.
 *
 * Key upgrades for real mobile camera physics:
 *  1. Pure RGBA buffer analysis (`analyzeRgbaBuffer`) — runs identically in a Web Worker
 *     (OffscreenCanvas), main-thread Canvas, or headless Node/Bun unit tests.
 *  2. Indoor LED flicker suppression via ambient reference-strip luma normalization.
 *  3. Adaptive background EMA model so static bright lights/poles never mimic a ball.
 *  4. Full-resolution 4-connected-component streak & blob segmentation inside the forward
 *     launch cone (handles elongated motion-blurred streaks at 30–60 fps and crisp balls at 120–240 fps).
 *  5. True inter-frame `dtSec` from media/frame timestamps instead of hardcoded `config.fps`.
 *  6. Leading-edge barrel isolation in the batter box so body/torso sway doesn't dilute bat speed.
 */
export class TeeVisionTracker {
  private readonly procW: number;
  private readonly procH: number;
  private prevLuma: Float32Array | null = null;
  private bgLuma: Float32Array | null = null;
  private emaGlobalLuma: number | null = null;
  private prevTimestampMs: number | null = null;
  private prevBarrelTip: Point2D | null = null;
  private prevBallPos: Point2D | null = null;

  // Reusable scratch buffers for zero-GC connected-components pass
  private offscreen: HTMLCanvasElement | null = null;
  private offCtx: CanvasRenderingContext2D | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private captureCtx: CanvasRenderingContext2D | null = null;

  constructor(procW = 480, procH = 270) {
    this.procW = procW;
    this.procH = procH;
  }

  public getProcessingSize(): { width: number; height: number } {
    return { width: this.procW, height: this.procH };
  }

  public reset(): void {
    this.prevLuma = null;
    this.bgLuma = null;
    this.emaGlobalLuma = null;
    this.prevTimestampMs = null;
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
   * Analyzes one HTMLVideoElement, HTMLCanvasElement, or ImageBitmap frame.
   */
  public analyzeSource(
    source: HTMLVideoElement | HTMLCanvasElement | ImageBitmap,
    config: CalibrationConfig,
    timestampMs: number,
  ): VisionFrameResult {
    const ctx = this.ensureOffscreen();
    if (!ctx) {
      return this.emptyResult(timestampMs);
    }

    ctx.drawImage(source, 0, 0, this.procW, this.procH);
    const img = ctx.getImageData(0, 0, this.procW, this.procH);
    return this.analyzeRgbaBuffer(img.data, this.procW, this.procH, config, timestampMs);
  }

  /**
   * Pure pixel-buffer optical analysis (RGBA Uint8ClampedArray).
   * Works identically inside Web Workers, Canvas 2D, and automated tests.
   */
  public analyzeRgbaBuffer(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    config: CalibrationConfig,
    timestampMs: number,
  ): VisionFrameResult {
    const pixelCount = width * height;
    if (data.length < pixelCount * 4 || width < 32 || height < 32) {
      return this.emptyResult(timestampMs);
    }

    // Compute real elapsed dtSec from media timestamps (guard against duplicate frames)
    const nominalDtSec = 1 / Math.max(15, config.fps);
    let dtSec = nominalDtSec;
    if (this.prevTimestampMs !== null) {
      const rawDt = (timestampMs - this.prevTimestampMs) / 1000;
      if (rawDt <= 0.0005) {
        // Duplicate presentation frame — return benign stationary observation without corrupting history
        return {
          observation: {
            timestampMs,
            teeBallPresent: this.prevBallPos !== null &&
              Math.hypot(
                (this.prevBallPos.x - config.teePoint.x) * 640,
                (this.prevBallPos.y - config.teePoint.y) * 360,
              ) < 20,
            teeMotionEnergy: 0,
            batterBoxMotionEnergy: 0,
            barrelSpeedMph: 0,
            ballExitSpeedMph: 0,
            forwardBallTrajectory: false,
            ballStreakConfidence: 0,
          },
          detectedBarrelTip: this.prevBarrelTip,
          detectedBallPos: this.prevBallPos,
          detectedTeeBallPos: null,
          ballStreak: null,
          blurStreakPx: 0,
          globalLumaMean: this.emaGlobalLuma ?? 0,
          flickerCompensated: false,
          dtSec: 0,
          candidateCount: 0,
        };
      }
      dtSec = Math.min(0.2, Math.max(0.002, rawDt));
    }

    const rawLuma = new Float32Array(pixelCount);
    for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
      rawLuma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) / 256;
    }

    // 1. Indoor LED flicker suppression: measure ambient luma along outer border strips
    let ambientSum = 0;
    let ambientCount = 0;
    const stripH = Math.max(6, Math.floor(height * 0.1));
    for (let y = 0; y < stripH; y += 2) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x += 4) {
        ambientSum += rawLuma[rowOffset + x];
        ambientCount++;
      }
    }
    for (let y = height - stripH; y < height; y += 2) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x += 4) {
        ambientSum += rawLuma[rowOffset + x];
        ambientCount++;
      }
    }
    const globalLumaMean = ambientCount > 0 ? ambientSum / ambientCount : 128;

    let flickerGain = 1.0;
    let flickerCompensated = false;
    if (this.emaGlobalLuma === null) {
      this.emaGlobalLuma = globalLumaMean;
    } else {
      const diffMean = Math.abs(globalLumaMean - this.emaGlobalLuma);
      if (diffMean > 1.8 && globalLumaMean > 8) {
        flickerGain = Math.max(0.7, Math.min(1.4, this.emaGlobalLuma / globalLumaMean));
        flickerCompensated = Math.abs(flickerGain - 1) > 0.02;
      }
      // Slowly track genuine lighting drift (sun/clouds) without tracking 60/120Hz flicker
      this.emaGlobalLuma = this.emaGlobalLuma * 0.94 + globalLumaMean * 0.06;
    }

    const normLuma = new Float32Array(pixelCount);
    if (flickerCompensated) {
      for (let i = 0; i < pixelCount; i++) {
        const v = rawLuma[i] * flickerGain;
        normLuma[i] = v > 255 ? 255 : v;
      }
    } else {
      normLuma.set(rawLuma);
    }

    const scaleToProc = width / 640;
    const scaleFromProcTo640 = 640 / width;
    const expectedBallDiamProcPx = Math.max(
      5,
      Math.min(34, REGULATION_BASEBALL_DIAMETER_M * config.pixelsPerMeter * scaleToProc),
    );

    const teeCx = Math.round(config.teePoint.x * width);
    const teeCy = Math.round(config.teePoint.y * height);
    const teeRadius = Math.round(Math.max(12, Math.min(30, expectedBallDiamProcPx * 1.45)));

    // 2. Full-resolution Tee ROI check for stationary white OR yellow dimpled baseball
    let teeBallPixCount = 0;
    let teeBallXSum = 0;
    let teeBallYSum = 0;
    let teeDiffSum = 0;
    let teePixels = 0;

    const teeY0 = Math.max(0, teeCy - teeRadius);
    const teeY1 = Math.min(height - 1, teeCy + teeRadius);
    const teeX0 = Math.max(0, teeCx - teeRadius);
    const teeX1 = Math.min(width - 1, teeCx + teeRadius);
    const prevLumaValid = this.prevLuma !== null && this.prevLuma.length === pixelCount;
    const bgLumaValid = this.bgLuma !== null && this.bgLuma.length === pixelCount;

    for (let y = teeY0; y <= teeY1; y++) {
      const row = y * width;
      for (let x = teeX0; x <= teeX1; x++) {
        const idx = row + x;
        const p = idx * 4;
        const lum = normLuma[idx];
        if (isBaseballColoredPixel(data[p], data[p + 1], data[p + 2], lum, 168)) {
          teeBallPixCount++;
          teeBallXSum += x;
          teeBallYSum += y;
        }
        if (prevLumaValid) {
          teeDiffSum += Math.abs(lum - this.prevLuma![idx]);
        }
        teePixels++;
      }
    }

    // Expected ball area in proc pixels ~ pi * (d/2)^2; accept >= 22% of expected disc area (min 14px)
    const minTeeBallPixels = Math.max(
      14,
      Math.round(Math.PI * Math.pow(expectedBallDiamProcPx * 0.5, 2) * 0.24),
    );
    const teeBallPresent = teeBallPixCount >= minTeeBallPixels;
    const detectedTeeBallPos: Point2D | null =
      teeBallPresent && teeBallPixCount > 0
        ? {
            x: teeBallXSum / teeBallPixCount / width,
            y: teeBallYSum / teeBallPixCount / height,
          }
        : null;
    const teeMotionEnergy = teePixels > 0 ? Math.min(1, teeDiffSum / (teePixels * 40)) : 0;

    // 3. Batter-box motion & leading-edge barrel isolation
    const isLaunchRight = config.launchDirection === 'right';
    const boxXStart = isLaunchRight
      ? Math.max(0, Math.round((config.teePoint.x - 0.36) * width))
      : Math.min(width - 1, Math.round((config.teePoint.x + 0.03) * width));
    const boxXEnd = isLaunchRight
      ? Math.min(width - 1, Math.round((config.teePoint.x - 0.02) * width))
      : Math.min(width - 1, Math.round((config.teePoint.x + 0.36) * width));
    const boxYStart = Math.max(0, Math.round((config.teePoint.y - 0.3) * height));
    const boxYEnd = Math.min(height - 1, Math.round((config.teePoint.y + 0.28) * height));

    let boxDiffSum = 0;
    let boxPixels = 0;
    const motionXs: number[] = [];
    const motionYs: number[] = [];
    const motionWs: number[] = [];

    if (prevLumaValid) {
      for (let y = boxYStart; y <= boxYEnd; y += 2) {
        const row = y * width;
        for (let x = boxXStart; x <= boxXEnd; x += 2) {
          const idx = row + x;
          const diff = Math.abs(normLuma[idx] - this.prevLuma![idx]);
          boxDiffSum += diff;
          boxPixels++;
          if (diff > 26) {
            motionXs.push(x);
            motionYs.push(y);
            motionWs.push(diff);
          }
        }
      }
    }

    const batterBoxMotionEnergy = boxPixels > 0 ? Math.min(1, boxDiffSum / (boxPixels * 30)) : 0;
    let detectedBarrelTip: Point2D | null = null;
    let barrelSpeedMph = 0;
    let blurStreakPx = 0;

    if (motionXs.length >= 10) {
      // Isolate leading edge closest to tee (top 25% of horizontal progress toward tee)
      let minX = width;
      let maxX = 0;
      for (let i = 0; i < motionXs.length; i++) {
        if (motionXs[i] < minX) minX = motionXs[i];
        if (motionXs[i] > maxX) maxX = motionXs[i];
      }
      const spanX = Math.max(1, maxX - minX);
      const leadCutoff = isLaunchRight ? maxX - spanX * 0.28 : minX + spanX * 0.28;

      let leadXSum = 0;
      let leadYSum = 0;
      let leadWeight = 0;
      let leadMinX = width;
      let leadMaxX = 0;
      for (let i = 0; i < motionXs.length; i++) {
        const mx = motionXs[i];
        if (isLaunchRight ? mx >= leadCutoff : mx <= leadCutoff) {
          const w = motionWs[i];
          leadXSum += mx * w;
          leadYSum += motionYs[i] * w;
          leadWeight += w;
          if (mx < leadMinX) leadMinX = mx;
          if (mx > leadMaxX) leadMaxX = mx;
        }
      }

      if (leadWeight > 450) {
        detectedBarrelTip = {
          x: leadXSum / leadWeight / width,
          y: leadYSum / leadWeight / height,
        };
        blurStreakPx = Math.max(0, (leadMaxX - leadMinX) * scaleFromProcTo640);

        if (this.prevBarrelTip) {
          const dxPx = (detectedBarrelTip.x - this.prevBarrelTip.x) * 640;
          const dyPx = (detectedBarrelTip.y - this.prevBarrelTip.y) * 360;
          const distM = Math.hypot(dxPx, dyPx) / Math.max(40, config.pixelsPerMeter);
          barrelSpeedMph = Math.min(118, (distM / dtSec) * MPS_TO_MPH);
        }
      }
    }

    // 4. Forward launch-cone connected-component streak & ball detector (full 1x1 resolution)
    const coneXStart = isLaunchRight
      ? Math.min(width - 1, teeCx + Math.max(6, Math.round(teeRadius * 0.55)))
      : Math.max(0, teeCx - Math.round(0.46 * width));
    const coneXEnd = isLaunchRight
      ? Math.min(width - 1, teeCx + Math.round(0.46 * width))
      : Math.max(0, teeCx - Math.max(6, Math.round(teeRadius * 0.55)));
    const coneYStart = Math.max(0, teeCy - Math.round(0.45 * height));
    const coneYEnd = Math.min(height - 1, teeCy + Math.round(0.3 * height));
    const coneW = Math.max(0, coneXEnd - coneXStart + 1);
    const coneH = Math.max(0, coneYEnd - coneYStart + 1);

    let ballStreak: BallStreakDetection | null = null;
    let candidateCount = 0;

    if ((!teeBallPresent || teeMotionEnergy > 0.18) && prevLumaValid && coneW > 4 && coneH > 4) {
      const mask = new Uint8Array(coneW * coneH);
      const weights = new Float32Array(coneW * coneH);

      for (let cy = 0; cy < coneH; cy++) {
        const y = coneYStart + cy;
        const row = y * width;
        const mRow = cy * coneW;
        for (let cx = 0; cx < coneW; cx++) {
          const x = coneXStart + cx;
          const idx = row + x;
          const lum = normLuma[idx];
          const prevDiff = lum - this.prevLuma![idx];
          const bgDiff = bgLumaValid ? lum - this.bgLuma![idx] : prevDiff;
          // Accept newly-appeared bright foreground pixel (temporal OR background residual)
          if (prevDiff > 20 || (bgDiff > 24 && prevDiff > 10)) {
            const p = idx * 4;
            if (isBaseballColoredPixel(data[p], data[p + 1], data[p + 2], lum, 142)) {
              mask[mRow + cx] = 1;
              weights[mRow + cx] = Math.max(prevDiff, bgDiff);
            }
          }
        }
      }

      // 4-connected component BFS extraction & principal-axis streak fitting
      const visited = new Uint8Array(coneW * coneH);
      const queue = new Int32Array(coneW * coneH);
      let bestScore = 0;

      for (let start = 0; start < mask.length; start++) {
        if (mask[start] === 0 || visited[start] === 1) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;

        let count = 0;
        let wSum = 0;
        let xSum = 0;
        let ySum = 0;
        let xxSum = 0;
        let yySum = 0;
        let xySum = 0;
        let minPx = coneW;
        let maxPx = 0;
        let minPy = coneH;
        let maxPy = 0;

        while (head < tail) {
          const cur = queue[head++];
          const ly = Math.floor(cur / coneW);
          const lx = cur - ly * coneW;
          const gx = coneXStart + lx;
          const gy = coneYStart + ly;
          const w = weights[cur];

          count++;
          wSum += w;
          xSum += gx * w;
          ySum += gy * w;
          xxSum += gx * gx * w;
          yySum += gy * gy * w;
          xySum += gx * gy * w;
          if (lx < minPx) minPx = lx;
          if (lx > maxPx) maxPx = lx;
          if (ly < minPy) minPy = ly;
          if (ly > maxPy) maxPy = ly;

          // 4-neighbors
          if (lx > 0) {
            const n = cur - 1;
            if (mask[n] && !visited[n]) {
              visited[n] = 1;
              queue[tail++] = n;
            }
          }
          if (lx + 1 < coneW) {
            const n = cur + 1;
            if (mask[n] && !visited[n]) {
              visited[n] = 1;
              queue[tail++] = n;
            }
          }
          if (ly > 0) {
            const n = cur - coneW;
            if (mask[n] && !visited[n]) {
              visited[n] = 1;
              queue[tail++] = n;
            }
          }
          if (ly + 1 < coneH) {
            const n = cur + coneW;
            if (mask[n] && !visited[n]) {
              visited[n] = 1;
              queue[tail++] = n;
            }
          }
        }

        // Reject tiny speckle (<6 px) or huge torso/arm-sized blobs (>2200 px)
        if (count < 6 || count > 2200 || wSum < 150) continue;
        candidateCount++;

        const cx = xSum / wSum;
        const cy = ySum / wSum;
        const dxFromTee = isLaunchRight ? cx - teeCx : teeCx - cx;
        const dyFromTee = teeCy - cy; // +upward
        if (dxFromTee < 5) continue;

        const radialAngleDeg = (Math.atan2(dyFromTee, dxFromTee) * 180) / Math.PI;
        // Restrict to realistic batted-ball launch cone (-25 deg grounders to +68 deg pop-ups)
        if (radialAngleDeg < -25 || radialAngleDeg > 68) continue;

        // 2x2 weighted covariance -> principal axis (major & minor streak axes)
        const covXX = Math.max(0, xxSum / wSum - cx * cx);
        const covYY = Math.max(0, yySum / wSum - cy * cy);
        const covXY = xySum / wSum - cx * cy;
        const trace = covXX + covYY;
        const detTerm = Math.sqrt(Math.max(0, (covXX - covYY) * (covXX - covYY) + 4 * covXY * covXY));
        const lambda1 = Math.max(0.25, 0.5 * (trace + detTerm));
        const lambda2 = Math.max(0.25, 0.5 * (trace - detTerm));

        const aspectRatio = Math.sqrt(lambda1 / lambda2);
        // For uniform segment of length L, variance = L^2 / 12 -> L = sqrt(12 * lambda1)
        const bboxDiag = Math.hypot(maxPx - minPx + 1, maxPy - minPy + 1);
        const majorProcPx = Math.min(bboxDiag, Math.sqrt(12 * lambda1));
        const minorProcPx = Math.sqrt(12 * lambda2);

        // Reject overly fat non-ball blobs (minor width > 2.6x baseball diameter)
        if (minorProcPx > expectedBallDiamProcPx * 2.8) continue;

        // Principal eigenvector pointing along launch direction
        let evx = covXY !== 0 || covXX >= covYY ? lambda1 - covYY : 0;
        let evy = covXY !== 0 || covXX >= covYY ? covXY : 1;
        const evNorm = Math.hypot(evx, evy) || 1;
        evx /= evNorm;
        evy /= evNorm;
        // Orient eigenvector away from tee
        if ((isLaunchRight && evx < 0) || (!isLaunchRight && evx > 0)) {
          evx = -evx;
          evy = -evy;
        }
        const streakAngleDeg =
          (Math.atan2(-evy, isLaunchRight ? evx : -evx) * 180) / Math.PI;

        // Alignment between streak axis and radial vector from tee (strong discriminator!)
        let alignmentBonus = 1.0;
        if (aspectRatio >= 1.65) {
          const angleDelta = Math.abs(streakAngleDeg - radialAngleDeg);
          if (angleDelta > 32) {
            alignmentBonus = 0.25; // Elongated perpendicular to launch -> likely bat/arm
          } else {
            alignmentBonus = 1.35 - (angleDelta / 32) * 0.4;
          }
        }

        // Temporal continuity bonus if tracking consecutive post-contact frames
        let continuityBonus = 1.0;
        if (this.prevBallPos) {
          const prevX = this.prevBallPos.x * width;
          const prevY = this.prevBallPos.y * height;
          const stepDx = isLaunchRight ? cx - prevX : prevX - cx;
          if (stepDx > 2) {
            continuityBonus = 1.25;
          } else if (stepDx < -8) {
            continuityBonus = 0.35;
          }
        }

        const meanIntensity = wSum / count;
        const score = meanIntensity * Math.sqrt(count) * alignmentBonus * continuityBonus;

        if (score > bestScore) {
          bestScore = score;
          const halfLen = majorProcPx * 0.5;
          const x1 = Math.max(0, Math.min(1, (cx - evx * halfLen) / width));
          const y1 = Math.max(0, Math.min(1, (cy - evy * halfLen) / height));
          const x2 = Math.max(0, Math.min(1, (cx + evx * halfLen) / width));
          const y2 = Math.max(0, Math.min(1, (cy + evy * halfLen) / height));
          const confidence = Math.max(
            0.1,
            Math.min(0.99, (score / 1100) * (aspectRatio >= 1.65 ? 1.1 : 1.0)),
          );
          ballStreak = {
            x1,
            y1,
            x2,
            y2,
            cx: cx / width,
            cy: cy / height,
            lengthPx: Math.round(majorProcPx * scaleFromProcTo640 * 10) / 10,
            angleDeg: Math.round((aspectRatio >= 1.65 ? streakAngleDeg : radialAngleDeg) * 10) / 10,
            aspectRatio: Math.round(aspectRatio * 100) / 100,
            pixelCount: count,
            confidence: Math.round(confidence * 100) / 100,
          };
        }
      }
    }

    let detectedBallPos: Point2D | null = teeBallPresent
      ? detectedTeeBallPos ?? { ...config.teePoint }
      : null;
    let ballExitSpeedMph = 0;
    let forwardBallTrajectory = false;

    if (ballStreak) {
      detectedBallPos = { x: ballStreak.cx, y: ballStreak.cy };
      const refPos = this.prevBallPos ?? config.teePoint;
      const rawDxPx = (ballStreak.cx - refPos.x) * 640;
      const directedDxPx = isLaunchRight ? rawDxPx : -rawDxPx;
      const dyPx = (refPos.y - ballStreak.cy) * 360;

      if (directedDxPx > 10) {
        forwardBallTrajectory = true;
        const distM = Math.hypot(directedDxPx, dyPx) / Math.max(40, config.pixelsPerMeter);
        ballExitSpeedMph = Math.min(125, (distM / dtSec) * MPS_TO_MPH);

        // If 30fps single-frame streak is elongated, cross-check against streak travel speed
        if (config.fps <= 45 && ballStreak.aspectRatio >= 1.8 && ballStreak.lengthPx > 14) {
          const ballDiam640 = REGULATION_BASEBALL_DIAMETER_M * config.pixelsPerMeter;
          const travelPx = Math.max(0, ballStreak.lengthPx - ballDiam640);
          const exposureSec = 0.45 / Math.max(20, config.fps);
          const streakMph = (travelPx / Math.max(40, config.pixelsPerMeter) / exposureSec) * MPS_TO_MPH;
          if (streakMph > 28 && streakMph < 120) {
            ballExitSpeedMph = ballExitSpeedMph * 0.7 + streakMph * 0.3;
          }
        }
      }
    }

    // 5. Update adaptive background model (only on calm pixels so moving ball never burns into background)
    if (!this.bgLuma || this.bgLuma.length !== pixelCount) {
      this.bgLuma = new Float32Array(normLuma);
    } else if (prevLumaValid) {
      const bg = this.bgLuma;
      const prev = this.prevLuma!;
      for (let i = 0; i < pixelCount; i++) {
        if (Math.abs(normLuma[i] - prev[i]) < 12) {
          bg[i] = bg[i] * 0.96 + normLuma[i] * 0.04;
        }
      }
    }

    this.prevLuma = normLuma;
    this.prevTimestampMs = timestampMs;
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
        ballStreakConfidence: ballStreak?.confidence ?? 0,
      },
      detectedBarrelTip,
      detectedBallPos,
      detectedTeeBallPos,
      ballStreak,
      blurStreakPx,
      globalLumaMean: Math.round(globalLumaMean * 10) / 10,
      flickerCompensated,
      dtSec,
      candidateCount,
    };
  }

  /**
   * Captures a compact JPEG snapshot using a reused offscreen canvas (avoids DOM churn).
   */
  public captureFrameImage(
    source: HTMLVideoElement | HTMLCanvasElement | ImageBitmap,
    width = 640,
    height = 360,
    quality = 0.78,
  ): string {
    if (typeof document === 'undefined') return '';
    if (!this.captureCanvas) {
      this.captureCanvas = document.createElement('canvas');
      this.captureCtx = this.captureCanvas.getContext('2d');
    }
    if (this.captureCanvas.width !== width || this.captureCanvas.height !== height) {
      this.captureCanvas.width = width;
      this.captureCanvas.height = height;
    }
    if (!this.captureCtx) return '';
    this.captureCtx.drawImage(source, 0, 0, width, height);
    return this.captureCanvas.toDataURL('image/jpeg', quality);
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
        ballStreakConfidence: 0,
      },
      detectedBarrelTip: null,
      detectedBallPos: null,
      detectedTeeBallPos: null,
      ballStreak: null,
      blurStreakPx: 0,
      globalLumaMean: 0,
      flickerCompensated: false,
      dtSec: 0,
      candidateCount: 0,
    };
  }
}

/**
 * Matches standard white leather baseballs AND bright yellow dimpled batting-cage balls.
 */
function isBaseballColoredPixel(
  r: number,
  g: number,
  b: number,
  normLuma: number,
  minWhiteLuma: number,
): boolean {
  if (normLuma < minWhiteLuma - 12) return false;
  const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
  const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
  const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

  // Classic bright white / light gray baseball (tolerates warm indoor cage lighting)
  if (normLuma >= minWhiteLuma && sat < 0.32) {
    return true;
  }
  // Bright yellow dimpled cage ball (high R & G, lower B)
  if (r > 165 && g > 150 && b < 135 && r - b > 45 && g - b > 35) {
    return true;
  }
  return false;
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
