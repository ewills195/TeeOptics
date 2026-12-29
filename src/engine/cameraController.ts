import type {
  CameraDeviceOption,
  CameraFacing,
  CameraLensCategory,
  CameraResolutionPreset,
  CameraTrackCapabilitiesSummary,
  CameraViewTransform,
} from '../types/baseball';
import { estimatePpmFromTripodDistance } from './physics';

export const RESOLUTION_DIMENSIONS: Record<
  CameraResolutionPreset,
  { width: number; height: number }
> = {
  '1080p': { width: 1920, height: 1080 },
  '720p': { width: 1280, height: 720 },
  '480p': { width: 854, height: 480 },
};

interface RangeCapability {
  min?: number;
  max?: number;
  step?: number;
}

interface ExtendedTrackCapabilities {
  zoom?: RangeCapability;
  torch?: boolean;
  focusMode?: string[];
  focusDistance?: RangeCapability;
  exposureMode?: string[];
  exposureTime?: RangeCapability;
  exposureCompensation?: RangeCapability;
  frameRate?: RangeCapability;
  width?: RangeCapability;
  height?: RangeCapability;
}

interface ExtendedTrackSettings {
  deviceId?: string;
  zoom?: number;
  torch?: boolean;
  focusDistance?: number;
  exposureCompensation?: number;
  frameRate?: number;
  width?: number;
  height?: number;
}

export interface ExtendedConstraintSet extends MediaTrackConstraintSet {
  zoom?: number;
  torch?: boolean;
  focusMode?: 'manual' | 'single-shot' | 'continuous';
  focusDistance?: number;
  exposureMode?: 'manual' | 'continuous';
  exposureTime?: number;
  exposureCompensation?: number;
}

export interface VideoCropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  aspectCropped: boolean;
}

export function createEmptyCapabilitiesSummary(): CameraTrackCapabilitiesSummary {
  return {
    supportsHardwareZoom: false,
    minZoom: 1,
    maxZoom: 1,
    stepZoom: 0.1,
    supportsTorch: false,
    supportsFocusLock: false,
    supportsFocusDistance: false,
    minFocusDistance: 0,
    maxFocusDistance: 1,
    stepFocusDistance: 0.05,
    supportsFastShutter: false,
    supportsExposureComp: false,
    minExposureComp: -2,
    maxExposureComp: 2,
    stepExposureComp: 0.1,
    maxReportedFps: 30,
    reportedWidth: 0,
    reportedHeight: 0,
  };
}

/**
 * Classifies raw `MediaDeviceInfo` video inputs into friendly camera lens options,
 * ranking the non-fisheye 1x Regular rear lens first so Android/iOS browsers don't
 * silently lock onto an Ultra-Wide (0.5x) or multi-lens macro sensor.
 */
