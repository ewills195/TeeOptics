import type {
  ActivityEvent,
  BallStreakDetection,
  CalibrationConfig,
  CapturedFrame,
  Point2D,
  SlowMoRateOverride,
  SwingClip,
  VideoProbeMetadata,
} from '../types/baseball';
import { TeeActivityClassifier } from './activityClassifier';
import {
  buildSwingMetrics,
  computeEffectiveRollingShutterMs,
  type PostImpactBallFrame,
} from './physics';
import { TeeVisionTracker } from './visionTracker';

export interface Mp4ProbeResult {
  foundVideoTrack: boolean;
  timescale: number;
  durationSec: number;
  sampleCount: number;
  playbackFps: number;
  detectedNativeFps: number;
  slowMoFactor: number;
  width: number;
  height: number;
  codec?: string;
  captureFpsTag?: number;
  sampleTimestampsSec?: number[];
}

export const SLOW_MO_RATE_PRESETS: {
  id: SlowMoRateOverride;
  label: string;
  factor: number | null;
  typicalFps: number | null;
}[] = [
  { id: 'auto', label: 'Auto Detect', factor: null, typicalFps: null },
  { id: '1x', label: '1× (30 fps)', factor: 1, typicalFps: 30 },
  { id: '4x', label: '4× (120 fps)', factor: 4, typicalFps: 120 },
  { id: '8x', label: '8× (240 fps)', factor: 8, typicalFps: 240 },
];

export function resolveSlowMoTiming(params: {
  probe: Pick<VideoProbeMetadata, 'playbackFps' | 'detectedNativeFps'>;
  rateOverride?: SlowMoRateOverride | 1 | 4 | 8;
  nativeFpsOverride?: number;
}): { playbackFps: number; nativeFps: number; slowMoFactor: number } {
  const playbackFps = Math.max(15, params.probe.playbackFps || 30);
  const ov = params.rateOverride;

  if (ov === '1x' || ov === 1) {
    return { playbackFps, nativeFps: playbackFps, slowMoFactor: 1 };
  }
  if (ov === '4x' || ov === 4) {
    return { playbackFps, nativeFps: Math.round(playbackFps * 4), slowMoFactor: 4 };
  }
  if (ov === '8x' || ov === 8) {
    return { playbackFps, nativeFps: Math.round(playbackFps * 8), slowMoFactor: 8 };
  }

  const nativeFps = params.nativeFpsOverride ?? params.probe.detectedNativeFps;
  const slowMoFactor =
    nativeFps > playbackFps * 1.15 ? nativeFps / playbackFps : 1;
  return { playbackFps, nativeFps, slowMoFactor };
}

export function mapMediaTimestampsToRealTimeSec(
  sampleTimestampsSec: number[],
  slowMoFactor: number,
): number[] {
  const safeFactor = Math.max(0.25, slowMoFactor);
  return sampleTimestampsSec.map((t) => t / safeFactor);
}

const STANDARD_FPS = [24, 25, 30, 50, 60, 120, 240, 480];
const MAX_EXTRACTED_SAMPLE_TIMESTAMPS = 20000;

export function snapStandardFps(rawFps: number): number {
  if (!Number.isFinite(rawFps) || rawFps <= 0) return 30;
  for (const std of STANDARD_FPS) {
    if (Math.abs(rawFps - std) / std < 0.04) {
      return std;
    }
  }
  return Math.round(rawFps * 10) / 10;
}

function readFourCC(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function readUint64(view: DataView, offset: number): number {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 4294967296 + lo;
}

interface BoxRange {
  type: string;
  start: number;
  headerSize: number;
  end: number;
}

function iterateBoxes(
  view: DataView,
  start: number,
  end: number,
  onBox: (box: BoxRange) => void,
): void {
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos, false);
    const type = readFourCC(view, pos + 4);
    let headerSize = 8;

    if (size === 1) {
      if (pos + 16 > end) break;
      size = readUint64(view, pos + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }

    if (size < headerSize || pos + size > end) {
      break;
    }

    onBox({ type, start: pos, headerSize, end: pos + size });
    pos += size;
  }
}

/**
 * Extracts explicit smartphone slow-motion capture FPS metadata from MP4/MOV `meta` atoms:
 * - Android: `com.android.capture.fps` (float32 or UTF-8 string in `keys`/`ilst`)
 * - Apple QuickTime: `com.apple.quicktime.video-framerate`
 */
