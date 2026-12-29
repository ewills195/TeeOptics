import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCameraDevices,
  computeVideoCropRect,
  estimateCameraPpm,
  estimateEffectiveHorizontalFovDeg,
  pickPreferredCamera,
} from './cameraController';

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