export function classifyCameraDevices(
  devices: Pick<MediaDeviceInfo, 'deviceId' | 'groupId' | 'kind' | 'label'>[],
): CameraDeviceOption[] {
  const videoInputs = devices.filter((d) => d.kind === 'videoinput');
  if (videoInputs.length === 0) return [];

  const parsed = videoInputs.map((dev, index) => {
    const rawLabel = (dev.label || '').trim();
    const lower = rawLabel.toLowerCase();

    const idxMatch = /camera2?\s+(\d+)/i.exec(rawLabel);
    const camera2Index = idxMatch ? Number(idxMatch[1]) : null;

    let facing: CameraFacing = 'environment';
    if (/(front|user|selfie|facetime|truedepth|facing front)/i.test(lower)) {
      facing = 'user';
    } else if (/(back|rear|environment|facing back|world)/i.test(lower)) {
      facing = 'environment';
    } else if (videoInputs.length > 1 && /(usb|webcam|external|capture|hdmi|virtual|obs)/i.test(lower)) {
      facing = 'external';
    } else if (camera2Index !== null && camera2Index === 1 && videoInputs.length > 1) {
      facing = 'user';
    }

    return { dev, index, rawLabel, lower, camera2Index, facing };
  });

  // Sort front & rear candidates deterministically by Camera2 index when available
  const orderKey = (item: (typeof parsed)[number]) =>
    item.camera2Index !== null ? item.camera2Index : item.index + 100;

  const frontOrdered = parsed
    .filter((p) => p.facing === 'user')
    .sort((a, b) => orderKey(a) - orderKey(b));
  const rearOrdered = parsed
    .filter((p) => p.facing !== 'user')
    .sort((a, b) => orderKey(a) - orderKey(b));

  const options: CameraDeviceOption[] = [];

  let frontCount = 0;
  for (const item of frontOrdered) {
    frontCount++;
    const isPrimaryFront = frontCount === 1;
    options.push({
      deviceId: item.dev.deviceId,
      groupId: item.dev.groupId,
      rawLabel: item.rawLabel,
      friendlyLabel: isPrimaryFront
        ? 'Front (Selfie)'
        : `Front Wide #${frontCount}`,
      shortBadge: isPrimaryFront ? 'Front' : `Front #${frontCount}`,
      facing: 'user',
      lensCategory: 'front',
      estimatedHorizontalFovDeg: isPrimaryFront ? 72 : 88,
      sortOrder: isPrimaryFront ? 30 : 35 + frontCount,
    });
  }

  let assignedRegular = false;
  let auxRearCount = 0;
  let teleCount = 0;
  let ultraCount = 0;

  for (const item of rearOrdered) {
    const { lower, rawLabel } = item;
    let lensCategory: CameraLensCategory;
    let friendlyLabel: string;
    let shortBadge: string;
    let estimatedHorizontalFovDeg: number;
    let sortOrder: number;

    if (/ultra\s*-?\s*wide|0\.5x|0\.6x|fisheye/i.test(lower)) {
      ultraCount++;
      lensCategory = 'ultrawide';
      friendlyLabel = ultraCount === 1 ? 'Rear 0.5x (Ultra-Wide)' : `Rear Ultra-Wide #${ultraCount}`;
      shortBadge = ultraCount === 1 ? '0.5x Wide' : `Wide #${ultraCount}`;
      estimatedHorizontalFovDeg = 104;
      sortOrder = 25 + ultraCount - 1;
    } else if (/tele|periscope|\b[235]x\b|zoom/i.test(lower)) {
      teleCount++;
      lensCategory = 'telephoto';
      friendlyLabel = teleCount === 1 ? 'Rear Telephoto' : `Rear Telephoto #${teleCount}`;
      shortBadge = teleCount === 1 ? 'Tele' : `Tele #${teleCount}`;
      estimatedHorizontalFovDeg = 36;
      sortOrder = 15 + teleCount - 1;
    } else if (/dual\s*wide|triple|multi/i.test(lower)) {
      lensCategory = 'auxiliary';
      friendlyLabel = 'Rear Auto Multi-Lens';
      shortBadge = 'Multi';
      estimatedHorizontalFovDeg = 68;
      sortOrder = 12;
    } else if (!assignedRegular) {
      assignedRegular = true;
      lensCategory = 'regular';
      friendlyLabel = rawLabel && item.facing === 'external'
        ? rawLabel
        : 'Rear 1x (Regular)';
      shortBadge = item.facing === 'external' ? 'Ext Cam' : '1x Rear';
      estimatedHorizontalFovDeg = 66;
      sortOrder = 1;
    } else {
      auxRearCount++;
      lensCategory = 'auxiliary';
      const displayIdx = auxRearCount + 1;
      friendlyLabel = `Rear Lens #${displayIdx} (Aux)`;
      shortBadge = `Rear #${displayIdx}`;
      estimatedHorizontalFovDeg = 85;
      sortOrder = 20 + auxRearCount;
    }

    options.push({
      deviceId: item.dev.deviceId,
      groupId: item.dev.groupId,
      rawLabel,
      friendlyLabel,
      shortBadge,
      facing: item.facing,
      lensCategory,
      estimatedHorizontalFovDeg,
      sortOrder,
    });
  }

  // Fallback if device only exposed rear/multi labels without a pure regular camera
  if (!assignedRegular && options.length > 0) {
    const firstNonUser = options.find((o) => o.facing !== 'user');
    if (firstNonUser && firstNonUser.lensCategory === 'auxiliary') {
      firstNonUser.sortOrder = 5;
    }
  }

  return options.sort((a, b) => a.sortOrder - b.sortOrder);
}

/**
 * Selects the best default camera option for the requested facing direction,
 * strongly favoring the non-fisheye 1x Regular rear sensor over Ultra-Wide/Multi lenses.
 */
export function pickPreferredCamera(
  options: CameraDeviceOption[],
  facing: 'environment' | 'user',
): CameraDeviceOption | null {
  if (options.length === 0) return null;
  const sorted = [...options].sort((a, b) => a.sortOrder - b.sortOrder);

  if (facing === 'user') {
    return sorted.find((o) => o.facing === 'user') ?? sorted[0] ?? null;
  }

  const nonUser = sorted.filter((o) => o.facing !== 'user');
  if (nonUser.length === 0) return sorted[0] ?? null;
  return (
    nonUser.find((o) => o.lensCategory === 'regular') ??
    nonUser[0] ??
    null
  );
}