function parseMetaCaptureFps(view: DataView, start: number, end: number): number | undefined {
  // FullBox `meta` starts with 4-byte version+flags; QuickTime `meta` sometimes omits them.
  const firstChildStart =
    start + 12 <= end && ['hdlr', 'keys', 'ilst', 'mhdr'].includes(readFourCC(view, start + 8))
      ? start + 4
      : start;

  const keys: string[] = [];
  let foundFps: number | undefined;

  const parseMetaChildren = (s: number, e: number) => {
    iterateBoxes(view, s, e, (box) => {
      if (box.type === 'keys') {
        const body = box.start + box.headerSize;
        if (body + 8 <= box.end) {
          const entryCount = view.getUint32(body + 4, false);
          let cursor = body + 8;
          for (let i = 0; i < entryCount && cursor + 8 <= box.end; i++) {
            const keySize = view.getUint32(cursor, false);
            if (keySize < 8 || cursor + keySize > box.end) break;
            const keyBytes = new Uint8Array(
              view.buffer,
              view.byteOffset + cursor + 8,
              keySize - 8,
            );
            keys.push(new TextDecoder('utf-8').decode(keyBytes));
            cursor += keySize;
          }
        }
      } else if (box.type === 'ilst') {
        iterateBoxes(view, box.start + box.headerSize, box.end, (item) => {
          // Item box type is 1-based index into `keys` table (big-endian uint32)
          const keyIdx = view.getUint32(item.start + 4, false) - 1;
          const keyName = keys[keyIdx] ?? '';
          if (
            keyName === 'com.android.capture.fps' ||
            keyName === 'com.apple.quicktime.video-framerate' ||
            keyName.toLowerCase().includes('capture.fps')
          ) {
            iterateBoxes(view, item.start + item.headerSize, item.end, (dataBox) => {
              if (dataBox.type !== 'data') return;
              const payloadStart = dataBox.start + dataBox.headerSize;
              if (payloadStart + 8 > dataBox.end) return;
              const dataType = view.getUint32(payloadStart, false) & 0xffffff;
              const valStart = payloadStart + 8;
              const valLen = dataBox.end - valStart;
              if (dataType === 23 && valLen >= 4) {
                // Type 23 = IEEE 754 32-bit float (Android & Apple standard)
                const v = view.getFloat32(valStart, false);
                if (v >= 24 && v <= 960) foundFps = v;
              } else if (dataType === 24 && valLen >= 8) {
                // Type 24 = IEEE 754 64-bit float
                const v = view.getFloat64(valStart, false);
                if (v >= 24 && v <= 960) foundFps = v;
              } else if ((dataType === 21 || dataType === 22) && valLen >= 2) {
                const v =
                  valLen >= 4 ? view.getUint32(valStart, false) : view.getUint16(valStart, false);
                if (v >= 24 && v <= 960) foundFps = v;
              } else if (dataType === 1 && valLen > 0) {
                // Type 1 = UTF-8 string
                const str = new TextDecoder('utf-8').decode(
                  new Uint8Array(view.buffer, view.byteOffset + valStart, valLen),
                );
                const parsed = Number.parseFloat(str);
                if (Number.isFinite(parsed) && parsed >= 24 && parsed <= 960) {
                  foundFps = parsed;
                }
              }
            });
          }
        });
      }
    });
  };

  parseMetaChildren(firstChildStart, end);
  return foundFps;
}

/**
 * Pure ISO BMFF (MP4/MOV) container prober.
 * Parses `moov -> trak -> mdia` (`hdlr`, `mdhd`, `stts`, `stsd`) and `meta` atoms
 * to detect exact playback FPS, native slow-motion capture FPS (120/240 fps), codec, and sample count.
 */
