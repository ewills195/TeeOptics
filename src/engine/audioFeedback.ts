import type { MeasurementConfidence } from '../types/baseball';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    if (!sharedAudioCtx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      sharedAudioCtx = new AudioCtor();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function playTone(
  ctx: AudioContext,
  freqHz: number,
  startOffsetSec: number,
  durationSec: number,
  gainPeak: number,
  type: OscillatorType = 'sine',
): void {
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freqHz, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

/**
 * Plays a crisp, subtle two-note chime when the tee transitions to ARMED (READY — SWING!).
 */
export function playReadyChime(muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    playTone(ctx, 880, 0, 0.09, 0.07, 'sine');
    playTone(ctx, 1174.66, 0.075, 0.14, 0.08, 'triangle');
  } catch {
    // Ignore audio context restrictions gracefully
  }
}

/**
 * Plays a bright celebratory triad chime when a batter hits a new Personal Record.
 */
export function playPrChime(muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    playTone(ctx, 523.25, 0, 0.13, 0.09, 'triangle');
    playTone(ctx, 659.25, 0.09, 0.14, 0.09, 'triangle');
    playTone(ctx, 783.99, 0.18, 0.16, 0.1, 'triangle');
    playTone(ctx, 1046.5, 0.27, 0.28, 0.11, 'sine');
  } catch {
    // Ignore audio context restrictions gracefully
  }
}

export function cancelSpeech(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore speech synthesis errors
  }
}

/**
 * Announces swing metrics via Web Speech API (gracefully no-ops when unsupported or muted).
 */
export function speakSwingAnnouncement(opts: {
  exitVelocityMph: number;
  launchAngleDeg: number;
  battedBallType: string;
  isPersonalRecord: boolean;
  confidence?: MeasurementConfidence;
  muted: boolean;
}): void {
  if (opts.muted) return;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

  try {
    const synth = window.speechSynthesis;
    synth.cancel();

    let text: string;
    if (opts.exitVelocityMph <= 0 || opts.confidence === 'unmeasured') {
      text = 'Swing captured. Check camera alignment.';
    } else {
      const ev = Math.round(opts.exitVelocityMph);
      const la = Math.round(opts.launchAngleDeg);
      const bbType = opts.battedBallType.toLowerCase();
      if (opts.isPersonalRecord) {
        text = `New personal record! ${ev} miles per hour, ${la} degrees, ${bbType}!`;
      } else {
        text = `${ev} miles per hour, ${la} degrees, ${bbType}!`;
      }
      if (opts.confidence === 'low') {
        text += ' Low tracking confidence.';
      }
    }

    const utt = new SpeechSynthesisUtterance(text);
    utt.rate = 1.06;
    utt.pitch = opts.isPersonalRecord ? 1.08 : 1.0;
    utt.volume = 0.95;
    synth.speak(utt);
  } catch {
    // Ignore speech synthesis errors on restricted browsers
  }
}

/**
 * Announces the next batter in Auto-Rotate mode. Queues smoothly behind swing callout
 * when `queueAfterCurrent` is true so neither announcement is cut off.
 */
export function speakUpNext(playerName: string, muted: boolean, queueAfterCurrent = true): void {
  if (muted || !playerName) return;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

  try {
    const synth = window.speechSynthesis;
    if (!queueAfterCurrent) {
      synth.cancel();
    }
    const shortName = playerName.trim().split(/\s+/)[0] || playerName;
    const utt = new SpeechSynthesisUtterance(`Up next: ${shortName}.`);
    utt.rate = 1.04;
    utt.pitch = 1.02;
    utt.volume = 0.95;
    synth.speak(utt);
  } catch {
    // Ignore speech synthesis errors
  }
}
