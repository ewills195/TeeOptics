import type {
  BallColorMode,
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
  /** Top-K ball/streak candidates sorted descending by score for multi-frame RANSAC disambiguation */
  ballCandidates: BallStreakDetection[];
  blurStreakPx: number;
  globalLumaMean: number;
  flickerCompensated: boolean;
  /** True elapsed time in seconds between this frame and previous analyzed frame */
  dtSec: number;
  candidateCount: number;
}

export interface RoiRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

const MAX_BALL_CANDIDATES = 4;

/**
 * Upgraded optical computer vision pipeline for perpendicular baseball/softball tee capture.
 *
 * Preserves pure RGBA `analyzeRgbaBuffer`, worker compatibility, duplicate-frame timestamp guard,
 * adaptive EMA background model, and 4-connected BFS + PCA covariance streak extraction, with:
 *  1. Zero-GC pre-allocated scratch buffers (reallocated only when width/height changes).
 *  2. Top 10% strip + far non-batter upper-corner LED flicker reference with gain applied to RGB gating.
 *  3. Ball diameter & color mode (`white` / `yellow` / `auto`) sourced from `CalibrationConfig`.
 *  4. Net boundary cutoff, hard misaligned-streak rejection (>22 deg), oversized-blob penalty, and top-4 candidates.
 *  5. Aspect-ratio-preserving reference scaling + extended pre-impact barrel window & upper-zone weighting.
 *  6. Optional native-resolution ROI refinement for 720p+ video sources.
 */
export class TeeVisionTracker {
  private procW: number;
  private procH: number;
  private emaGlobalLuma: number | null = null;
  private prevTimestampMs: number | null = null;
  private prevBarrelTip: Point2D | null = null;
  private prevBallPos: Point2D | null = null;

  // Reusable zero-GC scratch buffers (reallocated only on dimension change)
  private scratchWidth = 0;
  private scratchHeight = 0;
  private scratchAllocationCount = 0;
  private rawLuma = new Float32Array(0);
  private normLuma = new Float32Array(0);
  private prevLuma = new Float32Array(0);
  private bgLuma = new Float32Array(0);
  private mask = new Uint8Array(0);
  private weights = new Float32Array(0);
  private visited = new Uint8Array(0);
  private queue = new Int32Array(0);
  private motionXs = new Int32Array(0);
  private motionYs = new Int32Array(0);
  private motionWs = new Float32Array(0);
  private prevLumaValid = false;
  private bgLumaValid = false;

  // Reusable offscreen canvases for DOM capture / optional high-res ROI
  private offscreen: HTMLCanvasElement | null = null;
  private offCtx: CanvasRenderingContext2D | null = null;
  private roiCanvas: HTMLCanvasElement | null = null;
  private roiCtx: CanvasRenderingContext2D | null = null;
  private roiTracker: TeeVisionTracker | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private captureCtx: CanvasRenderingContext2D | null = null;

  constructor(procW = 480, procH = 270) {
    this.procW = procW;
    this.procH = procH;
  }

  public getProcessingSize(): { width: number; height: number } {
    return { width: this.procW, height: this.procH };
  }

  public setProcessingSize(procW: number, procH: number): void {
    const nextW = Math.max(64, Math.round(procW));
    const nextH = Math.max(64, Math.round(procH));
    if (this.procW === nextW && this.procH === nextH) return;
    this.procW = nextW;
    this.procH = nextH;
    if (this.offscreen) {
      this.offscreen.width = nextW;
      this.offscreen.height = nextH;
    }
    this.reset();
  }

  /** Number of times internal typed-array scratch buffers were allocated (for zero-GC tests). */
  public getScratchAllocationCount(): number {
    return this.scratchAllocationCount;
  }

  public reset(): void {
    this.prevLumaValid = false;
    this.bgLumaValid = false;
    this.emaGlobalLuma = null;
    this.prevTimestampMs = null;
    this.prevBarrelTip = null;
    this.prevBallPos = null;
    this.roiTracker?.reset();
  }