export function probeMp4Buffer(buffer: ArrayBuffer): Mp4ProbeResult {
  const view = new DataView(buffer);
  const end = buffer.byteLength;

  let foundVideoTrack = false;
  let timescale = 0;
  let durationSec = 0;
  let sampleCount = 0;
  let playbackFps = 0;
  let width = 0;
  let height = 0;
  let codec: string | undefined;
  let captureFpsTag: number | undefined;
  let sampleTimestampsSec: number[] | undefined;

  const parseTrack = (trakStart: number, trakEnd: number) => {
    let isVideo = false;
    let trackTimescale = 0;
    let trackDuration = 0;
    let trackSampleCount = 0;
    let trackDominantDelta = 0;
    let trackWidth = 0;
    let trackHeight = 0;
    let trackCodec: string | undefined;
    const sttsRuns: { count: number; delta: number }[] = [];
    const cttsRuns: { count: number; offset: number }[] = [];

    iterateBoxes(view, trakStart, trakEnd, (box) => {
      if (box.type === 'tkhd') {
        const body = box.start + box.headerSize;
        if (body < box.end) {
          const version = view.getUint8(body);
          const dimOffset = version === 1 ? body + 88 : body + 76;
          if (dimOffset + 8 <= box.end) {
            trackWidth = view.getUint32(dimOffset, false) >>> 16;
            trackHeight = view.getUint32(dimOffset + 4, false) >>> 16;
          }
        }
      } else if (box.type === 'meta') {
        const tag = parseMetaCaptureFps(view, box.start + box.headerSize, box.end);
        if (tag) captureFpsTag = tag;
      } else if (box.type === 'mdia') {
        iterateBoxes(view, box.start + box.headerSize, box.end, (mdiaChild) => {
          if (mdiaChild.type === 'hdlr') {
            const body = mdiaChild.start + mdiaChild.headerSize;
            if (body + 12 <= mdiaChild.end) {
              const handlerType = readFourCC(view, body + 8);
              if (handlerType === 'vide') isVideo = true;
            }
          } else if (mdiaChild.type === 'mdhd') {
            const body = mdiaChild.start + mdiaChild.headerSize;
            if (body + 24 <= mdiaChild.end) {
              const version = view.getUint8(body);
              if (version === 1 && body + 32 <= mdiaChild.end) {
                trackTimescale = view.getUint32(body + 20, false);
                trackDuration = readUint64(view, body + 24);
              } else {
                trackTimescale = view.getUint32(body + 12, false);
                trackDuration = view.getUint32(body + 16, false);
              }
            }
          } else if (mdiaChild.type === 'minf') {
            iterateBoxes(view, mdiaChild.start + mdiaChild.headerSize, mdiaChild.end, (minfChild) => {
              if (minfChild.type !== 'stbl') return;
              iterateBoxes(view, minfChild.start + minfChild.headerSize, minfChild.end, (stblChild) => {
                if (stblChild.type === 'stts') {
                  const body = stblChild.start + stblChild.headerSize;
                  if (body + 8 <= stblChild.end) {
                    const entryCount = view.getUint32(body + 4, false);
                    let cursor = body + 8;
                    let bestCount = 0;
                    for (let i = 0; i < entryCount && cursor + 8 <= stblChild.end; i++) {
                      const sCount = view.getUint32(cursor, false);
                      const sDelta = view.getUint32(cursor + 4, false);
                      trackSampleCount += sCount;
                      if (sCount > 0) {
                        sttsRuns.push({ count: sCount, delta: sDelta });
                      }
                      if (sDelta > 0 && sCount >= bestCount) {
                        bestCount = sCount;
                        trackDominantDelta = sDelta;
                      }
                      cursor += 8;
                    }
                  }
                } else if (stblChild.type === 'ctts') {
                  const body = stblChild.start + stblChild.headerSize;
                  if (body + 8 <= stblChild.end) {
                    const version = view.getUint8(body);
                    const entryCount = view.getUint32(body + 4, false);
                    let cursor = body + 8;
                    for (let i = 0; i < entryCount && cursor + 8 <= stblChild.end; i++) {
                      const sCount = view.getUint32(cursor, false);
                      const sOffset =
                        version === 1
                          ? view.getInt32(cursor + 4, false)
                          : view.getUint32(cursor + 4, false);
                      if (sCount > 0) {
                        cttsRuns.push({ count: sCount, offset: sOffset });
                      }
                      cursor += 8;
                    }
                  }
                } else if (stblChild.type === 'stsd') {
                  const body = stblChild.start + stblChild.headerSize;
                  if (body + 16 <= stblChild.end) {
                    trackCodec = readFourCC(view, body + 12);
                    if (body + 44 <= stblChild.end) {
                      const w = view.getUint16(body + 32, false);
                      const h = view.getUint16(body + 34, false);
                      if (w > 0 && h > 0) {
                        trackWidth = w;
                        trackHeight = h;
                      }
                    }
                  }
                }
              });
            });
          }
        });
      }
    });

    if (isVideo && trackTimescale > 0 && !foundVideoTrack) {
      foundVideoTrack = true;
      timescale = trackTimescale;
      durationSec = trackDuration / trackTimescale;
      sampleCount = trackSampleCount;
      width = trackWidth;
      height = trackHeight;
      codec = trackCodec;

      // Build exact sorted per-sample presentation timestamps from stts + ctts (up to 20k samples)
      if (sttsRuns.length > 0 && trackSampleCount > 0 && trackSampleCount <= MAX_EXTRACTED_SAMPLE_TIMESTAMPS) {
        const dtsTicks: number[] = [];
        let curTick = 0;
        for (const run of sttsRuns) {
          for (let i = 0; i < run.count && dtsTicks.length < MAX_EXTRACTED_SAMPLE_TIMESTAMPS; i++) {
            dtsTicks.push(curTick);
            curTick += run.delta;
          }
        }
        const cttsOffsets: number[] = [];
        if (cttsRuns.length > 0) {
          for (const run of cttsRuns) {
            for (let i = 0; i < run.count && cttsOffsets.length < dtsTicks.length; i++) {
              cttsOffsets.push(run.offset);
            }
          }
        }
        const ptsTicks = dtsTicks.map((d, idx) => d + (cttsOffsets[idx] ?? 0));
        ptsTicks.sort((a, b) => a - b);
        const baseTick = ptsTicks[0] ?? 0;
        sampleTimestampsSec = ptsTicks.map(
          (tick) => Math.round(((tick - baseTick) / trackTimescale) * 1_000_000) / 1_000_000,
        );
      }

      if (sampleTimestampsSec && sampleTimestampsSec.length >= 3) {
        const diffs: number[] = [];
        for (let i = 1; i < sampleTimestampsSec.length; i++) {
          const d = sampleTimestampsSec[i] - sampleTimestampsSec[i - 1];
          if (d > 0.0005 && d < 0.25) diffs.push(d);
        }
        if (diffs.length > 0) {
          diffs.sort((a, b) => a - b);
          const medianDt = diffs[Math.floor(diffs.length / 2)];
          playbackFps = 1 / medianDt;
        }
      }
      if (playbackFps <= 0) {
        if (trackDominantDelta > 0) {
          playbackFps = trackTimescale / trackDominantDelta;
        } else if (durationSec > 0 && trackSampleCount > 0) {
          playbackFps = trackSampleCount / durationSec;
        }
      }
    }
  };

  const parseMoov = (moovStart: number, moovEnd: number) => {
    iterateBoxes(view, moovStart, moovEnd, (child) => {
      if (child.type === 'trak') {
        parseTrack(child.start + child.headerSize, child.end);
      } else if (child.type === 'meta') {
        const tag = parseMetaCaptureFps(view, child.start + child.headerSize, child.end);
        if (tag) captureFpsTag = tag;
      } else if (child.type === 'udta') {
        iterateBoxes(view, child.start + child.headerSize, child.end, (udtaChild) => {
          if (udtaChild.type === 'meta') {
            const tag = parseMetaCaptureFps(view, udtaChild.start + udtaChild.headerSize, udtaChild.end);
            if (tag) captureFpsTag = tag;
          }
        });
      }
    });
  };

  iterateBoxes(view, 0, end, (topBox) => {
    if (topBox.type === 'moov') {
      parseMoov(topBox.start + topBox.headerSize, topBox.end);
    }
  });

  // Fallback raw ASCII scan for `com.android.capture.fps` or `smta` when buffer is a tail slice
  if (!foundVideoTrack) {
    const bytes = new Uint8Array(buffer);
    // Search for `moov` header inside a sliced tail buffer
    for (let i = 4; i + 8 < bytes.length; i++) {
      if (
        bytes[i] === 0x6d && // m
        bytes[i + 1] === 0x6f && // o
        bytes[i + 2] === 0x6f && // o
        bytes[i + 3] === 0x76 // v
      ) {
        const boxSize = view.getUint32(i - 4, false);
        if (boxSize >= 16 && i - 4 + boxSize <= end) {
          parseMoov(i + 4, i - 4 + boxSize);
          if (foundVideoTrack) break;
        }
      }
    }
  }

  const snappedPlayback = playbackFps > 0 ? snapStandardFps(playbackFps) : 30;
  const detectedNativeFps = captureFpsTag
    ? snapStandardFps(captureFpsTag)
    : snappedPlayback;
  const slowMoFactor =
    detectedNativeFps > snappedPlayback * 1.15
      ? Math.round((detectedNativeFps / Math.max(1, snappedPlayback)) * 100) / 100
      : 1;

  return {
    foundVideoTrack,
    timescale,
    durationSec: Math.round(durationSec * 1000) / 1000,
    sampleCount,
    playbackFps: snappedPlayback,
    detectedNativeFps,
    slowMoFactor,
    width,
    height,
    codec,
    captureFpsTag,
    sampleTimestampsSec,
  };
}

