import type { CalibrationConfig } from '../types/baseball';
import { TeeVisionTracker, type VisionFrameResult } from './visionTracker';

/**
 * Off-main-thread optical tracker client backed by a Web Worker + OffscreenCanvas.
 * Automatically falls back to main-thread TeeVisionTracker if Worker/OffscreenCanvas
 * or createImageBitmap is unavailable (e.g., older WebViews or tests).
 * Implements single-in-flight backpressure so Android devices never queue stale frames.
 */
export class VisionWorkerClient {
  private worker: Worker | null = null;
  private fallbackTracker: TeeVisionTracker;
  private busy = false;
  private nextId = 1;
  private latestResult: VisionFrameResult | null = null;
  private pendingResolve: ((res: VisionFrameResult) => void) | null = null;

  constructor(procW = 480, procH = 270) {
    this.fallbackTracker = new TeeVisionTracker(procW, procH);
    if (
      typeof window !== 'undefined' &&
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      typeof createImageBitmap === 'function'
    ) {
      try {
        this.worker = new Worker(new URL('./visionWorker.ts', import.meta.url), {
          type: 'module',
        });
        if (procW !== 480 || procH !== 270) {
          this.worker.postMessage({ type: 'configure', width: procW, height: procH });
        }
        this.worker.onmessage = (
          ev: MessageEvent<{ type: 'result'; id: number; result: VisionFrameResult }>,
        ) => {
          if (ev.data?.type === 'result') {
            this.busy = false;
            this.latestResult = ev.data.result;
            const resolve = this.pendingResolve;
            this.pendingResolve = null;
            resolve?.(ev.data.result);
          }
        };
        this.worker.onerror = () => {
          // Gracefully degrade to main thread if worker fails to initialize
          this.disposeWorker();
        };
      } catch {
        this.worker = null;
      }
    }
  }

  public setProcessingSize(width: number, height: number): void {
    this.fallbackTracker.setProcessingSize(width, height);
    this.worker?.postMessage({ type: 'configure', width, height });
  }

  public isUsingWorker(): boolean {
    return this.worker !== null;
  }

  public isBusy(): boolean {
    return this.busy;
  }

  public getLatestResult(): VisionFrameResult | null {
    return this.latestResult;
  }

  public reset(): void {
    this.latestResult = null;
    this.busy = false;
    this.pendingResolve = null;
    this.fallbackTracker.reset();
    this.worker?.postMessage({ type: 'reset' });
  }

  /**
   * Analyzes a live frame asynchronously off the main thread.
   * Returns null if the worker is still finishing the previous frame (backpressure drop).
   */
  public async analyzeFrame(
    source: HTMLVideoElement | HTMLCanvasElement,
    config: CalibrationConfig,
    timestampMs: number,
  ): Promise<VisionFrameResult | null> {
    if (!this.worker) {
      const res = this.fallbackTracker.analyzeSource(source, config, timestampMs);
      this.latestResult = res;
      return res;
    }

    if (this.busy) {
      return null;
    }

    this.busy = true;
    try {
      const bitmap = await createImageBitmap(source);
      const id = this.nextId++;
      return await new Promise<VisionFrameResult>((resolve) => {
        this.pendingResolve = resolve;
        this.worker!.postMessage(
          { type: 'analyze', id, bitmap, config, timestampMs },
          [bitmap],
        );
      });
    } catch {
      this.busy = false;
      const res = this.fallbackTracker.analyzeSource(source, config, timestampMs);
      this.latestResult = res;
      return res;
    }
  }

  private disposeWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.busy = false;
    this.pendingResolve = null;
  }

  public terminate(): void {
    this.disposeWorker();
  }
}
