import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Crosshair,
  Film,
  Info,
  Play,
  Ruler,
  ScanSearch,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Tv,
  Upload,
} from 'lucide-react';
import type {
  ActivityClassification,
  ActivityEvent,
  BallStreakDetection,
  CageSessionMode,
  CalibrationConfig,
  CameraDeviceOption,
  CameraResolutionPreset,
  CameraSourceMode,
  CameraTrackCapabilitiesSummary,
  CameraViewTransform,
  DerbyStanding,
  Handedness,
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
import {
  buildSwingMetrics,
  computeScaleCalibrationPpm,
  estimatePpmFromTripodDistance,
  getBallPhysicsPreset,
  getFrameRateAssessment,
} from '../engine/physics';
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
  calibration: CalibrationConfig;
  onUpdateCalibration: (next: CalibrationConfig) => void;
  sessionSwings: SwingClip[];
  activityEvents: ActivityEvent[];
  onSwingCaptured: (clip: SwingClip, event: ActivityEvent) => void;
  onNonSwingEvent: (event: ActivityEvent) => void;
  onSelectSwingForReplay: (clipId: string) => void;
  onUpdateTeeLocation: (teeLocation: 'Middle' | 'Inside' | 'Outside' | 'High' | 'Low') => void;
  onStartNewSession: (teeLocation: 'Middle' | 'Inside' | 'Outside' | 'High' | 'Low') => void;
  teeLocation: 'Middle' | 'Inside' | 'Outside' | 'High' | 'Low';
  onLiveStatusChange?: (status: TvLiveStatusPayload) => void;
  tvPaired?: boolean;
  onOpenTvPair?: () => void;
  profiles?: PlayerProfile[];
  onReassignSwing?: (clipId: string, targetProfileId: string) => void;
  onSwitchSideToggle?: (side: Handedness) => void;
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

interface LiveOverlayTelemetry {
  teeBallPos: Point2D | null;
  ballPos: Point2D | null;
  ballStreak: BallStreakDetection | null;
  barrelTip: Point2D | null;
  flickerCompensated: boolean;
  cooldownRemainingMs: number;
}

const DEFAULT_VIEW_TRANSFORM: CameraViewTransform = {
  softwareZoom: 1,
  panX: 0,
  panY: 0,
  mirrorHorizontal: false,
};

const SCALE_PRESETS = [
  { label: '30" Tee Stem', inches: 30 },
  { label: '33" Bat', inches: 33 },
  { label: '34" Bat', inches: 34 },
  { label: '24" Ref', inches: 24 },
] as const;

export const CaptureStudio: React.FC<CaptureStudioProps> = ({
  activeProfile,
  calibration,
  onUpdateCalibration,
  sessionSwings,
  activityEvents,
  onSwingCaptured,
  onNonSwingEvent,
  onSelectSwingForReplay,
  onUpdateTeeLocation,
  onStartNewSession,
  teeLocation,
  onLiveStatusChange,
  tvPaired = false,
  onOpenTvPair,
  profiles = [],
  onReassignSwing,
  onSwitchSideToggle,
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
  const [wakeLockActive, setWakeLockActive] = useState(false);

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

  const [showSensorGuide, setShowSensorGuide] = useState(false);

  // Two-tap scale calibration state
  const [scaleCalibMode, setScaleCalibMode] = useState(false);
  const [scalePresetInches, setScalePresetInches] = useState<number>(30);
  const [scalePresetLabel, setScalePresetLabel] = useState<string>('30" Tee Stem');
  const [scaleFirstTap, setScaleFirstTap] = useState<Point2D | null>(null);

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
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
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

  // Latest overlay telemetry for real-time ball/streak highlighting on the viewfinder
  const liveOverlayRef = useRef<LiveOverlayTelemetry>({
    teeBallPos: null,
    ballPos: null,
    ballStreak: null,
    barrelTip: null,
    flickerCompensated: false,
    cooldownRemainingMs: 0,
  });

  // Refs for latest props/state inside frame callbacks so loops never tear down
  const activeProfileRef = useRef(activeProfile);
  activeProfileRef.current = activeProfile;
  const calibrationRef = useRef(calibration);
  calibrationRef.current = calibration;
  const swingsCountRef = useRef(sessionSwings.length);
  swingsCountRef.current = sessionSwings.length;
  const onSwingCapturedRef = useRef(onSwingCaptured);
  onSwingCapturedRef.current = onSwingCaptured;
  const onNonSwingEventRef = useRef(onNonSwingEvent);
  onNonSwingEventRef.current = onNonSwingEvent;
  const onUpdateCalibrationRef = useRef(onUpdateCalibration);
  onUpdateCalibrationRef.current = onUpdateCalibration;
  const scaleCalibModeRef = useRef(scaleCalibMode);
  scaleCalibModeRef.current = scaleCalibMode;
  const scaleFirstTapRef = useRef(scaleFirstTap);
  scaleFirstTapRef.current = scaleFirstTap;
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

  // Live exact-frame buffers (raw offscreen canvases — JPEG encoding happens ONLY on swing capture)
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

  // Auto-enable Director layout when Fire TV becomes paired
  useEffect(() => {
    if (tvPaired) {
      setDirectorMode(true);
    }
  }, [tvPaired]);

  const onLiveStatusChangeRef = useRef(onLiveStatusChange);
  onLiveStatusChangeRef.current = onLiveStatusChange;
  const lastStatusEmitRef = useRef<{ key: string; atMs: number }>({ key: '', atMs: 0 });

  const cameraSummaryString =
    sourceMode === 'camera' && activeCameraOption
      ? `${activeCameraOption.shortBadge} · ${
          cameraVideoSize.width > 0 ? `${cameraVideoSize.width}×${cameraVideoSize.height}` : resolutionPreset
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
    const key = `${liveState.classification}|${liveState.label}|${lockoutBucket}|${sourceMode}|${activeFps}|${teeLocation}|${cameraSummaryString ?? ''}`;
    const isTransition = key !== lastStatusEmitRef.current.key;
    if (!isTransition && now - lastStatusEmitRef.current.atMs < 250) {
      return;
    }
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
    });
  }, [liveState, sourceMode, calibration.fps, measuredFps, teeLocation, cameraSummaryString]);

  // Terminate worker cleanly on unmount
  useEffect(() => {
    return () => {
      visionClientRef.current?.terminate();
      scanAbortRef.current?.abort();
    };
  }, []);

  const releaseWakeLock = useCallback(async () => {
    if (wakeLockRef.current) {
      try {
        await wakeLockRef.current.release();
      } catch {
        // Ignore release error
      }
      wakeLockRef.current = null;
      setWakeLockActive(false);
    }
  }, []);

  const acquireWakeLock = useCallback(async () => {
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (!nav.wakeLock?.request) return;
    try {
      const sentinel = await nav.wakeLock.request('screen');
      wakeLockRef.current = sentinel;
      setWakeLockActive(true);
    } catch {
      setWakeLockActive(false);
    }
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
    void releaseWakeLock();
  }, [releaseWakeLock]);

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
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Camera API is unavailable in this browser context. Use Cage Simulator or Import Slow-Mo Video to analyze swings.',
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
        void acquireWakeLock();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Camera permission denied';
        setCameraError(
          `Unable to start camera (${msg}). Grant camera access on your phone or switch to Cage Simulator / Import Video.`,
        );
        setCameraActive(false);
      }
    },
    [stopCameraStream, acquireWakeLock, syncCalibrationForOpticalChange],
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

  const handleRescanDevices = () => {
    void enumerateClassifiedCameras().then((list) => setCameraDevices(list));
  };

  const handleChangeTargetFps = (fps: number) => {
    setProbeNote(null);
    setTargetCameraFps(fps);
    void startLiveCamera({ fps, keepZoom: true });
  };

  const handleChangeResolution = (preset: CameraResolutionPreset) => {
    setProbeNote(null);
    setResolutionPreset(preset);
    void startLiveCamera({ preset, keepZoom: true });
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
      if (videoRef.current) {
        setCameraVideoSize({
          width: videoRef.current.videoWidth || info?.caps.reportedWidth || 0,
          height: videoRef.current.videoHeight || info?.caps.reportedHeight || 0,
        });
      }
      onUpdateCalibrationRef.current({
        ...calibrationRef.current,
        fps: result.measuredFps,
      });
      void acquireWakeLock();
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
      if (applied) {
        nextHwZoom = Math.round(clampedHw * 100) / 100;
        setHardwareZoom(nextHwZoom);
      } else {
        nextHwZoom = hardwareZoom;
      }
      nextSwZoom = Math.max(1, Math.min(3, Math.round((targetTotalZoom / Math.max(0.5, nextHwZoom)) * 100) / 100));
    } else {
      nextHwZoom = 1;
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
    const ok = await applyTrackConstraintSafe(track, {
      focusMode: lock ? 'manual' : 'continuous',
    });
    if (ok) {
      setFocusLocked(lock);
      return;
    }
    const fallbackOk = await applyTrackConstraintSafe(track, {
      focusMode: lock ? 'single-shot' : 'continuous',
    });
    if (fallbackOk) {
      setFocusLocked(lock);
    }
  };

  const handleChangeFocusDistance = async (dist: number) => {
    setFocusDistance(dist);
    const track = streamRef.current?.getVideoTracks()[0];
    const ok = await applyTrackConstraintSafe(track, {
      focusMode: 'manual',
      focusDistance: dist,
    });
    if (ok) setFocusLocked(true);
  };

  const applyFastShutter = async (fast: boolean) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (fast && cameraCaps.minExposureTime !== undefined) {
      const target = Math.max(
        cameraCaps.minExposureTime,
        Math.min(cameraCaps.maxExposureTime ?? 40, 20),
      );
      const ok = await applyTrackConstraintSafe(track, {
        exposureMode: 'manual',
        exposureTime: target,
      });
      if (ok) setFastShutterEnabled(true);
    } else {
      const ok = await applyTrackConstraintSafe(track, {
        exposureMode: 'continuous',
      });
      if (ok) setFastShutterEnabled(false);
    }
  };

  const handleChangeExposureComp = async (ev: number) => {
    setExposureComp(ev);
    const track = streamRef.current?.getVideoTracks()[0];
    await applyTrackConstraintSafe(track, { exposureCompensation: ev });
  };

  const handleToggleTorch = async () => {
    const next = !torchEnabled;
    const track = streamRef.current?.getVideoTracks()[0];
    const ok = await applyTrackConstraintSafe(track, { torch: next });
    if (ok) setTorchEnabled(next);
  };

  const handleRequestTiltPermission = async () => {
    const devOri = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOri?.requestPermission === 'function') {
      try {
        const res = await devOri.requestPermission();
        if (res === 'granted') {
          setNeedsMotionPermission(false);
        }
      } catch {
        // Ignore permission denial
      }
    }
  };

  // Passive Android deviceorientation horizon tilt listener (never auto-prompts iOS)
  useEffect(() => {
    if (sourceMode !== 'camera' || typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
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
  }, [sourceMode]);

  // Listen for hot-plugged USB / virtual cameras while in camera mode
  useEffect(() => {
    if (sourceMode !== 'camera' || !navigator.mediaDevices?.addEventListener) return;
    const onDeviceChange = () => {
      void enumerateClassifiedCameras().then((list) => setCameraDevices(list));
    };
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    return () => navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
  }, [sourceMode]);

  // Re-acquire screen wake lock if phone wakes / returns to tab during camera session
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && sourceMode === 'camera' && cameraActive) {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [sourceMode, cameraActive, acquireWakeLock]);

  useEffect(() => {
    if (sourceMode === 'camera') {
      void startLiveCamera();
    } else {
      stopCameraStream();
    }
    return () => {
      stopCameraStream();
    };
  }, [sourceMode, startLiveCamera, stopCameraStream]);

  // Helper to process one real decoded camera/video frame using true media timestamp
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
      const cfg: CalibrationConfig = {
        ...calibrationRef.current,
        fps: resolvedFps,
      };
      const client = visionClientRef.current;
      if (!client || client.isBusy()) return;

      // Capture lightweight canvas copy immediately before async worker completes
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
        };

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

        // Store EVERY analyzed frame in the ring buffer (no frameCounter % 2 dropping!)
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

            // Encode buffered offscreen canvases to JPEG only once per swing (not every frame!)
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
              // Never substitute fabricated 68.5 / 82.4 fallback speeds — keep honest optical metrics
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

  // Use requestVideoFrameCallback for exact decoded frame ingestion in camera & video modes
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
            sourceMode === 'video'
              ? (mediaSec / resolvedTiming.slowMoFactor) * 1000
              : exactTsMs;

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

  // Main real-time viewport renderer (simulator + live camera/video viewfinder & overlays)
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
            scaleCalibModeRef.current,
            scaleFirstTapRef.current,
            { showFramingGrid: false, tiltDeg: null },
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
          // Real phone camera OR uploaded Slow-Mo video
          const activeOpt = activeCameraOptionRef.current;
          const effHwZoom = cameraCapsRef.current.supportsHardwareZoom ? hardwareZoomRef.current : 1;
          const totalZ =
            Math.round(effHwZoom * viewTransformRef.current.softwareZoom * 100) / 100;
          const cameraTag =
            sourceMode === 'camera' && activeOpt
              ? `${activeOpt.shortBadge} ${totalZ.toFixed(1)}×`
              : undefined;
          const overlayExtras = {
            showFramingGrid: sourceMode === 'camera' && showFramingGridRef.current,
            tiltDeg: sourceMode === 'camera' ? tiltDegRef.current : null,
            cameraTag,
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

            // Fallback frame analysis for browsers without requestVideoFrameCallback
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
              scaleCalibModeRef.current,
              scaleFirstTapRef.current,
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
              scaleCalibModeRef.current,
              scaleFirstTapRef.current,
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
    const rawX = (e.clientX - rect.left) / rect.width;
    const rawY = (e.clientY - rect.top) / rect.height;

    if (scaleCalibMode) {
      const pt: Point2D = {
        x: Math.round(Math.max(0.02, Math.min(0.98, rawX)) * 1000) / 1000,
        y: Math.round(Math.max(0.02, Math.min(0.98, rawY)) * 1000) / 1000,
      };
      if (!scaleFirstTap) {
        setScaleFirstTap(pt);
      } else {
        try {
          const ppm = Math.round(
            computeScaleCalibrationPpm(scaleFirstTap, pt, scalePresetInches, 640, 360),
          );
          onUpdateCalibration({
            ...calibration,
            pixelsPerMeter: ppm,
            scaleReference: {
              p1: scaleFirstTap,
              p2: pt,
              referenceInches: scalePresetInches,
              label: scalePresetLabel,
            },
          });
          setScaleFirstTap(null);
          setScaleCalibMode(false);
          setScaleStaleNote(null);
        } catch {
          setScaleFirstTap(pt);
        }
      }
      return;
    }

    const x = Math.max(0.15, Math.min(0.85, rawX));
    const y = Math.max(0.2, Math.min(0.8, rawY));
    onUpdateCalibration({
      ...calibration,
      teePoint: {
        x: Math.round(x * 1000) / 1000,
        y: Math.round(y * 1000) / 1000,
      },
    });
  };

  const triggerSimAction = (action: SimActionType) => {
    if (sourceMode !== 'simulator') {
      setSourceMode('simulator');
    }
    simulatorRef.current.trigger(action, performance.now());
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
    onUpdateCalibration({
      ...calibrationRef.current,
      fps: probed.detectedNativeFps,
    });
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
              ? `Exit ${clip.metrics.exitVelocityMph} mph · LA ${clip.metrics.launchAngleDeg}° · ${clip.frames.length} exact frames`
              : `Captured ${clip.frames.length} exact frames around t = ${vid.currentTime.toFixed(2)}s`,
          accepted: true,
        });
        setScanSummary(
          `Captured ${clip.frames.length} exact frames around ${vid.currentTime.toFixed(2)}s — open Replay to inspect.`,
        );
      }
    } finally {
      setScanningVideo(false);
    }
  };

  const handleHandednessChange = (handedness: Handedness) => {
    onUpdateCalibration({
      ...calibration,
      handedness,
      launchDirection: handedness === 'RHH' ? 'right' : 'left',
    });
  };

  const handleDistanceChange = (distanceM: number) => {
    const baseFov = activeCameraOption?.estimatedHorizontalFovDeg ?? 66;
    const hwZoom = sourceMode === 'camera' && cameraCaps.supportsHardwareZoom ? hardwareZoom : 1;
    const swZoom = sourceMode === 'camera' ? viewTransform.softwareZoom : 1;
    setScaleStaleNote(null);
    onUpdateCalibration({
      ...calibration,
      cameraDistanceM: distanceM,
      pixelsPerMeter: Math.round(
        sourceMode === 'camera'
          ? estimateCameraPpm(distanceM, baseFov, hwZoom, swZoom, 640)
          : estimatePpmFromTripodDistance(distanceM, 640),
      ),
      scaleReference: null,
    });
  };

  const latestSwing = sessionSwings[sessionSwings.length - 1] ?? null;
  const fpsInfo = getFrameRateAssessment(calibration.fps);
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
  const isCameraDirector = sourceMode === 'camera' && directorMode;

  const sessionClipsList =
    sessionSwings.length === 0 ? (
      <div className="p-6 rounded-xl bg-[#131A22] border border-[#24303F] text-center text-sm text-[#8FA1B3]">
        No swings captured in this session yet. Take a swing off the tee, import a Slow-Mo clip, or click Simulate Line Drive above.
      </div>
    ) : (
      <div
        className={`divide-y divide-[#24303F] overflow-hidden ${
          isCameraDirector ? '' : 'rounded-xl bg-[#131A22] border border-[#24303F]'
        }`}
      >
        {sessionSwings
          .slice()
          .reverse()
          .slice(0, 6)
          .map((clip) => (
            <button
              key={clip.id}
              type="button"
              onClick={() => onSelectSwingForReplay(clip.id)}
              className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-4 text-left hover:bg-[#1A232E] transition-colors"
            >
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-[#F4F7FA]">
                  <span className="font-mono-tabular">Swing #{clip.swingNumber}</span>
                  <span className="text-[#8FA1B3] font-normal">·</span>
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
                  {(clip.sourceType === 'camera' || clip.sourceType === 'video') && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-mono-tabular">
                      VIDEO
                    </span>
                  )}
                </div>
                <div className="text-xs text-[#8FA1B3] font-mono-tabular mt-0.5">
                  Bat {clip.metrics.batSpeedMph > 0 ? `${clip.metrics.batSpeedMph.toFixed(1)} mph` : '—'} ·
                  Attack{' '}
                  {clip.metrics.batSpeedMph > 0
                    ? `${clip.metrics.attackAngleDeg >= 0 ? '+' : ''}${clip.metrics.attackAngleDeg.toFixed(1)}°`
                    : '—'}{' '}
                  · {clip.metrics.estimatedDistanceFt > 0 ? `${clip.metrics.estimatedDistanceFt} ft` : '—'}
                </div>
              </div>

              <div className="text-right shrink-0">
                <div className="text-base font-mono-tabular font-bold text-[#F4F7FA]">
                  {clip.metrics.exitVelocityMph > 0 ? (
                    <>
                      {clip.metrics.exitVelocityMph.toFixed(1)}
                      <span className="text-[11px] font-normal text-[#8FA1B3] ml-1">mph</span>
                    </>
                  ) : (
                    <span className="text-xs text-rose-300">—</span>
                  )}
                </div>
                <div className="text-xs font-mono-tabular text-amber-400">
                  {clip.metrics.exitVelocityMph > 0
                    ? `LA ${clip.metrics.launchAngleDeg.toFixed(1)}°`
                    : 'Review clip'}
                </div>
              </div>
            </button>
          ))}
      </div>
    );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-6 items-start">
      {/* Left / Primary Optical Stage */}
      <div className="space-y-4">
        {/* Source & Drill Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="Optical input source"
            className="w-full sm:w-auto grid grid-cols-3 sm:inline-flex items-center p-1 bg-[#131A22] border border-[#24303F] rounded-xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === 'simulator'}
              onClick={() => setSourceMode('simulator')}
              className={`min-h-[40px] px-2 sm:px-3.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 ${
                sourceMode === 'simulator'
                  ? 'bg-[#24303F] text-[#F4F7FA]'
                  : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
              }`}
            >
              <Play className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">Simulator</span>
              <span className="hidden sm:inline">Cage Simulator</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === 'camera'}
              onClick={() => setSourceMode('camera')}
              className={`min-h-[40px] px-2 sm:px-3.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 ${
                sourceMode === 'camera'
                  ? 'bg-[#24303F] text-[#F4F7FA]'
                  : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
              }`}
            >
              <Camera className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">Camera</span>
              <span className="hidden sm:inline">Phone Camera</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === 'video'}
              onClick={() => setSourceMode('video')}
              className={`min-h-[40px] px-2 sm:px-3.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 ${
                sourceMode === 'video'
                  ? 'bg-[#24303F] text-[#F4F7FA]'
                  : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
              }`}
            >
              <Upload className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">Slow-Mo</span>
              <span className="hidden sm:inline">Import Slow-Mo</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-[#8FA1B3]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#F4F7FA]">
              <span
                className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-mono-tabular font-bold text-[#0B0F14]"
                style={{ backgroundColor: activeProfile.accentColor }}
              >
                #{activeProfile.jerseyNumber}
              </span>
              {activeProfile.name}
            </span>
            {activeProfile.handedness === 'S' && onSwitchSideToggle ? (
              <div
                className="inline-flex items-center rounded-md bg-[#131A22] border border-[#24303F] p-0.5"
                role="group"
                aria-label="Live switch hitter side"
              >
                {(['LHH', 'RHH'] as const).map((side) => (
                  <button
                    key={side}
                    type="button"
                    aria-pressed={calibration.handedness === side}
                    onClick={() => onSwitchSideToggle(side)}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono-tabular font-bold ${
                      calibration.handedness === side
                        ? 'bg-amber-500 text-[#0B0F14]'
                        : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                    }`}
                  >
                    {side === 'LHH' ? 'L' : 'R'}
                  </button>
                ))}
              </div>
            ) : (
              <span className="font-mono-tabular">{calibration.handedness}</span>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">
              {getBallPhysicsPreset(activeProfile.ballType).shortLabel}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">{calibration.fps} fps</span>
            {activeProfile.personalRecords.maxExitVelo > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular text-amber-400 font-semibold">
                  PR {activeProfile.personalRecords.maxExitVelo.toFixed(1)}
                </span>
              </>
            )}
          </div>
        </div>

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
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="font-mono-tabular font-semibold">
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

        {/* Scale Calibration Instruction Banner */}
        {scaleCalibMode && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-xs">
            <div className="flex items-center gap-2 text-amber-200 font-medium">
              <Ruler className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                {!scaleFirstTap
                  ? `Tap Point 1 (start of ${scalePresetLabel}) on the video frame`
                  : `Tap Point 2 (end of ${scalePresetLabel}) to lock real-world px/m scale`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setScaleCalibMode(false);
                setScaleFirstTap(null);
              }}
              className="px-2.5 py-1 rounded-lg bg-[#0B0F14] border border-amber-500/30 text-amber-200 hover:bg-[#131A22]"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Main 16:9 Tripod Camera Viewport */}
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
            title={
              scaleCalibMode
                ? 'Tap two endpoints of your reference object (tee stem or bat)'
                : 'Tap anywhere to position the tee cup calibration crosshair'
            }
            className="w-full h-auto block cursor-crosshair"
          />

          {/* Camera Error Overlay */}
          {sourceMode === 'camera' && cameraError && (
            <div className="absolute inset-0 bg-[#0B0F14]/88 flex flex-col items-center justify-center p-6 text-center">
              <ShieldAlert className="w-8 h-8 text-amber-400 mb-3" />
              <p className="text-sm font-semibold text-[#F4F7FA] max-w-md">{cameraError}</p>
              <div className="mt-4 flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={() => void startLiveCamera()}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold hover:bg-amber-400 transition-colors"
                >
                  Retry Camera
                </button>
                <button
                  type="button"
                  onClick={() => setSourceMode('simulator')}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#1A232E] border border-[#24303F] text-sm font-medium text-[#F4F7FA] hover:bg-[#24303F] transition-colors"
                >
                  Use Cage Simulator
                </button>
              </div>
            </div>
          )}

          {/* Upload Slow-Mo Empty Overlay */}
          {sourceMode === 'video' && !uploadedVideoUrl && (
            <div className="absolute inset-0 bg-[#0B0F14]/85 flex flex-col items-center justify-center p-6 text-center">
              <Film className="w-8 h-8 text-amber-400 mb-3" />
              <p className="text-sm font-semibold text-[#F4F7FA]">
                Import a native 120 / 240 fps Phone Slow-Mo Clip (MP4 / MOV / WebM)
              </p>
              <p className="text-xs text-[#8FA1B3] mt-1 max-w-md">
                TeeOptics probes container metadata to detect native Slow-Mo FPS, lets you lock the tee reticle & 2-tap scale, and decodes exact frames without browser frame skipping.
              </p>
              <label className="mt-4 min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold cursor-pointer hover:bg-amber-400 transition-colors">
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

        {/* Live Optical Activity Classifier Strip */}
        <div
          data-testid="classifier-status"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#131A22] border border-[#24303F]"
        >
          <div className="flex items-start sm:items-center gap-3">
            <span
              className={`mt-0.5 sm:mt-0 shrink-0 text-xs font-mono-tabular font-semibold ${
                liveState.cooldownRemainingMs > 0
                  ? 'text-cyan-400'
                  : liveState.classification === 'swing_detected'
                    ? 'text-emerald-400'
                    : liveState.classification === 'ball_ready'
                      ? 'text-amber-400'
                      : 'text-[#8FA1B3]'
              }`}
            >
              {liveState.cooldownRemainingMs > 0
                ? '◉ LOCKOUT'
                : liveState.classification === 'swing_detected'
                  ? '● CAPTURED'
                  : liveState.classification === 'ball_ready'
                    ? '● ARMED'
                    : liveState.classification === 'setting_ball' ||
                        liveState.classification === 'getting_set' ||
                        liveState.classification === 'practice_swing'
                      ? '▲ FILTERED'
                      : '○ STANDBY'}
            </span>
            <div>
              <p className="text-sm font-semibold text-[#F4F7FA] leading-tight">{liveState.label}</p>
              <p className="text-xs text-[#8FA1B3] mt-0.5">{liveState.detail}</p>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs font-mono-tabular text-[#8FA1B3] shrink-0">
            {liveState.flickerCompensated && (
              <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[10px]">
                LED FILTER
              </span>
            )}
            <span>Tee Δ {Math.round(liveState.teeEnergy * 100)}%</span>
            <span aria-hidden="true">·</span>
            <span>Box Δ {Math.round(liveState.boxEnergy * 100)}%</span>
          </div>
        </div>

        {/* Interactive Action Bar (Simulator Drills or Slow-Mo Video Decoder or Camera Controls) */}
        {sourceMode === 'simulator' && (
          <div className="p-4 rounded-xl bg-[#131A22] border border-[#24303F] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F4F7FA]">
                Optical Pipeline Test Bench
              </h2>
              <span className="text-xs text-[#8FA1B3]">
                Tap canvas to recalibrate tee reticle
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => triggerSimAction('swing_line_drive')}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold hover:bg-amber-400 active:scale-[0.98] transition-all whitespace-nowrap shrink-0"
              >
                Simulate Line Drive
              </button>
              <button
                type="button"
                onClick={() => triggerSimAction('swing_fly_ball')}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#1A232E] border border-[#24303F] text-sm font-medium text-[#F4F7FA] hover:bg-[#24303F] transition-colors whitespace-nowrap shrink-0"
              >
                Fly Ball Swing
              </button>
              <button
                type="button"
                onClick={() => triggerSimAction('swing_ground_ball')}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#1A232E] border border-[#24303F] text-sm font-medium text-[#F4F7FA] hover:bg-[#24303F] transition-colors whitespace-nowrap shrink-0"
              >
                Ground Ball Swing
              </button>
            </div>

            <div className="pt-2 border-t border-[#24303F]/80 flex flex-wrap items-center gap-2">
              <span className="text-xs text-[#8FA1B3] mr-1">Test non-swing filter:</span>
              <button
                type="button"
                onClick={() => triggerSimAction('setting_ball')}
                className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:border-[#3B4C63] transition-colors whitespace-nowrap shrink-0"
              >
                Test: Set Ball
              </button>
              <button
                type="button"
                onClick={() => triggerSimAction('getting_set')}
                className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:border-[#3B4C63] transition-colors whitespace-nowrap shrink-0"
              >
                Test: Stance Waggle
              </button>
              <button
                type="button"
                onClick={() => triggerSimAction('practice_swing')}
                className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:border-[#3B4C63] transition-colors whitespace-nowrap shrink-0"
              >
                Test: Practice Swing
              </button>
            </div>
          </div>
        )}

        {sourceMode === 'video' && uploadedVideoUrl && (
          <div className="p-4 rounded-xl bg-[#131A22] border border-[#24303F] space-y-3">
            {/* Probed Slow-Mo Metadata Header */}
            {videoProbe && (
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#24303F]">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#F4F7FA]">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="truncate">{videoProbe.fileName}</span>
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                    {videoProbe.width}×{videoProbe.height} · {videoProbe.durationSec}s · Container{' '}
                    {videoProbe.playbackFps} fps
                    {activeSlowMoRatio > 1 ? ` · ${activeSlowMoRatio}× Slow-Mo` : ''}
                    {videoProbe.containerCodec ? ` · ${videoProbe.containerCodec}` : ''}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor="video-slowmo-rate"
                    className="text-[11px] text-[#8FA1B3] whitespace-nowrap"
                  >
                    Slow-Mo Rate
                  </label>
                  <select
                    id="video-slowmo-rate"
                    value={videoRateOverride}
                    onChange={(e) => {
                      const nextRate = e.target.value as SlowMoRateOverride;
                      setVideoRateOverride(nextRate);
                      if (videoProbe) {
                        const resolved = resolveSlowMoTiming({
                          probe: videoProbe,
                          rateOverride: nextRate,
                          nativeFpsOverride: videoNativeFpsOverride ?? videoProbe.detectedNativeFps,
                        });
                        setVideoNativeFpsOverride(resolved.nativeFps);
                        onUpdateCalibration({ ...calibration, fps: resolved.nativeFps });
                      }
                    }}
                    className="min-h-[34px] px-2 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-mono-tabular text-amber-300"
                  >
                    {SLOW_MO_RATE_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>

                  <label
                    htmlFor="video-native-fps"
                    className="text-[11px] text-[#8FA1B3] whitespace-nowrap"
                  >
                    Native FPS
                  </label>
                  <select
                    id="video-native-fps"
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

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={scanningVideo}
                  onClick={() => void handleRunFullVideoScan()}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold hover:bg-amber-400 disabled:opacity-50 flex items-center gap-1.5 transition-colors"
                >
                  <ScanSearch className="w-4 h-4" />
                  {scanningVideo
                    ? `Scanning ${scanProgress.pct}% (${scanProgress.frames}f)`
                    : 'Scan Full Clip (Exact Frames)'}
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
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#24303F]"
                >
                  Play / Pause
                </button>
                <button
                  type="button"
                  disabled={scanningVideo}
                  onClick={() => void handleExtractAroundCurrentFrame()}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-emerald-300 hover:bg-[#24303F]"
                >
                  Capture Swing Here
                </button>
                <label className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#0B0F14] border border-[#24303F] text-xs font-medium text-[#CBD5E1] cursor-pointer hover:bg-[#1A232E]">
                  Replace
                  <input
                    type="file"
                    accept="video/*"
                    onChange={(e) => void handleVideoFileUpload(e)}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>

            {scanningVideo && (
              <div className="w-full h-1.5 rounded-full bg-[#0B0F14] overflow-hidden">
                <div
                  className="h-full bg-amber-500 transition-all duration-150"
                  style={{ width: `${scanProgress.pct}%` }}
                />
              </div>
            )}

            {scanSummary && (
              <p className="text-xs text-emerald-300 font-medium">{scanSummary}</p>
            )}
          </div>
        )}

        {sourceMode === 'camera' && cameraActive && (
          <>
            <CameraDirectorPanel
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
              wakeLockActive={wakeLockActive}
              probingFps={probingFps}
              probeNote={probeNote}
              scaleStaleNote={scaleStaleNote}
              onSelectDevice={handleSelectDevice}
              onFlipFacing={handleFlipFacing}
              onRescanDevices={handleRescanDevices}
              onChangeTargetFps={handleChangeTargetFps}
              onProbeMaxFps={() => void handleProbeMaxFps()}
              onChangeResolution={handleChangeResolution}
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
            />

            {directorMode && (
              <div className="px-4 py-3 rounded-xl bg-[#131A22] border border-[#24303F] flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Tv className={`w-4 h-4 ${tvPaired ? 'text-emerald-400' : 'text-[#8FA1B3]'}`} />
                  <span className="font-semibold text-[#F4F7FA]">TV Live Director</span>
                  {tvPaired ? (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-mono-tabular">
                      PAIRED
                    </span>
                  ) : (
                    <span className="text-[#8FA1B3]">Phone acts as tripod controller</span>
                  )}
                  <span className="text-[#475569]">·</span>
                  <span className="font-mono-tabular text-[#CBD5E1]">
                    {calibration.pixelsPerMeter} px/m{calibration.scaleReference ? ' (2-tap)' : ' (est)'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setScaleFirstTap(null);
                      setScaleCalibMode((m) => !m);
                    }}
                    className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                      scaleCalibMode
                        ? 'bg-amber-500 text-[#0B0F14] border-amber-500 font-semibold'
                        : 'bg-[#0B0F14] border-[#24303F] text-[#CBD5E1] hover:border-[#3B4C63]'
                    }`}
                  >
                    <Ruler className="w-3.5 h-3.5" />
                    {scaleCalibMode ? 'Tap 2 Points…' : '2-Tap Scale'}
                  </button>
                  {!tvPaired && onOpenTvPair && (
                    <button
                      type="button"
                      onClick={onOpenTvPair}
                      className="min-h-[34px] px-2.5 rounded-lg bg-sky-500/15 border border-sky-500/40 text-sky-300 font-medium inline-flex items-center gap-1.5 hover:bg-sky-500/25"
                    >
                      <Tv className="w-3.5 h-3.5" />
                      Pair Fire TV
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {/* Recent Captured Swings Strip */}
        {isCameraDirector ? (
          <details className="rounded-xl bg-[#131A22] border border-[#24303F] overflow-hidden">
            <summary className="list-none cursor-pointer px-4 py-3 flex items-center justify-between text-xs hover:bg-[#1A232E] transition-colors">
              <span className="font-semibold text-[#F4F7FA]">
                Session Clips ({sessionSwings.length})
              </span>
              <span className="text-[#8FA1B3]">Tap to expand clip list</span>
            </summary>
            <div className="border-t border-[#24303F]">{sessionClipsList}</div>
          </details>
        ) : (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#F4F7FA]">
                Session Clips ({sessionSwings.length})
              </h2>
              <span className="text-xs text-[#8FA1B3]">
                Select any clip for slow-motion frame review
              </span>
            </div>
            {sessionClipsList}
          </div>
        )}
      </div>

      {/* Right Telemetry, Calibration & Activity Log Column */}
      <aside className="space-y-5">
        {/* Latest Swing Readout Card */}
        <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F4F7FA]">
              {latestSwing ? `Latest · Swing #${latestSwing.swingNumber}` : 'Latest Swing Telemetry'}
            </h2>
            {latestSwing && (
              <button
                type="button"
                onClick={() => onSelectSwingForReplay(latestSwing.id)}
                className="text-xs font-semibold text-amber-400 hover:text-amber-300 transition-colors whitespace-nowrap"
              >
                Open Replay →
              </button>
            )}
          </div>

          {latestSwing ? (
            <>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">Exit Velocity</div>
                  <div className="text-3xl font-display font-bold tracking-tight text-[#F4F7FA] font-mono-tabular">
                    {latestSwing.metrics.exitVelocityMph > 0 ? (
                      <>
                        {latestSwing.metrics.exitVelocityMph.toFixed(1)}
                        <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
                      </>
                    ) : (
                      <span className="text-xl text-rose-300">—</span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                    {latestSwing.metrics.exitVelocityMph > 0
                      ? `±${latestSwing.metrics.exitVelocityErrorMph.toFixed(1)} mph (${latestSwing.metrics.capturedFps}fps)`
                      : 'Ball streak missed'}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">Bat Speed</div>
                  <div className="text-3xl font-display font-bold tracking-tight text-amber-400 font-mono-tabular">
                    {latestSwing.metrics.batSpeedMph > 0 ? (
                      <>
                        {latestSwing.metrics.batSpeedMph.toFixed(1)}
                        <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
                      </>
                    ) : (
                      <span className="text-xl text-amber-300/70">—</span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                    {latestSwing.metrics.smashFactor > 0
                      ? `Smash ${latestSwing.metrics.smashFactor.toFixed(2)}×`
                      : 'Needs bat + ball'}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">Launch Angle</div>
                  <div className="text-2xl font-mono-tabular font-semibold text-[#F4F7FA]">
                    {latestSwing.metrics.exitVelocityMph > 0
                      ? `${latestSwing.metrics.launchAngleDeg.toFixed(1)}°`
                      : '—'}
                  </div>
                  <div
                    className={`text-[11px] font-medium ${
                      latestSwing.metrics.isSweetSpot ? 'text-emerald-400' : 'text-[#8FA1B3]'
                    }`}
                  >
                    {latestSwing.metrics.exitVelocityMph > 0
                      ? `${latestSwing.metrics.battedBallType}${latestSwing.metrics.isSweetSpot ? ' · Sweet Spot' : ''}`
                      : latestSwing.metrics.measurementConfidence ?? 'unmeasured'}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">Bat Attack Angle</div>
                  <div className="text-2xl font-mono-tabular font-semibold text-sky-400">
                    {latestSwing.metrics.batSpeedMph > 0
                      ? `${latestSwing.metrics.attackAngleDeg >= 0 ? '+' : ''}${latestSwing.metrics.attackAngleDeg.toFixed(1)}°`
                      : '—'}
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                    {latestSwing.metrics.estimatedDistanceFt > 0
                      ? `Carry ~${latestSwing.metrics.estimatedDistanceFt} ft`
                      : 'Carry —'}
                  </div>
                </div>
              </div>
              {(latestSwing.metrics.measurementConfidence === 'low' ||
                latestSwing.metrics.measurementConfidence === 'medium') && (
                <div
                  className={`mt-3 px-2.5 py-1.5 rounded-lg border text-[11px] leading-snug ${
                    latestSwing.metrics.measurementConfidence === 'low'
                      ? 'bg-orange-500/10 border-orange-500/30 text-orange-300'
                      : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                  }`}
                >
                  <span className="font-semibold uppercase mr-1.5">
                    {latestSwing.metrics.measurementConfidence} confidence
                  </span>
                  {latestSwing.metrics.inlierCount !== undefined && (
                    <span className="font-mono-tabular mr-1.5">
                      ({latestSwing.metrics.inlierCount} inliers,{' '}
                      {(latestSwing.metrics.rmsResidualPx ?? 0).toFixed(1)} px RMS)
                    </span>
                  )}
                  {latestSwing.metrics.confidenceReasons?.[0] ?? latestSwing.metrics.measurementNotes}
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-[#8FA1B3]">Waiting for first verified contact off the tee.</p>
          )}
        </section>

        {/* Tripod & Mobile Frame-Rate Calibration */}
        <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F4F7FA] flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-[#8FA1B3]" />
              Tripod & Sensor Calibration
            </h2>
            <button
              type="button"
              onClick={() => setShowSensorGuide((v) => !v)}
              aria-expanded={showSensorGuide}
              className="text-xs font-medium text-[#8FA1B3] hover:text-[#F4F7FA] flex items-center gap-1"
            >
              <Info className="w-3.5 h-3.5" />
              FPS Math
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="calib-handedness" className="block text-xs text-[#8FA1B3] mb-1.5">
                Batter Side
              </label>
              <select
                id="calib-handedness"
                value={calibration.handedness}
                onChange={(e) => handleHandednessChange(e.target.value as Handedness)}
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-sm text-[#F4F7FA] focus:outline-none focus:border-amber-500"
              >
                <option value="RHH">Right (RHH)</option>
                <option value="LHH">Left (LHH)</option>
              </select>
            </div>

            <div>
              <label htmlFor="calib-fps" className="block text-xs text-[#8FA1B3] mb-1.5">
                Sensor FPS
              </label>
              <select
                id="calib-fps"
                value={calibration.fps}
                onChange={(e) =>
                  onUpdateCalibration({ ...calibration, fps: Number(e.target.value) })
                }
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-sm font-mono-tabular text-[#F4F7FA] focus:outline-none focus:border-amber-500"
              >
                <option value={30}>30 fps</option>
                <option value={60}>60 fps</option>
                <option value={120}>120 fps</option>
                <option value={240}>240 fps</option>
              </select>
            </div>
          </div>

          {/* Two-Tap Real-World Scale Calibration */}
          <div className="p-3 rounded-xl bg-[#0B0F14] border border-[#24303F] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#F4F7FA] flex items-center gap-1.5">
                <Ruler className="w-3.5 h-3.5 text-amber-400" />
                2-Tap Scale Calibration
              </span>
              {calibration.scaleReference && (
                <span className="text-[10px] font-mono-tabular text-emerald-400">
                  LOCKED ({calibration.scaleReference.label})
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {SCALE_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setScalePresetInches(preset.inches);
                    setScalePresetLabel(preset.label);
                  }}
                  className={`px-2 py-1 rounded-md text-[11px] font-mono-tabular border transition-colors ${
                    scalePresetInches === preset.inches
                      ? 'bg-[#24303F] border-amber-500/60 text-amber-300'
                      : 'bg-[#131A22] border-[#24303F] text-[#8FA1B3] hover:text-[#F4F7FA]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setScaleFirstTap(null);
                  setScaleCalibMode((m) => !m);
                }}
                className={`flex-1 min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                  scaleCalibMode
                    ? 'bg-amber-500 text-[#0B0F14]'
                    : 'bg-[#1A232E] border border-[#24303F] text-[#F4F7FA] hover:bg-[#24303F]'
                }`}
              >
                {scaleCalibMode ? 'Tap 2 Points on Canvas…' : `Calibrate with ${scalePresetLabel}`}
              </button>
              {calibration.scaleReference && (
                <button
                  type="button"
                  onClick={() => {
                    const baseFov = activeCameraOption?.estimatedHorizontalFovDeg ?? 66;
                    const hwZoom =
                      sourceMode === 'camera' && cameraCaps.supportsHardwareZoom
                        ? hardwareZoom
                        : 1;
                    const swZoom = sourceMode === 'camera' ? viewTransform.softwareZoom : 1;
                    setScaleStaleNote(null);
                    onUpdateCalibration({
                      ...calibration,
                      pixelsPerMeter: Math.round(
                        sourceMode === 'camera'
                          ? estimateCameraPpm(calibration.cameraDistanceM, baseFov, hwZoom, swZoom, 640)
                          : estimatePpmFromTripodDistance(calibration.cameraDistanceM, 640),
                      ),
                      scaleReference: null,
                    });
                  }}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#131A22] border border-[#24303F] text-[11px] text-[#8FA1B3] hover:text-[#F4F7FA]"
                >
                  Reset
                </button>
              )}
            </div>
            {scaleStaleNote && sourceMode !== 'camera' && (
              <p className="text-[11px] text-amber-300/90 leading-snug">{scaleStaleNote}</p>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between text-xs mb-1.5">
              <label htmlFor="tripod-distance" className="text-[#8FA1B3]">
                Perpendicular Tripod Distance
              </label>
              <span className="font-mono-tabular text-[#F4F7FA]">
                {calibration.cameraDistanceM.toFixed(1)} m ({(calibration.cameraDistanceM * 3.281).toFixed(1)} ft)
              </span>
            </div>
            <input
              id="tripod-distance"
              type="range"
              min={1.6}
              max={4.2}
              step={0.1}
              value={calibration.cameraDistanceM}
              onChange={(e) => handleDistanceChange(Number(e.target.value))}
              className="w-full telemetry-slider"
            />
            <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#8FA1B3] mt-1">
              <span>
                Scale: {calibration.pixelsPerMeter} px/m
                {calibration.scaleReference ? ' (2-tap)' : ' (est)'}
              </span>
              <span>
                Tee: ({Math.round(calibration.teePoint.x * 100)}%,{' '}
                {Math.round(calibration.teePoint.y * 100)}%)
              </span>
            </div>
          </div>

          {/* Tee Location & New Session Trigger */}
          <div className="pt-3 border-t border-[#24303F] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Crosshair className="w-3.5 h-3.5 text-[#8FA1B3] shrink-0" />
              <select
                aria-label="Active tee zone location"
                value={teeLocation}
                onChange={(e) =>
                  onUpdateTeeLocation(
                    e.target.value as 'Middle' | 'Inside' | 'Outside' | 'High' | 'Low',
                  )
                }
                className="min-h-[38px] px-2.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs text-[#F4F7FA]"
              >
                <option value="Middle">Middle Tee</option>
                <option value="Inside">Inside Tee</option>
                <option value="Outside">Outside Tee</option>
                <option value="High">High Tee</option>
                <option value="Low">Low Tee</option>
              </select>
            </div>
            <button
              type="button"
              onClick={() => onStartNewSession(teeLocation)}
              className="min-h-[38px] px-3 rounded-lg bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#24303F] transition-colors whitespace-nowrap shrink-0"
            >
              New Session
            </button>
          </div>

          {/* Frame-Rate Sensor Physics Advisory */}
          {showSensorGuide && (
            <div className="pt-3 border-t border-[#24303F] space-y-2 text-xs">
              <div className="font-semibold text-[#F4F7FA]">
                {fpsInfo.tierLabel} · {fpsInfo.frameIntervalMs} ms/frame
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono-tabular text-[11px] text-[#CBD5E1]">
                <div>90 mph ball: {fpsInfo.ballTravelPerFrameInchesAt90Mph}&quot;/fr</div>
                <div>Est. error: ±{fpsInfo.expectedVelocityErrorMph} mph</div>
              </div>
              <p className="text-[#8FA1B3] leading-relaxed">{fpsInfo.recommendation}</p>
            </div>
          )}
        </section>

        {/* Activity Classifier Event Log */}
        <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F4F7FA]">Swing Filter Log</h2>
            <span className="text-xs font-mono-tabular text-[#8FA1B3]">
              {activityEvents.filter((e) => !e.accepted).length} ignored
            </span>
          </div>

          {activityEvents.length === 0 ? (
            <p className="text-xs text-[#8FA1B3]">
              Ball placements, stance adjustments, and practice swings are filtered automatically here.
            </p>
          ) : (
            <ul className="space-y-2.5 max-h-56 overflow-y-auto pr-1" data-testid="activity-log">
              {activityEvents.slice(0, 8).map((ev) => (
                <li
                  key={ev.id}
                  className="flex items-start gap-2.5 text-xs pb-2.5 border-b border-[#24303F]/60 last:border-b-0 last:pb-0"
                >
                  {ev.accepted ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#F4F7FA]">{ev.label}</span>
                      <span className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                        {new Date(ev.timestampIso).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="text-[#8FA1B3] mt-0.5 leading-snug">{ev.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
};

interface TripodOverlayExtras {
  showFramingGrid?: boolean;
  tiltDeg?: number | null;
  cameraTag?: string;
}

function drawTripodCalibrationOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cfg: CalibrationConfig,
  state: ActivityClassification,
  live: LiveOverlayTelemetry,
  scaleCalibMode: boolean,
  scaleFirstTap: Point2D | null,
  extras?: TripodOverlayExtras,
): void {
  const teeX = cfg.teePoint.x * w;
  const teeY = cfg.teePoint.y * h;
  const dir = cfg.launchDirection === 'right' ? 1 : -1;

  ctx.save();

  // Rule-of-thirds grid, batter stance guide & level horizon indicator (Tripod Camera Director)
  if (extras?.showFramingGrid) {
    ctx.strokeStyle = 'rgba(244, 247, 250, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w / 3, 0);
    ctx.lineTo(w / 3, h);
    ctx.moveTo((2 * w) / 3, 0);
    ctx.lineTo((2 * w) / 3, h);
    ctx.moveTo(0, h / 3);
    ctx.lineTo(w, h / 3);
    ctx.moveTo(0, (2 * h) / 3);
    ctx.lineTo(w, (2 * h) / 3);
    ctx.stroke();

    // Batter stance guide box behind tee relative to launch direction
    const boxW = w * 0.18;
    const boxH = h * 0.56;
    const boxX = dir > 0 ? Math.max(12, teeX - w * 0.24) : Math.min(w - boxW - 12, teeX + w * 0.06);
    const boxY = Math.max(24, teeY - h * 0.22);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(boxX, boxY, boxW, boxH);
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.68)';
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.fillText('BATTER ZONE', boxX + 6, boxY + 13);

    // Horizon tilt gauge across center line
    if (extras.tiltDeg !== null && extras.tiltDeg !== undefined) {
      const tilt = extras.tiltDeg;
      const isLevel = Math.abs(tilt) <= 1.5;
      const tiltColor = isLevel ? '#10B981' : '#F59E0B';
      const rad = (tilt * Math.PI) / 180;
      const span = 56;
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.strokeStyle = 'rgba(244, 247, 250, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-span, 0);
      ctx.lineTo(span, 0);
      ctx.stroke();
      ctx.rotate(-rad);
      ctx.strokeStyle = tiltColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-span + 10, 0);
      ctx.lineTo(span - 10, 0);
      ctx.stroke();
      ctx.restore();

      const tiltLabel = `${isLevel ? 'LEVEL' : 'TILT'} ${tilt >= 0 ? '+' : ''}${tilt.toFixed(1)}°`;
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const badgeW = ctx.measureText(tiltLabel).width + 14;
      const badgeX = w / 2 - badgeW / 2;
      const badgeY = h - 34;
      ctx.fillStyle = 'rgba(11, 15, 20, 0.8)';
      ctx.fillRect(badgeX, badgeY, badgeW, 20);
      ctx.strokeStyle = tiltColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(badgeX, badgeY, badgeW, 20);
      ctx.fillStyle = tiltColor;
      ctx.fillText(tiltLabel, badgeX + 7, badgeY + 13);
    }
  }

  // Subtle perpendicular plumb & horizontal strike-plane guides
  ctx.strokeStyle = 'rgba(244, 247, 250, 0.16)';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(teeX, 16);
  ctx.lineTo(teeX, h - 16);
  ctx.moveTo(16, teeY);
  ctx.lineTo(w - 16, teeY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Launch cone reference (10 deg to 30 deg)
  const coneLen = w * 0.28;
  const a1 = (10 * Math.PI) / 180;
  const a2 = (30 * Math.PI) / 180;
  ctx.fillStyle = 'rgba(16, 185, 129, 0.07)';
  ctx.beginPath();
  ctx.moveTo(teeX, teeY);
  ctx.lineTo(teeX + dir * Math.cos(a1) * coneLen, teeY - Math.sin(a1) * coneLen);
  ctx.lineTo(teeX + dir * Math.cos(a2) * coneLen, teeY - Math.sin(a2) * coneLen);
  ctx.closePath();
  ctx.fill();

  // Calibrated Tee Cup ROI box
  const reticleColor =
    live.cooldownRemainingMs > 0
      ? '#22D3EE'
      : state === 'swing_detected'
        ? '#10B981'
        : state === 'ball_ready'
          ? '#F59E0B'
          : '#8FA1B3';
  ctx.strokeStyle = reticleColor;
  ctx.lineWidth = 1.75;
  const r = 18;
  ctx.strokeRect(teeX - r, teeY - r, r * 2, r * 2);

  ctx.fillStyle = reticleColor;
  ctx.font = '600 10px "JetBrains Mono", monospace';
  ctx.fillText(live.teeBallPos ? 'BALL LOCKED' : 'TEE ROI', teeX - 24, teeY - 24);

  // Live tracked ball on tee highlight ring
  if (live.teeBallPos) {
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(live.teeBallPos.x * w, live.teeBallPos.y * h, 11, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Live tracked motion-blur ball streak in forward launch cone
  if (live.ballStreak) {
    ctx.strokeStyle = '#22D3EE';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(live.ballStreak.x1 * w, live.ballStreak.y1 * h);
    ctx.lineTo(live.ballStreak.x2 * w, live.ballStreak.y2 * h);
    ctx.stroke();

    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(live.ballStreak.cx * w, live.ballStreak.cy * h, 10, 0, Math.PI * 2);
    ctx.stroke();
  } else if (live.ballPos && !live.teeBallPos) {
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(live.ballPos.x * w, live.ballPos.y * h, 9, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Live tracked leading-edge barrel tip
  if (live.barrelTip) {
    ctx.fillStyle = '#F59E0B';
    ctx.beginPath();
    ctx.arc(live.barrelTip.x * w, live.barrelTip.y * h, 5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Draw saved or in-progress 2-tap scale calibration ruler
  if (scaleCalibMode && scaleFirstTap) {
    const x1 = scaleFirstTap.x * w;
    const y1 = scaleFirstTap.y * h;
    ctx.fillStyle = '#F59E0B';
    ctx.beginPath();
    ctx.arc(x1, y1, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillText('P1', x1 + 9, y1 + 4);
  } else if (cfg.scaleReference) {
    const { p1, p2, label } = cfg.scaleReference;
    const x1 = p1.x * w;
    const y1 = p1.y * h;
    const x2 = p2.x * w;
    const y2 = p2.y * h;
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#F59E0B';
    ctx.beginPath();
    ctx.arc(x1, y1, 4, 0, Math.PI * 2);
    ctx.arc(x2, y2, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillText(label, (x1 + x2) / 2 + 6, (y1 + y2) / 2 - 6);
  }

  // Top calibration ribbon inside viewport
  const scaleTag = cfg.scaleReference ? `${cfg.pixelsPerMeter} px/m (2-TAP)` : `${cfg.pixelsPerMeter} px/m`;
  const lensPrefix = extras?.cameraTag ? `${extras.cameraTag} · ` : '';
  const ribbonText = `${lensPrefix}90° TRIPOD · ${cfg.cameraDistanceM.toFixed(1)}m · ${scaleTag}`;
  ctx.font = '500 11px "JetBrains Mono", monospace';
  const ribbonW = ctx.measureText(ribbonText).width + 18;
  ctx.fillStyle = 'rgba(11, 15, 20, 0.76)';
  ctx.fillRect(12, 12, ribbonW, 24);
  ctx.fillStyle = '#CBD5E1';
  ctx.fillText(ribbonText, 20, 28);

  // Post-hit lockout pill in top-right corner
  if (live.cooldownRemainingMs > 0) {
    const lockText = `LOCKOUT ${(live.cooldownRemainingMs / 1000).toFixed(1)}s`;
    const lockW = ctx.measureText(lockText).width + 18;
    ctx.fillStyle = 'rgba(8, 51, 68, 0.88)';
    ctx.fillRect(w - lockW - 12, 12, lockW, 24);
    ctx.strokeStyle = '#22D3EE';
    ctx.lineWidth = 1;
    ctx.strokeRect(w - lockW - 12, 12, lockW, 24);
    ctx.fillStyle = '#67E8F9';
    ctx.fillText(lockText, w - lockW - 3, 28);
  }

  ctx.restore();
}
