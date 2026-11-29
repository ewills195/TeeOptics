export type Handedness = 'RHH' | 'LHH';

export type CameraSourceMode = 'camera' | 'simulator' | 'video';

export type ActivityClassification =
  | 'idle'
  | 'ball_ready'
  | 'setting_ball'
  | 'getting_set'
  | 'practice_swing'
  | 'swing_detected';

export type BattedBallType = 'Ground Ball' | 'Line Drive' | 'Fly Ball' | 'Pop Up';

export interface Point2D {
  x: number; // Normalized 0..1 relative to frame width
  y: number; // Normalized 0..1 relative to frame height
}

export interface CalibrationConfig {
  /** Normalized tee ball position on screen (0..1) */
  teePoint: Point2D;
  /** Distance from tripod camera lens to the tee plane in meters (typically 2.2m - 3.2m) */
  cameraDistanceM: number;
  /** Calibrated pixels per meter at the tee plane (for canonical 640px processing width) */
  pixelsPerMeter: number;
  /** Batter handedness from the perpendicular camera's perspective */
  handedness: Handedness;
  /** Measured or configured camera capture frame rate */
  fps: number;
  /** Whether ball exits to the right (+x) or left (-x) in the camera view */
  launchDirection: 'right' | 'left';
  /** Baseball diameter in meters (regulation = 0.0735m / 2.90 in) */
  ballDiameterM: number;
}

export interface FrameTelemetry {
  frameIndex: number;
  timestampMs: number; // Relative to contact frame (contact = 0ms)
  barrelTip: Point2D | null;
  batKnob: Point2D | null;
  ballPos: Point2D | null;
  instantBatSpeedMph: number | null;
  instantBatAngleDeg: number | null;
  teeEnergy: number;
  batterBoxEnergy: number;
}

export interface CapturedFrame {
  /** JPEG data URL for lightweight in-memory / replay rendering */
  dataUrl: string;
  telemetry: FrameTelemetry;
}

export interface SwingMetrics {
  batSpeedMph: number;
  batSpeedErrorMph: number;
  exitVelocityMph: number;
  exitVelocityErrorMph: number;
  launchAngleDeg: number;
  attackAngleDeg: number; // Bat / club path angle into impact
  smashFactor: number; // EV / Bat Speed (sweet-spot ~ 1.18 - 1.24 off a tee)
  estimatedDistanceFt: number;
  battedBallType: BattedBallType;
  isSweetSpot: boolean;
  contactQualityScore: number; // 0-100 biomechanical efficiency index
  capturedFps: number;
  motionBlurCompensated: boolean;
}

export interface SwingClip {
  id: string;
  swingNumber: number;
  timestampIso: string;
  metrics: SwingMetrics;
  handedness: Handedness;
  launchDirection: 'right' | 'left';
  teePoint: Point2D;
  contactFrameIndex: number;
  frames: CapturedFrame[];
  /** Stored key trajectories even if heavy frame buffers are trimmed for localStorage persistence */
  barrelTrail: Point2D[];
  ballTrail: Point2D[];
  notes?: string;
}

export interface ActivityEvent {
  id: string;
  timestampIso: string;
  classification: ActivityClassification;
  label: string;
  detail: string;
  accepted: boolean;
}

export interface HittingSession {
  id: string;
  profileId: string;
  startedAtIso: string;
  endedAtIso: string | null;
  label: string;
  teeLocation: 'Middle' | 'Inside' | 'Outside' | 'High' | 'Low';
  fps: number;
  swings: SwingClip[];
  ignoredEventsCount: number;
}

export interface PlayerProfile {
  id: string;
  name: string;
  bats: Handedness;
  ageGroup: 'Youth (10-12U)' | 'High School' | 'Collegiate' | 'Adult / Pro';
  batSpec: string; // e.g. '33" / 30 oz BBCOR'
  heightLabel: string; // e.g. `5'11"`
  createdAtIso: string;
}

export interface OverlaySettings {
  showBatPath: boolean;
  showLaunchVector: boolean;
  showAttackAngle: boolean;
  showMetricsHud: boolean;
  showTripodGrid: boolean;
}

export interface SessionSummary {
  swingCount: number;
  avgExitVeloMph: number;
  peakExitVeloMph: number;
  avgBatSpeedMph: number;
  peakBatSpeedMph: number;
  avgLaunchAngleDeg: number;
  avgAttackAngleDeg: number;
  avgSmashFactor: number;
  sweetSpotPct: number;
  exitVeloStdDev: number;
  battedBallCounts: Record<BattedBallType, number>;
  earlyAvgExitVelo: number;
  lateAvgExitVelo: number;
  exitVeloDeltaEarlyToLate: number;
  launchAngleDeltaEarlyToLate: number;
  insights: {
    id: string;
    category: 'strength' | 'trend' | 'adjustment';
    title: string;
    detail: string;
  }[];
}

export interface FrameRateAssessment {
  fps: number;
  frameIntervalMs: number;
  ballTravelPerFrameInchesAt90Mph: number;
  batTravelPerFrameInchesAt75Mph: number;
  expectedVelocityErrorMph: number;
  tierLabel: 'Standard (Blur-Compensated)' | 'Enhanced Mobile' | 'High-Speed Optimal' | 'Broadcast Slow-Mo';
  recommendation: string;
}
