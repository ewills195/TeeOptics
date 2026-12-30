import test from 'node:test';
import assert from 'node:assert/strict';
import type { CapturedFrame } from '../types/baseball';
import {
  estimateFramesBytes,
  MAX_STORED_REGULAR_CLIPS,
  selectClipIdsToPrune,
  type ClipPruneCandidate,
} from './clipStorage';

function makeCandidate(id: string, savedAtMs: number, isFavorite = false): ClipPruneCandidate {
  return { clipId: id, savedAtMs, isFavorite };
}

test('selectClipIdsToPrune keeps newest 30 regular clips and prunes older ones', () => {
  const records: ClipPruneCandidate[] = Array.from({ length: 36 }, (_, i) =>
    makeCandidate(`clip-${i + 1}`, (i + 1) * 1000, false),
  );

  const pruned = selectClipIdsToPrune(records, MAX_STORED_REGULAR_CLIPS);
  assert.equal(MAX_STORED_REGULAR_CLIPS, 30);
  assert.equal(pruned.length, 6);
  // Oldest 6 (clip-1 through clip-6) must be pruned
  assert.deepEqual(
    pruned.sort(),
    ['clip-1', 'clip-2', 'clip-3', 'clip-4', 'clip-5', 'clip-6'],
  );
});

test('selectClipIdsToPrune never prunes older favorites or protectedClipIds', () => {
  const records: ClipPruneCandidate[] = Array.from({ length: 35 }, (_, i) =>
    makeCandidate(`clip-${i + 1}`, (i + 1) * 1000, i === 0 || i === 1),
  );
  const protectedIds = new Set<string>(['clip-3', 'clip-4']);

  const pruned = selectClipIdsToPrune(records, 30, protectedIds);
  // 35 total - 4 protected (clip-1..4) = 31 regular -> only 1 regular clip pruned (clip-5)
  assert.deepEqual(pruned, ['clip-5']);
  assert.equal(pruned.includes('clip-1'), false);
  assert.equal(pruned.includes('clip-2'), false);
  assert.equal(pruned.includes('clip-3'), false);
  assert.equal(pruned.includes('clip-4'), false);
});

test('manual prune (keepNewestRegular = 0) removes all regular clips while keeping every favorite', () => {
  const records: ClipPruneCandidate[] = [
    makeCandidate('old-fav', 1000, true),
    makeCandidate('old-reg', 2000, false),
    makeCandidate('mid-prot', 3000, false),
    makeCandidate('new-reg', 4000, false),
  ];

  const pruned = selectClipIdsToPrune(records, 0, new Set(['mid-prot']));
  assert.deepEqual(pruned.sort(), ['new-reg', 'old-reg']);
});

test('estimateFramesBytes sums dataUrl length and telemetry overhead accurately', () => {
  const frames: CapturedFrame[] = [
    {
      dataUrl: 'a'.repeat(1000),
      telemetry: {
        frameIndex: 0,
        timestampMs: 0,
        barrelTip: null,
        batKnob: null,
        ballPos: null,
        instantBatSpeedMph: null,
        instantBatAngleDeg: null,
        teeEnergy: 0,
        batterBoxEnergy: 0,
      },
    },
    {
      dataUrl: 'b'.repeat(2500),
      telemetry: {
        frameIndex: 1,
        timestampMs: 8,
        barrelTip: null,
        batKnob: null,
        ballPos: null,
        instantBatSpeedMph: null,
        instantBatAngleDeg: null,
        teeEnergy: 0,
        batterBoxEnergy: 0,
      },
    },
  ];

  assert.equal(estimateFramesBytes(frames), 3500 + 2 * 240);
});
