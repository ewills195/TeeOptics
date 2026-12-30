import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Film,
  RotateCcw,
  ScanSearch,
  ShieldAlert,
  Sparkles,
  Star,
  Tv,
  Upload,
} from 'lucide-react';
import type {
  ActivityClassification,
  ActivityEvent,
  AutoRotateInterval,
  BallStreakDetection,
  CageSessionMode,
  CalibrationConfig,
  CalibrationPreset,
  CameraDeviceOption,
  CameraResolutionPreset,
  CameraSourceMode,
  CameraTrackCapabilitiesSummary,
  CameraViewTransform,
  CaptureSessionSettings,
  ClipStorageStats,
  DerbyStanding,
  Handedness,
  OverlaySettings,
  PlayerProfile,
  Point2D,
  SlowMoRateOverride,
  SwingClip,
  TvLiveStatusPayload,
  UpNextBannerPayload,
  VideoProbeMetadata,
} from '../types/baseball';
import { TeeActivityClassifier } from '../engine/activityClassifier';
import { VisionWorkerClient } from '../engine/visionWorkerClient';
import {
  analyzeImportedVideoFile,
  extractClipAroundVideoTime,
  probeVideoFile,
  resolveSlowMoTiming,
  SLOW_MO_RATE_PRESETS,
} from '../engine/slowMoDecoder';
import {
  BattingCageSimulator,
  generatePlayableSwingClip,
  getSwingPresetsForAgeGroup,
  type SimActionType,
} from '../engine/syntheticCage';
import { buildSwingMetrics } from '../engine/physics';
import {
  applyTrackConstraintSafe,
  createEmptyCapabilitiesSummary,
  drawVideoSourceToCanvas,
  enumerateClassifiedCameras,
  estimateCameraPpm,
  extractExactVideoFrameTimestampMs,
  extractTrackCapabilities,
  openManagedCameraStream,
  probeBestHighFpsForDevice,
} from '../engine/cameraController';
import { useCaptureSession } from '../hooks/useCaptureSession';
import {
  drawTripodCalibrationOverlay,
  type LiveOverlayTelemetry,
} from './captureOverlayRenderer';
import { CaptureHudOverlay, ReplayHoldCard } from './CaptureHudOverlay';
import { CaptureControlsDock } from './CaptureControlsDock';
import { CalibrationWizardModal } from './CalibrationWizardModal';
import { CameraHealthStrip } from './CameraHealthStrip';
import { CameraDirectorPanel } from './CameraDirectorPanel';

export interface PostSwingToastData {
  clipId: string;
  profileId: string;
  swingNumber: number;
  exitVelo: number;
  launchAngle: number;
}

interface CaptureStudioProps {
  activeProfile: PlayerProfile;
  profiles: PlayerProfile[];
  calibration: CalibrationConfig;
  calibrationPresets: CalibrationPreset[];
  captureSettings: CaptureSessionSettings;
  overlays: OverlaySettings;
  personalBestEvMph: number;
  storageStats: ClipStorageStats | null;
  onUpdateCalibration: (next: CalibrationConfig) => void;
  onSaveCalibrationPreset: (name: string, config: CalibrationConfig) => void;
  onDeleteCalibrationPreset: (presetId: string) => void;
  onUpdateCaptureSettings: (patch: Partial<CaptureSessionSettings>) => void;
  sessionSwings: SwingClip[];
  activityEvents: ActivityEvent[];
  onSwingCaptured: (clip: SwingClip, event: ActivityEvent) => void;
  onNonSwingEvent: (event: ActivityEvent) => void;
  onDiscardSwing: (clipId: string) => { clip: SwingClip; sessionId: string } | null;
  onCommitDiscardClip: (clipId: string) => void;
  onRestoreSwing: (clip: SwingClip, sessionId: string) => void;
  onReassignLastSwing: () => { swingNumber: number; targetProfileName: string } | null;
  onReassignSwing?: (clipId: string, targetProfileId: string) => void;
  onSwitchSideToggle?: (side: Handedness) => void;
  onToggleFavoriteSwing: (clipId: string) => void;
  onSwitchProfile: (profileId: string) => void;
  onSelectSwingForReplay: (clipId: string) => void;
  onUpdateTeeLocation: (teeLocation: 'Middle' | 'Inside' | 'Outside' | 'High' | 'Low') => void;
  onStartNewSession: (teeLocation: 'Middle' | 'Inside' | 'Outside' | 'High' | 'Low') => void;
  onPruneOldClips: () => Promise<{ deletedCount: number; freedBytes: number }>;
  teeLocation: 'Middle' | 'Inside' | 'Outside' | 'High' | 'Low';
  onLiveStatusChange?: (status: TvLiveStatusPayload) => void;
  tvPaired?: boolean;
  onOpenTvPair?: () => void;
  shortcutsDisabled?: boolean;
  disableEmbedded3D?: boolean;
  upNextBanner?: UpNextBannerPayload | null;
  cageMode?: CageSessionMode;
  derbyStandings?: DerbyStanding[];
  recentToastClip?: PostSwingToastData | null;
  onDismissToast?: () => void;
}

interface LiveRingFrame {
  canvas: HTMLCanvasElement;
  tsMs: number;
  mediaTimeMs: number;
  barrel: Point2D | null;
  ball: Point2D | null;
  ballStreak: BallStreakDetection | null;
  ballCandidates?: BallStreakDetection[];
  teeBallPresent: boolean;
  teeEnergy: number;
  boxEnergy: number;
  globalLumaMean: number;
  flickerCompensated: boolean;
  instantBatSpeedMph: number;
}

const DEFAULT_VIEW_TRANSFORM: CameraViewTransform = {
  softwareZoom: 1,
  panX: 0,
  panY: 0,
  mirrorHorizontal: false,
};

const AUTO_ROTATE_CYCLE: AutoRotateInterval[] = ['off', '1', '3', '5'];