/**
 * Computes an aspect-preserving source crop rectangle (no stretching / fisheye distortion)
 * for mapping portrait (9:16), 4:3, or 16:9 camera feeds onto a 16:9 processing/preview canvas
 * with optional software zoom (1x..3x) and pan (-1..+1).
 */
export function computeVideoCropRect(
  srcW: number,
  srcH: number,
  dstAspect = 16 / 9,
  softwareZoom = 1,
  panX = 0,
  panY = 0,
): VideoCropRect {
  if (srcW <= 0 || srcH <= 0 || dstAspect <= 0) {
    return { sx: 0, sy: 0, sw: 0, sh: 0, aspectCropped: false };
  }

  const srcAspect = srcW / srcH;
  const aspectCropped = Math.abs(srcAspect - dstAspect) > 0.04;

  let baseW: number;
  let baseH: number;
  if (srcAspect > dstAspect) {
    baseH = srcH;
    baseW = srcH * dstAspect;
  } else {
    baseW = srcW;
    baseH = srcW / dstAspect;
  }

  const z = Math.max(1, Math.min(3, softwareZoom));
  const sw = baseW / z;
  const sh = baseH / z;

  const marginX = Math.max(0, (srcW - sw) / 2);
  const marginY = Math.max(0, (srcH - sh) / 2);
  const clampedPanX = Math.max(-1, Math.min(1, panX));
  const clampedPanY = Math.max(-1, Math.min(1, panY));

  const sx = marginX + clampedPanX * marginX;
  const sy = marginY + clampedPanY * marginY;

  return { sx, sy, sw, sh, aspectCropped };
}

/**
 * Draws a video or canvas element into a destination canvas using aspect-preserving
 * center/panned crop, software zoom, and optional horizontal mirroring (for Selfie view).
 */
export function drawVideoSourceToCanvas(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLCanvasElement,
  dstW: number,
  dstH: number,
  transform?: Partial<CameraViewTransform>,
): { aspectCropped: boolean; srcW: number; srcH: number } {
  const isVideo = typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement;
  const srcW = isVideo ? source.videoWidth : source.width;
  const srcH = isVideo ? source.videoHeight : source.height;
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) {
    return { aspectCropped: false, srcW, srcH };
  }

  const crop = computeVideoCropRect(
    srcW,
    srcH,
    dstW / dstH,
    transform?.softwareZoom ?? 1,
    transform?.panX ?? 0,
    transform?.panY ?? 0,
  );

  ctx.save();
  if (transform?.mirrorHorizontal) {
    ctx.translate(dstW, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, dstW, dstH);
  ctx.restore();

  return { aspectCropped: crop.aspectCropped, srcW, srcH };
}

/**
 * Computes effective horizontal field-of-view (degrees) after hardware + software zoom.
 */
export function estimateEffectiveHorizontalFovDeg(
  baseHorizontalFovDeg: number,
  hardwareZoom = 1,
  softwareZoom = 1,
): number {
  const totalZoom = Math.max(0.5, hardwareZoom) * Math.max(1, softwareZoom);
  const halfRad = ((Math.max(15, Math.min(135, baseHorizontalFovDeg)) / 2) * Math.PI) / 180;
  const effDeg = (2 * Math.atan(Math.tan(halfRad) / totalZoom) * 180) / Math.PI;
  return Math.max(12, Math.min(135, Math.round(effDeg * 10) / 10));
}

/**
 * Estimates pixels-per-meter at the tee plane adjusted for active lens FOV and zoom factor.
 */
export function estimateCameraPpm(
  cameraDistanceM: number,
  baseHorizontalFovDeg: number,
  hardwareZoom = 1,
  softwareZoom = 1,
  frameWidthPx = 640,
): number {
  const effFov = estimateEffectiveHorizontalFovDeg(
    baseHorizontalFovDeg,
    hardwareZoom,
    softwareZoom,
  );
  return estimatePpmFromTripodDistance(cameraDistanceM, frameWidthPx, effFov);
}

