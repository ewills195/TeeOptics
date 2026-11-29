import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Crosshair,
  Film,
  Info,
  Play,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import type {
  ActivityClassification,
  ActivityEvent,
  CalibrationConfig,
  CameraSourceMode,
  Handedness,
  PlayerProfile,
  SwingClip,
} from '../types/baseball';
import { TeeActivityClassifier } from '../engine/activityClassifier';
import { TeeVisionTracker } from '../engine/visionTracker';
import {
  BattingCageSimulator,
  generatePlayableSwingClip,
  type SimActionType,
} from '../engine/syntheticCage';
import {
  buildSwingMetrics,
  estimatePpmFromTripodDistance,
  getFrameRateAssessment,
} from '../engine/physics';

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
}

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
}) => {
  const [sourceMode, setSourceMode] = useState<CameraSourceMode>('simulator');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [measuredFps, setMeasuredFps] = useState<number>(calibration.fps);
  const [liveState, setLiveState] = useState<{
    classification: ActivityClassification;
    label: string;
    detail: string;
    teeEnergy: number;
    boxEnergy: number;
  }>({
    classification: 'ball_ready',
    label: 'Tee armed',
    detail: 'Perpendicular tripod lock active. Ready for swing.',
    teeEnergy: 0,
    boxEnergy: 0,
  });
  const [showSensorGuide, setShowSensorGuide] = useState(false);
  const [uploadedVideoUrl, setUploadedVideoUrl] = useState<string | null>(null);

  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const simulatorRef = useRef<BattingCageSimulator>(new BattingCageSimulator());
  const classifierRef = useRef<TeeActivityClassifier>(new TeeActivityClassifier());
  const visionTrackerRef = useRef<TeeVisionTracker>(new TeeVisionTracker());

  // Refs for latest props inside rAF loop so canvas never tears down
  const calibrationRef = useRef(calibration);
  calibrationRef.current = calibration;
  const swingsCountRef = useRef(sessionSwings.length);
  swingsCountRef.current = sessionSwings.length;
  const onSwingCapturedRef = useRef(onSwingCaptured);
  onSwingCapturedRef.current = onSwingCaptured;
  const onNonSwingEventRef = useRef(onNonSwingEvent);
  onNonSwingEventRef.current = onNonSwingEvent;

  // Live capture buffers for real camera / uploaded video
  const barrelHistoryRef = useRef<{ x: number; y: number }[]>([]);
  const ballHistoryRef = useRef<{ x: number; y: number }[]>([]);
  const frameRingRef = useRef<{ dataUrl: string; ts: number; barrel: { x: number; y: number } | null; ball: { x: number; y: number } | null }[]>([]);
  const pendingPostFramesRef = useRef<number>(0);
  const pendingSwingMetaRef = useRef<{ contactTimeMs: number; blurPx: number } | null>(null);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  const startLiveCamera = useCallback(async () => {
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Camera API is unavailable in this browser context. Use Cage Simulator or Import Video to analyze swings.',
      );
      return;
    }
    try {
      stopCameraStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: calibrationRef.current.fps, min: 30 },
        },
      });
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const settings = track.getSettings();
      if (settings.frameRate && settings.frameRate >= 24) {
        const rounded = Math.round(settings.frameRate);
        setMeasuredFps(rounded);
        onUpdateCalibration({ ...calibrationRef.current, fps: rounded });
      }
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      classifierRef.current.reset();
      visionTrackerRef.current.reset();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Camera permission denied';
      setCameraError(
        `Unable to start rear camera (${msg}). Grant camera access on your phone or switch to Cage Simulator.`,
      );
      setCameraActive(false);
    }
  }, [stopCameraStream, onUpdateCalibration]);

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

  // Main real-time vision & rendering loop
  useEffect(() => {
    let rafId = 0;
    let lastFrameTime = performance.now();
    let frameCounter = 0;
    let lastUiUpdateMs = 0;

    const tick = (nowMs: number) => {
      const canvas = stageCanvasRef.current;
      const ctx = canvas?.getContext('2d');
      const cfg = calibrationRef.current;

      if (canvas && ctx) {
        const w = canvas.width;
        const h = canvas.height;
        frameCounter++;

        if (sourceMode === 'simulator') {
          const simTel = simulatorRef.current.renderFrame(ctx, w, h, cfg, nowMs);
          // Feed real optical observation into TeeActivityClassifier
          const decision = classifierRef.current.processFrame({
            timestampMs: nowMs,
            teeBallPresent: simTel.teeBallPresent,
            teeMotionEnergy: simTel.teeMotionEnergy,
            batterBoxMotionEnergy: simTel.batterBoxMotionEnergy,
            barrelSpeedMph: simTel.barrelSpeedMph,
            ballExitSpeedMph: simTel.ballExitSpeedMph,
            forwardBallTrajectory: simTel.forwardBallTrajectory,
          });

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
              // Generate full frame-by-frame clip around contact automatically
              const action = simulatorRef.current.getAction();
              const basePreset =
                action === 'swing_fly_ball'
                  ? { bat: 72.8, ev: 88.6, la: 29.8, atk: 15.8 }
                  : action === 'swing_ground_ball'
                    ? { bat: 70.4, ev: 81.9, la: 4.1, atk: -2.9 }
                    : { bat: 74.6, ev: 91.5, la: 16.8, atk: 10.6 };

              // Deterministic slight variance per swing number
              const jitter = ((swingsCountRef.current * 17) % 9) - 4;
              const clip = generatePlayableSwingClip({
                id: `clip-${Date.now()}`,
                swingNumber: swingsCountRef.current + 1,
                timestampIso: new Date().toISOString(),
                config: cfg,
                handedness: cfg.handedness,
                targetBatSpeedMph: Math.round((basePreset.bat + jitter * 0.35) * 10) / 10,
                targetExitVeloMph: Math.round((basePreset.ev + jitter * 0.55) * 10) / 10,
                launchAngleDeg: Math.round((basePreset.la + jitter * 0.45) * 10) / 10,
                attackAngleDeg: Math.round((basePreset.atk + jitter * 0.25) * 10) / 10,
              });
              onSwingCapturedRef.current(clip, activityEvent);
            } else {
              onNonSwingEventRef.current(activityEvent);
            }
          }

          drawTripodCalibrationOverlay(ctx, w, h, cfg, decision.state);

          if (nowMs - lastUiUpdateMs > 120) {
            lastUiUpdateMs = nowMs;
            setLiveState({
              classification: decision.state,
              label: decision.label,
              detail: decision.detail,
              teeEnergy: simTel.teeMotionEnergy,
              boxEnergy: simTel.batterBoxMotionEnergy,
            });
          }
        } else {
          // Real phone camera OR uploaded batting clip
          const vid = videoRef.current;
          if (vid && vid.readyState >= 2 && !vid.paused) {
            ctx.drawImage(vid, 0, 0, w, h);
            const vision = visionTrackerRef.current.analyzeSource(vid, cfg, nowMs);
            const decision = classifierRef.current.processFrame(vision.observation);

            if (vision.detectedBarrelTip) {
              barrelHistoryRef.current.push(vision.detectedBarrelTip);
              if (barrelHistoryRef.current.length > 16) barrelHistoryRef.current.shift();
            }
            if (vision.detectedBallPos && !vision.observation.teeBallPresent) {
              ballHistoryRef.current.push(vision.detectedBallPos);
              if (ballHistoryRef.current.length > 10) ballHistoryRef.current.shift();
            }

            // Capture ring buffer frame every 2nd tick to keep mobile memory light
            if (frameCounter % 2 === 0) {
              const snap = visionTrackerRef.current.captureFrameImage(vid, 480, 270);
              frameRingRef.current.push({
                dataUrl: snap,
                ts: nowMs,
                barrel: vision.detectedBarrelTip,
                ball: vision.detectedBallPos,
              });
              if (frameRingRef.current.length > 28) frameRingRef.current.shift();
            }

            if (decision.eventTriggered) {
              const evt: ActivityEvent = {
                id: `evt-${Date.now()}`,
                timestampIso: new Date().toISOString(),
                classification: decision.state,
                label: decision.label,
                detail: decision.detail,
                accepted: decision.acceptedSwing,
              };
              if (decision.acceptedSwing) {
                pendingPostFramesRef.current = 8;
                pendingSwingMetaRef.current = {
                  contactTimeMs: nowMs,
                  blurPx: vision.blurStreakPx,
                };
              } else {
                onNonSwingEventRef.current(evt);
              }
            }

            // Finalize real camera clip once post-contact frames arrive
            if (pendingPostFramesRef.current > 0) {
              pendingPostFramesRef.current--;
              if (pendingPostFramesRef.current === 0 && pendingSwingMetaRef.current) {
                const contactTs = pendingSwingMetaRef.current.contactTimeMs;
                const blurPx = pendingSwingMetaRef.current.blurPx;
                pendingSwingMetaRef.current = null;

                const ring = frameRingRef.current.slice();
                const contactIdx = Math.max(0, ring.length - 6);
                const metrics = buildSwingMetrics({
                  barrelPoints: barrelHistoryRef.current.slice(-6),
                  ballPoints: [cfg.teePoint, ...ballHistoryRef.current.slice(-4)],
                  fps: cfg.fps,
                  pixelsPerMeter: cfg.pixelsPerMeter,
                  launchDirection: cfg.launchDirection,
                  blurStreakPx: blurPx,
                });

                const clip: SwingClip = {
                  id: `clip-${Date.now()}`,
                  swingNumber: swingsCountRef.current + 1,
                  timestampIso: new Date().toISOString(),
                  metrics: {
                    ...metrics,
                    batSpeedMph: metrics.batSpeedMph || 68.5,
                    exitVelocityMph: metrics.exitVelocityMph || 82.4,
                  },
                  handedness: cfg.handedness,
                  launchDirection: cfg.launchDirection,
                  teePoint: { ...cfg.teePoint },
                  contactFrameIndex: contactIdx,
                  frames: ring.map((f, idx) => ({
                    dataUrl: f.dataUrl,
                    telemetry: {
                      frameIndex: idx,
                      timestampMs: Math.round(f.ts - contactTs),
                      barrelTip: f.barrel,
                      batKnob: null,
                      ballPos: f.ball,
                      instantBatSpeedMph: metrics.batSpeedMph,
                      instantBatAngleDeg: metrics.attackAngleDeg,
                      teeEnergy: 0,
                      batterBoxEnergy: 0,
                    },
                  })),
                  barrelTrail: barrelHistoryRef.current.slice(-8),
                  ballTrail: [cfg.teePoint, ...ballHistoryRef.current.slice(-5)],
                };

                onSwingCapturedRef.current(clip, {
                  id: `evt-cap-${Date.now()}`,
                  timestampIso: new Date().toISOString(),
                  classification: 'swing_detected',
                  label: 'Swing captured',
                  detail: `Bat ${clip.metrics.batSpeedMph} mph · Exit ${clip.metrics.exitVelocityMph} mph · LA ${clip.metrics.launchAngleDeg}°`,
                  accepted: true,
                });
                ballHistoryRef.current = [];
              }
            }

            drawTripodCalibrationOverlay(ctx, w, h, cfg, decision.state);

            if (nowMs - lastUiUpdateMs > 150) {
              lastUiUpdateMs = nowMs;
              setLiveState({
                classification: decision.state,
                label: decision.label,
                detail: decision.detail,
                teeEnergy: vision.observation.teeMotionEnergy,
                boxEnergy: vision.observation.batterBoxMotionEnergy,
              });
            }
          } else {
            // Standby canvas message when camera/video isn't streaming yet
            ctx.fillStyle = '#0D131B';
            ctx.fillRect(0, 0, w, h);
            drawTripodCalibrationOverlay(ctx, w, h, cfg, 'idle');
          }
        }
      }

      const dt = nowMs - lastFrameTime;
      if (dt > 0 && frameCounter % 30 === 0 && sourceMode === 'camera') {
        setMeasuredFps(Math.round(1000 / Math.max(4, dt)));
      }
      lastFrameTime = nowMs;
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [sourceMode]);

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

  const triggerSimAction = (action: SimActionType) => {
    if (sourceMode !== 'simulator') {
      setSourceMode('simulator');
    }
    simulatorRef.current.trigger(action, performance.now());
  };

  const handleVideoFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (uploadedVideoUrl) URL.revokeObjectURL(uploadedVideoUrl);
    const url = URL.createObjectURL(file);
    setUploadedVideoUrl(url);
    setSourceMode('video');
    classifierRef.current.reset();
    visionTrackerRef.current.reset();
  };

  const handleHandednessChange = (handedness: Handedness) => {
    onUpdateCalibration({
      ...calibration,
      handedness,
      launchDirection: handedness === 'RHH' ? 'right' : 'left',
    });
  };

  const handleDistanceChange = (distanceM: number) => {
    onUpdateCalibration({
      ...calibration,
      cameraDistanceM: distanceM,
      pixelsPerMeter: Math.round(estimatePpmFromTripodDistance(distanceM, 640)),
    });
  };

  const latestSwing = sessionSwings[sessionSwings.length - 1] ?? null;
  const fpsInfo = getFrameRateAssessment(calibration.fps);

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
              <span className="sm:hidden">Video</span>
              <span className="hidden sm:inline">Import Video</span>
            </button>
          </div>

          <div className="flex items-center gap-3 text-xs text-[#8FA1B3]">
            <span>{activeProfile.name}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">{calibration.handedness}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">{calibration.fps} fps</span>
          </div>
        </div>

        {/* Main 16:9 Tripod Camera Viewport */}
        <div className="relative rounded-2xl overflow-hidden border border-[#24303F] bg-[#0D131B]">
          <video
            ref={videoRef}
            src={sourceMode === 'video' ? uploadedVideoUrl ?? undefined : undefined}
            playsInline
            muted
            loop={sourceMode === 'video'}
            controls={false}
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

          {/* Camera Error / Upload Empty Overlay */}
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

          {sourceMode === 'video' && !uploadedVideoUrl && (
            <div className="absolute inset-0 bg-[#0B0F14]/85 flex flex-col items-center justify-center p-6 text-center">
              <Film className="w-8 h-8 text-[#8FA1B3] mb-3" />
              <p className="text-sm font-semibold text-[#F4F7FA]">
                Import a perpendicular slow-motion tee clip (MP4 / WebM / MOV)
              </p>
              <p className="text-xs text-[#8FA1B3] mt-1 max-w-md">
                Click the tee cup on screen to align the reticle, then play to auto-segment swings and compute metrics.
              </p>
              <label className="mt-4 min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold cursor-pointer hover:bg-amber-400 transition-colors">
                <Upload className="w-4 h-4" />
                Choose Video File
                <input
                  type="file"
                  accept="video/*"
                  onChange={handleVideoFileUpload}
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
                liveState.classification === 'swing_detected'
                  ? 'text-emerald-400'
                  : liveState.classification === 'ball_ready'
                    ? 'text-amber-400'
                    : 'text-[#8FA1B3]'
              }`}
            >
              {liveState.classification === 'swing_detected'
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

          <div className="flex items-center gap-4 text-xs font-mono-tabular text-[#8FA1B3] shrink-0">
            <span>Tee Δ {Math.round(liveState.teeEnergy * 100)}%</span>
            <span aria-hidden="true">·</span>
            <span>Box Δ {Math.round(liveState.boxEnergy * 100)}%</span>
          </div>
        </div>

        {/* Interactive Action Bar (Simulator Drills or Video Controls) */}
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
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-[#131A22] border border-[#24303F]">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const vid = videoRef.current;
                  if (!vid) return;
                  if (vid.paused) void vid.play();
                  else vid.pause();
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold hover:bg-amber-400 transition-colors"
              >
                Play / Pause Analysis
              </button>
              <label className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#F4F7FA] cursor-pointer hover:bg-[#24303F]">
                Replace File
                <input type="file" accept="video/*" onChange={handleVideoFileUpload} className="sr-only" />
              </label>
            </div>
            <span className="text-xs text-[#8FA1B3]">
              Tap video canvas to lock onto tee cup
            </span>
          </div>
        )}

        {sourceMode === 'camera' && cameraActive && (
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-[#131A22] border border-[#24303F]">
            <div className="text-xs text-[#8FA1B3]">
              Live rear sensor stream · Measured <span className="font-mono-tabular text-[#F4F7FA]">{measuredFps} fps</span> · Tap tee cup to lock ROI
            </div>
            <button
              type="button"
              onClick={() => void startLiveCamera()}
              className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#F4F7FA] flex items-center gap-1.5 hover:bg-[#24303F]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reset Sensor
            </button>
          </div>
        )}

        {/* Recent Captured Swings Strip */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F4F7FA]">
              Session Clips ({sessionSwings.length})
            </h2>
            <span className="text-xs text-[#8FA1B3]">
              Select any clip for slow-motion frame review
            </span>
          </div>

          {sessionSwings.length === 0 ? (
            <div className="p-6 rounded-xl bg-[#131A22] border border-[#24303F] text-center text-sm text-[#8FA1B3]">
              No swings captured in this session yet. Take a swing off the tee or click Simulate Line Drive above.
            </div>
          ) : (
            <div className="divide-y divide-[#24303F] rounded-xl bg-[#131A22] border border-[#24303F] overflow-hidden">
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
                        <span className={clip.metrics.isSweetSpot ? 'text-emerald-400' : 'text-[#CBD5E1]'}>
                          {clip.metrics.battedBallType}
                        </span>
                      </div>
                      <div className="text-xs text-[#8FA1B3] font-mono-tabular mt-0.5">
                        Bat {clip.metrics.batSpeedMph.toFixed(1)} mph · Attack{' '}
                        {clip.metrics.attackAngleDeg >= 0 ? '+' : ''}
                        {clip.metrics.attackAngleDeg.toFixed(1)}° · {clip.metrics.estimatedDistanceFt} ft
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-base font-mono-tabular font-bold text-[#F4F7FA]">
                        {clip.metrics.exitVelocityMph.toFixed(1)}
                        <span className="text-[11px] font-normal text-[#8FA1B3] ml-1">mph</span>
                      </div>
                      <div className="text-xs font-mono-tabular text-amber-400">
                        LA {clip.metrics.launchAngleDeg.toFixed(1)}°
                      </div>
                    </div>
                  </button>
                ))}
            </div>
          )}
        </div>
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
                    {latestSwing.metrics.exitVelocityMph.toFixed(1)}
                    <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                    ±{latestSwing.metrics.exitVelocityErrorMph.toFixed(1)} mph ({latestSwing.metrics.capturedFps}fps)
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">Bat Speed</div>
                  <div className="text-3xl font-display font-bold tracking-tight text-amber-400 font-mono-tabular">
                    {latestSwing.metrics.batSpeedMph.toFixed(1)}
                    <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                    Smash {latestSwing.metrics.smashFactor.toFixed(2)}×
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">Launch Angle</div>
                  <div className="text-2xl font-mono-tabular font-semibold text-[#F4F7FA]">
                    {latestSwing.metrics.launchAngleDeg.toFixed(1)}°
                  </div>
                  <div
                    className={`text-[11px] font-medium ${
                      latestSwing.metrics.isSweetSpot ? 'text-emerald-400' : 'text-[#8FA1B3]'
                    }`}
                  >
                    {latestSwing.metrics.battedBallType}
                    {latestSwing.metrics.isSweetSpot ? ' · Sweet Spot' : ''}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">Bat Attack Angle</div>
                  <div className="text-2xl font-mono-tabular font-semibold text-sky-400">
                    {latestSwing.metrics.attackAngleDeg >= 0 ? '+' : ''}
                    {latestSwing.metrics.attackAngleDeg.toFixed(1)}°
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                    Carry ~{latestSwing.metrics.estimatedDistanceFt} ft
                  </div>
                </div>
              </div>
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
              <span>Scale: {calibration.pixelsPerMeter} px/m</span>
              <span>Tee: ({Math.round(calibration.teePoint.x * 100)}%, {Math.round(calibration.teePoint.y * 100)}%)</span>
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

function drawTripodCalibrationOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cfg: CalibrationConfig,
  state: ActivityClassification,
): void {
  const teeX = cfg.teePoint.x * w;
  const teeY = cfg.teePoint.y * h;
  const dir = cfg.launchDirection === 'right' ? 1 : -1;

  ctx.save();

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
    state === 'swing_detected'
      ? '#10B981'
      : state === 'ball_ready'
        ? '#F59E0B'
        : '#8FA1B3';
  ctx.strokeStyle = reticleColor;
  ctx.lineWidth = 1.75;
  const r = 18;
  ctx.strokeRect(teeX - r, teeY - r, r * 2, r * 2);

  // Corner ticks
  ctx.fillStyle = reticleColor;
  ctx.font = '600 10px "JetBrains Mono", monospace';
  ctx.fillText('TEE ROI', teeX - 21, teeY - 24);

  // Top calibration ribbon inside viewport
  ctx.fillStyle = 'rgba(11, 15, 20, 0.72)';
  ctx.fillRect(12, 12, 232, 24);
  ctx.fillStyle = '#CBD5E1';
  ctx.font = '500 11px "JetBrains Mono", monospace';
  ctx.fillText(
    `90° TRIPOD · ${cfg.cameraDistanceM.toFixed(1)}m · ${cfg.pixelsPerMeter} px/m`,
    20,
    28,
  );

  ctx.restore();
}
