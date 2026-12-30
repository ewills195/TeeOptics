export type Handedness = 'RHH' | 'LHH';

export type ProfileHandedness = 'R' | 'L' | 'S';

export type BallType = 'baseball' | 'softball_11' | 'softball_12';

export type AgeDivision = '6U' | '8U' | '10U' | '12U' | '14U+';

export interface BatSpec {
  lengthIn: number;
  weightOz: number;
}

export interface TargetLaunchAngleRange {
  min: number;
  max: number;
}

export interface PersonalRecords {
  maxExitVelo: number;
  maxBatSpeed: number;
  maxDistance: number;
  bestBarrelStreak: number;
}

export type CageSessionMode = 'free_hit' | 'auto_rotate' | 'derby';

export interface CageModeConfig {
  mode: CageSessionMode;
  participantIds: string[];
  swingsPerTurn: number;
  audioCalloutEnabled: boolean;
  derbyScoring: 'age_fair' | 'raw';
}

export interface UpNextBannerPayload {
  nextProfileId: string;
  nextPlayerName: string;
  nextJerseyNumber: string;
  nextAccentColor: string;
  previousPlayerName?: string;
  swingsCompleted: number;
  swingsPerTurn: number;
  expiresAtMs: number;
}

export interface DerbyStanding {
  profileId: string;
  name: string;
  jerseyNumber: string;
  accentColor: string;
  ageDivision: AgeDivision;
  swingsTaken: number;
  swingsLimit: number;
  barrels: number;
  maxExitVeloMph: number;
  maxDistanceFt: number;
  points: number;
}

export type CameraSourceMode = 'camera' | 'simulator' | 'video';

export type ActivityClassification =
  | 'idle'
  | 'ball_ready'
  | 'setting_ball'
  | 'getting_set'
  | 'practice_swing'
  | 'swing_detected';

export type BattedBallType = 'Ground Ball' | 'Line Drive' | 'Fly Ball' | 'Pop Up';

export type ClipSourceType = 'camera' | 'video' | 'simulator' | 'historical';

export type MeasurementConfidence = 'high' | 'medium' | 'low' | 'unmeasured';

export type BallColorMode = 'white' | 'yellow' | 'auto';

export type SlowMoRateOverride = 'auto' | '1x' | '4x' | '8x';

export interface MeasurementConfidenceDetails {
  level: 'high' | 'medium' | 'low';
  inlierCount: number;
  rmsResidualPx: number;
  reasons: string[];
}

export interface Point2D {
  x: number; // Normalized 0..1 relative to frame width
  y: number; // Normalized 0..1 relative to frame height
}

export interface ScaleCalibrationReference {
  p1: Point2D;
  p2: Point2D;
  referenceInches: number;
  label: string;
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
  /** Ball type preset synced from active player profile */
  ballType?: BallType;
  /** Ball diameter in meters (baseball = 0.0737m, 11" softball = 0.0889m, 12" softball = 0.0965m) */
  ballDiameterM: number;
  /** Color profile for ball segmentation ('white' baseball, 'yellow' optic-yellow softball/cage ball, or 'auto') */
  ballColorMode?: BallColorMode;
  /** Optional ball mass in kg (inferred from ballDiameterM when omitted) */
  ballMassKg?: number;
  /** Optional aerodynamic drag coefficient Cd */
  dragCoefficient?: number;
  /** Optional normalized X boundary (0..1) of the hitting net to suppress net ripple and rebounds */
  netBoundaryX?: number;
  /** Canonical calibrated reference width in pixels (default 640) */
  referenceWidthPx?: number;
  /** Optional canonical calibrated reference height in pixels (defaults to referenceWidthPx * height/width) */
  referenceHeightPx?: number;
  /** Clockwise camera roll in degrees for roll-corrected launch angle */
  cameraRollDeg?: number;
  /** Optional toggle for native-resolution ROI refinement when source frames are 720p+ */
  enableHighResRoi?: boolean;
  /** Optional two-tap on-screen scale reference (e.g. 30" tee stem or 33" bat) */
  scaleReference?: ScaleCalibrationReference | null;
  /** Typical mobile CMOS rolling-shutter readout duration from top to bottom row (ms) */
  rollingShutterReadoutMs?: number;
}

