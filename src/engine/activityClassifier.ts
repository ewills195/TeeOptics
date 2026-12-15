import type { ActivityClassification } from '../types/baseball';

export interface OpticalFrameObservation {
  timestampMs: number;
  /** True when a stationary bright baseball-sized object sits on the tee ROI */
  teeBallPresent: boolean;
  /** Normalized optical motion energy directly at the tee ROI (0..1) */
  teeMotionEnergy: number;
  /** Normalized optical motion energy in the batter's stance box (0..1) */
  batterBoxMotionEnergy: number;
  /** Estimated barrel candidate speed entering the hitting zone (mph equivalent) */
  barrelSpeedMph: number;
  /** Detected ball forward departure velocity immediately exiting the tee ROI (mph equivalent) */
  ballExitSpeedMph: number;
  /** Whether ball moved consistently in the expected forward launch direction */
  forwardBallTrajectory: boolean;
  /** Optional confidence (0..1) of an aligned forward motion-blur ball streak */
  ballStreakConfidence?: number;
}

export interface ClassifierDecision {
  state: ActivityClassification;
  eventTriggered: boolean;
  acceptedSwing: boolean;
  label: string;
  detail: string;
  /** Remaining post-hit lockout time in ms (0 when not in lockout) */
  cooldownRemainingMs?: number;
}

/**
 * Finite-state optical activity classifier for baseball tee hitting.
 * Separates genuine tee swings from:
 *  - Setting a baseball on the tee (hand enters tee ROI, ball transitions absent -> present, low velocity)
 *  - Getting into stance / practice waggles (batter box motion while ball remains stationary on tee)
 *  - Practice swings / check swings (bat moves quickly but ball never departs tee ballistically)
 * Enforces a 2.8-second post-hit lockout while a swing is analyzed and requires the tee ROI
 * to stabilize before re-arming.
 */
export class TeeActivityClassifier {
  private ballReadyFrames = 0;
  private absentFrames = 0;
  private settingBallActive = false;
  private stanceMotionFrames = 0;
  private lastSwingTimestampMs = -10000;
  private lastNonSwingEventMs = -10000;
  private peakRecentBarrelMph = 0;
  private peakBarrelTimestampMs = -10000;

  /** Post-hit lockout (2.8s) so follow-through / vibrating tee never double-triggers */
  private readonly swingCooldownMs: number;
  /** Minimum consecutive calm frames ball must rest on tee before armed */
  private readonly minArmedFrames = 4;

  constructor(swingCooldownMs = 2800) {
    this.swingCooldownMs = swingCooldownMs;
  }

  public reset(): void {
    this.ballReadyFrames = 0;
    this.absentFrames = 0;
    this.settingBallActive = false;
    this.stanceMotionFrames = 0;
    this.lastSwingTimestampMs = -10000;
    this.lastNonSwingEventMs = -10000;
    this.peakRecentBarrelMph = 0;
    this.peakBarrelTimestampMs = -10000;
  }

  public isArmed(): boolean {
    return this.ballReadyFrames >= this.minArmedFrames;
  }

  public getCooldownRemainingMs(timestampMs: number): number {
    const elapsed = timestampMs - this.lastSwingTimestampMs;
    return elapsed < this.swingCooldownMs ? Math.max(0, Math.round(this.swingCooldownMs - elapsed)) : 0;
  }