/**
 * Probes an uploaded File (MP4/MOV/WebM) to detect true native Slow-Mo FPS (120/240 fps)
 * vs. playback FPS without loading giant 100MB+ videos entirely into memory.
 */
export async function probeVideoFile(
  file: File,
  videoEl?: HTMLVideoElement | null,
): Promise<VideoProbeMetadata> {
  const hasWebCodecs = typeof window !== 'undefined' && typeof window.VideoDecoder === 'function';
  let mp4: Mp4ProbeResult | null = null;

  try {
    if (file.size <= 24 * 1024 * 1024) {
      const buf = await file.arrayBuffer();
      mp4 = probeMp4Buffer(buf);
    } else {
      // Check head 2MB first (faststart MP4), then tail 4MB (typical Android camera MP4 with trailing moov)
      const headBuf = await file.slice(0, 2 * 1024 * 1024).arrayBuffer();
      const headProbe = probeMp4Buffer(headBuf);
      if (headProbe.foundVideoTrack) {
        mp4 = headProbe;
      } else {
        const tailStart = Math.max(0, file.size - 4 * 1024 * 1024);
        const tailBuf = await file.slice(tailStart, file.size).arrayBuffer();
        const tailProbe = probeMp4Buffer(tailBuf);
        if (tailProbe.foundVideoTrack) {
          mp4 = tailProbe;
        }
      }
    }
  } catch {
    mp4 = null;
  }

  const domWidth = videoEl?.videoWidth ?? 0;
  const domHeight = videoEl?.videoHeight ?? 0;
  const domDuration =
    videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : 0;

  if (mp4 && mp4.foundVideoTrack) {
    const durationSec = domDuration || mp4.durationSec;
    return {
      fileName: file.name,
      fileSizeBytes: file.size,
      durationSec: Math.round(durationSec * 100) / 100,
      width: domWidth || mp4.width || 1280,
      height: domHeight || mp4.height || 720,
      playbackFps: mp4.playbackFps,
      detectedNativeFps: mp4.detectedNativeFps,
      slowMoFactor: mp4.slowMoFactor,
      frameCountEstimate:
        mp4.sampleCount || Math.max(1, Math.round(durationSec * mp4.playbackFps)),
      probeMethod: 'mp4-container',
      decodeEngine: hasWebCodecs ? 'webcodecs' : 'video-frame-callback',
      containerCodec: mp4.codec,
      sampleTimestampsSec: mp4.sampleTimestampsSec,
    };
  }

  // Fallback for WebM / non-MP4 files
  const fallbackFps = 60;
  return {
    fileName: file.name,
    fileSizeBytes: file.size,
    durationSec: Math.round(domDuration * 100) / 100,
    width: domWidth || 1280,
    height: domHeight || 720,
    playbackFps: fallbackFps,
    detectedNativeFps: fallbackFps,
    slowMoFactor: 1,
    frameCountEstimate: Math.max(1, Math.round(domDuration * fallbackFps)),
    probeMethod: 'fallback',
    decodeEngine: hasWebCodecs ? 'webcodecs' : 'video-frame-callback',
  };
}

export interface VideoScanResult {
  clips: SwingClip[];
  events: ActivityEvent[];
  framesScanned: number;
  effectiveCaptureFps: number;
}

interface BufferedRawFrame {
  canvas: HTMLCanvasElement;
  realTimeMs: number;
  mediaTimeMs: number;
  barrelTip: Point2D | null;
  ballPos: Point2D | null;
  ballStreak: BallStreakDetection | null;
  ballCandidates: BallStreakDetection[];
  teeBallPresent: boolean;
  teeEnergy: number;
  boxEnergy: number;
  globalLumaMean: number;
  flickerCompensated: boolean;
  blurStreakPx: number;
  instantBatSpeedMph: number;
}

function getAspectPreservingProcSize(srcW: number, srcH: number, targetW = 480): {
  procW: number;
  procH: number;
  refW: number;
  refH: number;
} {
  const safeW = srcW > 0 ? srcW : 16;
  const safeH = srcH > 0 ? srcH : 9;
  const aspect = safeH / safeW;
  const procH = Math.max(120, Math.min(540, Math.round(targetW * aspect)));
  const refW = 640;
  const refH = Math.max(180, Math.min(900, Math.round(refW * aspect)));
  return { procW: targetW, procH, refW, refH };
}

