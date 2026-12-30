import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachVideoFrameLoop,
  calibrateScaleFromBallDiameter,
  calibrateScaleFromTwoPoints,
  classifyCameraDevices,
  computeVideoCropRect,
  estimateCameraPpm,
  estimateEffectiveHorizontalFovDeg,
  extractExactVideoFrameTimestampMs,
  lockCameraCaptureControls,
  pickPreferredCamera,
  reconcileScaleCalibration,
  scoreCameraStreamMode,
} from './cameraController';
import { REGULATION_BASEBALL_DIAMETER_M } from './physics';

test('classifyCameraDevices ranks Android Camera2 1x rear ahead of aux/ultra-wide and front', () => {
  const options = classifyCameraDevices([
    { deviceId: 'cam-front', groupId: 'g1', kind: 'videoinput', label: 'camera2 1, facing front' },
    { deviceId: 'cam-ultra', groupId: 'g2', kind: 'videoinput', label: 'camera2 2, facing back' },
    { deviceId: 'cam-main', groupId: 'g3', kind: 'videoinput', label: 'camera2 0, facing back' },
    { deviceId: 'mic-1', groupId: 'g4', kind: 'audioinput', label: 'Microphone' },
  ]);

  assert.equal(options.length, 3);
  assert.equal(options[0].deviceId, 'cam-main');
  assert.equal(options[0].lensCategory, 'regular');
  assert.equal(options[0].shortBadge, '1x Rear');

  const rearPreferred = pickPreferredCamera(options, 'environment');
  assert.equal(rearPreferred?.deviceId, 'cam-main');

  const frontPreferred = pickPreferredCamera(options, 'user');
  assert.equal(frontPreferred?.deviceId, 'cam-front');
  assert.equal(frontPreferred?.lensCategory, 'front');
  assert.equal(frontPreferred?.friendlyLabel, 'Front (Selfie)');

  const auxRear = options.find((o) => o.deviceId === 'cam-ultra');
  assert.equal(auxRear?.lensCategory, 'auxiliary');
  assert.ok(auxRear && auxRear.sortOrder > options[0].sortOrder);
});

test('classifyCameraDevices handles iOS Safari multi-lens labels and avoids ultra-wide default', () => {
  const options = classifyCameraDevices([
    { deviceId: 'ios-uw', groupId: 'g1', kind: 'videoinput', label: 'Back Ultra Wide Camera' },
    { deviceId: 'ios-triple', groupId: 'g2', kind: 'videoinput', label: 'Back Triple Camera' },
    { deviceId: 'ios-main', groupId: 'g3', kind: 'videoinput', label: 'Back Camera' },
    { deviceId: 'ios-tele', groupId: 'g4', kind: 'videoinput', label: 'Back Telephoto Camera' },
    { deviceId: 'ios-front', groupId: 'g5', kind: 'videoinput', label: 'Front Camera' },
  ]);

  assert.equal(pickPreferredCamera(options, 'environment')?.deviceId, 'ios-main');
  assert.equal(pickPreferredCamera(options, 'user')?.deviceId, 'ios-front');

  const uw = options.find((o) => o.deviceId === 'ios-uw');
  const tele = options.find((o) => o.deviceId === 'ios-tele');
  const multi = options.find((o) => o.deviceId === 'ios-triple');
  assert.equal(uw?.lensCategory, 'ultrawide');
  assert.equal(uw?.estimatedHorizontalFovDeg, 104);
  assert.equal(tele?.lensCategory, 'telephoto');
  assert.equal(tele?.estimatedHorizontalFovDeg, 36);
  assert.equal(multi?.lensCategory, 'auxiliary');
});

test('pickPreferredCamera falls back cleanly for multi-only or front-only devices', () => {
  const multiOnly = classifyCameraDevices([
    { deviceId: 'm1', groupId: 'g1', kind: 'videoinput', label: 'Back Dual Wide Camera' },
    { deviceId: 'f1', groupId: 'g2', kind: 'videoinput', label: 'Front TrueDepth Camera' },
  ]);
  assert.equal(pickPreferredCamera(multiOnly, 'environment')?.deviceId, 'm1');
  assert.equal(pickPreferredCamera(multiOnly, 'user')?.deviceId, 'f1');

  const frontOnly = classifyCameraDevices([
    { deviceId: 'f-only', groupId: 'g1', kind: 'videoinput', label: 'Front Camera' },
  ]);
  assert.equal(pickPreferredCamera(frontOnly, 'environment')?.deviceId, 'f-only');
  assert.equal(pickPreferredCamera([], 'environment'), null);
});