  public processFrame(obs: OpticalFrameObservation): ClassifierDecision {
    const cooldownRemainingMs = this.getCooldownRemainingMs(obs.timestampMs);
    const inCooldown = cooldownRemainingMs > 0;

    // During post-hit lockout, do not arm or trigger new swings while clip finalizes
    if (inCooldown) {
      this.ballReadyFrames = 0;
      this.stanceMotionFrames = 0;
      return {
        state: 'idle',
        eventTriggered: false,
        acceptedSwing: false,
        label: `Analyzing swing (${(cooldownRemainingMs / 1000).toFixed(1)}s lockout)`,
        detail: 'Post-hit lockout active to prevent follow-through re-triggers.',
        cooldownRemainingMs,
      };
    }

    // Track recent barrel acceleration within a 240ms pre-contact window
    if (
      obs.barrelSpeedMph > this.peakRecentBarrelMph ||
      obs.timestampMs - this.peakBarrelTimestampMs > 240
    ) {
      if (obs.barrelSpeedMph >= 26) {
        this.peakRecentBarrelMph = obs.barrelSpeedMph;
        this.peakBarrelTimestampMs = obs.timestampMs;
      } else if (obs.timestampMs - this.peakBarrelTimestampMs > 240) {
        this.peakRecentBarrelMph = 0;
      }
    }

    // 1. Detect ball placement ("Setting ball on tee")
    if (!this.isArmed() && obs.teeMotionEnergy > 0.09 && obs.barrelSpeedMph < 24) {
      this.settingBallActive = true;
    }

    if (obs.teeBallPresent) {
      this.absentFrames = 0;
      // Only advance arming once the tee cup settles (prevents hand-in-ROI premature arming)
      if (this.isArmed() || obs.teeMotionEnergy < 0.25) {
        this.ballReadyFrames++;
      }

      // Transition from placing hand -> stationary ball on tee
      if (this.settingBallActive && this.ballReadyFrames === this.minArmedFrames) {
        this.settingBallActive = false;
        this.lastNonSwingEventMs = obs.timestampMs;
        return {
          state: 'setting_ball',
          eventTriggered: true,
          acceptedSwing: false,
          label: 'Ball placed on tee',
          detail: 'Low-velocity hand placement detected at tee cup. System armed for swing.',
          cooldownRemainingMs: 0,
        };
      }

      // 2. While ball stays stationary on tee, detect practice swings vs stance waggles
      if (this.isArmed()) {
        if (obs.barrelSpeedMph >= 38 && obs.teeMotionEnergy < 0.2) {
          if (obs.timestampMs - this.lastNonSwingEventMs > 1200) {
            this.lastNonSwingEventMs = obs.timestampMs;
            return {
              state: 'practice_swing',
              eventTriggered: true,
              acceptedSwing: false,
              label: 'Practice swing ignored',
              detail: `Bat passed through zone (${Math.round(obs.barrelSpeedMph)} mph) without ball departure.`,
              cooldownRemainingMs: 0,
            };
          }
          return {
            state: 'practice_swing',
            eventTriggered: false,
            acceptedSwing: false,
            label: 'Practice swing',
            detail: 'Ball remains stationary on tee.',
            cooldownRemainingMs: 0,
          };
        }

        if (obs.batterBoxMotionEnergy > 0.14 && obs.barrelSpeedMph < 28) {
          this.stanceMotionFrames++;
          if (this.stanceMotionFrames >= 8 && obs.timestampMs - this.lastNonSwingEventMs > 1500) {
            this.lastNonSwingEventMs = obs.timestampMs;
            this.stanceMotionFrames = 0;
            return {
              state: 'getting_set',
              eventTriggered: true,
              acceptedSwing: false,
              label: 'Stance setup ignored',
              detail: 'Batter box movement / waggle detected while baseball remained still on tee.',
              cooldownRemainingMs: 0,
            };
          }
          return {
            state: 'getting_set',
            eventTriggered: false,
            acceptedSwing: false,
            label: 'Getting set',
            detail: 'Waiting for barrel acceleration into contact zone.',
            cooldownRemainingMs: 0,
          };
        } else {
          this.stanceMotionFrames = Math.max(0, this.stanceMotionFrames - 1);
        }

        return {
          state: 'ball_ready',
          eventTriggered: false,
          acceptedSwing: false,
          label: 'Tee armed',
          detail: 'Baseball locked on tee cup. Ready for swing.',
          cooldownRemainingMs: 0,
        };
      }

      return {
        state: this.settingBallActive ? 'setting_ball' : 'idle',
        eventTriggered: false,
        acceptedSwing: false,
        label: this.settingBallActive ? 'Setting ball' : 'Stabilizing tee',
        detail: 'Confirming stationary baseball on tee.',
        cooldownRemainingMs: 0,
      };
    }

    // 3. Ball is NOT currently present on tee cup
    const wasArmed = this.isArmed();
    this.absentFrames++;

    const hasBarrelTrigger = this.peakRecentBarrelMph >= 28 || obs.barrelSpeedMph >= 28;
    const hasHighConfidenceStreak = (obs.ballStreakConfidence ?? 0) >= 0.62;

    // Check for genuine high-velocity swing + ballistic departure (centroid or streak)
    if (
      wasArmed &&
      obs.forwardBallTrajectory &&
      obs.ballExitSpeedMph >= 28 &&
      (hasBarrelTrigger || (hasHighConfidenceStreak && obs.teeMotionEnergy >= 0.14))
    ) {
      this.lastSwingTimestampMs = obs.timestampMs;
      this.ballReadyFrames = 0;
      this.stanceMotionFrames = 0;
      this.settingBallActive = false;
      const peakBat = Math.max(this.peakRecentBarrelMph, obs.barrelSpeedMph);
      this.peakRecentBarrelMph = 0;

      return {
        state: 'swing_detected',
        eventTriggered: true,
        acceptedSwing: true,
        label: 'Swing captured',
        detail: `Verified contact: barrel ${Math.round(peakBat)} mph, ball departure ${Math.round(obs.ballExitSpeedMph)} mph.`,
        cooldownRemainingMs: this.swingCooldownMs,
      };
    }

    // Ball disappeared slowly (e.g. player picked ball off tee or knocked it adjusting height)
    if (wasArmed && this.absentFrames >= 3 && obs.ballExitSpeedMph < 22) {
      this.ballReadyFrames = 0;
      if (obs.timestampMs - this.lastNonSwingEventMs > 1200) {
        this.lastNonSwingEventMs = obs.timestampMs;
        return {
          state: 'setting_ball',
          eventTriggered: true,
          acceptedSwing: false,
          label: 'Ball adjustment ignored',
          detail: 'Ball removed or bumped off tee below swing speed threshold.',
          cooldownRemainingMs: 0,
        };
      }
    }

    if (this.absentFrames >= 4) {
      this.ballReadyFrames = 0;
    }

    return {
      state: this.settingBallActive ? 'setting_ball' : 'idle',
      eventTriggered: false,
      acceptedSwing: false,
      label: this.settingBallActive ? 'Setting ball on tee' : 'Waiting for ball',
      detail: 'Place baseball on the calibrated tee reticle to arm capture.',
      cooldownRemainingMs: 0,
    };
  }
}