export function extractTrackCapabilities(track: MediaStreamTrack): {
  caps: CameraTrackCapabilitiesSummary;
  currentZoom: number;
  currentExposureComp: number;
  currentFocusDistance: number;
} {
  const rawCaps = (
    typeof track.getCapabilities === 'function' ? track.getCapabilities() : {}
  ) as ExtendedTrackCapabilities;
  const settings = (
    typeof track.getSettings === 'function' ? track.getSettings() : {}
  ) as ExtendedTrackSettings;

  const focusModes = Array.isArray(rawCaps.focusMode) ? rawCaps.focusMode : [];
  const exposureModes = Array.isArray(rawCaps.exposureMode) ? rawCaps.exposureMode : [];

  const supportsHardwareZoom =
    typeof rawCaps.zoom?.min === 'number' &&
    typeof rawCaps.zoom?.max === 'number' &&
    rawCaps.zoom.max > rawCaps.zoom.min;

  const supportsFocusDistance =
    typeof rawCaps.focusDistance?.min === 'number' &&
    typeof rawCaps.focusDistance?.max === 'number' &&
    rawCaps.focusDistance.max > rawCaps.focusDistance.min;

  const supportsExposureComp =
    typeof rawCaps.exposureCompensation?.min === 'number' &&
    typeof rawCaps.exposureCompensation?.max === 'number' &&
    rawCaps.exposureCompensation.max > rawCaps.exposureCompensation.min;

  const caps: CameraTrackCapabilitiesSummary = {
    supportsHardwareZoom,
    minZoom: rawCaps.zoom?.min ?? 1,
    maxZoom: rawCaps.zoom?.max ?? 1,
    stepZoom: rawCaps.zoom?.step && rawCaps.zoom.step > 0 ? rawCaps.zoom.step : 0.1,
    supportsTorch: Boolean(rawCaps.torch),
    supportsFocusLock: focusModes.includes('manual') || focusModes.includes('single-shot'),
    supportsFocusDistance,
    minFocusDistance: rawCaps.focusDistance?.min ?? 0,
    maxFocusDistance: rawCaps.focusDistance?.max ?? 1,
    stepFocusDistance:
      rawCaps.focusDistance?.step && rawCaps.focusDistance.step > 0
        ? rawCaps.focusDistance.step
        : 0.05,
    supportsFastShutter: exposureModes.includes('manual') && Boolean(rawCaps.exposureTime?.min),
    minExposureTime: rawCaps.exposureTime?.min,
    maxExposureTime: rawCaps.exposureTime?.max,
    supportsExposureComp,
    minExposureComp: rawCaps.exposureCompensation?.min ?? -2,
    maxExposureComp: rawCaps.exposureCompensation?.max ?? 2,
    stepExposureComp:
      rawCaps.exposureCompensation?.step && rawCaps.exposureCompensation.step > 0
        ? rawCaps.exposureCompensation.step
        : 0.1,
    maxReportedFps: Math.round(rawCaps.frameRate?.max ?? settings.frameRate ?? 30),
    reportedWidth: settings.width ?? 0,
    reportedHeight: settings.height ?? 0,
  };

  return {
    caps,
    currentZoom: typeof settings.zoom === 'number' ? settings.zoom : 1,
    currentExposureComp:
      typeof settings.exposureCompensation === 'number' ? settings.exposureCompensation : 0,
    currentFocusDistance:
      typeof settings.focusDistance === 'number'
        ? settings.focusDistance
        : caps.minFocusDistance,
  };
}

export async function enumerateClassifiedCameras(): Promise<CameraDeviceOption[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  try {
    const raw = await navigator.mediaDevices.enumerateDevices();
    return classifyCameraDevices(raw);
  } catch {
    return [];
  }
}

export async function applyTrackConstraintSafe(
  track: MediaStreamTrack | undefined,
  constraint: ExtendedConstraintSet,
): Promise<boolean> {
  if (!track || typeof track.applyConstraints !== 'function') return false;
  try {
    await track.applyConstraints({
      advanced: [constraint as MediaTrackConstraintSet],
    });
    return true;
  } catch {
    return false;
  }
}

export interface ManagedCameraResult {
  stream: MediaStream;
  devices: CameraDeviceOption[];
  activeOption: CameraDeviceOption | null;
  caps: CameraTrackCapabilitiesSummary;
  currentZoom: number;
  currentExposureComp: number;
  currentFocusDistance: number;
  negotiatedFps: number;
}