  private ensureScratchBuffers(width: number, height: number): void {
    if (this.scratchWidth === width && this.scratchHeight === height) return;
    const pixelCount = width * height;
    this.scratchWidth = width;
    this.scratchHeight = height;
    this.scratchAllocationCount++;
    this.rawLuma = new Float32Array(pixelCount);
    this.normLuma = new Float32Array(pixelCount);
    this.prevLuma = new Float32Array(pixelCount);
    this.bgLuma = new Float32Array(pixelCount);
    this.mask = new Uint8Array(pixelCount);
    this.weights = new Float32Array(pixelCount);
    this.visited = new Uint8Array(pixelCount);
    this.queue = new Int32Array(pixelCount);
    this.motionXs = new Int32Array(pixelCount);
    this.motionYs = new Int32Array(pixelCount);
    this.motionWs = new Float32Array(pixelCount);
    this.prevLumaValid = false;
    this.bgLumaValid = false;
  }

  private ensureOffscreen(): CanvasRenderingContext2D | null {
    if (typeof document === 'undefined') return null;
    if (!this.offscreen) {
      this.offscreen = document.createElement('canvas');
      this.offscreen.width = this.procW;
      this.offscreen.height = this.procH;
      this.offCtx = this.offscreen.getContext('2d', { willReadFrequently: true });
    } else if (this.offscreen.width !== this.procW || this.offscreen.height !== this.procH) {
      this.offscreen.width = this.procW;
      this.offscreen.height = this.procH;
    }
    return this.offCtx;
  }

  private ensureRoiCanvas(width: number, height: number): CanvasRenderingContext2D | null {
    if (typeof document === 'undefined') return null;
    if (!this.roiCanvas) {
      this.roiCanvas = document.createElement('canvas');
      this.roiCanvas.width = width;
      this.roiCanvas.height = height;
      this.roiCtx = this.roiCanvas.getContext('2d', { willReadFrequently: true });
    } else if (this.roiCanvas.width !== width || this.roiCanvas.height !== height) {
      this.roiCanvas.width = width;
      this.roiCanvas.height = height;
    }
    return this.roiCtx;
  }

  /**
   * Computes a bounded native-resolution crop covering the tee and forward launch cone
   * for 720p+ video sources (`sw <= 640`, `sh <= 360`). Returns null for sub-720p inputs.
   */
  public computeHighResRoiRect(
    srcW: number,
    srcH: number,
    config: CalibrationConfig,
  ): RoiRect | null {
    if (srcW < 1280 || srcH < 720) return null;

    const isLaunchRight = config.launchDirection === 'right';
    const teeX = Math.max(0, Math.min(srcW - 1, config.teePoint.x * srcW));
    const teeY = Math.max(0, Math.min(srcH - 1, config.teePoint.y * srcH));

    const netX =
      config.netBoundaryX !== undefined && Number.isFinite(config.netBoundaryX)
        ? Math.max(0, Math.min(srcW, config.netBoundaryX * srcW))
        : null;

    const rawStartX = isLaunchRight
      ? teeX - srcW * 0.08
      : Math.max(netX ?? 0, teeX - srcW * 0.46);
    const rawEndX = isLaunchRight
      ? Math.min(netX ?? srcW, teeX + srcW * 0.46)
      : teeX + srcW * 0.08;
    const rawStartY = teeY - srcH * 0.42;
    const rawEndY = teeY + srcH * 0.24;

    const targetW = Math.max(64, Math.min(640, Math.round(rawEndX - rawStartX)));
    const targetH = Math.max(64, Math.min(360, Math.round(rawEndY - rawStartY)));

    let sx = Math.round(isLaunchRight ? rawStartX : rawEndX - targetW);
    let sy = Math.round((rawStartY + rawEndY - targetH) * 0.5);
    sx = Math.max(0, Math.min(srcW - targetW, sx));
    sy = Math.max(0, Math.min(srcH - targetH, sy));

    return { sx, sy, sw: targetW, sh: targetH };
  }