function cloneToOffscreenCanvas(
  source: HTMLVideoElement,
  width: number,
  height: number,
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  ctx?.drawImage(source, 0, 0, width, height);
  return c;
}

function seekVideoExact(video: HTMLVideoElement, targetSec: number): Promise<void> {
  return new Promise((resolve) => {
    const clamped = Math.max(0, Math.min(video.duration || targetSec, targetSec));
    if (Math.abs(video.currentTime - clamped) < 0.0005 && video.readyState >= 2) {
      resolve();
      return;
    }
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.currentTime = clamped;
  });
}

/**
 * Exact-frame offline scanner for imported smartphone Slow-Mo clips (30/60/120/240 fps).
 *
 * Uses `requestVideoFrameCallback` (or exact MP4 `stts`/`ctts` sample stepping) to inspect every
 * decoded frame using `mediaTime / slowMoFactor` so Android OEM 120/240 fps Slow-Mo clips muxed
 * at 30 fps compute accurate real-world bat speed, exit velocity, and launch angle.
 */
export async function analyzeImportedVideoFile(params: {
  videoEl: HTMLVideoElement;
  config: CalibrationConfig;
  probe: VideoProbeMetadata;
  nativeFpsOverride?: number;
  rateOverride?: SlowMoRateOverride | 1 | 4 | 8;
  startingSwingNumber: number;
  onProgress?: (pct: number, framesScanned: number) => void;
  abortSignal?: AbortSignal;
}): Promise<VideoScanResult> {
  const { videoEl, config, probe, startingSwingNumber, onProgress, abortSignal } = params;

  const { playbackFps, nativeFps, slowMoFactor } = resolveSlowMoTiming({
    probe,
    rateOverride: params.rateOverride,
    nativeFpsOverride: params.nativeFpsOverride,
  });

  const dims = getAspectPreservingProcSize(
    videoEl.videoWidth || probe.width,
    videoEl.videoHeight || probe.height,
    480,
  );
  const refW = config.referenceWidthPx ?? dims.refW;
  const refH = config.referenceHeightPx ?? dims.refH;

  const effectiveConfig: CalibrationConfig = {
    ...config,
    fps: nativeFps,
    referenceWidthPx: refW,
    referenceHeightPx: refH,
  };

  const tracker = new TeeVisionTracker(dims.procW, dims.procH);
  const classifier = new TeeActivityClassifier(2800);

  const preFramesKeep = Math.min(28, Math.max(12, Math.round(nativeFps * 0.16)));
  const postFramesKeep = Math.min(24, Math.max(13, Math.round(nativeFps * 0.12)));
  const maxRing = preFramesKeep + postFramesKeep + 4;

  const frameRing: BufferedRawFrame[] = [];
  const clips: SwingClip[] = [];
  const events: ActivityEvent[] = [];

  let pendingPostRemaining = 0;
  let pendingContactRealMs = 0;
  let pendingPeakBlurPx = 0;
  let framesScanned = 0;
  let lastMediaTime = -1;

  const finalizePendingClip = () => {
    const ring = frameRing.slice();
    if (ring.length < 4) return;

    // Locate frame closest to contact timestamp
    let contactIdx = Math.max(0, ring.length - postFramesKeep - 1);
    let bestDelta = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const d = Math.abs(ring[i].realTimeMs - pendingContactRealMs);
      if (d < bestDelta) {
        bestDelta = d;
        contactIdx = i;
      }
    }

    const preSlice = ring.slice(Math.max(0, contactIdx - 8), contactIdx + 1);
    const barrelSamples = preSlice.filter((f) => f.barrelTip !== null);
    const postSlice = ring.slice(contactIdx, Math.min(ring.length, contactIdx + 13));
    const ballSamples = postSlice.filter(
      (f) => !f.teeBallPresent && (f.ballCandidates.length > 0 || f.ballPos !== null),
    );

    const postImpactFrames: PostImpactBallFrame[] = ballSamples.map((s, idx) => ({
      tSec: s.realTimeMs / 1000,
      frameIndex: idx,
      candidates:
        s.ballCandidates.length > 0
          ? s.ballCandidates
          : s.ballStreak
            ? [s.ballStreak]
            : s.ballPos
              ? [
                  {
                    x1: s.ballPos.x,
                    y1: s.ballPos.y,
                    x2: s.ballPos.x,
                    y2: s.ballPos.y,
                    cx: s.ballPos.x,
                    cy: s.ballPos.y,
                    lengthPx: 8,
                    angleDeg: 0,
                    aspectRatio: 1,
                    pixelCount: 12,
                    confidence: 0.5,
                  },
                ]
              : [],
    }));

    const ballPoints: Point2D[] = ballSamples
      .map((s) =>
        s.ballPos ?? (s.ballCandidates[0] ? { x: s.ballCandidates[0].cx, y: s.ballCandidates[0].cy } : null),
      )
      .filter((pt): pt is Point2D => pt !== null);
    const visualBallTrail: Point2D[] = [effectiveConfig.teePoint, ...ballPoints];

    const metrics = buildSwingMetrics({
      barrelPoints: barrelSamples.map((s) => s.barrelTip!),
      barrelTimestampsSec: barrelSamples.map((s) => s.realTimeMs / 1000),
      ballPoints,
      postImpactFrames,
      teePoint: effectiveConfig.teePoint,
      fps: nativeFps,
      pixelsPerMeter: effectiveConfig.pixelsPerMeter,
      launchDirection: effectiveConfig.launchDirection,
      frameWidthPx: refW,
      frameHeightPx: refH,
      blurStreakPx: pendingPeakBlurPx,
      rollingShutterMs: computeEffectiveRollingShutterMs(
        nativeFps,
        effectiveConfig.rollingShutterReadoutMs,
      ),
      cameraRollDeg: effectiveConfig.cameraRollDeg,
      ballDiameterM: effectiveConfig.ballDiameterM,
      ballMassKg: effectiveConfig.ballMassKg,
    });

    const capturedFrames: CapturedFrame[] = ring.map((raw, idx) => ({
      dataUrl: raw.canvas.toDataURL('image/jpeg', 0.8),
      telemetry: {
        frameIndex: idx,
        timestampMs: Math.round(raw.realTimeMs - pendingContactRealMs),
        barrelTip: raw.barrelTip,
        batKnob: null,
        ballPos: raw.ballPos,
        instantBatSpeedMph: raw.instantBatSpeedMph || null,
        instantBatAngleDeg: metrics.attackAngleDeg,
        teeEnergy: raw.teeEnergy,
        batterBoxEnergy: raw.boxEnergy,
        ballStreak: raw.ballStreak,
        ballCandidates: raw.ballCandidates,
        teeBallPresent: raw.teeBallPresent,
        globalLumaMean: raw.globalLumaMean,
        flickerCompensated: raw.flickerCompensated,
        mediaTimeMs: Math.round(raw.mediaTimeMs),
      },
    }));

    const swingNumber = startingSwingNumber + clips.length;
    const clip: SwingClip = {
      id: `clip-vid-${Date.now()}-${clips.length}`,
      swingNumber,
      timestampIso: new Date().toISOString(),
      metrics,
      handedness: effectiveConfig.handedness,
      launchDirection: effectiveConfig.launchDirection,
      teePoint: { ...effectiveConfig.teePoint },
      contactFrameIndex: contactIdx,
      frames: capturedFrames,
      barrelTrail: barrelSamples.map((s) => s.barrelTip!),
      ballTrail: visualBallTrail,
      sourceType: 'video',
      storedFrameCount: capturedFrames.length,
    };

    clips.push(clip);
    events.push({
      id: `evt-vid-${Date.now()}-${events.length}`,
      timestampIso: new Date().toISOString(),
      classification: 'swing_detected',
      label: `Slow-Mo Swing #${swingNumber} captured`,
      detail:
        metrics.exitVelocityMph > 0
          ? `Bat ${metrics.batSpeedMph || '—'} mph · Exit ${metrics.exitVelocityMph} mph · LA ${metrics.launchAngleDeg}° (${nativeFps} fps exact)`
          : `Contact detected at ${nativeFps} fps — inspect optical debug filmstrip (${metrics.measurementNotes ?? 'low confidence'})`,
      accepted: true,
    });
  };

  const processOneDecodedFrame = (mediaTimeSec: number) => {
    if (Math.abs(mediaTimeSec - lastMediaTime) < 0.0004) return;
    lastMediaTime = mediaTimeSec;
    framesScanned++;

    // Convert slow-motion container presentation time into true physical elapsed time
    const realTimeMs = (mediaTimeSec / slowMoFactor) * 1000;
    const vision = tracker.analyzeSource(videoEl, effectiveConfig, realTimeMs);
    const decision = classifier.processFrame(vision.observation);

    const snapCanvas = cloneToOffscreenCanvas(videoEl, refW, refH);
    frameRing.push({
      canvas: snapCanvas,
      realTimeMs,
      mediaTimeMs: mediaTimeSec * 1000,
      barrelTip: vision.detectedBarrelTip,
      ballPos: vision.detectedBallPos,
      ballStreak: vision.ballStreak,
      ballCandidates: vision.ballCandidates,
      teeBallPresent: vision.observation.teeBallPresent,
      teeEnergy: vision.observation.teeMotionEnergy,
      boxEnergy: vision.observation.batterBoxMotionEnergy,
      globalLumaMean: vision.globalLumaMean,
      flickerCompensated: vision.flickerCompensated,
      blurStreakPx: vision.blurStreakPx,
      instantBatSpeedMph: vision.observation.barrelSpeedMph,
    });
    if (frameRing.length > maxRing) {
      frameRing.shift();
    }

    if (decision.eventTriggered) {
      if (decision.acceptedSwing) {
        pendingPostRemaining = postFramesKeep;
        pendingContactRealMs = realTimeMs;
        pendingPeakBlurPx = vision.blurStreakPx;
      } else {
        events.push({
          id: `evt-ign-${Date.now()}-${events.length}`,
          timestampIso: new Date().toISOString(),
          classification: decision.state,
          label: decision.label,
          detail: decision.detail,
          accepted: false,
        });
      }
    }

    if (pendingPostRemaining > 0) {
      pendingPeakBlurPx = Math.max(pendingPeakBlurPx, vision.blurStreakPx);
      pendingPostRemaining--;
      if (pendingPostRemaining === 0) {
        finalizePendingClip();
      }
    }

    const duration = videoEl.duration || probe.durationSec || 1;
    onProgress?.(Math.min(100, Math.round((mediaTimeSec / duration) * 100)), framesScanned);
  };

  // Preserve original playback settings and restore after scan
  const prevLoop = videoEl.loop;
  const prevRate = videoEl.playbackRate;
  const prevMuted = videoEl.muted;
  videoEl.pause();
  videoEl.loop = false;
  videoEl.muted = true;

  try {
    await seekVideoExact(videoEl, 0);

    const supportsRvfc =
      typeof (videoEl as HTMLVideoElement & { requestVideoFrameCallback?: unknown })
        .requestVideoFrameCallback === 'function';

    if (supportsRvfc) {
      await new Promise<void>((resolve) => {
        const rvfcVideo = videoEl as HTMLVideoElement & {
          requestVideoFrameCallback: (
            cb: (now: DOMHighResTimeStamp, meta: VideoFrameCallbackMetadata) => void,
          ) => number;
          cancelVideoFrameCallback: (id: number) => void;
        };
        let handle = 0;
        let finished = false;

        const finish = () => {
          if (finished) return;
          finished = true;
          if (handle) rvfcVideo.cancelVideoFrameCallback(handle);
          videoEl.removeEventListener('ended', finish);
          videoEl.pause();
          resolve();
        };

        const onFrame = (_now: DOMHighResTimeStamp, meta: VideoFrameCallbackMetadata) => {
          if (finished || abortSignal?.aborted) {
            finish();
            return;
          }
          processOneDecodedFrame(meta.mediaTime);
          if (videoEl.ended || meta.mediaTime >= (videoEl.duration || Infinity) - 0.005) {
            finish();
            return;
          }
          handle = rvfcVideo.requestVideoFrameCallback(onFrame);
        };

        videoEl.addEventListener('ended', finish, { once: true });
        // Play at 1x playback rate so browser decoder delivers every single frame without skipping
        videoEl.playbackRate = 1.0;
        handle = rvfcVideo.requestVideoFrameCallback(onFrame);
        void videoEl.play().catch(() => finish());
      });
    } else if (probe.sampleTimestampsSec && probe.sampleTimestampsSec.length > 0) {
      // Exact MP4 stts/ctts sample stepping fallback
      const totalDur = videoEl.duration || probe.durationSec || Infinity;
      for (const sampleMediaSec of probe.sampleTimestampsSec) {
        if (abortSignal?.aborted || sampleMediaSec > totalDur + 0.001) break;
        await seekVideoExact(videoEl, sampleMediaSec);
        processOneDecodedFrame(sampleMediaSec);
      }
    } else {
      // Deterministic frame-step fallback for browsers without requestVideoFrameCallback
      const stepSec = 1 / playbackFps;
      const totalDur = videoEl.duration || probe.durationSec || 0;
      for (let t = 0; t <= totalDur; t += stepSec) {
        if (abortSignal?.aborted) break;
        await seekVideoExact(videoEl, t);
        processOneDecodedFrame(videoEl.currentTime);
      }
    }

    // Flush any swing whose post-contact frames hit the end of the video
    if (pendingPostRemaining > 0) {
      finalizePendingClip();
    }
  } finally {
    videoEl.loop = prevLoop;
    videoEl.playbackRate = prevRate;
    videoEl.muted = prevMuted;
  }

  return {
    clips,
    events,
    framesScanned,
    effectiveCaptureFps: nativeFps,
  };
}