async function openVideoStreamWithFallback(
  deviceId: string | null,
  preferredFacing: 'environment' | 'user',
  resolutionPreset: CameraResolutionPreset,
  targetFps: number,
): Promise<MediaStream> {
  const { width, height } = RESOLUTION_DIMENSIONS[resolutionPreset];
  const baseVideo: MediaTrackConstraints = {
    width: { ideal: width },
    height: { ideal: height },
    aspectRatio: { ideal: 16 / 9 },
    frameRate: { ideal: targetFps },
  };

  if (deviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          ...baseVideo,
          deviceId: { exact: deviceId },
        },
      });
    } catch {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { deviceId: { exact: deviceId } },
        });
      } catch {
        // Fall through to facingMode fallback
      }
    }
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...baseVideo,
        facingMode: { ideal: preferredFacing },
      },
    });
  } catch {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: preferredFacing } },
    });
  }
}

/**
 * Two-stage anti-fisheye camera opener:
 * 1. Enumerates lenses; if labels are already granted and no deviceId is pinned, picks the 1x Regular lens.
 * 2. If labels were hidden pre-permission, opens an initial stream, re-enumerates with labels,
 *    and switches automatically if the browser picked Ultra-Wide instead of the Regular 1x / Front sensor.
 * 3. On logical multi-camera devices with zoom < 1.0x, clamps zoom to 1.0x so default framing is never fisheye.
 */
export async function openManagedCameraStream(params: {
  deviceId: string | null;
  preferredFacing: 'environment' | 'user';
  resolutionPreset: CameraResolutionPreset;
  targetFps: number;
}): Promise<ManagedCameraResult> {
  const { deviceId, preferredFacing, resolutionPreset, targetFps } = params;

  let devices = await enumerateClassifiedCameras();
  const hasLabels = devices.some((d) => d.rawLabel.length > 0);
  let targetDeviceId = deviceId;

  if (!targetDeviceId && hasLabels) {
    targetDeviceId = pickPreferredCamera(devices, preferredFacing)?.deviceId ?? null;
  }

  let stream = await openVideoStreamWithFallback(
    targetDeviceId,
    preferredFacing,
    resolutionPreset,
    targetFps,
  );

  // Stage 2: labels are now readable post-permission — verify we didn't land on Ultra-Wide
  if (!hasLabels) {
    devices = await enumerateClassifiedCameras();
    const activeTrack = stream.getVideoTracks()[0];
    const activeDevId = activeTrack?.getSettings?.().deviceId;
    const preferred = pickPreferredCamera(devices, preferredFacing);

    if (!deviceId && preferred && activeDevId && preferred.deviceId !== activeDevId) {
      try {
        const replacement = await openVideoStreamWithFallback(
          preferred.deviceId,
          preferredFacing,
          resolutionPreset,
          targetFps,
        );
        stream.getTracks().forEach((t) => t.stop());
        stream = replacement;
      } catch {
        // Keep initial stream if switching failed
      }
    }
  } else {
    devices = await enumerateClassifiedCameras();
  }

  const track = stream.getVideoTracks()[0];
  const activeTrackDeviceId = track?.getSettings?.().deviceId;
  const activeOption =
    devices.find((d) => d.deviceId === activeTrackDeviceId) ??
    (targetDeviceId ? devices.find((d) => d.deviceId === targetDeviceId) : null) ??
    pickPreferredCamera(devices, preferredFacing);

  let info = track
    ? extractTrackCapabilities(track)
    : {
        caps: createEmptyCapabilitiesSummary(),
        currentZoom: 1,
        currentExposureComp: 0,
        currentFocusDistance: 0,
      };

  // Anti-fisheye clamp: logical multi-lens sensors sometimes open at 0.5x/0.6x
  if (
    track &&
    activeOption?.lensCategory === 'regular' &&
    info.caps.supportsHardwareZoom &&
    info.currentZoom < 1.0 &&
    info.caps.maxZoom >= 1.0
  ) {
    const applied = await applyTrackConstraintSafe(track, { zoom: 1.0 });
    if (applied) {
      info = extractTrackCapabilities(track);
      info.currentZoom = 1.0;
    }
  }

  const rawFps = track?.getSettings?.().frameRate;
  const negotiatedFps =
    typeof rawFps === 'number' && rawFps >= 15 ? Math.round(rawFps) : Math.min(60, targetFps);

  return {
    stream,
    devices,
    activeOption,
    caps: info.caps,
    currentZoom: info.currentZoom,
    currentExposureComp: info.currentExposureComp,
    currentFocusDistance: info.currentFocusDistance,
    negotiatedFps,
  };
}

