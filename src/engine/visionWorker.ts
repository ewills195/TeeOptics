/// <reference lib="webworker" />
import type { CalibrationConfig } from '../types/baseball';
import { TeeVisionTracker, type VisionFrameResult } from './visionTracker';

type WorkerRequest =
  | { type: 'reset' }
  | { type: 'configure'; width: number; height: number }
  | {
      type: 'analyze';
      id: number;
      bitmap: ImageBitmap;
      config: CalibrationConfig;
      timestampMs: number;
    };

type WorkerResponse = {
  type: 'result';
  id: number;
  result: VisionFrameResult;
};

const tracker = new TeeVisionTracker(480, 270);
let offscreen: OffscreenCanvas | null = null;
let offCtx: OffscreenCanvasRenderingContext2D | null = null;

function ensureOffscreen(w: number, h: number): OffscreenCanvasRenderingContext2D | null {
  if (!offscreen) {
    offscreen = new OffscreenCanvas(w, h);
    offCtx = offscreen.getContext('2d', { willReadFrequently: true });
  } else if (offscreen.width !== w || offscreen.height !== h) {
    offscreen.width = w;
    offscreen.height = h;
    offCtx = offscreen.getContext('2d', { willReadFrequently: true });
  }
  return offCtx;
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'reset') {
    tracker.reset();
    return;
  }

  if (msg.type === 'configure') {
    tracker.setProcessingSize(msg.width, msg.height);
    ensureOffscreen(msg.width, msg.height);
    return;
  }

  if (msg.type === 'analyze') {
    try {
      const { width, height } = tracker.getProcessingSize();
      const ctx = ensureOffscreen(width, height);
      let result: VisionFrameResult;
      if (ctx) {
        ctx.drawImage(msg.bitmap, 0, 0, width, height);
        const img = ctx.getImageData(0, 0, width, height);
        result = tracker.analyzeRgbaBuffer(img.data, width, height, msg.config, msg.timestampMs);
      } else {
        result = tracker.analyzeRgbaBuffer(new Uint8ClampedArray(0), 0, 0, msg.config, msg.timestampMs);
      }
      msg.bitmap.close();
      const response: WorkerResponse = { type: 'result', id: msg.id, result };
      self.postMessage(response);
    } catch {
      msg.bitmap.close();
    }
  }
};