export interface BallStreakDetection {
  /** Normalized start & end points of elongated motion-blur streak */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Centroid of the detected blob/streak */
  cx: number;
  cy: number;
  /** Major-axis length scaled to canonical reference frame width */
  lengthPx: number;
  /** Angle of the streak in degrees relative to horizontal launch direction */
  angleDeg: number;
  /** Aspect ratio (major / minor axis) — >1.8 indicates clear motion blur streak */
  aspectRatio: number;
  /** Pixel count in connected component */
  pixelCount: number;
  /** Heuristic detection confidence 0..1 */
  confidence: number;
  /** Raw candidate score used for ranking top-K candidates */
  score?: number;
  /** Minor-axis thickness scaled to canonical reference frame width */
  minorPx?: number;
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
  /** Optical debug metadata for filmstrip inspection */
  ballStreak?: BallStreakDetection | null;
  ballCandidates?: BallStreakDetection[];
  teeBallPresent?: boolean;
  globalLumaMean?: number;
  flickerCompensated?: boolean;
  mediaTimeMs?: number;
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
  /** Explicit reliability signal so UI never presents fabricated fallback numbers */
  measurementConfidence?: MeasurementConfidence;
  measurementConfidenceDetails?: MeasurementConfidenceDetails;
  inlierCount?: number;
  rmsResidualPx?: number;
  confidenceReasons?: string[];
  measurementNotes?: string;
  rollingShutterCorrected?: boolean;
  magnusLiftIncluded?: boolean;
  trajectoryResidualPx?: number;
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
  /** Provenance of the frames so replay never confuses real video with synthetic models */
  sourceType?: ClipSourceType;
  /** Original captured frame count (useful when frames are lazily hydrated from IndexedDB) */
  storedFrameCount?: number;
  /** User-starred favorite swing preserved from rolling video clip pruning */
  isFavorite?: boolean;
  /** Owning player profile id for reassignment and derby tracking */
  profileId?: string;
  /** Ball type used when this swing was recorded */
  ballType?: BallType;
  notes?: string;
}

