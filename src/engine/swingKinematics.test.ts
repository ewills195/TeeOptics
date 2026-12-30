import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BAT_LENGTH_M,
  computeSwingPose,
  frameIndexToSwingProgress,
  getSwingPhase,
  SWING_PHASES,
  swingProgressToFrameIndex,
  type Vec3,
} from './swingKinematics';
import { simulateBallFlightRK4 } from './physics';
import { getSwingPresetsForAgeGroup } from './syntheticCage';

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

test('SWING_PHASES partitions [0, 1] across all 6 rotational phases', () => {
  assert.deepEqual(
    SWING_PHASES.map((p) => p.label),
    ['Load', 'Stride', 'Slot', 'Contact', 'Extension', 'Finish'],
  );
  assert.equal(getSwingPhase(0.08).id, 'load');
  assert.equal(getSwingPhase(0.3).id, 'stride');
  assert.equal(getSwingPhase(0.44).id, 'slot');
  assert.equal(getSwingPhase(0.5).id, 'contact');
  assert.equal(getSwingPhase(0.6).id, 'extension');
  assert.equal(getSwingPhase(0.86).id, 'finish');
});

test('hip-before-shoulders X-factor separation peaks clearly during stride', () => {
  const poseStride = computeSwingPose({
    t: 0.34,
    action: 'swing',
    handedness: 'R',
    launchDirection: 'right',
    attackAngleDeg: 10.5,
  });
  assert.ok(
    poseStride.xFactorDeg >= 25,
    `Expected hip-shoulder X-factor >= 25 deg at stride (t=0.34), got ${poseStride.xFactorDeg}`,
  );
  assert.ok(
    poseStride.pelvisYawDeg > poseStride.chestYawDeg,
    'Pelvis must rotate open before chest/shoulders',
  );
});

test('zero overhead wood-chopping across grounder, line drive, and fly ball for both directions', () => {
  const configs = [
    { attack: -3.5, la: 3.8, label: 'grounder' },
    { attack: 10.5, la: 16.5, label: 'line drive' },
    { attack: 16.2, la: 30.2, label: 'fly ball' },
  ];

  for (const dir of ['right', 'left'] as const) {
    const dirX = dir === 'right' ? 1 : -1;
    const hand = dir === 'right' ? 'R' : 'L';

    for (const cfg of configs) {
      // Check Slot window (0.42..0.46): barrel MUST drop behind back shoulder (in X-back and Z-behind)
      // and NEVER pass overhead at -90 deg (vertical straight up) in the 2D XY side view.
      for (let i = 0; i <= 40; i++) {
        const t = i / 40;
        const pose = computeSwingPose({
          t,
          action: 'swing',
          handedness: hand,
          launchDirection: dir,
          attackAngleDeg: cfg.attack,
          launchAngleDeg: cfg.la,
        });

        // Bat length must stay strictly constant across the entire swing
        const len = dist3(pose.joints.batKnob, pose.joints.batTip);
        assert.ok(
          Math.abs(len - BAT_LENGTH_M) < 0.002,
          `${dir} ${cfg.label} t=${t.toFixed(2)}: expected bat length ${BAT_LENGTH_M}, got ${len}`,
        );

        // During Launch & Slot (0.38..0.49), bat must NOT point straight overhead (+Y) or straight down (-Y)
        if (t >= 0.38 && t <= 0.49) {
          const dx = (pose.joints.batTip.x - pose.joints.batKnob.x) * dirX;
          const dy = pose.joints.batTip.y - pose.joints.batKnob.y;
          const elevDeg = (Math.atan2(dy, Math.hypot(dx, pose.joints.batTip.z - pose.joints.batKnob.z)) * 180) / Math.PI;
          assert.ok(
            Math.abs(elevDeg) < 62,
            `${dir} ${cfg.label} t=${t.toFixed(2)}: bat too vertical (${elevDeg.toFixed(1)}°) — wood-chopping detected!`,
          );
        }

        // At Slot (0.44), barrel drops behind rear shoulder in Z-depth and behind hands in X
        if (Math.abs(t - 0.44) < 0.005) {
          const relX = (pose.joints.batTip.x - pose.joints.batKnob.x) * dirX;
          const relZ = (pose.joints.batTip.z - pose.joints.batKnob.z) * pose.dirZ;
          assert.ok(
            relX < -0.25,
            `${dir} ${cfg.label} slot: expected barrel behind knob in X, got relX=${relX.toFixed(3)}`,
          );
          assert.ok(
            relZ < 0.0,
            `${dir} ${cfg.label} slot: expected barrel behind shoulder in Z, got relZ=${relZ.toFixed(3)}`,
          );
        }

        // At Contact (0.50), sweet spot meets tee ball EXACTLY
        if (Math.abs(t - 0.5) < 0.002) {
          const contactErr = dist3(pose.joints.batSweetSpot, pose.teeBallPos);
          assert.ok(
            contactErr < 0.01,
            `${dir} ${cfg.label} contact: expected sweetSpot on tee ball (<0.01m), got ${contactErr.toFixed(4)}m`,
          );
        }
      }
    }
  }
});