export const CaptureStudio: React.FC<CaptureStudioProps> = ({
  activeProfile,
  profiles,
  calibration,
  calibrationPresets,
  captureSettings,
  overlays,
  personalBestEvMph,
  storageStats,
  onUpdateCalibration,
  onSaveCalibrationPreset,
  onDeleteCalibrationPreset,
  onUpdateCaptureSettings,
  sessionSwings,
  activityEvents,
  onSwingCaptured,
  onNonSwingEvent,
  onDiscardSwing,
  onCommitDiscardClip,
  onRestoreSwing,
  onReassignLastSwing,
  onReassignSwing,
  onSwitchSideToggle,
  onToggleFavoriteSwing,
  onSwitchProfile,
  onSelectSwingForReplay,
  onUpdateTeeLocation,
  onStartNewSession,
  onPruneOldClips,
  teeLocation,
  onLiveStatusChange,
  tvPaired = false,
  onOpenTvPair,
  shortcutsDisabled = false,
  disableEmbedded3D = false,
  upNextBanner = null,
  cageMode = 'free_hit',
  derbyStandings = [],
  recentToastClip = null,
  onDismissToast,
}) => {
  const [sourceMode, setSourceMode] = useState<CameraSourceMode>('simulator');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [measuredFps, setMeasuredFps] = useState<number>(calibration.fps);
  const [lumaMean, setLumaMean] = useState<number | null>(140);

  // Collapsible drawer & wizard modal state (drawer collapsed by default for uncluttered screen)
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardPreviewUrl, setWizardPreviewUrl] = useState<string | null>(null);

  // Camera Director & anti-fisheye lens state
  const [cameraDevices, setCameraDevices] = useState<CameraDeviceOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [preferredFacing, setPreferredFacing] = useState<'environment' | 'user'>('environment');
  const [activeCameraOption, setActiveCameraOption] = useState<CameraDeviceOption | null>(null);
  const [cameraCaps, setCameraCaps] = useState<CameraTrackCapabilitiesSummary>(() =>
    createEmptyCapabilitiesSummary(),
  );
  const [cameraVideoSize, setCameraVideoSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [aspectCropped, setAspectCropped] = useState(false);
  const [resolutionPreset, setResolutionPreset] = useState<CameraResolutionPreset>('720p');
  const [targetCameraFps, setTargetCameraFps] = useState<number>(60);
  const [hardwareZoom, setHardwareZoom] = useState<number>(1);
  const [viewTransform, setViewTransform] = useState<CameraViewTransform>(DEFAULT_VIEW_TRANSFORM);
  const [focusLocked, setFocusLocked] = useState(false);
  const [focusDistance, setFocusDistance] = useState<number>(0);
  const [fastShutterEnabled, setFastShutterEnabled] = useState(false);
  const [exposureComp, setExposureComp] = useState<number>(0);
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [showFramingGrid, setShowFramingGrid] = useState(true);
  const [tiltDeg, setTiltDeg] = useState<number | null>(null);
  const [needsMotionPermission, setNeedsMotionPermission] = useState(false);
  const [directorMode, setDirectorMode] = useState<boolean>(tvPaired);
  const [probingFps, setProbingFps] = useState(false);
  const [probeNote, setProbeNote] = useState<string | null>(null);
  const [scaleStaleNote, setScaleStaleNote] = useState<string | null>(null);
  const [isAnalyzingPostFrames, setIsAnalyzingPostFrames] = useState(false);

  const [liveState, setLiveState] = useState<{
    classification: ActivityClassification;
    label: string;
    detail: string;
    teeEnergy: number;
    boxEnergy: number;
    flickerCompensated: boolean;
    cooldownRemainingMs: number;
    usingWorker: boolean;
  }>({
    classification: 'ball_ready',
    label: 'Tee armed',
    detail: 'Perpendicular tripod lock active. Ready for swing.',
    teeEnergy: 0,
    boxEnergy: 0,
    flickerCompensated: false,
    cooldownRemainingMs: 0,
    usingWorker: false,
  });

  // Native 120/240 fps Slow-Mo import & exact-frame scanner state
  const [uploadedVideoUrl, setUploadedVideoUrl] = useState<string | null>(null);
  const [videoProbe, setVideoProbe] = useState<VideoProbeMetadata | null>(null);
  const [videoNativeFpsOverride, setVideoNativeFpsOverride] = useState<number | null>(null);
  const [videoRateOverride, setVideoRateOverride] = useState<SlowMoRateOverride>('auto');
  const [scanningVideo, setScanningVideo] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ pct: number; frames: number }>({
    pct: 0,
    frames: 0,
  });
  const [scanSummary, setScanSummary] = useState<string | null>(null);

  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);

  const simulatorRef = useRef<BattingCageSimulator>(new BattingCageSimulator());
  useEffect(() => {
    const derivedAccent =
      activeProfile.accentColor ?? (activeProfile.bats === 'LHH' ? '#10B981' : '#38BDF8');
    const derivedNumber =
      activeProfile.jerseyNumber ??
      String(((activeProfile.name.charCodeAt(0) + activeProfile.name.length) % 88) + 2);
    simulatorRef.current.setPlayerContext({
      ageGroup: activeProfile.ageGroup,
      accentColor: derivedAccent,
      jerseyNumber: derivedNumber,
    });
  }, [
    activeProfile.ageGroup,
    activeProfile.accentColor,
    activeProfile.jerseyNumber,
    activeProfile.bats,
    activeProfile.name,
  ]);

  const classifierRef = useRef<TeeActivityClassifier>(new TeeActivityClassifier(2800));
  const visionClientRef = useRef<VisionWorkerClient | null>(null);
  if (!visionClientRef.current) {
    visionClientRef.current = new VisionWorkerClient();
  }

  const liveOverlayRef = useRef<LiveOverlayTelemetry>({
    teeBallPos: null,
    ballPos: null,
    ballStreak: null,
    barrelTip: null,
    flickerCompensated: false,
    cooldownRemainingMs: 0,
    globalLumaMean: 140,
  });

  // Hands-free "Set-and-Swing" session hook (state machine, Wake Lock, audio/speech, undo & shortcuts)
  const session = useCaptureSession({
    activeProfile,
    profiles,
    sessionSwings,
    personalBestEvMph,
    classification: liveState.classification,
    cooldownRemainingMs: liveState.cooldownRemainingMs,
    isAnalyzingPostFrames,
    captureSettings,
    shortcutsDisabled: shortcutsDisabled || wizardOpen,
    onSwitchProfile,
    onDiscardSwing,
    onCommitDiscardClip,
    onRestoreSwing,
    onReassignLastSwing,
  });

  const onSwingFinalizedRef = useRef(session.onSwingFinalized);
  onSwingFinalizedRef.current = session.onSwingFinalized;

  // Refs for latest props/state inside frame callbacks so loops never tear down
  const activeProfileRef = useRef(activeProfile);
  activeProfileRef.current = activeProfile;
  const calibrationRef = useRef(calibration);
  calibrationRef.current = calibration;
  const captureSettingsRef = useRef(captureSettings);
  captureSettingsRef.current = captureSettings;
  const swingsCountRef = useRef(sessionSwings.length);
  swingsCountRef.current = sessionSwings.length;
  const onSwingCapturedRef = useRef(onSwingCaptured);
  onSwingCapturedRef.current = onSwingCaptured;
  const onNonSwingEventRef = useRef(onNonSwingEvent);
  onNonSwingEventRef.current = onNonSwingEvent;
  const onUpdateCalibrationRef = useRef(onUpdateCalibration);
  onUpdateCalibrationRef.current = onUpdateCalibration;
  const scanningVideoRef = useRef(scanningVideo);
  scanningVideoRef.current = scanningVideo;
  const videoProbeRef = useRef(videoProbe);
  videoProbeRef.current = videoProbe;
  const videoNativeFpsOverrideRef = useRef(videoNativeFpsOverride);
  videoNativeFpsOverrideRef.current = videoNativeFpsOverride;
  const videoRateOverrideRef = useRef(videoRateOverride);
  videoRateOverrideRef.current = videoRateOverride;
  const viewTransformRef = useRef(viewTransform);
  viewTransformRef.current = viewTransform;
  const showFramingGridRef = useRef(showFramingGrid);
  showFramingGridRef.current = showFramingGrid;
  const tiltDegRef = useRef(tiltDeg);
  tiltDegRef.current = tiltDeg;
  const measuredFpsRef = useRef(measuredFps);
  measuredFpsRef.current = measuredFps;
  const hardwareZoomRef = useRef(hardwareZoom);
  hardwareZoomRef.current = hardwareZoom;
  const activeCameraOptionRef = useRef(activeCameraOption);
  activeCameraOptionRef.current = activeCameraOption;
  const selectedDeviceIdRef = useRef(selectedDeviceId);
  selectedDeviceIdRef.current = selectedDeviceId;
  const preferredFacingRef = useRef(preferredFacing);
  preferredFacingRef.current = preferredFacing;
  const resolutionPresetRef = useRef(resolutionPreset);
  resolutionPresetRef.current = resolutionPreset;
  const targetCameraFpsRef = useRef(targetCameraFps);
  targetCameraFpsRef.current = targetCameraFps;
  const aspectCroppedRef = useRef(aspectCropped);
  aspectCroppedRef.current = aspectCropped;
  const cameraCapsRef = useRef(cameraCaps);
  cameraCapsRef.current = cameraCaps;
  const lastVideoDimRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const lastLumaEmitMsRef = useRef(0);

  const barrelHistoryRef = useRef<{ pt: Point2D; tSec: number }[]>([]);
  const ballHistoryRef = useRef<
    {
      pt: Point2D;
      tSec: number;
      streak: BallStreakDetection | null;
      candidates: BallStreakDetection[];
    }[]
  >([]);
  const frameRingRef = useRef<LiveRingFrame[]>([]);
  const pendingPostFramesRef = useRef<number>(0);
  const pendingSwingMetaRef = useRef<{ contactTimeMs: number; blurPx: number } | null>(null);

  useEffect(() => {
    if (tvPaired) setDirectorMode(true);
  }, [tvPaired]);

  // Emit live status telemetry (including hands-free cagePhase) to paired Fire TV / HDMI
  const onLiveStatusChangeRef = useRef(onLiveStatusChange);
  onLiveStatusChangeRef.current = onLiveStatusChange;
  const lastStatusEmitRef = useRef<{ key: string; atMs: number }>({ key: '', atMs: 0 });

  const cameraSummaryString =
    sourceMode === 'camera' && activeCameraOption
      ? `${activeCameraOption.shortBadge} · ${
          cameraVideoSize.width > 0
            ? `${cameraVideoSize.width}×${cameraVideoSize.height}`
            : resolutionPreset
        } · ${(
          (cameraCaps.supportsHardwareZoom ? hardwareZoom : 1) * viewTransform.softwareZoom
        ).toFixed(2)}×`
      : undefined;

  useEffect(() => {
    const emitter = onLiveStatusChangeRef.current;
    if (!emitter) return;
    const now = Date.now();
    const lockoutBucket = Math.ceil(liveState.cooldownRemainingMs / 250);
    const activeFps = sourceMode === 'camera' ? measuredFps : calibration.fps;
    const key = `${liveState.classification}|${session.cagePhase}|${lockoutBucket}|${sourceMode}|${activeFps}|${teeLocation}|${cameraSummaryString ?? ''}`;
    const isTransition = key !== lastStatusEmitRef.current.key;
    if (!isTransition && now - lastStatusEmitRef.current.atMs < 250) return;
    lastStatusEmitRef.current = { key, atMs: now };
    emitter({
      classification: liveState.classification,
      label: liveState.label,
      detail: liveState.detail,
      teeEnergy: liveState.teeEnergy,
      boxEnergy: liveState.boxEnergy,
      cooldownRemainingMs: liveState.cooldownRemainingMs,
      flickerCompensated: liveState.flickerCompensated,
      fps: activeFps,
      sourceMode,
      teeLocation,
      updatedAtMs: now,
      cameraSummary: cameraSummaryString,
      cagePhase: session.cagePhase,
    });
  }, [
    liveState,
    session.cagePhase,
    sourceMode,
    calibration.fps,
    measuredFps,
    teeLocation,
    cameraSummaryString,
  ]);

  useEffect(() => {
    return () => {
      visionClientRef.current?.terminate();
      scanAbortRef.current?.abort();
    };
  }, []);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setFocusLocked(false);
    setFastShutterEnabled(false);
    setTorchEnabled(false);
  }, []);

  const syncCalibrationForOpticalChange = useCallback(
    (baseFovDeg: number, hwZoom: number, swZoom: number, nextFps?: number, clearScaleNote = true) => {
      const cur = calibrationRef.current;
      const ppm = Math.round(estimateCameraPpm(cur.cameraDistanceM, baseFovDeg, hwZoom, swZoom, 640));
      if (clearScaleNote && cur.scaleReference) {
        setScaleStaleNote('Lens or zoom changed — re-run 2-Tap Scale Calibration for exact speeds.');
      }
      onUpdateCalibrationRef.current({
        ...cur,
        fps: nextFps ?? cur.fps,
        pixelsPerMeter: ppm,
        scaleReference: clearScaleNote ? null : cur.scaleReference,
      });
      classifierRef.current.reset();
      visionClientRef.current?.reset();
      frameRingRef.current = [];
      barrelHistoryRef.current = [];
      ballHistoryRef.current = [];
    },
    [],
  );

  const startLiveCamera = useCallback(
    async (overrides?: {
      deviceId?: string | null;
      facing?: 'environment' | 'user';
      preset?: CameraResolutionPreset;
      fps?: number;
      keepZoom?: boolean;
    }) => {
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Camera API is unavailable in this browser context. Use Simulator or Slow-Mo Video to analyze swings.',
        );
        return;
      }

      const reqDeviceId =
        overrides && 'deviceId' in overrides ? overrides.deviceId ?? null : selectedDeviceIdRef.current;
      const reqFacing = overrides?.facing ?? preferredFacingRef.current;
      const reqPreset = overrides?.preset ?? resolutionPresetRef.current;
      const reqFps = overrides?.fps ?? targetCameraFpsRef.current;

      try {
        stopCameraStream();
        const res = await openManagedCameraStream({
          deviceId: reqDeviceId,
          preferredFacing: reqFacing,
          resolutionPreset: reqPreset,
          targetFps: reqFps,
        });

        streamRef.current = res.stream;
        setCameraDevices(res.devices);
        setActiveCameraOption(res.activeOption);
        if (res.activeOption) {
          setSelectedDeviceId(res.activeOption.deviceId);
          setPreferredFacing(res.activeOption.facing === 'user' ? 'user' : 'environment');
        }
        setCameraCaps(res.caps);
        setHardwareZoom(res.currentZoom);
        setExposureComp(res.currentExposureComp);
        setFocusDistance(res.currentFocusDistance);
        setMeasuredFps(res.negotiatedFps);
        setTorchEnabled(false);

        const nextTransform: CameraViewTransform = overrides?.keepZoom
          ? viewTransformRef.current
          : {
              ...DEFAULT_VIEW_TRANSFORM,
              mirrorHorizontal: res.activeOption?.facing === 'user',
            };
        setViewTransform(nextTransform);

        if (videoRef.current) {
          videoRef.current.srcObject = res.stream;
          await videoRef.current.play();
          setCameraVideoSize({
            width: videoRef.current.videoWidth || res.caps.reportedWidth,
            height: videoRef.current.videoHeight || res.caps.reportedHeight,
          });
        } else {
          setCameraVideoSize({
            width: res.caps.reportedWidth,
            height: res.caps.reportedHeight,
          });
        }

        const baseFov = res.activeOption?.estimatedHorizontalFovDeg ?? 66;
        syncCalibrationForOpticalChange(
          baseFov,
          res.caps.supportsHardwareZoom ? res.currentZoom : 1,
          nextTransform.softwareZoom,
          res.negotiatedFps,
          !overrides?.keepZoom,
        );
        setCameraActive(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Camera permission denied';
        setCameraError(
          `Unable to start camera (${msg}). Grant camera access or switch to Simulator / Slow-Mo Video.`,
        );
        setCameraActive(false);
      }
    },
    [stopCameraStream, syncCalibrationForOpticalChange],
  );

  const handleSelectDevice = (deviceId: string) => {
    setProbeNote(null);
    setScaleStaleNote(null);
    const chosen = cameraDevices.find((d) => d.deviceId === deviceId);
    const nextFacing = chosen?.facing === 'user' ? 'user' : 'environment';
    setSelectedDeviceId(deviceId);
    setPreferredFacing(nextFacing);
    void startLiveCamera({ deviceId, facing: nextFacing });
  };

  const handleFlipFacing = () => {
    setProbeNote(null);
    setScaleStaleNote(null);
    const nextFacing = preferredFacing === 'user' ? 'environment' : 'user';
    setPreferredFacing(nextFacing);
    setSelectedDeviceId(null);
    void startLiveCamera({ deviceId: null, facing: nextFacing });
  };

  const handleProbeMaxFps = async () => {
    if (probingFps || !navigator.mediaDevices?.getUserMedia) return;
    setProbingFps(true);
    setProbeNote(null);
    try {
      stopCameraStream();
      const result = await probeBestHighFpsForDevice({
        deviceId: selectedDeviceIdRef.current,
        preferredFacing: preferredFacingRef.current,
        videoEl: videoRef.current,
      });
      streamRef.current = result.stream;
      const track = result.stream.getVideoTracks()[0];
      const info = track ? extractTrackCapabilities(track) : null;
      if (info) {
        setCameraCaps(info.caps);
        setHardwareZoom(info.currentZoom);
        setExposureComp(info.currentExposureComp);
        setFocusDistance(info.currentFocusDistance);
      }
      setResolutionPreset(result.resolutionPreset);
      setTargetCameraFps(result.measuredFps >= 100 ? 120 : result.measuredFps >= 50 ? 60 : 30);
      setMeasuredFps(result.measuredFps);
      setProbeNote(result.note);
      setCameraActive(true);
      onUpdateCalibrationRef.current({ ...calibrationRef.current, fps: result.measuredFps });
    } catch (err) {
      setProbeNote(err instanceof Error ? err.message : 'Unable to probe FPS modes.');
      void startLiveCamera();
    } finally {
      setProbingFps(false);
    }
  };

  const handleChangeCombinedZoom = async (targetTotalZoom: number) => {
    const track = streamRef.current?.getVideoTracks()[0];
    const baseFov = activeCameraOption?.estimatedHorizontalFovDeg ?? 66;
    let nextHwZoom = 1;
    let nextSwZoom = 1;

    if (cameraCaps.supportsHardwareZoom && track) {
      const clampedHw = Math.max(cameraCaps.minZoom, Math.min(cameraCaps.maxZoom, targetTotalZoom));
      const applied = await applyTrackConstraintSafe(track, { zoom: clampedHw });
      nextHwZoom = applied ? Math.round(clampedHw * 100) / 100 : hardwareZoom;
      if (applied) setHardwareZoom(nextHwZoom);
      nextSwZoom = Math.max(
        1,
        Math.min(3, Math.round((targetTotalZoom / Math.max(0.5, nextHwZoom)) * 100) / 100),
      );
    } else {
      nextSwZoom = Math.max(1, Math.min(3, Math.round(targetTotalZoom * 100) / 100));
    }

    setViewTransform((prev) => ({
      ...prev,
      softwareZoom: nextSwZoom,
      panX: nextSwZoom <= 1.01 && !aspectCropped ? 0 : prev.panX,
      panY: nextSwZoom <= 1.01 && !aspectCropped ? 0 : prev.panY,
    }));
    syncCalibrationForOpticalChange(baseFov, nextHwZoom, nextSwZoom, undefined, true);
  };

  const applyCameraFocusLock = async (lock: boolean) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (await applyTrackConstraintSafe(track, { focusMode: lock ? 'manual' : 'continuous' })) {
      setFocusLocked(lock);
      return;
    }
    if (await applyTrackConstraintSafe(track, { focusMode: lock ? 'single-shot' : 'continuous' })) {
      setFocusLocked(lock);
    }
  };

  const handleChangeFocusDistance = async (dist: number) => {
    setFocusDistance(dist);
    const track = streamRef.current?.getVideoTracks()[0];
    if (await applyTrackConstraintSafe(track, { focusMode: 'manual', focusDistance: dist })) {
      setFocusLocked(true);
    }
  };

  const applyFastShutter = async (fast: boolean) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (fast && cameraCaps.minExposureTime !== undefined) {
      const target = Math.max(
        cameraCaps.minExposureTime,
        Math.min(cameraCaps.maxExposureTime ?? 40, 20),
      );
      if (await applyTrackConstraintSafe(track, { exposureMode: 'manual', exposureTime: target })) {
        setFastShutterEnabled(true);
      }
    } else if (await applyTrackConstraintSafe(track, { exposureMode: 'continuous' })) {
      setFastShutterEnabled(false);
    }
  };

  const handleChangeExposureComp = async (ev: number) => {
    setExposureComp(ev);
    await applyTrackConstraintSafe(streamRef.current?.getVideoTracks()[0], {
      exposureCompensation: ev,
    });
  };

  const handleToggleTorch = async () => {
    const next = !torchEnabled;
    if (await applyTrackConstraintSafe(streamRef.current?.getVideoTracks()[0], { torch: next })) {
      setTorchEnabled(next);
    }
  };

  const handleRequestTiltPermission = async () => {
    const devOri = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOri?.requestPermission === 'function') {
      try {
        const res = await devOri.requestPermission();
        if (res === 'granted') setNeedsMotionPermission(false);
      } catch {
        // Ignore permission denial
      }
    }
  };

  // Passive DeviceOrientationEvent listener for tilt gauge (never auto-prompts iOS)
  useEffect(() => {
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      setTiltDeg(null);
      setNeedsMotionPermission(false);
      return;
    }
    const devOri = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOri?.requestPermission === 'function') {
      setNeedsMotionPermission(true);
    }
    const onOrientation = (ev: DeviceOrientationEvent) => {
      if (ev.gamma === null && ev.beta === null) return;
      const isLandscape = window.innerWidth > window.innerHeight;
      const rawTilt = isLandscape ? ev.beta ?? 0 : ev.gamma ?? 0;
      const clamped = Math.max(-45, Math.min(45, Math.round(rawTilt * 10) / 10));
      setTiltDeg(clamped);
      setNeedsMotionPermission(false);
    };
    window.addEventListener('deviceorientation', onOrientation);
    return () => window.removeEventListener('deviceorientation', onOrientation);
  }, []);

  useEffect(() => {
    if (sourceMode !== 'camera' || !navigator.mediaDevices?.addEventListener) return;
    const onDeviceChange = () => {
      void enumerateClassifiedCameras().then((list) => setCameraDevices(list));
    };
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    return () => navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
  }, [sourceMode]);

  useEffect(() => {
    if (sourceMode === 'camera') {
      void startLiveCamera();
    } else {
      stopCameraStream();
      setLumaMean(140);
      setMeasuredFps(calibrationRef.current.fps);
    }
    return () => {
      stopCameraStream();
    };
  }, [sourceMode, startLiveCamera, stopCameraStream]);

  // Process one real decoded camera/video frame using true media timestamp
  const processLiveMediaFrame = useCallback(
    (
      vid: HTMLVideoElement,
      realTimeMs: number,
      mediaTimeMs: number,
      effectiveFps: number,
      sourceType: 'camera' | 'video',
    ) => {
      const resolvedFps =
        sourceType === 'camera' ? measuredFpsRef.current || effectiveFps : effectiveFps;
      const cfg: CalibrationConfig = { ...calibrationRef.current, fps: resolvedFps };
      const client = visionClientRef.current;
      if (!client || client.isBusy()) return;

      const snapCanvas = document.createElement('canvas');
      snapCanvas.width = 640;
      snapCanvas.height = 360;
      const snapCtx = snapCanvas.getContext('2d');
      if (snapCtx) {
        drawVideoSourceToCanvas(
          snapCtx,
          vid,
          640,
          360,
          sourceType === 'camera' ? viewTransformRef.current : undefined,
        );
      }

      void client.analyzeFrame(snapCanvas, cfg, realTimeMs).then((vision) => {
        if (!vision) return;
        const decision = classifierRef.current.processFrame(vision.observation);
        liveOverlayRef.current = {
          teeBallPos: vision.detectedTeeBallPos,
          ballPos: vision.detectedBallPos,
          ballStreak: vision.ballStreak,
          barrelTip: vision.detectedBarrelTip,
          flickerCompensated: vision.flickerCompensated,
          cooldownRemainingMs: decision.cooldownRemainingMs ?? 0,
          globalLumaMean: vision.globalLumaMean,
        };

        if (realTimeMs - lastLumaEmitMsRef.current > 450) {
          lastLumaEmitMsRef.current = realTimeMs;
          setLumaMean(Math.round(vision.globalLumaMean));
        }

        if (vision.detectedBarrelTip) {
          barrelHistoryRef.current.push({ pt: vision.detectedBarrelTip, tSec: realTimeMs / 1000 });
          if (barrelHistoryRef.current.length > 18) barrelHistoryRef.current.shift();
        }
        if (vision.detectedBallPos && !vision.observation.teeBallPresent) {
          ballHistoryRef.current.push({
            pt: vision.detectedBallPos,
            tSec: realTimeMs / 1000,
            streak: vision.ballStreak,
            candidates: vision.ballCandidates,
          });
          if (ballHistoryRef.current.length > 14) ballHistoryRef.current.shift();
        }

        frameRingRef.current.push({
          canvas: snapCanvas,
          tsMs: realTimeMs,
          mediaTimeMs,
          barrel: vision.detectedBarrelTip,
          ball: vision.detectedBallPos,
          ballStreak: vision.ballStreak,
          ballCandidates: vision.ballCandidates,
          teeBallPresent: vision.observation.teeBallPresent,
          teeEnergy: vision.observation.teeMotionEnergy,
          boxEnergy: vision.observation.batterBoxMotionEnergy,
          globalLumaMean: vision.globalLumaMean,
          flickerCompensated: vision.flickerCompensated,
          instantBatSpeedMph: vision.observation.barrelSpeedMph,
        });
        if (frameRingRef.current.length > 38) frameRingRef.current.shift();

        if (decision.eventTriggered) {
          const evt: ActivityEvent = {
            id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            timestampIso: new Date().toISOString(),
            classification: decision.state,
            label: decision.label,
            detail: decision.detail,
            accepted: decision.acceptedSwing,
          };
          if (decision.acceptedSwing) {
            pendingPostFramesRef.current = 12;
            setIsAnalyzingPostFrames(true);
            pendingSwingMetaRef.current = {
              contactTimeMs: realTimeMs,
              blurPx: vision.blurStreakPx,
            };
          } else {
            onNonSwingEventRef.current(evt);
          }
        }

        if (pendingPostFramesRef.current > 0) {
          pendingPostFramesRef.current--;
          if (pendingPostFramesRef.current === 0 && pendingSwingMetaRef.current) {
            const contactTs = pendingSwingMetaRef.current.contactTimeMs;
            const blurPx = pendingSwingMetaRef.current.blurPx;
            pendingSwingMetaRef.current = null;
            setIsAnalyzingPostFrames(false);

            const ring = frameRingRef.current.slice();
            let contactIdx = Math.max(0, ring.length - 13);
            let minDelta = Infinity;
            for (let i = 0; i < ring.length; i++) {
              const d = Math.abs(ring[i].tsMs - contactTs);
              if (d < minDelta) {
                minDelta = d;
                contactIdx = i;
              }
            }

            const recentBarrels = barrelHistoryRef.current.slice(-6);
            const recentBalls = ballHistoryRef.current
              .filter((b) => b.tSec >= (contactTs - 1) / 1000)
              .slice(0, 12);

            const postImpactFrames = recentBalls.map((b, idx) => ({
              tSec: b.tSec,
              frameIndex: idx,
              candidates:
                b.candidates.length > 0
                  ? b.candidates
                  : b.streak
                    ? [b.streak]
                    : [
                        {
                          x1: b.pt.x,
                          y1: b.pt.y,
                          x2: b.pt.x,
                          y2: b.pt.y,
                          cx: b.pt.x,
                          cy: b.pt.y,
                          lengthPx: 8,
                          angleDeg: 0,
                          aspectRatio: 1,
                          pixelCount: 12,
                          confidence: 0.6,
                        },
                      ],
            }));

            const metrics = buildSwingMetrics({
              barrelPoints: recentBarrels.map((b) => b.pt),
              barrelTimestampsSec: recentBarrels.map((b) => b.tSec),
              ballPoints: recentBalls.map((b) => b.pt),
              postImpactFrames,
              teePoint: cfg.teePoint,
              fps: cfg.fps,
              pixelsPerMeter: cfg.pixelsPerMeter,
              launchDirection: cfg.launchDirection,
              blurStreakPx: blurPx,
              rollingShutterMs: cfg.rollingShutterReadoutMs,
              cameraRollDeg: tiltDegRef.current ?? cfg.cameraRollDeg,
              ballDiameterM: cfg.ballDiameterM,
              ballMassKg: cfg.ballMassKg,
              dragCoefficient: cfg.dragCoefficient,
            });

            const frames = ring.map((f, idx) => ({
              dataUrl: f.canvas.toDataURL('image/jpeg', 0.8),
              telemetry: {
                frameIndex: idx,
                timestampMs: Math.round(f.tsMs - contactTs),
                barrelTip: f.barrel,
                batKnob: null,
                ballPos: f.ball,
                instantBatSpeedMph: f.instantBatSpeedMph || null,
                instantBatAngleDeg: metrics.attackAngleDeg,
                teeEnergy: f.teeEnergy,
                batterBoxEnergy: f.boxEnergy,
                ballStreak: f.ballStreak,
                ballCandidates: f.ballCandidates,
                teeBallPresent: f.teeBallPresent,
                globalLumaMean: f.globalLumaMean,
                flickerCompensated: f.flickerCompensated,
                mediaTimeMs: Math.round(f.mediaTimeMs),
              },
            }));

            const clip: SwingClip = {
              id: `clip-${Date.now()}`,
              swingNumber: swingsCountRef.current + 1,
              timestampIso: new Date().toISOString(),
              metrics,
              handedness: cfg.handedness,
              launchDirection: cfg.launchDirection,
              teePoint: { ...cfg.teePoint },
              contactFrameIndex: contactIdx,
              frames,
              barrelTrail: recentBarrels.map((b) => b.pt),
              ballTrail: [cfg.teePoint, ...recentBalls.map((b) => b.pt)],
              sourceType,
              storedFrameCount: frames.length,
              profileId: activeProfileRef.current.id,
              ballType: activeProfileRef.current.ballType,
            };

            onSwingCapturedRef.current(clip, {
              id: `evt-cap-${Date.now()}`,
              timestampIso: new Date().toISOString(),
              classification: 'swing_detected',
              label: 'Swing captured',
              detail:
                clip.metrics.exitVelocityMph > 0
                  ? `Bat ${clip.metrics.batSpeedMph > 0 ? clip.metrics.batSpeedMph : '—'} mph · Exit ${clip.metrics.exitVelocityMph} mph · LA ${clip.metrics.launchAngleDeg}°`
                  : `Contact clip saved — ${clip.metrics.measurementNotes ?? 'inspect optical filmstrip'}`,
              accepted: true,
            });
            onSwingFinalizedRef.current(clip);
            ballHistoryRef.current = [];
          }
        }

        setLiveState({
          classification: decision.state,
          label: decision.label,
          detail: decision.detail,
          teeEnergy: vision.observation.teeMotionEnergy,
          boxEnergy: vision.observation.batterBoxMotionEnergy,
          flickerCompensated: vision.flickerCompensated,
          cooldownRemainingMs: decision.cooldownRemainingMs ?? 0,
          usingWorker: client.isUsingWorker(),
        });
      });
    },
    [],
  );

  // requestVideoFrameCallback loop for exact decoded frame ingestion
  useEffect(() => {
    if (sourceMode === 'simulator') return;
    const vid = videoRef.current;
    if (!vid) return;

    const rvfcVideo = vid as HTMLVideoElement & {
      requestVideoFrameCallback?: (
        cb: (now: DOMHighResTimeStamp, meta: VideoFrameCallbackMetadata) => void,
      ) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };
    if (typeof rvfcVideo.requestVideoFrameCallback !== 'function') return;

    let handle = 0;
    let lastMediaSec = -1;
    let frameTimes: number[] = [];

    const onVideoFrame = (now: DOMHighResTimeStamp, meta: VideoFrameCallbackMetadata) => {
      if (!scanningVideoRef.current && vid.readyState >= 2 && !vid.paused) {
        const mediaSec = meta.mediaTime;
        const exactTsMs = extractExactVideoFrameTimestampMs(meta, sourceMode, now);
        if (Math.abs(mediaSec - lastMediaSec) > 0.0004) {
          if (lastMediaSec >= 0 && sourceMode === 'camera') {
            const dt = mediaSec - lastMediaSec;
            if (dt > 0.002 && dt < 0.2) {
              frameTimes.push(dt);
              if (frameTimes.length >= 15) {
                const avgDt = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
                setMeasuredFps(Math.round(1 / avgDt));
                frameTimes = [];
              }
            }
          }
          lastMediaSec = mediaSec;
          const probe = videoProbeRef.current;
          const resolvedTiming =
            sourceMode === 'video' && probe
              ? resolveSlowMoTiming({
                  probe,
                  rateOverride: videoRateOverrideRef.current,
                  nativeFpsOverride: videoNativeFpsOverrideRef.current ?? probe.detectedNativeFps,
                })
              : {
                  nativeFps: measuredFpsRef.current || calibrationRef.current.fps,
                  slowMoFactor: 1,
                };
          const realTimeMs =
            sourceMode === 'video' ? (mediaSec / resolvedTiming.slowMoFactor) * 1000 : exactTsMs;
          processLiveMediaFrame(vid, realTimeMs, mediaSec * 1000, resolvedTiming.nativeFps, sourceMode);
        }
      }
      handle = rvfcVideo.requestVideoFrameCallback!(onVideoFrame);
    };

    handle = rvfcVideo.requestVideoFrameCallback(onVideoFrame);
    return () => {
      if (handle && typeof rvfcVideo.cancelVideoFrameCallback === 'function') {
        rvfcVideo.cancelVideoFrameCallback(handle);
      }
    };
  }, [sourceMode, processLiveMediaFrame]);

  // Main real-time viewport renderer
  useEffect(() => {
    let rafId = 0;
    let lastUiUpdateMs = 0;
    let lastFallbackVideoTime = -1;

    const tick = (nowMs: number) => {
      const canvas = stageCanvasRef.current;
      const ctx = canvas?.getContext('2d');
      const cfg = calibrationRef.current;

      if (canvas && ctx) {
        const w = canvas.width;
        const h = canvas.height;
        const showCvDebug = captureSettingsRef.current.showCvDebugOverlays;

        if (sourceMode === 'simulator') {
          const curProf = activeProfileRef.current;
          const visualOpts = {
            accentColor: curProf.accentColor,
            jerseyNumber: curProf.jerseyNumber,
            ballType: curProf.ballType,
          };
          const simTel = simulatorRef.current.renderFrame(ctx, w, h, cfg, nowMs, visualOpts);
          const decision = classifierRef.current.processFrame({
            timestampMs: nowMs,
            teeBallPresent: simTel.teeBallPresent,
            teeMotionEnergy: simTel.teeMotionEnergy,
            batterBoxMotionEnergy: simTel.batterBoxMotionEnergy,
            barrelSpeedMph: simTel.barrelSpeedMph,
            ballExitSpeedMph: simTel.ballExitSpeedMph,
            forwardBallTrajectory: simTel.forwardBallTrajectory,
          });

          liveOverlayRef.current = {
            teeBallPos: simTel.teeBallPresent ? cfg.teePoint : null,
            ballPos: simTel.ballPos,
            ballStreak: null,
            barrelTip: simTel.barrelTip,
            flickerCompensated: false,
            cooldownRemainingMs: decision.cooldownRemainingMs ?? 0,
            globalLumaMean: 140,
          };

          if (decision.eventTriggered) {
            const eventId = `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            const activityEvent: ActivityEvent = {
              id: eventId,
              timestampIso: new Date().toISOString(),
              classification: decision.state,
              label: decision.label,
              detail: decision.detail,
              accepted: decision.acceptedSwing,
            };

            if (decision.acceptedSwing) {
              const action = simulatorRef.current.getAction();
              const pCtx = simulatorRef.current.getPlayerContext();
              const agePresets = getSwingPresetsForAgeGroup(pCtx.ageGroup);
              const presetKey =
                action === 'swing_fly_ball'
                  ? 'swing_fly_ball'
                  : action === 'swing_ground_ball'
                    ? 'swing_ground_ball'
                    : 'swing_line_drive';
              const basePreset = agePresets[presetKey];
              const jitter = ((swingsCountRef.current * 17) % 9) - 4;
              const clip = generatePlayableSwingClip({
                id: `clip-${Date.now()}`,
                swingNumber: swingsCountRef.current + 1,
                timestampIso: new Date().toISOString(),
                config: cfg,
                handedness: cfg.handedness,
                targetBatSpeedMph:
                  Math.round((basePreset.targetBatSpeedMph + jitter * 0.35) * 10) / 10,
                targetExitVeloMph:
                  Math.round((basePreset.targetExitVeloMph + jitter * 0.55) * 10) / 10,
                launchAngleDeg: Math.round((basePreset.launchAngleDeg + jitter * 0.45) * 10) / 10,
                attackAngleDeg: Math.round((basePreset.attackAngleDeg + jitter * 0.25) * 10) / 10,
                accentColor: pCtx.accentColor,
                jerseyNumber: pCtx.jerseyNumber,
                ageGroup: pCtx.ageGroup,
                visualOptions: visualOpts,
                profileId: curProf.id,
              });
              onSwingCapturedRef.current(clip, activityEvent);
              onSwingFinalizedRef.current(clip);
            } else {
              onNonSwingEventRef.current(activityEvent);
            }
          }

          drawTripodCalibrationOverlay(
            ctx,
            w,
            h,
            cfg,
            decision.state,
            liveOverlayRef.current,
            false,
            null,
            { showFramingGrid: false, tiltDeg: null, showCanvasRibbon: false, showCvDebug },
          );

          if (nowMs - lastUiUpdateMs > 120) {
            lastUiUpdateMs = nowMs;
            setLiveState({
              classification: decision.state,
              label: decision.label,
              detail: decision.detail,
              teeEnergy: simTel.teeMotionEnergy,
              boxEnergy: simTel.batterBoxMotionEnergy,
              flickerCompensated: false,
              cooldownRemainingMs: decision.cooldownRemainingMs ?? 0,
              usingWorker: visionClientRef.current?.isUsingWorker() ?? false,
            });
          }
        } else {
          const overlayExtras = {
            showFramingGrid: sourceMode === 'camera' && showFramingGridRef.current,
            tiltDeg: sourceMode === 'camera' ? tiltDegRef.current : null,
            showCanvasRibbon: false,
            showCvDebug,
          };

          const vid = videoRef.current;
          if (vid && vid.readyState >= 2) {
            const drawInfo = drawVideoSourceToCanvas(
              ctx,
              vid,
              w,
              h,
              sourceMode === 'camera' ? viewTransformRef.current : undefined,
            );
            if (sourceMode === 'camera') {
              if (drawInfo.aspectCropped !== aspectCroppedRef.current) {
                aspectCroppedRef.current = drawInfo.aspectCropped;
                setAspectCropped(drawInfo.aspectCropped);
              }
              if (
                drawInfo.srcW > 0 &&
                drawInfo.srcH > 0 &&
                (drawInfo.srcW !== lastVideoDimRef.current.w ||
                  drawInfo.srcH !== lastVideoDimRef.current.h)
              ) {
                lastVideoDimRef.current = { w: drawInfo.srcW, h: drawInfo.srcH };
                setCameraVideoSize({ width: drawInfo.srcW, height: drawInfo.srcH });
              }
            }

            const hasRvfc =
              typeof (vid as HTMLVideoElement & { requestVideoFrameCallback?: unknown })
                .requestVideoFrameCallback === 'function';
            if (!hasRvfc && !vid.paused && !scanningVideoRef.current) {
              const mt = vid.currentTime;
              if (Math.abs(mt - lastFallbackVideoTime) > 0.0005) {
                lastFallbackVideoTime = mt;
                const probe = videoProbeRef.current;
                const nativeFps =
                  sourceMode === 'video'
                    ? videoNativeFpsOverrideRef.current ?? probe?.detectedNativeFps ?? cfg.fps
                    : measuredFpsRef.current || cfg.fps;
                const playbackFps = sourceMode === 'video' ? probe?.playbackFps ?? 30 : nativeFps;
                const slowMoFactor =
                  sourceMode === 'video' && nativeFps > playbackFps * 1.15
                    ? nativeFps / playbackFps
                    : 1;
                processLiveMediaFrame(
                  vid,
                  (mt / slowMoFactor) * 1000,
                  mt * 1000,
                  nativeFps,
                  sourceMode,
                );
              }
            }

            drawTripodCalibrationOverlay(
              ctx,
              w,
              h,
              cfg,
              liveState.classification,
              liveOverlayRef.current,
              false,
              null,
              overlayExtras,
            );
          } else {
            ctx.fillStyle = '#0D131B';
            ctx.fillRect(0, 0, w, h);
            drawTripodCalibrationOverlay(
              ctx,
              w,
              h,
              cfg,
              'idle',
              liveOverlayRef.current,
              false,
              null,
              overlayExtras,
            );
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [sourceMode, processLiveMediaFrame, liveState.classification]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0.15, Math.min(0.85, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0.2, Math.min(0.8, (e.clientY - rect.top) / rect.height));
    onUpdateCalibration({
      ...calibration,
      teePoint: {
        x: Math.round(x * 1000) / 1000,
        y: Math.round(y * 1000) / 1000,
      },
    });
  };

  const handleOpenWizard = () => {
    try {
      const url = stageCanvasRef.current?.toDataURL('image/jpeg', 0.72) ?? null;
      setWizardPreviewUrl(url);
    } catch {
      setWizardPreviewUrl(null);
    }
    setWizardOpen(true);
  };

  const triggerSimAction = (action: SimActionType) => {
    if (sourceMode !== 'simulator') setSourceMode('simulator');
    simulatorRef.current.trigger(action, performance.now());
  };

  const handleCycleAutoRotate = () => {
    const idx = AUTO_ROTATE_CYCLE.indexOf(captureSettings.autoRotateInterval);
    const next = AUTO_ROTATE_CYCLE[(idx + 1) % AUTO_ROTATE_CYCLE.length];
    onUpdateCaptureSettings({ autoRotateInterval: next });
  };

  const handleVideoFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    scanAbortRef.current?.abort();
    setScanningVideo(false);
    setScanSummary(null);

    if (uploadedVideoUrl) URL.revokeObjectURL(uploadedVideoUrl);
    const url = URL.createObjectURL(file);
    setUploadedVideoUrl(url);
    setSourceMode('video');
    classifierRef.current.reset();
    visionClientRef.current?.reset();
    frameRingRef.current = [];
    barrelHistoryRef.current = [];
    ballHistoryRef.current = [];

    const probed = await probeVideoFile(file, videoRef.current);
    setVideoProbe(probed);
    setVideoRateOverride('auto');
    setVideoNativeFpsOverride(probed.detectedNativeFps);
    onUpdateCalibration({ ...calibrationRef.current, fps: probed.detectedNativeFps });
  };

  const handleRunFullVideoScan = async () => {
    const vid = videoRef.current;
    if (!vid || !videoProbe) return;
    scanAbortRef.current?.abort();
    const ac = new AbortController();
    scanAbortRef.current = ac;
    setScanningVideo(true);
    setScanProgress({ pct: 0, frames: 0 });
    setScanSummary(null);

    try {
      const result = await analyzeImportedVideoFile({
        videoEl: vid,
        config: calibrationRef.current,
        probe: videoProbe,
        rateOverride: videoRateOverride,
        nativeFpsOverride: videoNativeFpsOverride ?? videoProbe.detectedNativeFps,
        startingSwingNumber: swingsCountRef.current + 1,
        onProgress: (pct, frames) => setScanProgress({ pct, frames }),
        abortSignal: ac.signal,
      });

      result.clips.forEach((clip, idx) => {
        const evt =
          result.events.filter((ev) => ev.accepted)[idx] ?? {
            id: `evt-scan-${Date.now()}-${idx}`,
            timestampIso: new Date().toISOString(),
            classification: 'swing_detected' as const,
            label: `Slow-Mo Swing #${clip.swingNumber} captured`,
            detail: `Extracted at ${result.effectiveCaptureFps} fps exact-frame timing.`,
            accepted: true,
          };
        onSwingCapturedRef.current(clip, evt);
      });
      result.events
        .filter((ev) => !ev.accepted)
        .forEach((ev) => onNonSwingEventRef.current(ev));

      setScanSummary(
        `Scanned ${result.framesScanned} exact frames at ${result.effectiveCaptureFps} fps — captured ${result.clips.length} swing${result.clips.length === 1 ? '' : 's'}.`,
      );
    } finally {
      setScanningVideo(false);
    }
  };

  const handleExtractAroundCurrentFrame = async () => {
    const vid = videoRef.current;
    if (!vid || !videoProbe) return;
    setScanningVideo(true);
    setScanSummary(null);
    try {
      const clip = await extractClipAroundVideoTime({
        videoEl: vid,
        centerMediaTimeSec: vid.currentTime,
        config: calibrationRef.current,
        probe: videoProbe,
        rateOverride: videoRateOverride,
        nativeFpsOverride: videoNativeFpsOverride ?? videoProbe.detectedNativeFps,
        swingNumber: swingsCountRef.current + 1,
      });
      if (clip) {
        onSwingCapturedRef.current(clip, {
          id: `evt-man-${Date.now()}`,
          timestampIso: new Date().toISOString(),
          classification: 'swing_detected',
          label: `Manual Contact Capture #${clip.swingNumber}`,
          detail:
            clip.metrics.exitVelocityMph > 0
              ? `Exit ${clip.metrics.exitVelocityMph} mph · LA ${clip.metrics.launchAngleDeg}°`
              : `Captured ${clip.frames.length} exact frames around t = ${vid.currentTime.toFixed(2)}s`,
          accepted: true,
        });
        onSwingFinalizedRef.current(clip);
        setScanSummary(
          `Captured ${clip.frames.length} exact frames around ${vid.currentTime.toFixed(2)}s.`,
        );
      }
    } finally {
      setScanningVideo(false);
    }
  };

  const latestSwing = sessionSwings[sessionSwings.length - 1] ?? null;
  const latestSwingIsPr = Boolean(
    latestSwing &&
      latestSwing.metrics.exitVelocityMph > 0 &&
      personalBestEvMph > 0 &&
      latestSwing.metrics.exitVelocityMph >= personalBestEvMph - 0.05 &&
      sessionSwings.length >= 2,
  );
  const resolvedVideoTiming = videoProbe
    ? resolveSlowMoTiming({
        probe: videoProbe,
        rateOverride: videoRateOverride,
        nativeFpsOverride: videoNativeFpsOverride ?? videoProbe.detectedNativeFps,
      })
    : null;
  const activeNativeFps =
    resolvedVideoTiming?.nativeFps ?? videoNativeFpsOverride ?? calibration.fps;
  const activeSlowMoRatio = resolvedVideoTiming
    ? Math.round(resolvedVideoTiming.slowMoFactor * 10) / 10
    : 1;
  const activeFpsForHealth = sourceMode === 'camera' ? measuredFps : calibration.fps;

  return (
    <div className="max-w-4xl mx-auto space-y-3.5">
      {/* Live Switch-Hitter L/R Toggle Chip */}
      {activeProfile.handedness === 'S' && onSwitchSideToggle && (
        <div className="flex items-center justify-end gap-2 text-xs">
          <span className="text-[#8FA1B3]">Switch-hitter side:</span>
          <div
            className="inline-flex items-center rounded-lg bg-[#131A22] border border-[#24303F] p-0.5"
            role="group"
            aria-label="Live switch hitter side"
          >
            {(['LHH', 'RHH'] as const).map((side) => (
              <button
                key={side}
                type="button"
                aria-pressed={calibration.handedness === side}
                onClick={() => onSwitchSideToggle(side)}
                className={`min-h-[30px] px-2.5 rounded-md text-xs font-mono-tabular font-bold ${
                  calibration.handedness === side
                    ? 'bg-amber-500 text-[#0B0F14]'
                    : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                }`}
              >
                {side === 'LHH' ? 'L' : 'R'}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Auto-Rotate / Derby UP NEXT Banner */}
      {upNextBanner && upNextBanner.expiresAtMs > Date.now() && (
        <div
          data-testid="capture-up-next-banner"
          className="flex flex-wrap items-center justify-center gap-3 px-4 py-3 rounded-xl border border-white/20 text-center"
          style={{ backgroundColor: `${upNextBanner.nextAccentColor}24` }}
        >
          <span
            className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-mono-tabular font-bold text-[#0B0F14] shrink-0"
            style={{ backgroundColor: upNextBanner.nextAccentColor }}
          >
            #{upNextBanner.nextJerseyNumber}
          </span>
          <span className="font-display text-xl sm:text-2xl font-bold tracking-wide text-[#F4F7FA]">
            UP NEXT: {upNextBanner.nextPlayerName}
          </span>
          <span className="text-xs font-mono-tabular text-[#CBD5E1]">
            {upNextBanner.swingsPerTurn} swings
          </span>
        </div>
      )}

      {/* Post-Swing Toast with 1-Tap Reassign Hitter */}
      {recentToastClip && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#131A22] border border-emerald-500/40 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2 text-[#F4F7FA]">
            <span className="font-mono-tabular font-semibold text-emerald-300">
              Swing #{recentToastClip.swingNumber}: {recentToastClip.exitVelo.toFixed(1)} mph ·{' '}
              {recentToastClip.launchAngle.toFixed(1)}°
            </span>
            {profiles.length > 1 && onReassignSwing && (
              <div className="flex flex-wrap items-center gap-1.5 ml-1">
                <span className="text-[#8FA1B3]">Wrong kid? Move to:</span>
                {profiles
                  .filter((p) => p.id !== recentToastClip.profileId)
                  .map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onReassignSwing(recentToastClip.clipId, p.id)}
                      className="min-h-[30px] pl-1 pr-2 rounded-full bg-[#0B0F14] border text-[#F4F7FA] hover:bg-[#1A232E] flex items-center gap-1 font-semibold"
                      style={{ borderColor: `${p.accentColor}88` }}
                    >
                      <span
                        className="w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-mono-tabular font-bold text-[#0B0F14]"
                        style={{ backgroundColor: p.accentColor }}
                      >
                        {p.jerseyNumber}
                      </span>
                      {p.nickname?.trim() || p.name.split(/\s+/)[0]}
                    </button>
                  ))}
              </div>
            )}
          </div>
          {onDismissToast && (
            <button
              type="button"
              onClick={onDismissToast}
              className="text-[11px] text-[#8FA1B3] hover:text-[#F4F7FA] px-2 py-0.5"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Compact Derby Leaderboard in Capture View */}
      {cageMode === 'derby' && derbyStandings.length > 0 && (
        <div className="p-3 rounded-xl bg-[#131A22] border border-amber-500/40 flex flex-wrap items-center gap-3 text-xs">
          <span className="font-mono-tabular font-semibold text-amber-300 uppercase tracking-wider">
            Derby
          </span>
          {derbyStandings.map((entry, idx) => (
            <div
              key={entry.profileId}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0B0F14] border border-[#24303F]"
            >
              <span className="font-mono-tabular text-[#8FA1B3]">{idx + 1}.</span>
              <span
                className="w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-mono-tabular font-bold text-[#0B0F14]"
                style={{ backgroundColor: entry.accentColor }}
              >
                {entry.jerseyNumber}
              </span>
              <span className="font-semibold text-[#F4F7FA]">{entry.name}</span>
              <span className="font-mono-tabular text-amber-400 font-bold">
                {entry.points.toFixed(0)} pt
              </span>
              <span className="font-mono-tabular text-[#8FA1B3]">
                ({entry.swingsTaken}/{entry.swingsLimit})
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Main 16:9 Viewport with Minimal Live CaptureHudOverlay */}
      <div className="relative rounded-2xl overflow-hidden border border-[#24303F] bg-[#0D131B]">
        <video
          ref={videoRef}
          src={sourceMode === 'video' ? uploadedVideoUrl ?? undefined : undefined}
          playsInline
          muted
          loop={sourceMode === 'video' && !scanningVideo}
          controls={false}
          onLoadedMetadata={() => {
            const vid = videoRef.current;
            if (vid && sourceMode === 'camera' && vid.videoWidth > 0 && vid.videoHeight > 0) {
              lastVideoDimRef.current = { w: vid.videoWidth, h: vid.videoHeight };
              setCameraVideoSize({ width: vid.videoWidth, height: vid.videoHeight });
            }
            if (vid && videoProbe && (vid.videoWidth || vid.duration)) {
              setVideoProbe((prev) =>
                prev
                  ? {
                      ...prev,
                      width: vid.videoWidth || prev.width,
                      height: vid.videoHeight || prev.height,
                      durationSec:
                        Number.isFinite(vid.duration) && vid.duration > 0
                          ? Math.round(vid.duration * 100) / 100
                          : prev.durationSec,
                    }
                  : prev,
              );
            }
          }}
          className="hidden"
        />

        <canvas
          ref={stageCanvasRef}
          width={720}
          height={405}
          data-testid="capture-canvas"
          onClick={handleCanvasClick}
          title="Tap anywhere to position the tee cup calibration crosshair"
          className="w-full h-auto block cursor-crosshair"
        />

        <CaptureHudOverlay
          cagePhase={session.cagePhase}
          latestSwing={latestSwing}
          latestSwingIsPr={latestSwingIsPr}
          wakeLockActive={session.wakeLockActive}
          onOpenSwingReplay={onSelectSwingForReplay}
          onToggleFavoriteSwing={onToggleFavoriteSwing}
        />

        {/* Camera Error Overlay */}
        {sourceMode === 'camera' && cameraError && (
          <div className="absolute inset-0 z-10 bg-[#0B0F14]/90 flex flex-col items-center justify-center p-6 text-center">
            <ShieldAlert className="w-8 h-8 text-amber-400 mb-3" />
            <p className="text-sm font-semibold text-[#F4F7FA] max-w-md">{cameraError}</p>
            <div className="mt-4 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => void startLiveCamera()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold hover:bg-amber-400"
              >
                Retry Camera
              </button>
              <button
                type="button"
                onClick={() => setSourceMode('simulator')}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#1A232E] border border-[#24303F] text-sm font-medium text-[#F4F7FA]"
              >
                Use Simulator
              </button>
            </div>
          </div>
        )}

        {/* Upload Slow-Mo Empty Overlay */}
        {sourceMode === 'video' && !uploadedVideoUrl && (
          <div className="absolute inset-0 z-10 bg-[#0B0F14]/88 flex flex-col items-center justify-center p-6 text-center">
            <Film className="w-8 h-8 text-amber-400 mb-3" />
            <p className="text-sm font-semibold text-[#F4F7FA]">
              Import a native 120 / 240 fps Slow-Mo Clip (MP4 / MOV / WebM)
            </p>
            <label className="mt-4 min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold cursor-pointer hover:bg-amber-400">
              <Upload className="w-4 h-4" />
              Choose Slow-Mo Video
              <input
                type="file"
                accept="video/*"
                onChange={(e) => void handleVideoFileUpload(e)}
                className="sr-only"
              />
            </label>
          </div>
        )}
      </div>

      {/* Auto-Replay Hold Showcase Card (rendered outside overflow-hidden canvas so it never clips on mobile) */}
      {session.cagePhase === 'replay_hold' && session.replayHoldClip && (
        <ReplayHoldCard
          clip={session.replayHoldClip}
          activeProfile={activeProfile}
          isPersonalRecord={session.replayHoldIsPr}
          remainingMs={session.replayHoldRemainingMs}
          totalMs={session.replayHoldTotalMs}
          paused={session.replayHoldPaused}
          overlays={overlays}
          onDismiss={session.dismissReplayHold}
          onTogglePaused={session.toggleReplayHoldPaused}
          disableEmbedded3D={disableEmbedded3D}
        />
      )}

      {/* Camera Health Strip (shown during camera setup or when settings drawer is open) */}
      {(sourceMode === 'camera' || advancedOpen) && (
        <CameraHealthStrip
          measuredFps={activeFpsForHealth}
          lumaMean={lumaMean}
          tiltDeg={tiltDeg}
          calibration={calibration}
        />
      )}

      {/* Clean Primary Controls Dock */}
      <CaptureControlsDock
        sourceMode={sourceMode}
        onChangeSourceMode={setSourceMode}
        activeProfile={activeProfile}
        profilesCount={profiles.length}
        paused={session.paused}
        captureSettings={captureSettings}
        advancedOpen={advancedOpen}
        onSwitchProfileOffset={session.switchProfileByOffset}
        onTogglePause={session.togglePause}
        onReplayLast={session.triggerReplayLastSwing}
        hasSwings={sessionSwings.length > 0}
        onToggleMute={() =>
          onUpdateCaptureSettings({ audioMuted: !captureSettings.audioMuted })
        }
        onCycleAutoRotate={handleCycleAutoRotate}
        onToggleDerby={() =>
          onUpdateCaptureSettings({ derbyMode: !captureSettings.derbyMode })
        }
        onOpenWizard={handleOpenWizard}
        onToggleAdvanced={() => setAdvancedOpen((v) => !v)}
        onTriggerSimAction={triggerSimAction}
        swingsSinceRotate={session.swingsSinceRotate}
      />

      {/* Slow-Mo Video Decoder Controls (only when a video clip is loaded) */}
      {sourceMode === 'video' && uploadedVideoUrl && (
        <div className="p-4 rounded-xl bg-[#131A22] border border-[#24303F] space-y-3">
          {videoProbe && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#24303F]">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#F4F7FA]">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate">{videoProbe.fileName}</span>
                </div>
                <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                  {videoProbe.width}×{videoProbe.height} · {videoProbe.durationSec}s ·{' '}
                  {videoProbe.playbackFps} fps
                  {activeSlowMoRatio > 1 ? ` · ${activeSlowMoRatio}× Slow-Mo` : ''}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Slow-Mo rate"
                  value={videoRateOverride}
                  onChange={(e) => {
                    const nextRate = e.target.value as SlowMoRateOverride;
                    setVideoRateOverride(nextRate);
                    const resolved = resolveSlowMoTiming({
                      probe: videoProbe,
                      rateOverride: nextRate,
                      nativeFpsOverride: videoNativeFpsOverride ?? videoProbe.detectedNativeFps,
                    });
                    setVideoNativeFpsOverride(resolved.nativeFps);
                    onUpdateCalibration({ ...calibration, fps: resolved.nativeFps });
                  }}
                  className="min-h-[34px] px-2 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-mono-tabular text-amber-300"
                >
                  {SLOW_MO_RATE_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Native FPS"
                  value={activeNativeFps}
                  onChange={(e) => {
                    const nextFps = Number(e.target.value);
                    setVideoRateOverride('auto');
                    setVideoNativeFpsOverride(nextFps);
                    onUpdateCalibration({ ...calibration, fps: nextFps });
                  }}
                  className="min-h-[34px] px-2 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-mono-tabular text-amber-300"
                >
                  <option value={30}>30 fps</option>
                  <option value={60}>60 fps</option>
                  <option value={120}>120 fps</option>
                  <option value={240}>240 fps</option>
                </select>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={scanningVideo}
              onClick={() => void handleRunFullVideoScan()}
              className="min-h-[42px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <ScanSearch className="w-4 h-4" />
              {scanningVideo
                ? `Scanning ${scanProgress.pct}% (${scanProgress.frames}f)`
                : 'Scan Full Clip'}
            </button>
            <button
              type="button"
              disabled={scanningVideo}
              onClick={() => {
                const vid = videoRef.current;
                if (!vid) return;
                if (vid.paused) void vid.play();
                else vid.pause();
              }}
              className="min-h-[42px] px-3 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#F4F7FA]"
            >
              Play / Pause
            </button>
            <button
              type="button"
              disabled={scanningVideo}
              onClick={() => void handleExtractAroundCurrentFrame()}
              className="min-h-[42px] px-3 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-emerald-300"
            >
              Capture Here
            </button>
            <label className="min-h-[42px] inline-flex items-center px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-xs text-[#CBD5E1] cursor-pointer">
              Replace
              <input
                type="file"
                accept="video/*"
                onChange={(e) => void handleVideoFileUpload(e)}
                className="sr-only"
              />
            </label>
          </div>
          {scanSummary && <p className="text-xs text-emerald-300 font-medium">{scanSummary}</p>}
        </div>
      )}

      {/* Collapsible Advanced Camera, CV, Settings & Storage Guard Drawer */}
      {advancedOpen && (
        <CameraDirectorPanel
          sourceMode={sourceMode}
          cameraActive={cameraActive}
          devices={cameraDevices}
          activeOption={activeCameraOption}
          caps={cameraCaps}
          videoSize={cameraVideoSize}
          aspectCropped={aspectCropped}
          measuredFps={measuredFps}
          targetFps={targetCameraFps}
          resolutionPreset={resolutionPreset}
          hardwareZoom={hardwareZoom}
          viewTransform={viewTransform}
          focusLocked={focusLocked}
          focusDistance={focusDistance}
          fastShutterEnabled={fastShutterEnabled}
          exposureComp={exposureComp}
          torchEnabled={torchEnabled}
          showFramingGrid={showFramingGrid}
          tiltDeg={tiltDeg}
          needsMotionPermission={needsMotionPermission}
          directorMode={directorMode}
          usingWorker={liveState.usingWorker}
          wakeLockActive={session.wakeLockActive}
          probingFps={probingFps}
          probeNote={probeNote}
          scaleStaleNote={scaleStaleNote}
          calibration={calibration}
          captureSettings={captureSettings}
          teeLocation={teeLocation}
          activityEvents={activityEvents}
          storageStats={storageStats}
          onSelectDevice={handleSelectDevice}
          onFlipFacing={handleFlipFacing}
          onRescanDevices={() =>
            void enumerateClassifiedCameras().then((list) => setCameraDevices(list))
          }
          onChangeTargetFps={(fps) => {
            setProbeNote(null);
            setTargetCameraFps(fps);
            void startLiveCamera({ fps, keepZoom: true });
          }}
          onProbeMaxFps={() => void handleProbeMaxFps()}
          onChangeResolution={(preset) => {
            setProbeNote(null);
            setResolutionPreset(preset);
            void startLiveCamera({ preset, keepZoom: true });
          }}
          onChangeCombinedZoom={(z) => void handleChangeCombinedZoom(z)}
          onChangeViewTransform={setViewTransform}
          onToggleFocusLock={() => void applyCameraFocusLock(!focusLocked)}
          onChangeFocusDistance={(d) => void handleChangeFocusDistance(d)}
          onToggleFastShutter={() => void applyFastShutter(!fastShutterEnabled)}
          onChangeExposureComp={(ev) => void handleChangeExposureComp(ev)}
          onToggleTorch={() => void handleToggleTorch()}
          onToggleFramingGrid={() => setShowFramingGrid((v) => !v)}
          onRequestTiltPermission={() => void handleRequestTiltPermission()}
          onToggleDirectorMode={() => setDirectorMode((v) => !v)}
          onResetSensor={() => void startLiveCamera()}
          onUpdateCalibration={onUpdateCalibration}
          onUpdateCaptureSettings={onUpdateCaptureSettings}
          onUpdateTeeLocation={onUpdateTeeLocation}
          onStartNewSession={onStartNewSession}
          onPruneOldClips={onPruneOldClips}
        />
      )}

      {/* Compact Recent Session Swings List */}
      <section className="rounded-2xl bg-[#131A22] border border-[#24303F] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[#24303F] flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-[#F4F7FA]">
            Session Swings ({sessionSwings.length})
          </h2>
          <div className="flex items-center gap-2">
            {!tvPaired && onOpenTvPair && (
              <button
                type="button"
                onClick={onOpenTvPair}
                className="text-[11px] font-medium text-sky-300 hover:text-sky-200 inline-flex items-center gap-1"
              >
                <Tv className="w-3 h-3" />
                Pair Fire TV
              </button>
            )}
            <span className="text-[11px] text-[#8FA1B3] font-mono-tabular">
              {teeLocation} Tee
            </span>
          </div>
        </div>

        {sessionSwings.length === 0 ? (
          <p className="px-4 py-5 text-center text-xs text-[#8FA1B3]">
            Place a ball on the tee or tap Simulate Line Drive to begin.
          </p>
        ) : (
          <div className="divide-y divide-[#24303F]/70">
            {sessionSwings
              .slice()
              .reverse()
              .slice(0, 5)
              .map((clip) => (
                <div
                  key={clip.id}
                  className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#1A232E] transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => onSelectSwingForReplay(clip.id)}
                    className="flex-1 min-w-0 text-left flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#F4F7FA]">
                        <span className="font-mono-tabular">#{clip.swingNumber}</span>
                        <span
                          className={
                            clip.metrics.exitVelocityMph <= 0
                              ? 'text-rose-300'
                              : clip.metrics.isSweetSpot
                                ? 'text-emerald-400'
                                : 'text-[#CBD5E1]'
                          }
                        >
                          {clip.metrics.exitVelocityMph > 0
                            ? clip.metrics.battedBallType
                            : 'Unmeasured'}
                        </span>
                        {clip.metrics.measurementConfidence === 'low' && (
                          <span className="px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300 text-[9px] font-mono-tabular">
                            LOW CONF
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                        Bat {clip.metrics.batSpeedMph > 0 ? `${clip.metrics.batSpeedMph.toFixed(1)}` : '—'} ·{' '}
                        {clip.metrics.estimatedDistanceFt > 0 ? `${clip.metrics.estimatedDistanceFt} ft` : '—'}
                      </div>
                    </div>

                    <div className="text-right font-mono-tabular shrink-0">
                      <div className="text-sm font-bold text-[#F4F7FA]">
                        {clip.metrics.exitVelocityMph > 0
                          ? `${clip.metrics.exitVelocityMph.toFixed(1)} mph`
                          : '—'}
                      </div>
                      <div className="text-[11px] text-amber-400">
                        {clip.metrics.exitVelocityMph > 0
                          ? `LA ${clip.metrics.launchAngleDeg.toFixed(0)}°`
                          : 'Review'}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    aria-label={clip.isFavorite ? 'Remove favorite' : 'Star swing as favorite'}
                    onClick={() => onToggleFavoriteSwing(clip.id)}
                    className={`min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center transition-colors shrink-0 ${
                      clip.isFavorite
                        ? 'text-amber-400 bg-amber-500/12'
                        : 'text-[#64748B] hover:text-amber-300 hover:bg-[#0B0F14]'
                    }`}
                  >
                    <Star
                      className="w-4 h-4"
                      fill={clip.isFavorite ? 'currentColor' : 'none'}
                    />
                  </button>
                </div>
              ))}
          </div>
        )}
      </section>

      {/* Guided 2-Step Calibration Wizard Modal */}
      <CalibrationWizardModal
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        calibration={calibration}
        presets={calibrationPresets}
        measuredFps={activeFpsForHealth}
        lumaMean={lumaMean}
        tiltDeg={tiltDeg}
        needsMotionPermission={needsMotionPermission}
        onRequestTiltPermission={() => void handleRequestTiltPermission()}
        onUpdateCalibration={onUpdateCalibration}
        onSavePreset={onSaveCalibrationPreset}
        onDeletePreset={onDeleteCalibrationPreset}
        previewImageUrl={wizardPreviewUrl}
        isCameraMode={sourceMode === 'camera'}
        baseFovDeg={activeCameraOption?.estimatedHorizontalFovDeg ?? 66}
        hwZoom={cameraCaps.supportsHardwareZoom ? hardwareZoom : 1}
        swZoom={sourceMode === 'camera' ? viewTransform.softwareZoom : 1}
      />

      {/* 3-Second Undo Toast (Discard Swing) */}
      {session.undoToast && (
        <div
          role="status"
          data-testid="undo-toast"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-40 px-4 py-2.5 rounded-xl bg-[#131A22] border border-amber-500/60 shadow-2xl flex items-center gap-3 text-xs whitespace-nowrap"
        >
          <span className="text-[#F4F7FA]">
            Discarded Swing #{session.undoToast.clip.swingNumber}
          </span>
          <button
            type="button"
            onClick={session.undoDiscard}
            className="min-h-[30px] px-2.5 rounded-lg bg-amber-500 text-[#0B0F14] font-bold hover:bg-amber-400 inline-flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" />
            Undo
          </button>
        </div>
      )}

      {/* Brief Confirmation Toast (Reassign / Pause / Batter Switch) */}
      {!session.undoToast && session.infoToast && (
        <div
          role="status"
          data-testid="info-toast"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-xl bg-[#131A22]/95 border border-[#24303F] shadow-xl text-xs font-medium text-[#F4F7FA] whitespace-nowrap"
        >
          {session.infoToast.message}
        </div>
      )}
    </div>
  );
};