test('computeVideoCropRect preserves aspect ratio for 16:9, 9:16 portrait, and 4:3 feeds', () => {
  const native16x9 = computeVideoCropRect(1280, 720, 16 / 9, 1, 0, 0);
  assert.equal(native16x9.aspectCropped, false);
  assert.equal(native16x9.sx, 0);
  assert.equal(native16x9.sy, 0);
  assert.equal(native16x9.sw, 1280);
  assert.equal(native16x9.sh, 720);

  // 9:16 portrait feed -> center 16:9 slice (720x405), zero horizontal stretch
  const portrait = computeVideoCropRect(720, 1280, 16 / 9, 1, 0, 0);
  assert.equal(portrait.aspectCropped, true);
  assert.equal(portrait.sw, 720);
  assert.equal(portrait.sh, 405);
  assert.equal(portrait.sx, 0);
  assert.equal(portrait.sy, (1280 - 405) / 2);

  // 4:3 sensor -> center 16:9 slice (1440x810)
  const fourByThree = computeVideoCropRect(1440, 1080, 16 / 9, 1, 0, 0);
  assert.equal(fourByThree.aspectCropped, true);
  assert.equal(fourByThree.sw, 1440);
  assert.equal(fourByThree.sh, 810);
  assert.equal(fourByThree.sy, (1080 - 810) / 2);

  const zero = computeVideoCropRect(0, 0, 16 / 9);
  assert.equal(zero.sw, 0);
  assert.equal(zero.sh, 0);
  assert.equal(zero.aspectCropped, false);
});

test('computeVideoCropRect applies software zoom and clamps pan safely within bounds', () => {
  const zoomed = computeVideoCropRect(1280, 720, 16 / 9, 2, 0, 0);
  assert.equal(zoomed.sw, 640);
  assert.equal(zoomed.sh, 360);
  assert.equal(zoomed.sx, 320);
  assert.equal(zoomed.sy, 180);

  const panMin = computeVideoCropRect(1280, 720, 16 / 9, 2, -5, -5);
  assert.equal(panMin.sx, 0);
  assert.equal(panMin.sy, 0);

  const panMax = computeVideoCropRect(1280, 720, 16 / 9, 2, 5, 5);
  assert.equal(panMax.sx, 640);
  assert.equal(panMax.sy, 360);
});

test('estimateEffectiveHorizontalFovDeg and estimateCameraPpm scale with lens FOV and zoom', () => {
  const distM = 2.6;
  const ppmUltra = estimateCameraPpm(distM, 104, 1, 1, 640);
  const ppmRegular = estimateCameraPpm(distM, 66, 1, 1, 640);
  const ppmTele = estimateCameraPpm(distM, 36, 1, 1, 640);

  assert.ok(ppmUltra < ppmRegular, 'ultra-wide should have fewer px/m than regular 1x');
  assert.ok(ppmRegular < ppmTele, 'telephoto should have more px/m than regular 1x');

  const baseFov = estimateEffectiveHorizontalFovDeg(66, 1, 1);
  const zoomedFov = estimateEffectiveHorizontalFovDeg(66, 2, 1.5);
  assert.equal(baseFov, 66);
  assert.ok(zoomedFov < baseFov / 2, '3x combined zoom should cut horizontal FOV by more than half');

  const ppmZoomed = estimateCameraPpm(distM, 66, 2, 1.5, 640);
  assert.ok(
    Math.abs(ppmZoomed / ppmRegular - 3.0) < 0.05,
    `expected ~3x PPM increase for hw=2, sw=1.5, got ${ppmZoomed / ppmRegular}`,
  );
});

test('lockCameraCaptureControls locks exposure, focus, and white balance where supported', async () => {
  const applied: unknown[] = [];
  const mockTrack = {
    getCapabilities: () => ({
      exposureMode: ['continuous', 'manual'],
      focusMode: ['continuous', 'single-shot'],
      whiteBalanceMode: ['continuous', 'manual'],
    }),
    getSettings: () => ({
      exposureTime: 16,
      colorTemperature: 4800,
    }),
    applyConstraints: async (c: unknown) => {
      applied.push(c);
    },
  } as unknown as MediaStreamTrack;

  const res = await lockCameraCaptureControls(mockTrack);
  assert.equal(res.exposureLocked, true);
  assert.equal(res.focusLocked, true);
  assert.equal(res.whiteBalanceLocked, true);
  assert.equal(applied.length, 3);
  assert.deepEqual(res.appliedConstraints, [
    'exposureMode:manual',
    'focusMode:single-shot',
    'whiteBalanceMode:manual',
  ]);

  // Partial support: unsupported WB & failing focus should never throw or break exposure lock
  const partialTrack = {
    getCapabilities: () => ({
      exposureMode: ['manual'],
      focusMode: ['manual'],
    }),
    getSettings: () => ({}),
    applyConstraints: async (c: { advanced?: { focusMode?: string }[] }) => {
      if (c.advanced?.[0]?.focusMode === 'manual') throw new Error('not supported');
    },
  } as unknown as MediaStreamTrack;

  const partial = await lockCameraCaptureControls(partialTrack);
  assert.equal(partial.exposureLocked, true);
  assert.equal(partial.focusLocked, false);
  assert.equal(partial.whiteBalanceLocked, false);
});