async function measureStreamDeliveredFps(
  videoEl: HTMLVideoElement | null,
  stream: MediaStream,
  durationMs = 380,
): Promise<number> {
  const track = stream.getVideoTracks()[0];
  const reportedFps = Math.round(track?.getSettings?.().frameRate ?? 0);
  if (!videoEl) return reportedFps || 30;

  try {
    videoEl.srcObject = stream;
    await videoEl.play();
  } catch {
    return reportedFps || 30;
  }

  const rvfcVideo = videoEl as HTMLVideoElement & {
    requestVideoFrameCallback?: (
      cb: (now: DOMHighResTimeStamp, meta: VideoFrameCallbackMetadata) => void,
    ) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  };

  if (typeof rvfcVideo.requestVideoFrameCallback !== 'function') {
    return reportedFps || 30;
  }

  return await new Promise<number>((resolve) => {
    let handle = 0;
    let firstMediaSec = -1;
    let lastMediaSec = -1;
    let frameCount = 0;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      if (handle && typeof rvfcVideo.cancelVideoFrameCallback === 'function') {
        rvfcVideo.cancelVideoFrameCallback(handle);
      }
      if (frameCount >= 4 && lastMediaSec > firstMediaSec) {
        const measured = Math.round((frameCount - 1) / (lastMediaSec - firstMediaSec));
        resolve(Math.max(15, Math.min(240, measured)));
      } else {
        resolve(reportedFps || 30);
      }
    };

    const timer = window.setTimeout(finish, durationMs);
    const onFrame = (_now: DOMHighResTimeStamp, meta: VideoFrameCallbackMetadata) => {
      if (done) return;
      if (firstMediaSec < 0) firstMediaSec = meta.mediaTime;
      lastMediaSec = meta.mediaTime;
      frameCount++;
      handle = rvfcVideo.requestVideoFrameCallback!(onFrame);
    };

    handle = rvfcVideo.requestVideoFrameCallback(onFrame);
  });
}

export interface HighFpsProbeResult {
  stream: MediaStream;
  resolutionPreset: CameraResolutionPreset;
  measuredFps: number;
  note: string;
}

/**
 * Tests candidate HFR resolution/FPS combinations on the selected lens and returns
 * the highest actually delivered frame-rate stream.
 */
export async function probeBestHighFpsForDevice(params: {
  deviceId: string | null;
  preferredFacing: 'environment' | 'user';
  videoEl: HTMLVideoElement | null;
}): Promise<HighFpsProbeResult> {
  const candidates: { preset: CameraResolutionPreset; fps: number }[] = [
    { preset: '720p', fps: 120 },
    { preset: '720p', fps: 60 },
    { preset: '480p', fps: 120 },
    { preset: '1080p', fps: 60 },
    { preset: '720p', fps: 30 },
  ];

  let bestStream: MediaStream | null = null;
  let bestPreset: CameraResolutionPreset = '720p';
  let bestFps = 0;

  for (const cand of candidates) {
    let testStream: MediaStream | null = null;
    try {
      testStream = await openVideoStreamWithFallback(
        params.deviceId,
        params.preferredFacing,
        cand.preset,
        cand.fps,
      );
      const delivered = await measureStreamDeliveredFps(params.videoEl, testStream, 380);
      const isBetter =
        !bestStream ||
        delivered > bestFps + 4 ||
        (Math.abs(delivered - bestFps) <= 4 &&
          cand.preset === '720p' &&
          bestPreset === '480p');

      if (isBetter) {
        bestStream?.getTracks().forEach((t) => t.stop());
        bestStream = testStream;
        bestPreset = cand.preset;
        bestFps = delivered;
      } else {
        testStream.getTracks().forEach((t) => t.stop());
      }

      // Stop early once true high-speed (>=100fps) is confirmed
      if (bestFps >= 100) break;
    } catch {
      testStream?.getTracks().forEach((t) => t.stop());
    }
  }

  if (!bestStream) {
    throw new Error('Could not open any video mode for frame-rate probing.');
  }

  const note =
    bestFps >= 100
      ? `Locked ${bestPreset} @ ~${bestFps} fps live high-speed capture.`
      : bestFps >= 50
        ? `Browser peaked at ${bestPreset} @ ~${bestFps} fps live. Use Import Slow-Mo for native 120/240 fps clips.`
        : `Browser capped live camera at ${bestPreset} @ ~${bestFps} fps. Bright light + Fast Shutter helps reduce blur, or use Import Slow-Mo for 120/240 fps.`;

  return {
    stream: bestStream,
    resolutionPreset: bestPreset,
    measuredFps: bestFps,
    note,
  };
}