test('lateral side-bend visibly increases from grounder to line drive to fly ball', () => {
  const grounder = computeSwingPose({
    t: 0.5,
    action: 'swing',
    handedness: 'R',
    launchDirection: 'right',
    attackAngleDeg: -3.5,
  });
  const lineDrive = computeSwingPose({
    t: 0.5,
    action: 'swing',
    handedness: 'R',
    launchDirection: 'right',
    attackAngleDeg: 10.5,
  });
  const flyBall = computeSwingPose({
    t: 0.5,
    action: 'swing',
    handedness: 'R',
    launchDirection: 'right',
    attackAngleDeg: 16.2,
  });

  assert.ok(
    grounder.sideBendDeg < lineDrive.sideBendDeg && lineDrive.sideBendDeg < flyBall.sideBendDeg,
    `Expected sideBend grounder < lineDrive < flyBall, got ${grounder.sideBendDeg}, ${lineDrive.sideBendDeg}, ${flyBall.sideBendDeg}`,
  );
  assert.ok(grounder.sideBendDeg >= 14 && flyBall.sideBendDeg <= 30);
});

test('simulateBallFlightRK4 produces realistic aerodynamic carry from tee height', () => {
  const pts = simulateBallFlightRK4({
    exitVelocityMph: 95,
    launchAngleDeg: 26,
    startHeightM: 0.95,
    maxDurationSec: 6.5,
    dt: 0.01,
  });
  assert.ok(pts.length > 100);
  assert.ok(Math.abs(pts[0].y - 0.95) < 0.01);
  const carryFt = pts[pts.length - 1].x * 3.28084;
  assert.ok(carryFt > 335 && carryFt < 415, `Expected realistic RK4 carry 335-415ft, got ${carryFt.toFixed(1)}ft`);
});

test('frameIndexToSwingProgress maps contact frame exactly to 0.50 and round-trips cleanly', () => {
  assert.equal(frameIndexToSwingProgress(0, 13, 26), 0);
  assert.equal(frameIndexToSwingProgress(13, 13, 26), 0.5);
  assert.equal(frameIndexToSwingProgress(25, 13, 26), 1);
  assert.equal(swingProgressToFrameIndex(0.5, 13, 26), 13);
  assert.equal(swingProgressToFrameIndex(0, 13, 26), 0);
  assert.equal(swingProgressToFrameIndex(1, 13, 26), 25);
});

test('getSwingPresetsForAgeGroup scales youth velocities realistically below adult defaults', () => {
  const youth = getSwingPresetsForAgeGroup('Youth (10-12U)');
  const adult = getSwingPresetsForAgeGroup('Adult / Pro');
  assert.ok(youth.swing_line_drive.targetBatSpeedMph < adult.swing_line_drive.targetBatSpeedMph * 0.75);
  assert.ok(youth.swing_line_drive.targetExitVeloMph < adult.swing_line_drive.targetExitVeloMph * 0.75);
  assert.equal(youth.swing_line_drive.launchAngleDeg, adult.swing_line_drive.launchAngleDeg);
});