export interface VideoProbeMetadata {
  fileName: string;
  fileSizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  /** Playback container FPS (e.g., 30 fps for a slow-mo video file) */
  playbackFps: number;
  /** True native sensor capture FPS (e.g., 120 or 240 fps from phone Slow-Mo metadata) */
  detectedNativeFps: number;
  /** Ratio detectedNativeFps / playbackFps (e.g. 8 for 240fps played at 30fps) */
  slowMoFactor: number;
  frameCountEstimate: number;
  probeMethod: 'mp4-container' | 'video-callback' | 'fallback';
  decodeEngine: 'webcodecs' | 'video-frame-callback';
  containerCodec?: string;
  /** Exact per-sample presentation timestamps parsed from MP4 stts/ctts (seconds) */
  sampleTimestampsSec?: number[];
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
  nickname?: string;
  jerseyNumber: string;
  accentColor: string;
  handedness: ProfileHandedness;
  /** Active batting side kept synced for legacy & optical compatibility */
  bats: Handedness;
  ballType: BallType;
  ageDivision: AgeDivision;
  /** Optional legacy age group label */
  ageGroup?: 'Youth (10-12U)' | 'High School' | 'Collegiate' | 'Adult / Pro';
  batSpec?: BatSpec;
  batSpecLabel?: string;
  heightLabel?: string;
  targetLaunchAngle: TargetLaunchAngleRange;
  personalRecords: PersonalRecords;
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

export type TvConnectionState = 'disconnected' | 'waiting' | 'connecting' | 'paired' | 'error';

export type TvTransportKind = 'webrtc-lan' | 'webrtc-direct' | 'local-tab' | 'none';

export interface TvPrivacySettings {
  maskPlayerName: boolean;
  includeVideoFrames: boolean;
}

export type CageLoopPhase = 'place_ball' | 'armed' | 'analyzing' | 'replay_hold' | 'paused';

export type AutoRotateInterval = 'off' | '1' | '3' | '5';

export interface CalibrationPreset {
  id: string;
  name: string;
  createdAtIso: string;
  teePoint: Point2D;
  cameraDistanceM: number;
  pixelsPerMeter: number;
  handedness: Handedness;
  launchDirection: 'right' | 'left';
  scaleReference?: ScaleCalibrationReference | null;
  cameraRollDeg?: number;
  ballColorMode?: BallColorMode;
}

export interface CaptureSessionSettings {
  replayHoldSec: number; // default 4.5
  audioMuted: boolean;
  autoRotateInterval: AutoRotateInterval;
  derbyMode: boolean;
  showCvDebugOverlays: boolean;
}

export interface ClipStorageStats {
  totalClips: number;
  favoriteClips: number;
  regularClips: number;
  maxRegularClips: number;
  estimatedBytes: number;
  quotaBytes: number | null;
  usageBytes: number | null;
}

export interface TvLiveStatusPayload {
  classification: ActivityClassification;
  label: string;
  detail: string;
  teeEnergy: number;
  boxEnergy: number;
  cooldownRemainingMs: number;
  flickerCompensated: boolean;
  fps: number;
  sourceMode: CameraSourceMode;
  teeLocation: HittingSession['teeLocation'];
  updatedAtMs: number;
  cameraSummary?: string;
  cagePhase?: CageLoopPhase;
}

export interface TvSessionSnapshotPayload {
  profileLabel: string;
  bats: Handedness;
  batSpec: string;
  sessionLabel: string;
  teeLocation: HittingSession['teeLocation'];
  summary: SessionSummary;
  recentExitVelos: number[];
  overlays: OverlaySettings;
  latestClipId: string | null;
  updatedAtMs: number;
  accentColor?: string;
  jerseyNumber?: string;
  sessionSwingCount?: number;
  personalBestEvMph?: number;
  isPersonalRecord?: boolean;
  rotationLabel?: string;
  derbyMode?: boolean;
  activeProfileId?: string;
  ballType?: BallType;
  ageDivision?: AgeDivision;
  personalRecords?: PersonalRecords;
  cageMode?: CageSessionMode;
  upNextBanner?: UpNextBannerPayload | null;
  derbyLeaderboard?: DerbyStanding[];
}

export interface TvSyncDiagnostics {
  transport: TvTransportKind;
  encryptedSignaling: boolean;
  dtlsVerified: boolean;
  maxUsersLocked: boolean;
  lastTransferBytes: number;
  lastLatencyMs: number | null;
}

export type CameraFacing = 'environment' | 'user' | 'external';

export type CameraLensCategory = 'regular' | 'ultrawide' | 'telephoto' | 'front' | 'auxiliary';

export type CameraResolutionPreset = '720p' | '1080p' | '480p';

export interface CameraDeviceOption {
  deviceId: string;
  groupId: string;
  rawLabel: string;
  friendlyLabel: string;
  shortBadge: string;
  facing: CameraFacing;
  lensCategory: CameraLensCategory;
  estimatedHorizontalFovDeg: number;
  sortOrder: number;
}

export interface CameraTrackCapabilitiesSummary {
  supportsHardwareZoom: boolean;
  minZoom: number;
  maxZoom: number;
  stepZoom: number;
  supportsTorch: boolean;
  supportsFocusLock: boolean;
  supportsExposureLock?: boolean;
  supportsWhiteBalanceLock?: boolean;
  supportsFocusDistance: boolean;
  minFocusDistance: number;
  maxFocusDistance: number;
  stepFocusDistance: number;
  supportsFastShutter: boolean;
  minExposureTime?: number;
  maxExposureTime?: number;
  supportsExposureComp: boolean;
  minExposureComp: number;
  maxExposureComp: number;
  stepExposureComp: number;
  maxReportedFps: number;
  reportedWidth: number;
  reportedHeight: number;
}

export interface CameraViewTransform {
  softwareZoom: number; // 1.0 .. 3.0
  panX: number; // -1 .. +1
  panY: number; // -1 .. +1
  mirrorHorizontal: boolean;
}