/**
 * Manual exact-frame clip extractor centered around the current paused video timestamp.
 * Useful when extreme lighting/occlusion prevents automatic impact triggering.
 */
export async function extractClipAroundVideoTime(params: {
  videoEl: HTMLVideoElement;
  centerMediaTimeSec: number;
  config: CalibrationConfig;
  probe: VideoProbeMetadata;
  nativeFpsOverride?: number;
  rateOverride?: SlowMoRateOverride | 1 | 4 | 8;
  swingNumber: number;
}): Promise<SwingClip | null> {
  const { videoEl, centerMediaTimeSec, config, probe, swingNumber } = params;
  const { playbackFps, nativeFps, slowMoFactor } = resolveSlowMoTiming({
    probe,
    rateOverride: params.rateOverride,
    nativeFpsOverride: params.nativeFpsOverride,
  });
  const stepSec = 1 / playbackFps;
  const duration = videoEl.duration || probe.durationSec || 0;
  if (duration <= 0) return null;

  const preCount = 14;
  const postCount = 13;
  const startSec = Math.max(0, centerMediaTimeSec - preCount * stepSec);
  const endSec = Math.min(duration, centerMediaTimeSec + postCount * stepSec);

  const dims = getAspectPreservingProcSize(
    videoEl.videoWidth || probe.width,
    videoEl.videoHeight || probe.height,
    480,
  );
  const refW = config.referenceWidthPx ?? dims.refW;
  const refH = config.referenceHeightPx ?? dims.refH;

  const tracker = new TeeVisionTracker(dims.procW, dims.procH);
  const effectiveConfig: CalibrationConfig = {
    ...config,
    fps: nativeFps,
    referenceWidthPx: refW,
    referenceHeightPx: refH,
  };

  const sampleMediaTimes: number[] =
    probe.sampleTimestampsSec && probe.sampleTimestampsSec.length > 0
      ? probe.sampleTimestampsSec.filter((t) => t >= startSec - 0.001 && t <= endSec + 0.001)
      : [];
  if (sampleMediaTimes.length < 3) {
    sampleMediaTimes.length = 0;
    for (let t = startSec; t <= endSec + stepSec * 0.25; t += stepSec) {
      sampleMediaTimes.push(Math.min(duration, t));
    }
  }

  const prevPaused = videoEl.paused;
  videoEl.pause();

  const rawFrames: BufferedRawFrame[] = [];
  for (const targetMediaSec of sampleMediaTimes) {
    await seekVideoExact(videoEl, targetMediaSec);
    const mt = probe.sampleTimestampsSec && probe.sampleTimestampsSec.length > 0 ? targetMediaSec : videoEl.currentTime;
    const realTimeMs = (mt / slowMoFactor) * 1000;
    const vision = tracker.analyzeSource(videoEl, effectiveConfig, realTimeMs);
    rawFrames.push({
      canvas: cloneToOffscreenCanvas(videoEl, refW, refH),
      realTimeMs,
      mediaTimeMs: mt * 1000,
      barrelTip: vision.detectedBarrelTip,
      ballPos: vision.detectedBallPos,
      ballStreak: vision.ballStreak,
      ballCandidates: vision.ballCandidates,
      teeBallPresent: vision.observation.teeBallPresent,
      teeEnergy: vision.observation.teeMotionEnergy,
      boxEnergy: vision.observation.batterBoxMotionEnergy,
      globalLumaMean: vision.globalLumaMean,
      flickerCompensated: vision.flickerCompensated,
      blurStreakPx: vision.blurStreakPx,
      instantBatSpeedMph: vision.observation.barrelSpeedMph,
    });
  }

  if (!prevPaused) {
    void videoEl.play().catch(() => {});
  }

  if (rawFrames.length < 3) return null;

  const centerRealMs = (centerMediaTimeSec / slowMoFactor) * 1000;
  let contactIdx = Math.floor(rawFrames.length / 2);
  let minDelta = Infinity;
  for (let i = 0; i < rawFrames.length; i++) {
    const d = Math.abs(rawFrames[i].realTimeMs - centerRealMs);
    if (d < minDelta) {
      minDelta = d;
      contactIdx = i;
    }
  }

  const preSlice = rawFrames.slice(Math.max(0, contactIdx - 8), contactIdx + 1);
  const barrelSamples = preSlice.filter((f) => f.barrelTip !== null);
  const postSlice = rawFrames.slice(contactIdx, Math.min(rawFrames.length, contactIdx + 13));
  const ballSamples = postSlice.filter(
    (f) => !f.teeBallPresent && (f.ballCandidates.length > 0 || f.ballPos !== null),
  );

  const postImpactFrames: PostImpactBallFrame[] = ballSamples.map((s, idx) => ({
    tSec: s.realTimeMs / 1000,
    frameIndex: idx,
    candidates:
      s.ballCandidates.length > 0
        ? s.ballCandidates
        : s.ballStreak
          ? [s.ballStreak]
          : s.ballPos
            ? [
                {
                  x1: s.ballPos.x,
                  y1: s.ballPos.y,
                  x2: s.ballPos.x,
                  y2: s.ballPos.y,
                  cx: s.ballPos.x,
                  cy: s.ballPos.y,
                  lengthPx: 8,
                  angleDeg: 0,
                  aspectRatio: 1,
                  pixelCount: 12,
                  confidence: 0.5,
                },
              ]
            : [],
  }));

  const ballPoints: Point2D[] = ballSamples
    .map((s) =>
      s.ballPos ?? (s.ballCandidates[0] ? { x: s.ballCandidates[0].cx, y: s.ballCandidates[0].cy } : null),
    )
    .filter((pt): pt is Point2D => pt !== null);

  const metrics = buildSwingMetrics({
    barrelPoints: barrelSamples.map((s) => s.barrelTip!),
    barrelTimestampsSec: barrelSamples.map((s) => s.realTimeMs / 1000),
    ballPoints,
    postImpactFrames,
    teePoint: effectiveConfig.teePoint,
    fps: nativeFps,
    pixelsPerMeter: effectiveConfig.pixelsPerMeter,
    launchDirection: effectiveConfig.launchDirection,
    frameWidthPx: refW,
    frameHeightPx: refH,
    rollingShutterMs: computeEffectiveRollingShutterMs(
      nativeFps,
      effectiveConfig.rollingShutterReadoutMs,
    ),
    cameraRollDeg: effectiveConfig.cameraRollDeg,
    ballDiameterM: effectiveConfig.ballDiameterM,
    ballMassKg: effectiveConfig.ballMassKg,
  });

  const frames: CapturedFrame[] = rawFrames.map((r, idx) => ({
    dataUrl: r.canvas.toDataURL('image/jpeg', 0.8),
    telemetry: {
      frameIndex: idx,
      timestampMs: Math.round(r.realTimeMs - rawFrames[contactIdx].realTimeMs),
      barrelTip: r.barrelTip,
      batKnob: null,
      ballPos: r.ballPos,
      instantBatSpeedMph: r.instantBatSpeedMph || null,
      instantBatAngleDeg: metrics.attackAngleDeg,
      teeEnergy: r.teeEnergy,
      batterBoxEnergy: r.boxEnergy,
      ballStreak: r.ballStreak,
      ballCandidates: r.ballCandidates,
      teeBallPresent: r.teeBallPresent,
      globalLumaMean: r.globalLumaMean,
      flickerCompensated: r.flickerCompensated,
      mediaTimeMs: Math.round(r.mediaTimeMs),
    },
  }));

  return {
    id: `clip-man-${Date.now()}`,
    swingNumber,
    timestampIso: new Date().toISOString(),
    metrics,
    handedness: effectiveConfig.handedness,
    launchDirection: effectiveConfig.launchDirection,
    teePoint: { ...effectiveConfig.teePoint },
    contactFrameIndex: contactIdx,
    frames,
    barrelTrail: barrelSamples.map((s) => s.barrelTip!),
    ballTrail: [effectiveConfig.teePoint, ...ballPoints],
    sourceType: 'video',
    storedFrameCount: frames.length,
  };
}