  /**
   * Analyzes one HTMLVideoElement, HTMLCanvasElement, or ImageBitmap frame.
   * When `config.enableHighResRoi` is enabled and the source is 720p+, refines ball candidates
   * using a native-resolution tee + launch-cone crop without slowing down standard preview.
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
    const baseResult = this.analyzeRgbaBuffer(img.data, this.procW, this.procH, config, timestampMs);

    if (!config.enableHighResRoi) {
      return baseResult;
    }

    const srcDims = getSourceDimensions(source);
    const roi = this.computeHighResRoiRect(srcDims.width, srcDims.height, config);
    if (!roi) {
      return baseResult;
    }

    const roiCtx = this.ensureRoiCanvas(roi.sw, roi.sh);
    if (!roiCtx) {
      return baseResult;
    }

    roiCtx.drawImage(source, roi.sx, roi.sy, roi.sw, roi.sh, 0, 0, roi.sw, roi.sh);
    const roiImg = roiCtx.getImageData(0, 0, roi.sw, roi.sh);

    if (!this.roiTracker) {
      this.roiTracker = new TeeVisionTracker(roi.sw, roi.sh);
    } else {
      this.roiTracker.setProcessingSize(roi.sw, roi.sh);
    }

    const refW = config.referenceWidthPx && config.referenceWidthPx > 0 ? config.referenceWidthPx : 640;
    const refH =
      config.referenceHeightPx && config.referenceHeightPx > 0
        ? config.referenceHeightPx
        : refW * (srcDims.height / srcDims.width);
    const roiTeeX = Math.max(0, Math.min(1, (config.teePoint.x * srcDims.width - roi.sx) / roi.sw));
    const roiTeeY = Math.max(0, Math.min(1, (config.teePoint.y * srcDims.height - roi.sy) / roi.sh));
    const roiNetX =
      config.netBoundaryX !== undefined && Number.isFinite(config.netBoundaryX)
        ? Math.max(0, Math.min(1, (config.netBoundaryX * srcDims.width - roi.sx) / roi.sw))
        : undefined;
    const roiPpm = config.pixelsPerMeter * (srcDims.width / refW);

    const roiConfig: CalibrationConfig = {
      ...config,
      teePoint: { x: roiTeeX, y: roiTeeY },
      netBoundaryX: roiNetX,
      pixelsPerMeter: roiPpm,
      referenceWidthPx: roi.sw,
      referenceHeightPx: roi.sh,
      enableHighResRoi: false,
    };

    const roiResult = this.roiTracker.analyzeRgbaBuffer(
      roiImg.data,
      roi.sw,
      roi.sh,
      roiConfig,
      timestampMs,
    );

    if (roiResult.ballCandidates.length === 0) {
      return baseResult;
    }

    const lenScaleToRef = refW / srcDims.width;
    const mappedCandidates: BallStreakDetection[] = roiResult.ballCandidates.map((cand) => {
      const mapX = (nx: number) => Math.max(0, Math.min(1, (roi.sx + nx * roi.sw) / srcDims.width));
      const mapY = (ny: number) => Math.max(0, Math.min(1, (roi.sy + ny * roi.sh) / srcDims.height));
      return {
        ...cand,
        x1: mapX(cand.x1),
        y1: mapY(cand.y1),
        x2: mapX(cand.x2),
        y2: mapY(cand.y2),
        cx: mapX(cand.cx),
        cy: mapY(cand.cy),
        lengthPx: Math.round(cand.lengthPx * lenScaleToRef * 10) / 10,
        minorPx: cand.minorPx !== undefined ? Math.round(cand.minorPx * lenScaleToRef * 10) / 10 : undefined,
      };
    });

    const bestRoi = mappedCandidates[0];
    const bestBase = baseResult.ballStreak;
    const useRoi = !bestBase || bestRoi.confidence >= bestBase.confidence * 0.92;
    if (!useRoi) {
      return baseResult;
    }

    const isLaunchRight = config.launchDirection === 'right';
    const refPos = baseResult.detectedTeeBallPos ?? config.teePoint;
    const rawDxPx = (bestRoi.cx - refPos.x) * refW;
    const directedDxPx = isLaunchRight ? rawDxPx : -rawDxPx;
    const dyPx = (refPos.y - bestRoi.cy) * refH;
    let ballExitSpeedMph = baseResult.observation.ballExitSpeedMph;
    let forwardBallTrajectory = baseResult.observation.forwardBallTrajectory;
    if (directedDxPx > 10 && baseResult.dtSec > 0) {
      forwardBallTrajectory = true;
      const distM = Math.hypot(directedDxPx, dyPx) / Math.max(40, config.pixelsPerMeter);
      ballExitSpeedMph = Math.min(125, (distM / baseResult.dtSec) * MPS_TO_MPH);
    }

    return {
      ...baseResult,
      detectedBallPos: { x: bestRoi.cx, y: bestRoi.cy },
      ballStreak: bestRoi,
      ballCandidates: mappedCandidates,
      candidateCount: Math.max(baseResult.candidateCount, roiResult.candidateCount),
      observation: {
        ...baseResult.observation,
        ballExitSpeedMph,
        forwardBallTrajectory,
        ballStreakConfidence: bestRoi.confidence,
      },
    };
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

    const refW =
      config.referenceWidthPx && config.referenceWidthPx > 0 ? config.referenceWidthPx : 640;
    const refH =
      config.referenceHeightPx && config.referenceHeightPx > 0
        ? config.referenceHeightPx
        : refW * (height / width);
    const scaleToProc = width / refW;
    const scaleFromProcToRef = refW / width;

    const ballDiameterM =
      config.ballDiameterM && config.ballDiameterM > 0.03
        ? config.ballDiameterM
        : REGULATION_BASEBALL_DIAMETER_M;
    const ballColorMode: BallColorMode = config.ballColorMode ?? 'auto';
    const isLaunchRight = config.launchDirection === 'right';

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
            teeBallPresent:
              this.prevBallPos !== null &&
              Math.hypot(
                (this.prevBallPos.x - config.teePoint.x) * refW,
                (this.prevBallPos.y - config.teePoint.y) * refH,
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
          ballCandidates: [],
          blurStreakPx: 0,
          globalLumaMean: this.emaGlobalLuma ?? 0,
          flickerCompensated: false,
          dtSec: 0,
          candidateCount: 0,
        };
      }
      dtSec = Math.min(0.2, Math.max(0.002, rawDt));
    }

    this.ensureScratchBuffers(width, height);
    const rawLuma = this.rawLuma;
    const normLuma = this.normLuma;
    const prevLuma = this.prevLuma;
    const bgLuma = this.bgLuma;

    for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
      rawLuma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) / 256;
    }

    // 1. Indoor LED flicker suppression: top 10% strip + far non-batter upper corner ONLY
    //    (bottom 10% strip removed so batter foot-stride never perturbs flickerGain)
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
    const cornerYEnd = Math.min(height, Math.max(stripH + 6, Math.floor(height * 0.25)));
    const cornerXStart = isLaunchRight ? Math.floor(width * 0.8) : 0;
    const cornerXEnd = isLaunchRight ? width : Math.ceil(width * 0.2);
    for (let y = stripH; y < cornerYEnd; y += 2) {
      const rowOffset = y * width;
      for (let x = cornerXStart; x < cornerXEnd; x += 4) {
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

    if (flickerCompensated) {
      for (let i = 0; i < pixelCount; i++) {
        const v = rawLuma[i] * flickerGain;
        normLuma[i] = v > 255 ? 255 : v;
      }
    } else {
      normLuma.set(rawLuma);
    }

    const maxExpectedDiamPx = Math.max(48, Math.round(Math.min(width, height) * 0.16));
    const expectedBallDiamProcPx = Math.max(
      5,
      Math.min(maxExpectedDiamPx, ballDiameterM * config.pixelsPerMeter * scaleToProc),
    );
    const expectedBallAreaPx = Math.max(12, Math.PI * Math.pow(expectedBallDiamProcPx * 0.5, 2));

    const teeCx = Math.round(config.teePoint.x * width);
    const teeCy = Math.round(config.teePoint.y * height);
    const maxTeeRadius = Math.max(48, Math.round(Math.min(width, height) * 0.22));
    const teeRadius = Math.round(
      Math.max(12, Math.min(maxTeeRadius, expectedBallDiamProcPx * 1.45)),
    );

    // 2. Full-resolution Tee ROI check for stationary white baseball OR optic-yellow ball/softball
    let teeBallPixCount = 0;
    let teeBallXSum = 0;
    let teeBallYSum = 0;
    let teeDiffSum = 0;
    let teePixels = 0;

    const teeY0 = Math.max(0, teeCy - teeRadius);
    const teeY1 = Math.min(height - 1, teeCy + teeRadius);
    const teeX0 = Math.max(0, teeCx - teeRadius);
    const teeX1 = Math.min(width - 1, teeCx + teeRadius);
    const prevLumaValid = this.prevLumaValid;
    const bgLumaValid = this.bgLumaValid;

    for (let y = teeY0; y <= teeY1; y++) {
      const row = y * width;
      for (let x = teeX0; x <= teeX1; x++) {
        const idx = row + x;
        const p = idx * 4;
        const lum = normLuma[idx];
        if (
          isBaseballColoredPixel(
            data[p],
            data[p + 1],
            data[p + 2],
            lum,
            168,
            flickerGain,
            ballColorMode,
          )
        ) {
          teeBallPixCount++;
          teeBallXSum += x;
          teeBallYSum += y;
        }
        if (prevLumaValid) {
          teeDiffSum += Math.abs(lum - prevLuma[idx]);
        }
        teePixels++;
      }
    }

    // Expected ball area in proc pixels ~ pi * (d/2)^2; accept >= 24% of expected disc area (min 14px)
    const minTeeBallPixels = Math.max(14, Math.round(expectedBallAreaPx * 0.24));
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
    // Extend barrel search slightly past teePoint.x (+0.03 * width) during swing-trigger window
    const inSwingTriggerWindow =
      teeBallPresent || teeMotionEnergy > 0.08 || this.prevBarrelTip !== null;
    const pastTeeOffset = inSwingTriggerWindow ? 0.03 : -0.02;
    const boxXStart = isLaunchRight
      ? Math.max(0, Math.round((config.teePoint.x - 0.36) * width))
      : Math.max(0, Math.round((config.teePoint.x - pastTeeOffset) * width));
    const boxXEnd = isLaunchRight
      ? Math.min(width - 1, Math.round((config.teePoint.x + pastTeeOffset) * width))
      : Math.min(width - 1, Math.round((config.teePoint.x + 0.36) * width));
    const boxYStart = Math.max(0, Math.round((config.teePoint.y - 0.3) * height));
    const boxYEnd = Math.min(height - 1, Math.round((config.teePoint.y + 0.22) * height));

    let boxDiffSum = 0;
    let boxPixels = 0;
    let motionCount = 0;
    const motionXs = this.motionXs;
    const motionYs = this.motionYs;
    const motionWs = this.motionWs;

    if (prevLumaValid) {
      for (let y = boxYStart; y <= boxYEnd; y += 2) {
        const dyNorm = (y - teeCy) / height;
        // Reject low leg/stride motion near the floor
        if (dyNorm > 0.18) continue;
        const vertProx = Math.exp(-0.5 * Math.pow(dyNorm / 0.14, 2));
        const row = y * width;
        for (let x = boxXStart; x <= boxXEnd; x += 2) {
          const idx = row + x;
          const diff = Math.abs(normLuma[idx] - prevLuma[idx]);
          boxDiffSum += diff;
          boxPixels++;
          if (diff > 26 && motionCount < motionXs.length) {
            motionXs[motionCount] = x;
            motionYs[motionCount] = y;
            motionWs[motionCount] = diff * vertProx;
            motionCount++;
          }
        }
      }
    }

    const batterBoxMotionEnergy = boxPixels > 0 ? Math.min(1, boxDiffSum / (boxPixels * 30)) : 0;
    let detectedBarrelTip: Point2D | null = null;
    let barrelSpeedMph = 0;
    let blurStreakPx = 0;

    if (motionCount >= 10) {
      // Isolate leading edge closest to tee (top 28% of horizontal progress toward tee)
      let minX = width;
      let maxX = 0;
      for (let i = 0; i < motionCount; i++) {
        const mx = motionXs[i];
        if (mx < minX) minX = mx;
        if (mx > maxX) maxX = mx;
      }
      const spanX = Math.max(1, maxX - minX);
      const leadCutoff = isLaunchRight ? maxX - spanX * 0.28 : minX + spanX * 0.28;

      let leadXSum = 0;
      let leadYSum = 0;
      let leadWeight = 0;
      let leadMinX = width;
      let leadMaxX = 0;
      for (let i = 0; i < motionCount; i++) {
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

      if (leadWeight > 360) {
        detectedBarrelTip = {
          x: leadXSum / leadWeight / width,
          y: leadYSum / leadWeight / height,
        };
        blurStreakPx = Math.max(0, (leadMaxX - leadMinX) * scaleFromProcToRef);

        if (this.prevBarrelTip) {
          const dxPx = (detectedBarrelTip.x - this.prevBarrelTip.x) * refW;
          const dyPx = (detectedBarrelTip.y - this.prevBarrelTip.y) * refH;
          const distM = Math.hypot(dxPx, dyPx) / Math.max(40, config.pixelsPerMeter);
          barrelSpeedMph = Math.min(118, (distM / dtSec) * MPS_TO_MPH);
        }
      }
    }

    // 4. Forward launch-cone connected-component streak & ball detector (full 1x1 resolution)
    let coneXStart = isLaunchRight
      ? Math.min(width - 1, teeCx + Math.max(6, Math.round(teeRadius * 0.55)))
      : Math.max(0, teeCx - Math.round(0.46 * width));
    let coneXEnd = isLaunchRight
      ? Math.min(width - 1, teeCx + Math.round(0.46 * width))
      : Math.max(0, teeCx - Math.max(6, Math.round(teeRadius * 0.55)));

    // Apply optional netBoundaryX cutoff to exclude hitting-net ripple and rebounds
    if (config.netBoundaryX !== undefined && Number.isFinite(config.netBoundaryX)) {
      const netX = Math.max(0, Math.min(width - 1, Math.round(config.netBoundaryX * width)));
      if (isLaunchRight) {
        coneXEnd = Math.min(coneXEnd, netX);
      } else {
        coneXStart = Math.max(coneXStart, netX);
      }
    }

    const coneYStart = Math.max(0, teeCy - Math.round(0.45 * height));
    const coneYEnd = Math.min(height - 1, teeCy + Math.round(0.3 * height));
    const coneW = Math.max(0, coneXEnd - coneXStart + 1);
    const coneH = Math.max(0, coneYEnd - coneYStart + 1);
    const coneSize = coneW * coneH;

    const candidates: BallStreakDetection[] = [];
    let candidateCount = 0;

    if ((!teeBallPresent || teeMotionEnergy > 0.18) && prevLumaValid && coneW > 4 && coneH > 4) {
      const mask = this.mask;
      const weights = this.weights;
      const visited = this.visited;
      const queue = this.queue;
      mask.fill(0, 0, coneSize);
      visited.fill(0, 0, coneSize);

      for (let cy = 0; cy < coneH; cy++) {
        const y = coneYStart + cy;
        const row = y * width;
        const mRow = cy * coneW;
        for (let cx = 0; cx < coneW; cx++) {
          const x = coneXStart + cx;
          const idx = row + x;
          const lum = normLuma[idx];
          const prevDiff = lum - prevLuma[idx];
          const bgDiff = bgLumaValid ? lum - bgLuma[idx] : prevDiff;
          // Accept newly-appeared bright foreground pixel (temporal OR background residual)
          if (prevDiff > 20 || (bgDiff > 24 && prevDiff > 10)) {
            const p = idx * 4;
            if (
              isBaseballColoredPixel(
                data[p],
                data[p + 1],
                data[p + 2],
                lum,
                142,
                flickerGain,
                ballColorMode,
              )
            ) {
              mask[mRow + cx] = 1;
              weights[mRow + cx] = Math.max(prevDiff, bgDiff);
            }
          }
        }
      }

      const maxBlobPixels = Math.max(2200, Math.round(expectedBallAreaPx * 24));

      // 4-connected component BFS extraction & principal-axis streak fitting
      for (let start = 0; start < coneSize; start++) {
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

        // Reject tiny speckle (<6 px) or huge torso/arm-sized blobs
        if (count < 6 || count > maxBlobPixels || wSum < 150) continue;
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
        const detTerm = Math.sqrt(
          Math.max(0, (covXX - covYY) * (covXX - covYY) + 4 * covXY * covXY),
        );
        const lambda1 = Math.max(0.25, 0.5 * (trace + detTerm));
        const lambda2 = Math.max(0.25, 0.5 * (trace - detTerm));

        const aspectRatio = Math.sqrt(lambda1 / lambda2);
        // For uniform segment of length L, variance = L^2 / 12 -> L = sqrt(12 * lambda1)
        const bboxDiag = Math.hypot(maxPx - minPx + 1, maxPy - minPy + 1);
        const majorProcPx = Math.min(bboxDiag, Math.sqrt(12 * lambda1));
        const minorProcPx = Math.sqrt(12 * lambda2);

        // Hard-reject overly fat non-ball blobs (minor width > 2.4x expected ball diameter)
        if (minorProcPx > expectedBallDiamProcPx * 2.4) continue;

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

        // Hard-reject elongated blobs misaligned with radial launch vector (>22 deg)
        let alignmentBonus = 1.0;
        if (aspectRatio >= 1.65) {
          const angleDelta = Math.abs(streakAngleDeg - radialAngleDeg);
          if (angleDelta > 22) {
            continue;
          }
          alignmentBonus = 1.35 - (angleDelta / 22) * 0.35;
        }

        // Temporal continuity bonus if tracking consecutive post-contact frames
        let continuityBonus = 1.0;
        if (this.prevBallPos) {
          const prevX = this.prevBallPos.x * width;
          const stepDx = isLaunchRight ? cx - prevX : prevX - cx;
          if (stepDx > 2) {
            continuityBonus = 1.25;
          } else if (stepDx < -8) {
            continuityBonus = 0.35;
          }
        }

        // Cap effective pixel count & penalize oversized barrels/sleeves so they can't outscore the ball
        const effectiveCount = Math.min(count, expectedBallAreaPx * 2.2);
        let sizeFactor = 1.0;
        if (minorProcPx > expectedBallDiamProcPx * 1.9) {
          sizeFactor *= 0.2 * ((expectedBallDiamProcPx * 1.9) / minorProcPx);
        } else if (
          minorProcPx >= expectedBallDiamProcPx * 0.65 &&
          minorProcPx <= expectedBallDiamProcPx * 1.35
        ) {
          sizeFactor *= 1.15;
        }
        if (count > expectedBallAreaPx * 8) {
          sizeFactor *= Math.max(0.08, 0.25 * ((expectedBallAreaPx * 8) / count));
        }

        const meanIntensity = wSum / count;
        const score =
          meanIntensity *
          Math.sqrt(effectiveCount) *
          alignmentBonus *
          continuityBonus *
          sizeFactor;

        const halfLen = majorProcPx * 0.5;
        const x1 = Math.max(0, Math.min(1, (cx - evx * halfLen) / width));
        const y1 = Math.max(0, Math.min(1, (cy - evy * halfLen) / height));
        const x2 = Math.max(0, Math.min(1, (cx + evx * halfLen) / width));
        const y2 = Math.max(0, Math.min(1, (cy + evy * halfLen) / height));
        const confidence = Math.max(
          0.1,
          Math.min(0.99, (score / 1100) * (aspectRatio >= 1.65 ? 1.1 : 1.0)),
        );
        candidates.push({
          x1,
          y1,
          x2,
          y2,
          cx: cx / width,
          cy: cy / height,
          lengthPx: Math.round(majorProcPx * scaleFromProcToRef * 10) / 10,
          angleDeg: Math.round((aspectRatio >= 1.65 ? streakAngleDeg : radialAngleDeg) * 10) / 10,
          aspectRatio: Math.round(aspectRatio * 100) / 100,
          pixelCount: count,
          confidence: Math.round(confidence * 100) / 100,
          score: Math.round(score * 10) / 10,
          minorPx: Math.round(minorProcPx * scaleFromProcToRef * 10) / 10,
        });
      }
    }

    candidates.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const ballCandidates = candidates.slice(0, MAX_BALL_CANDIDATES);
    const ballStreak = ballCandidates[0] ?? null;

    let detectedBallPos: Point2D | null = teeBallPresent
      ? detectedTeeBallPos ?? { ...config.teePoint }
      : null;
    let ballExitSpeedMph = 0;
    let forwardBallTrajectory = false;

    if (ballStreak) {
      detectedBallPos = { x: ballStreak.cx, y: ballStreak.cy };
      const refPos = this.prevBallPos ?? config.teePoint;
      const rawDxPx = (ballStreak.cx - refPos.x) * refW;
      const directedDxPx = isLaunchRight ? rawDxPx : -rawDxPx;
      const dyPx = (refPos.y - ballStreak.cy) * refH;

      if (directedDxPx > 10) {
        forwardBallTrajectory = true;
        const distM = Math.hypot(directedDxPx, dyPx) / Math.max(40, config.pixelsPerMeter);
        ballExitSpeedMph = Math.min(125, (distM / dtSec) * MPS_TO_MPH);

        // If 30fps single-frame streak is elongated, cross-check against streak travel speed
        if (config.fps <= 45 && ballStreak.aspectRatio >= 1.8 && ballStreak.lengthPx > 14) {
          const ballDiamRef = ballDiameterM * config.pixelsPerMeter;
          const travelPx = Math.max(0, ballStreak.lengthPx - ballDiamRef);
          const exposureSec = 0.45 / Math.max(20, config.fps);
          const streakMph =
            (travelPx / Math.max(40, config.pixelsPerMeter) / exposureSec) * MPS_TO_MPH;
          if (streakMph > 28 && streakMph < 120) {
            ballExitSpeedMph = ballExitSpeedMph * 0.7 + streakMph * 0.3;
          }
        }
      }
    }

    // 5. Update adaptive background model (only on calm pixels so moving ball never burns into background)
    if (!this.bgLumaValid) {
      bgLuma.set(normLuma);
      this.bgLumaValid = true;
    } else if (prevLumaValid) {
      for (let i = 0; i < pixelCount; i++) {
        if (Math.abs(normLuma[i] - prevLuma[i]) < 12) {
          bgLuma[i] = bgLuma[i] * 0.96 + normLuma[i] * 0.04;
        }
      }
    }

    // Swap prevLuma and normLuma buffer references (zero-GC, no aliasing)
    this.prevLuma = normLuma;
    this.normLuma = prevLuma;
    this.prevLumaValid = true;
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
      ballCandidates,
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
      ballCandidates: [],
      blurStreakPx: 0,
      globalLumaMean: 0,
      flickerCompensated: false,
      dtSec: 0,
      candidateCount: 0,
    };
  }
}

function getSourceDimensions(
  source: HTMLVideoElement | HTMLCanvasElement | ImageBitmap,
): { width: number; height: number } {
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  return { width: source.width, height: source.height };
}

/**
 * Matches standard white leather baseballs AND bright optic-yellow softballs/dimpled cage balls,
 * applying flicker gain consistently to RGB channels so dim LED troughs still pass.
 */
export function isBaseballColoredPixel(
  r: number,
  g: number,
  b: number,
  normLuma: number,
  minWhiteLuma: number,
  flickerGain = 1.0,
  colorMode: BallColorMode = 'auto',
): boolean {
  if (normLuma < minWhiteLuma - 12) return false;

  const cr = Math.min(255, r * flickerGain);
  const cg = Math.min(255, g * flickerGain);
  const cb = Math.min(255, b * flickerGain);
  const maxC = cr > cg ? (cr > cb ? cr : cb) : cg > cb ? cg : cb;
  const minC = cr < cg ? (cr < cb ? cr : cb) : cg < cb ? cg : cb;
  const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

  // Classic bright white / light gray baseball (tolerates warm indoor cage lighting)
  if (
    (colorMode === 'white' || colorMode === 'auto') &&
    normLuma >= minWhiteLuma &&
    sat < 0.32
  ) {
    return true;
  }

  // Bright optic-yellow softball / dimpled cage ball evaluated on flicker-compensated RGB
  if (colorMode === 'yellow' || colorMode === 'auto') {
    const yellowScale = Math.min(1, minWhiteLuma / 168);
    if (
      cr > 160 * yellowScale &&
      cg > 148 * yellowScale &&
      cb < 142 &&
      cr - cb > 42 * yellowScale &&
      cg - cb > 34 * yellowScale &&
      cg >= cr * 0.72
    ) {
      return true;
    }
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