test('scoreCameraStreamMode strongly prefers 720p @ 120/60fps over 4K @ 30fps', () => {
  const s720p120 = scoreCameraStreamMode({ width: 1280, height: 720, fps: 120 });
  const s720p60 = scoreCameraStreamMode({ width: 1280, height: 720, fps: 60 });
  const s1080p60 = scoreCameraStreamMode({ width: 1920, height: 1080, fps: 60 });
  const s4k30 = scoreCameraStreamMode({ width: 3840, height: 2160, fps: 30 });

  assert.ok(s720p120 > s720p60);
  assert.ok(s720p60 > s1080p60);
  assert.ok(s720p60 > s4k30);
});

test('extractExactVideoFrameTimestampMs and attachVideoFrameLoop preserve RVFC timing and drop duplicates', () => {
  assert.equal(
    extractExactVideoFrameTimestampMs(
      { captureTime: 1025.4, mediaTime: 0.5, presentationTime: 1040 },
      'camera',
    ),
    1025.4,
  );
  assert.equal(
    extractExactVideoFrameTimestampMs(
      { captureTime: 1025.4, mediaTime: 0.5, presentationTime: 1040 },
      'video',
    ),
    500,
  );

  let nextCb: ((now: DOMHighResTimeStamp, meta: { mediaTime: number; captureTime?: number }) => void) | null = null;
  let canceled = false;
  const mockVideo = {
    readyState: 4,
    paused: false,
    requestVideoFrameCallback: (
      cb: (now: DOMHighResTimeStamp, meta: { mediaTime: number; captureTime?: number }) => void,
    ) => {
      nextCb = cb;
      return 7;
    },
    cancelVideoFrameCallback: (id: number) => {
      if (id === 7) canceled = true;
    },
  } as unknown as HTMLVideoElement;

  const received: number[] = [];
  const detach = attachVideoFrameLoop(
    mockVideo,
    (info) => received.push(info.timestampMs),
    { sourceKind: 'camera' },
  );

  nextCb!(10, { mediaTime: 0.01, captureTime: 100 });
  nextCb!(11, { mediaTime: 0.01, captureTime: 100.1 }); // duplicate frame -> suppressed
  nextCb!(18, { mediaTime: 0.01833, captureTime: 108.33 });
  detach();

  assert.deepEqual(received, [100, 108.33]);
  assert.equal(canceled, true);
});

test('two-point long-span and ball-diameter scale calibration reconcile cleanly', () => {
  // 28" tee stem = 0.7112m. Vertical span of 142.24px on 360px height => 200 px/m.
  const twoPt = calibrateScaleFromTwoPoints({
    p1: { x: 0.45, y: 0.4 },
    p2: { x: 0.45, y: 0.4 + 142.24 / 360 },
    referenceInches: 28,
    label: '28" Tee Stem',
    frameWidthPx: 640,
    frameHeightPx: 360,
  });
  assert.ok(Math.abs(twoPt.pixelsPerMeter - 200) < 0.3, `Expected ~200 px/m, got ${twoPt.pixelsPerMeter}`);
  assert.equal(twoPt.scaleReference.label, '28" Tee Stem');

  const ballPpm = calibrateScaleFromBallDiameter({
    measuredBallDiamPx: REGULATION_BASEBALL_DIAMETER_M * 200 * (480 / 640),
    ballDiameterM: REGULATION_BASEBALL_DIAMETER_M,
    processingWidthPx: 480,
    referenceWidthPx: 640,
  });
  assert.ok(Math.abs(ballPpm - 200) < 0.5, `Expected ~200 px/m, got ${ballPpm}`);

  const agreed = reconcileScaleCalibration({
    twoPointPpm: twoPt.pixelsPerMeter,
    ballDiameterPpm: ballPpm,
    distanceEstimatePpm: 185,
  });
  assert.equal(agreed.method, 'two-point');
  assert.equal(agreed.warning, null);

  const diverged = reconcileScaleCalibration({
    twoPointPpm: 200,
    ballDiameterPpm: 245,
    distanceEstimatePpm: 190,
  });
  assert.equal(diverged.method, 'two-point');
  assert.ok(diverged.warning !== null && diverged.warning.includes('disagree'));

  const ballOnly = reconcileScaleCalibration({ ballDiameterPpm: 198, distanceEstimatePpm: 180 });
  assert.equal(ballOnly.method, 'ball-diameter');
  assert.equal(ballOnly.pixelsPerMeter, 198);
});
