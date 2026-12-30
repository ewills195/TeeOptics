import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { SwingClip } from '../types/baseball';
import { simulateBallFlightRK4, type BallFlightPoint } from '../engine/physics';
import {
  BAT_LENGTH_M,
  BAT_SWEET_SPOT_RATIO,
  computeSwingPose,
  getSwingPhase,
  sampleBatPath3D,
  type Vec3,
} from '../engine/swingKinematics';

export type CameraAngle3D = 'side' | 'catcher' | 'follow';

export interface SwingSim3DProps {
  clip: SwingClip;
  progress: number; // 0..1 continuous swing progress (0.50 = contact)
  cameraAngle?: CameraAngle3D;
  onCameraAngleChange?: (angle: CameraAngle3D) => void;
  showBatPath?: boolean;
  showBallFlight?: boolean;
  accentColor?: string;
  jerseyNumber?: string;
  isPersonalRecord?: boolean;
  compact?: boolean;
  className?: string;
}

const CAMERA_OPTIONS: ReadonlyArray<{ id: CameraAngle3D; label: string }> = [
  { id: 'side', label: 'Side View' },
  { id: 'catcher', label: 'Catcher View' },
  { id: 'follow', label: '3/4 Follow' },
];

const UP_Y = new THREE.Vector3(0, 1, 0);

function getBallQualityVisual(
  clip: SwingClip,
  isPersonalRecord: boolean,
): { colorHex: number; cssColor: string; badge: string } {
  const { exitVelocityMph, battedBallType, isSweetSpot, estimatedDistanceFt } = clip.metrics;
  if (
    isPersonalRecord ||
    estimatedDistanceFt >= 300 ||
    (isSweetSpot && exitVelocityMph >= 92)
  ) {
    return {
      colorHex: 0xfbbf24,
      cssColor: '#FBBF24',
      badge: isPersonalRecord ? 'PR · BARREL' : 'HR / BARREL',
    };
  }
  if (battedBallType === 'Line Drive' || isSweetSpot) {
    return {
      colorHex: 0x10b981,
      cssColor: '#10B981',
      badge: 'BARREL · LINE DRIVE',
    };
  }
  if (battedBallType === 'Ground Ball') {
    return {
      colorHex: 0x22d3ee,
      cssColor: '#22D3EE',
      badge: 'GROUND BALL',
    };
  }
  return {
    colorHex: 0xfb923c,
    cssColor: '#FB923C',
    badge: battedBallType.toUpperCase(),
  };
}

function createJerseyTexture(accentHex: string, jerseyNumber: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle fabric shading stripes
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    grad.addColorStop(0, 'rgba(255,255,255,0.16)');
    grad.addColorStop(0.5, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.28)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Side seam darkening
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(0, 0, 20, canvas.height);
    ctx.fillRect(246, 0, 20, canvas.height);
    ctx.fillRect(492, 0, 20, canvas.height);

    // Front & back jersey number centered on cylinder UVs
    ctx.fillStyle = '#F8FAFC';
    ctx.font = '800 96px "JetBrains Mono", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 8;
    ctx.fillText(jerseyNumber, 128, 130);
    ctx.fillText(jerseyNumber, 384, 130);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createTurfTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0B1A14';
    ctx.fillRect(0, 0, 512, 512);
    // Subtle turf stripes
    ctx.fillStyle = '#0E231B';
    ctx.fillRect(0, 0, 256, 512);
    // Broadcast metric grid lines
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, 512, 512);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 128; i < 512; i += 128) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(22, 22);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export const SwingSim3D: React.FC<SwingSim3DProps> = ({
  clip,
  progress,
  cameraAngle,
  onCameraAngleChange,
  showBatPath = true,
  showBallFlight = true,
  accentColor = '#38BDF8',
  jerseyNumber = '12',
  isPersonalRecord = false,
  compact = false,
  className = '',
}) => {
  const [internalAngle, setInternalAngle] = useState<CameraAngle3D>('side');
  const [webglError, setWebglError] = useState<string | null>(null);
  const activeAngle = cameraAngle ?? internalAngle;

  const setAngle = (next: CameraAngle3D) => {
    setInternalAngle(next);
    onCameraAngleChange?.(next);
    // Reset user orbit drag when switching camera presets
    orbitRef.current = { yaw: 0, pitch: 0 };
  };

  const containerRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef<number>(progress);
  progressRef.current = progress;
  const clipRef = useRef<SwingClip>(clip);
  clipRef.current = clip;
  const angleRef = useRef<CameraAngle3D>(activeAngle);
  angleRef.current = activeAngle;
  const showBatPathRef = useRef<boolean>(showBatPath);
  showBatPathRef.current = showBatPath;
  const showBallFlightRef = useRef<boolean>(showBallFlight);
  showBallFlightRef.current = showBallFlight;
  const orbitRef = useRef<{ yaw: number; pitch: number }>({ yaw: 0, pitch: 0 });
  const dragRef = useRef<{ active: boolean; x: number; y: number }>({
    active: false,
    x: 0,
    y: 0,
  });

  // Live HUD summary computed cleanly from shared kinematics engine
  const teeHeightM = useMemo(() => {
    const raw = (0.87 - clip.teePoint.y) / 0.31;
    return Math.max(0.62, Math.min(1.12, Number.isFinite(raw) ? raw : 0.88));
  }, [clip.teePoint.y]);

  const phaseInfo = getSwingPhase(progress);
  const quality = useMemo(
    () => getBallQualityVisual(clip, isPersonalRecord),
    [clip, isPersonalRecord],
  );

  // Compute bat-path & RK4 flight arrays when swing parameters change
  const batSamples = useMemo(
    () =>
      sampleBatPath3D(
        {
          handedness: clip.handedness,
          launchDirection: clip.launchDirection,
          attackAngleDeg: clip.metrics.attackAngleDeg,
          launchAngleDeg: clip.metrics.launchAngleDeg,
          batSpeedMph: clip.metrics.batSpeedMph || 72,
          exitVelocityMph: clip.metrics.exitVelocityMph || 88,
          teeHeightM,
        },
        { startT: 0.4, endT: 0.72, steps: 48 },
      ),
    [
      clip.id,
      clip.handedness,
      clip.launchDirection,
      clip.metrics.attackAngleDeg,
      clip.metrics.launchAngleDeg,
      clip.metrics.batSpeedMph,
      clip.metrics.exitVelocityMph,
      teeHeightM,
    ],
  );

  const flightPoints = useMemo<BallFlightPoint[]>(() => {
    const dirX = clip.launchDirection === 'right' ? 1 : -1;
    const raw = simulateBallFlightRK4({
      exitVelocityMph: Math.max(10, clip.metrics.exitVelocityMph || 88),
      launchAngleDeg: clip.metrics.launchAngleDeg,
      startHeightM: teeHeightM,
      maxDurationSec: 2.2,
      dt: 0.015,
    });
    return raw.map((pt) => ({ ...pt, x: pt.x * dirX }));
  }, [clip.id, clip.launchDirection, clip.metrics.exitVelocityMph, clip.metrics.launchAngleDeg, teeHeightM]);

  // Ref bridge so the Three.js rAF loop always sees latest paths & quality without recreating WebGL context
  const dynamicDataRef = useRef({
    batSamples,
    flightPoints,
    qualityColor: quality.colorHex,
    teeHeightM,
    accentColor,
    jerseyNumber,
    rebuildId: 0,
  });

  useEffect(() => {
    dynamicDataRef.current = {
      batSamples,
      flightPoints,
      qualityColor: quality.colorHex,
      teeHeightM,
      accentColor,
      jerseyNumber,
      rebuildId: dynamicDataRef.current.rebuildId + 1,
    };
  }, [batSamples, flightPoints, quality.colorHex, teeHeightM, accentColor, jerseyNumber]);

  const livePose = useMemo(
    () =>
      computeSwingPose({
        t: progress,
        action: 'swing',
        handedness: clip.handedness,
        launchDirection: clip.launchDirection,
        attackAngleDeg: clip.metrics.attackAngleDeg,
        launchAngleDeg: clip.metrics.launchAngleDeg,
        batSpeedMph: clip.metrics.batSpeedMph || 72,
        exitVelocityMph: clip.metrics.exitVelocityMph || 88,
        teeHeightM,
      }),
    [
      progress,
      clip.handedness,
      clip.launchDirection,
      clip.metrics.attackAngleDeg,
      clip.metrics.launchAngleDeg,
      clip.metrics.batSpeedMph,
      clip.metrics.exitVelocityMph,
      teeHeightM,
    ],
  );

  // Main Three.js scene lifecycle + strict GPU disposal
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false,
      });
    } catch {
      setWebglError('3D WebGL view is unavailable on this device or browser.');
      return;
    }

    setWebglError(null);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.domElement.className = 'w-full h-full block select-none touch-none';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const geometriesToDispose: THREE.BufferGeometry[] = [];
    const materialsToDispose: THREE.Material[] = [];
    const texturesToDispose: THREE.Texture[] = [];

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      geometriesToDispose.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      materialsToDispose.push(m);
      return m;
    };
    const trackTex = <T extends THREE.Texture>(t: T): T => {
      texturesToDispose.push(t);
      return t;
    };

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x080c12);
    scene.fog = new THREE.FogExp2(0x080c12, 0.045);

    const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 140);

    // Three-point broadcast studio lighting
    const hemi = new THREE.HemisphereLight(0x9ec5fe, 0x0f2119, 0.9);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 2.2);
    keyLight.position.set(2.5, 6.5, 4.2);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.35);
    rimLight.position.set(-4.2, 3.4, -3.2);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xfbbf24, 0.45);
    fillLight.position.set(4.5, 2.0, -2.5);
    scene.add(fillLight);

    // Turf ground plane & broadcast grid
    const turfTex = trackTex(createTurfTexture());
    const turfGeo = trackGeo(new THREE.PlaneGeometry(60, 60));
    const turfMat = trackMat(
      new THREE.MeshStandardMaterial({ map: turfTex, roughness: 0.92, metalness: 0.02 }),
    );
    const turf = new THREE.Mesh(turfGeo, turfMat);
    turf.rotation.x = -Math.PI / 2;
    scene.add(turf);

    // Home plate (regulation 5-sided plate flat on turf)
    const plateShape = new THREE.Shape();
    plateShape.moveTo(-0.216, -0.216);
    plateShape.lineTo(0.216, -0.216);
    plateShape.lineTo(0.216, 0.0);
    plateShape.lineTo(0.0, 0.216);
    plateShape.lineTo(-0.216, 0.0);
    plateShape.closePath();
    const plateGeo = trackGeo(new THREE.ShapeGeometry(plateShape));
    const plateMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.65 }),
    );
    const homePlate = new THREE.Mesh(plateGeo, plateMat);
    homePlate.rotation.x = -Math.PI / 2;
    homePlate.position.set(-0.18, 0.004, 0);
    scene.add(homePlate);

    // Chalk batter's boxes on both sides of the plate
    const chalkMat = trackMat(
      new THREE.MeshBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.38 }),
    );
    const makeBatterBox = (zSign: 1 | -1) => {
      const boxGroup = new THREE.Group();
      const lineW = 0.038;
      const boxLen = 1.65;
      const boxWid = 1.05;
      const centerX = -0.22;
      const centerZ = zSign * 0.92;

      const longGeo = trackGeo(new THREE.PlaneGeometry(boxLen, lineW));
      const shortGeo = trackGeo(new THREE.PlaneGeometry(lineW, boxWid));

      const top = new THREE.Mesh(longGeo, chalkMat);
      top.rotation.x = -Math.PI / 2;
      top.position.set(centerX, 0.005, centerZ - boxWid / 2);
      const bot = new THREE.Mesh(longGeo, chalkMat);
      bot.rotation.x = -Math.PI / 2;
      bot.position.set(centerX, 0.005, centerZ + boxWid / 2);
      const left = new THREE.Mesh(shortGeo, chalkMat);
      left.rotation.x = -Math.PI / 2;
      left.position.set(centerX - boxLen / 2, 0.005, centerZ);
      const right = new THREE.Mesh(shortGeo, chalkMat);
      right.rotation.x = -Math.PI / 2;
      right.position.set(centerX + boxLen / 2, 0.005, centerZ);
      boxGroup.add(top, bot, left, right);
      return boxGroup;
    };
    scene.add(makeBatterBox(1), makeBatterBox(-1));

    // Batting Tee (heavy base, metallic stem, rubber cone cup)
    const teeBaseGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.025, 0.32));
    const teeBaseMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 }));
    const teeBase = new THREE.Mesh(teeBaseGeo, teeBaseMat);
    teeBase.position.set(0, 0.0125, 0);
    scene.add(teeBase);

    const teeStemGeo = trackGeo(new THREE.CylinderGeometry(0.016, 0.022, 1, 14));
    const teeStemMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.4, metalness: 0.65 }),
    );
    const teeStem = new THREE.Mesh(teeStemGeo, teeStemMat);
    scene.add(teeStem);

    const teeCupGeo = trackGeo(new THREE.CylinderGeometry(0.036, 0.02, 0.09, 14));
    const teeCupMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.85 }));
    const teeCup = new THREE.Mesh(teeCupGeo, teeCupMat);
    scene.add(teeCup);

    // Subtle ground contact shadow beneath batter pelvis
    const shadowGeo = trackGeo(new THREE.CircleGeometry(0.45, 24));
    const shadowMat = trackMat(
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.45, depthWrite: false }),
    );
    const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.y = 0.008;
    scene.add(shadowDisc);

    // Shared materials for articulated Statcast batter
    const pantMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xb8c4d4, roughness: 0.72 }));
    const skinMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xc89a78, roughness: 0.6 }));
    const sockMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.75 }));
    const cleatMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5 }));
    const gloveMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.55 }));
    const helmMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.25, metalness: 0.35 }),
    );
    let jerseyTex = trackTex(createJerseyTexture(dynamicDataRef.current.accentColor, dynamicDataRef.current.jerseyNumber));
    const jerseyMat = trackMat(
      new THREE.MeshStandardMaterial({ map: jerseyTex, roughness: 0.68, metalness: 0.05 }),
    );
    const accentTrimMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(dynamicDataRef.current.accentColor),
        roughness: 0.45,
        metalness: 0.15,
      }),
    );

    // Helper to build a unit-length tapered limb cylinder aligned along +Y
    const makeLimb = (rTop: number, rBot: number, mat: THREE.Material) => {
      const geo = trackGeo(new THREE.CylinderGeometry(rTop, rBot, 1, 14));
      const mesh = new THREE.Mesh(geo, mat);
      scene.add(mesh);
      return mesh;
    };

    const makeJoint = (r: number, mat: THREE.Material) => {
      const geo = trackGeo(new THREE.SphereGeometry(r, 12, 10));
      const mesh = new THREE.Mesh(geo, mat);
      scene.add(mesh);
      return mesh;
    };

    // Articulated limbs
    const leadThigh = makeLimb(0.064, 0.088, pantMat);
    const leadCalf = makeLimb(0.042, 0.062, pantMat);
    const leadCleat = makeLimb(0.025, 0.036, cleatMat);
    const trailThigh = makeLimb(0.064, 0.088, pantMat);
    const trailCalf = makeLimb(0.042, 0.062, pantMat);
    const trailCleat = makeLimb(0.025, 0.036, cleatMat);

    const leadUpperArm = makeLimb(0.044, 0.056, skinMat);
    const leadSleeve = makeLimb(0.054, 0.064, accentTrimMat);
    const leadForearm = makeLimb(0.032, 0.042, skinMat);
    const trailUpperArm = makeLimb(0.044, 0.056, skinMat);
    const trailSleeve = makeLimb(0.054, 0.064, accentTrimMat);
    const trailForearm = makeLimb(0.032, 0.042, skinMat);

    const neckMesh = makeLimb(0.046, 0.056, skinMat);

    // Joint caps
    const leadKneeCap = makeJoint(0.064, pantMat);
    const trailKneeCap = makeJoint(0.064, pantMat);
    const leadAnkleCap = makeJoint(0.042, sockMat);
    const trailAnkleCap = makeJoint(0.042, sockMat);
    const leadShoulderCap = makeJoint(0.056, accentTrimMat);
    const trailShoulderCap = makeJoint(0.056, accentTrimMat);
    const leadElbowCap = makeJoint(0.044, skinMat);
    const trailElbowCap = makeJoint(0.044, skinMat);
    const leadGlove = makeJoint(0.042, gloveMat);
    const trailGlove = makeJoint(0.042, gloveMat);

    // Sculpted athletic V-tapered Torso (broad across X shoulders, sleek Z chest depth)
    const torsoGroup = new THREE.Group();
    const torsoGeo = trackGeo(new THREE.CylinderGeometry(0.185, 0.135, 0.44, 22));
    // Rotate first so cylinder UVs place front (u=0.25) at +Z and back (u=0.75) at -Z,
    // THEN scale world-local X (shoulder width) wider than Z (chest depth).
    torsoGeo.rotateY(Math.PI / 2);
    torsoGeo.scale(1.16, 1.0, 0.66);
    const torsoMesh = new THREE.Mesh(torsoGeo, jerseyMat);
    torsoGroup.add(torsoMesh);

    const beltGeo = trackGeo(new THREE.CylinderGeometry(0.138, 0.138, 0.045, 22));
    beltGeo.rotateY(Math.PI / 2);
    beltGeo.scale(1.16, 1.0, 0.66);
    const beltMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4 }));
    const beltMesh = new THREE.Mesh(beltGeo, beltMat);
    beltMesh.position.y = -0.2;
    torsoGroup.add(beltMesh);
    scene.add(torsoGroup);

    // Detailed Batting Helmet Group (shell + visor brim + pitcher-facing ear flap)
    const headGroup = new THREE.Group();
    const headSphereGeo = trackGeo(new THREE.SphereGeometry(0.105, 16, 14));
    const headSphere = new THREE.Mesh(headSphereGeo, skinMat);
    headGroup.add(headSphere);

    const shellGeo = trackGeo(new THREE.SphereGeometry(0.118, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.62));
    const shell = new THREE.Mesh(shellGeo, helmMat);
    shell.position.y = 0.014;
    headGroup.add(shell);

    const stripeGeo = trackGeo(new THREE.TorusGeometry(0.116, 0.008, 8, 20, Math.PI * 0.65));
    const stripe = new THREE.Mesh(stripeGeo, accentTrimMat);
    stripe.rotation.y = Math.PI / 2;
    stripe.rotation.x = -0.5;
    stripe.position.y = 0.02;
    headGroup.add(stripe);

    const brimGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.018, 0.12));
    const brim = new THREE.Mesh(brimGeo, helmMat);
    brim.position.set(0, 0.022, 0.14);
    headGroup.add(brim);

    const flapGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.095, 0.088));
    const earFlap = new THREE.Mesh(flapGeo, helmMat);
    earFlap.position.set(0.108, -0.02, 0.02);
    headGroup.add(earFlap);
    scene.add(headGroup);

    // Tapered Baseball Bat Group (aligned along +Y from 0 -> BAT_LENGTH_M)
    const batGroup = new THREE.Group();
    const batKnobGeo = trackGeo(new THREE.CylinderGeometry(0.022, 0.022, 0.018, 14));
    const batAlloyMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.28, metalness: 0.8 }),
    );
    const batGripMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.88 }),
    );
    const batSweetMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xd97706,
        emissiveIntensity: 0.45,
        roughness: 0.3,
        metalness: 0.45,
      }),
    );

    const knobMesh = new THREE.Mesh(batKnobGeo, batAlloyMat);
    batGroup.add(knobMesh);

    const gripLen = BAT_LENGTH_M * 0.34;
    const gripGeo = trackGeo(new THREE.CylinderGeometry(0.014, 0.012, gripLen, 12));
    const gripMesh = new THREE.Mesh(gripGeo, batGripMat);
    gripMesh.position.y = gripLen / 2;
    batGroup.add(gripMesh);

    const taperLen = BAT_LENGTH_M * 0.18;
    const taperGeo = trackGeo(new THREE.CylinderGeometry(0.031, 0.014, taperLen, 14));
    const taperMesh = new THREE.Mesh(taperGeo, batAlloyMat);
    taperMesh.position.y = gripLen + taperLen / 2;
    batGroup.add(taperMesh);

    const barrelLen = BAT_LENGTH_M * 0.48;
    const barrelGeo = trackGeo(new THREE.CylinderGeometry(0.034, 0.031, barrelLen, 16));
    const barrelMesh = new THREE.Mesh(barrelGeo, batAlloyMat);
    barrelMesh.position.y = gripLen + taperLen + barrelLen / 2;
    batGroup.add(barrelMesh);

    const sweetLen = BAT_LENGTH_M * 0.15;
    const sweetGeo = trackGeo(new THREE.CylinderGeometry(0.0355, 0.0345, sweetLen, 16));
    const sweetMesh = new THREE.Mesh(sweetGeo, batSweetMat);
    sweetMesh.position.y = BAT_LENGTH_M * BAT_SWEET_SPOT_RATIO;
    batGroup.add(sweetMesh);

    const capGeo = trackGeo(new THREE.CylinderGeometry(0.032, 0.034, 0.018, 14));
    const capMesh = new THREE.Mesh(capGeo, batGripMat);
    capMesh.position.y = BAT_LENGTH_M;
    batGroup.add(capMesh);
    scene.add(batGroup);

    // Baseball mesh (white + red seam rings)
    const ballGroup = new THREE.Group();
    const ballGeo = trackGeo(new THREE.SphereGeometry(0.044, 16, 14));
    const ballMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35 }),
    );
    ballGroup.add(new THREE.Mesh(ballGeo, ballMat));
    const seamGeo = trackGeo(new THREE.TorusGeometry(0.0445, 0.0038, 6, 20));
    const seamMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    const seam1 = new THREE.Mesh(seamGeo, seamMat);
    seam1.rotation.y = 0.55;
    const seam2 = new THREE.Mesh(seamGeo, seamMat);
    seam2.rotation.y = -0.55;
    seam2.rotation.x = 0.9;
    ballGroup.add(seam1, seam2);
    scene.add(ballGroup);

    // Impact ring pulse at tee contact
    const impactGeo = trackGeo(new THREE.RingGeometry(0.06, 0.11, 28));
    const impactMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }),
    );
    const impactRing = new THREE.Mesh(impactGeo, impactMat);
    scene.add(impactRing);

    // Dynamic glowing bat-path ribbon & ball-flight tracer refs
    let batRibbonMesh: THREE.Mesh | null = null;
    let batTipLine: THREE.Line | null = null;
    let batRibbonTotalIndices = 0;
    let batLineTotalVerts = 0;

    let flightTubeMesh: THREE.Mesh | null = null;
    let flightTubeTotalIndices = 0;
    let flightCoreMat: THREE.MeshBasicMaterial | null = null;
    let lastRebuildId = -1;
    let lastStyleKey = '';

    const rebuildDynamicPaths = () => {
      const data = dynamicDataRef.current;

      // Update jersey & accent colors cleanly if player profile changed
      const styleKey = `${data.accentColor}|${data.jerseyNumber}`;
      if (styleKey !== lastStyleKey) {
        lastStyleKey = styleKey;
        const oldTex = jerseyTex;
        jerseyTex = trackTex(createJerseyTexture(data.accentColor, data.jerseyNumber));
        jerseyMat.map = jerseyTex;
        jerseyMat.needsUpdate = true;
        accentTrimMat.color.set(data.accentColor);
        oldTex.dispose();
      }

      // Clean up old dynamic path meshes
      if (batRibbonMesh) {
        scene.remove(batRibbonMesh);
        batRibbonMesh.geometry.dispose();
        (batRibbonMesh.material as THREE.Material).dispose();
        batRibbonMesh = null;
      }
      if (batTipLine) {
        scene.remove(batTipLine);
        batTipLine.geometry.dispose();
        (batTipLine.material as THREE.Material).dispose();
        batTipLine = null;
      }
      if (flightTubeMesh) {
        scene.remove(flightTubeMesh);
        flightTubeMesh.geometry.dispose();
        (flightTubeMesh.material as THREE.Material).dispose();
        flightTubeMesh = null;
        flightCoreMat = null;
      }

      // Update tee height
      const stemH = Math.max(0.1, data.teeHeightM - 0.08);
      teeStem.scale.set(1, stemH, 1);
      teeStem.position.set(0, 0.025 + stemH / 2, 0);
      teeCup.position.set(0, data.teeHeightM - 0.055, 0);

      // 1. Glowing 3D Bat-Path Ribbon (Slot -> Contact -> Extension)
      const samples = data.batSamples;
      if (samples.length >= 2) {
        const positions: number[] = [];
        const colors: number[] = [];
        const indices: number[] = [];
        const tipLinePts: number[] = [];
        const cSlot = new THREE.Color(0x38bdf8);
        const cContact = new THREE.Color(0xfbbf24);
        const cExt = new THREE.Color(0x10b981);
        const tmpColor = new THREE.Color();

        for (let i = 0; i < samples.length; i++) {
          const s = samples[i];
          const u = i / (samples.length - 1);
          if (u <= 0.45) {
            tmpColor.copy(cSlot).lerp(cContact, u / 0.45);
          } else {
            tmpColor.copy(cContact).lerp(cExt, (u - 0.45) / 0.55);
          }
          positions.push(
            s.batSweetSpot.x,
            s.batSweetSpot.y,
            s.batSweetSpot.z,
            s.batTip.x,
            s.batTip.y,
            s.batTip.z,
          );
          colors.push(tmpColor.r, tmpColor.g, tmpColor.b, tmpColor.r, tmpColor.g, tmpColor.b);
          tipLinePts.push(s.batTip.x, s.batTip.y, s.batTip.z);

          if (i < samples.length - 1) {
            const a = i * 2;
            const b = a + 1;
            const c = a + 2;
            const d = a + 3;
            indices.push(a, b, c, b, d, c);
          }
        }

        const ribbonGeo = new THREE.BufferGeometry();
        ribbonGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        ribbonGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        ribbonGeo.setIndex(indices);
        batRibbonTotalIndices = indices.length;

        const ribbonMat = new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.44,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        batRibbonMesh = new THREE.Mesh(ribbonGeo, ribbonMat);
        scene.add(batRibbonMesh);

        const tipGeo = new THREE.BufferGeometry();
        tipGeo.setAttribute('position', new THREE.Float32BufferAttribute(tipLinePts, 3));
        batLineTotalVerts = samples.length;
        const tipMat = new THREE.LineBasicMaterial({
          color: 0xfde68a,
          transparent: true,
          opacity: 0.9,
        });
        batTipLine = new THREE.Line(tipGeo, tipMat);
        scene.add(batTipLine);
      }

      // 2. Live RK4 Ball-Flight Tracer Tube
      const pts = data.flightPoints;
      if (pts.length >= 2) {
        const curvePts = pts.slice(0, 60).map((p) => new THREE.Vector3(p.x, p.y, p.z));
        const curve = new THREE.CatmullRomCurve3(curvePts);
        const tubSegs = Math.max(8, Math.min(80, curvePts.length * 2));
        const tubeGeo = new THREE.TubeGeometry(curve, tubSegs, 0.022, 8, false);
        flightTubeTotalIndices = tubeGeo.index ? tubeGeo.index.count : 0;
        flightCoreMat = new THREE.MeshBasicMaterial({
          color: data.qualityColor,
          transparent: true,
          opacity: 0.88,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        flightTubeMesh = new THREE.Mesh(tubeGeo, flightCoreMat);
        scene.add(flightTubeMesh);
      }

      lastRebuildId = data.rebuildId;
    };

    // Pre-allocated scratch math objects (ZERO per-frame heap allocations)
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vDir = new THREE.Vector3();
    const vMid = new THREE.Vector3();
    const vUp = new THREE.Vector3();
    const vRight = new THREE.Vector3();
    const vFwd = new THREE.Vector3();
    const vDesiredCamPos = new THREE.Vector3();
    const vDesiredTarget = new THREE.Vector3();
    const vCamTarget = new THREE.Vector3(0, 0.95, 0);
    const quat = new THREE.Quaternion();
    const mat4 = new THREE.Matrix4();

    const alignLimb = (mesh: THREE.Mesh, a: Vec3, b: Vec3) => {
      vA.set(a.x, a.y, a.z);
      vB.set(b.x, b.y, b.z);
      vDir.subVectors(vB, vA);
      const len = vDir.length();
      if (len < 1e-4) {
        mesh.visible = false;
        return;
      }
      mesh.visible = true;
      vMid.addVectors(vA, vB).multiplyScalar(0.5);
      mesh.position.copy(vMid);
      mesh.scale.set(1, len, 1);
      vDir.normalize();
      quat.setFromUnitVectors(UP_Y, vDir);
      mesh.quaternion.copy(quat);
    };

    const alignSleeve = (mesh: THREE.Mesh, shoulder: Vec3, elbow: Vec3) => {
      vA.set(shoulder.x, shoulder.y, shoulder.z);
      vB.set(
        shoulder.x + (elbow.x - shoulder.x) * 0.62,
        shoulder.y + (elbow.y - shoulder.y) * 0.62,
        shoulder.z + (elbow.z - shoulder.z) * 0.62,
      );
      vDir.subVectors(vB, vA);
      const len = vDir.length();
      if (len < 1e-4) return;
      vMid.addVectors(vA, vB).multiplyScalar(0.5);
      mesh.position.copy(vMid);
      mesh.scale.set(1, len, 1);
      vDir.normalize();
      quat.setFromUnitVectors(UP_Y, vDir);
      mesh.quaternion.copy(quat);
    };

    // Handle responsive canvas sizing
    const updateSize = () => {
      const w = container.clientWidth || 640;
      const h = container.clientHeight || 360;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);

    // Lightweight pointer drag orbit + double-click reset
    const onPointerDown = (e: PointerEvent) => {
      dragRef.current = { active: true, x: e.clientX, y: e.clientY };
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragRef.current.active) return;
      const dx = e.clientX - dragRef.current.x;
      const dy = e.clientY - dragRef.current.y;
      dragRef.current.x = e.clientX;
      dragRef.current.y = e.clientY;
      orbitRef.current.yaw -= dx * 0.006;
      orbitRef.current.pitch = Math.max(-0.35, Math.min(0.65, orbitRef.current.pitch + dy * 0.004));
    };
    const onPointerUp = () => {
      dragRef.current.active = false;
    };
    const onDoubleClick = () => {
      orbitRef.current = { yaw: 0, pitch: 0 };
    };

    const dom = renderer.domElement;
    dom.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('dblclick', onDoubleClick);

    let rafId = 0;
    let firstFrame = true;

    const renderLoop = () => {
      rafId = requestAnimationFrame(renderLoop);

      if (lastRebuildId !== dynamicDataRef.current.rebuildId) {
        rebuildDynamicPaths();
      }

      const activeClip = clipRef.current;
      const p = Math.max(0, Math.min(1, progressRef.current));
      const data = dynamicDataRef.current;

      const pose = computeSwingPose({
        t: p,
        action: 'swing',
        handedness: activeClip.handedness,
        launchDirection: activeClip.launchDirection,
        attackAngleDeg: activeClip.metrics.attackAngleDeg,
        launchAngleDeg: activeClip.metrics.launchAngleDeg,
        batSpeedMph: activeClip.metrics.batSpeedMph || 72,
        exitVelocityMph: activeClip.metrics.exitVelocityMph || 88,
        teeHeightM: data.teeHeightM,
      });

      const j = pose.joints;

      // Update articulated limbs
      alignLimb(leadThigh, j.leadHip, j.leadKnee);
      alignLimb(leadCalf, j.leadKnee, j.leadAnkle);
      alignLimb(leadCleat, j.leadAnkle, j.leadToe);
      alignLimb(trailThigh, j.trailHip, j.trailKnee);
      alignLimb(trailCalf, j.trailKnee, j.trailAnkle);
      alignLimb(trailCleat, j.trailAnkle, j.trailToe);

      alignLimb(leadUpperArm, j.leadShoulder, j.leadElbow);
      alignSleeve(leadSleeve, j.leadShoulder, j.leadElbow);
      alignLimb(leadForearm, j.leadElbow, j.leadWrist);
      alignLimb(trailUpperArm, j.trailShoulder, j.trailElbow);
      alignSleeve(trailSleeve, j.trailShoulder, j.trailElbow);
      alignLimb(trailForearm, j.trailElbow, j.trailWrist);
      alignLimb(neckMesh, j.chest, j.neck);

      // Joint caps
      leadKneeCap.position.set(j.leadKnee.x, j.leadKnee.y, j.leadKnee.z);
      trailKneeCap.position.set(j.trailKnee.x, j.trailKnee.y, j.trailKnee.z);
      leadAnkleCap.position.set(j.leadAnkle.x, j.leadAnkle.y, j.leadAnkle.z);
      trailAnkleCap.position.set(j.trailAnkle.x, j.trailAnkle.y, j.trailAnkle.z);
      leadShoulderCap.position.set(j.leadShoulder.x, j.leadShoulder.y, j.leadShoulder.z);
      trailShoulderCap.position.set(j.trailShoulder.x, j.trailShoulder.y, j.trailShoulder.z);
      leadElbowCap.position.set(j.leadElbow.x, j.leadElbow.y, j.leadElbow.z);
      trailElbowCap.position.set(j.trailElbow.x, j.trailElbow.y, j.trailElbow.z);
      leadGlove.position.set(j.leadWrist.x, j.leadWrist.y, j.leadWrist.z);
      trailGlove.position.set(j.trailWrist.x, j.trailWrist.y, j.trailWrist.z);

      shadowDisc.position.set(j.pelvis.x, 0.008, j.pelvis.z);

      // Orient sculpted torso from pelvis->chest & shoulder right axis
      vA.set(j.pelvis.x, j.pelvis.y, j.pelvis.z);
      vB.set(j.chest.x, j.chest.y, j.chest.z);
      torsoGroup.position.addVectors(vA, vB).multiplyScalar(0.5);
      vUp.subVectors(vB, vA).normalize();
      vRight.set(
        j.leadShoulder.x - j.trailShoulder.x,
        j.leadShoulder.y - j.trailShoulder.y,
        j.leadShoulder.z - j.trailShoulder.z,
      );
      if (pose.dirX * pose.dirZ < 0) vRight.negate();
      vRight.normalize();
      vFwd.crossVectors(vRight, vUp).normalize();
      vRight.crossVectors(vUp, vFwd).normalize();
      mat4.makeBasis(vRight, vUp, vFwd);
      torsoGroup.quaternion.setFromRotationMatrix(mat4);

      // Orient helmet group (brim faces pitcher dirX; ear flap always on pitcher-facing side!)
      headGroup.position.set(j.head.x, j.head.y, j.head.z);
      const lookYaw = (pose.headYawDeg * Math.PI) / 180;
      const fx = Math.sin(lookYaw) * pose.dirX;
      const fz = Math.cos(lookYaw) * pose.dirZ;
      vFwd.set(fx, -0.14, fz).normalize();
      vRight.crossVectors(UP_Y, vFwd).normalize();
      vUp.crossVectors(vFwd, vRight).normalize();
      mat4.makeBasis(vRight, vUp, vFwd);
      headGroup.quaternion.setFromRotationMatrix(mat4);
      // Place ear flap on the pitcher-facing side of the helmet
      earFlap.position.x = pose.isOpenView ? -0.108 : 0.108;

      // Orient tapered bat from knob -> tip
      vA.set(j.batKnob.x, j.batKnob.y, j.batKnob.z);
      vB.set(j.batTip.x, j.batTip.y, j.batTip.z);
      batGroup.position.copy(vA);
      vDir.subVectors(vB, vA).normalize();
      quat.setFromUnitVectors(UP_Y, vDir);
      batGroup.quaternion.copy(quat);

      // Reveal glowing 3D bat-path ribbon progressively through Slot -> Extension
      if (batRibbonMesh && batTipLine) {
        const ribbonFrac = Math.max(0, Math.min(1, (p - 0.4) / (0.72 - 0.4)));
        const vis = showBatPathRef.current && ribbonFrac > 0.01;
        batRibbonMesh.visible = vis;
        batTipLine.visible = vis;
        if (vis) {
          const triPairs = Math.floor(ribbonFrac * (batRibbonTotalIndices / 6));
          batRibbonMesh.geometry.setDrawRange(0, triPairs * 6);
          batTipLine.geometry.setDrawRange(0, Math.max(2, Math.round(ribbonFrac * batLineTotalVerts)));
        }
      }

      // Live RK4 baseball position & glowing flight tracer
      let activeBallX = 0;
      let activeBallY = data.teeHeightM;
      let activeBallZ = 0;
      const previewDurationSec = angleRef.current === 'follow' ? 0.9 : 0.42;

      if (p < 0.5 || data.flightPoints.length < 2) {
        ballGroup.position.set(0, data.teeHeightM, 0);
        if (flightTubeMesh) flightTubeMesh.visible = false;
      } else {
        const postFrac = (p - 0.5) / 0.5;
        const targetTimeSec = postFrac * previewDurationSec;
        const pts = data.flightPoints;
        let idx = 0;
        while (idx < pts.length - 1 && pts[idx + 1].t < targetTimeSec) idx++;
        const a = pts[idx];
        const b = pts[Math.min(pts.length - 1, idx + 1)];
        const segFrac = b.t > a.t ? Math.max(0, Math.min(1, (targetTimeSec - a.t) / (b.t - a.t))) : 0;
        activeBallX = a.x + (b.x - a.x) * segFrac;
        activeBallY = a.y + (b.y - a.y) * segFrac;
        activeBallZ = a.z + (b.z - a.z) * segFrac;

        ballGroup.position.set(activeBallX, activeBallY, activeBallZ);
        ballGroup.rotation.z -= pose.dirX * 0.35;

        if (flightTubeMesh && flightCoreMat) {
          flightTubeMesh.visible = showBallFlightRef.current;
          const totalFlightTime = pts[Math.min(59, pts.length - 1)].t || 0.8;
          const revealFrac = Math.max(0.02, Math.min(1, targetTimeSec / totalFlightTime));
          flightTubeMesh.geometry.setDrawRange(
            0,
            Math.floor((revealFrac * flightTubeTotalIndices) / 6) * 6,
          );
        }
      }

      // Impact ring pulse at contact (0.50 -> 0.58)
      if (p >= 0.495 && p <= 0.59) {
        const ringT = (p - 0.495) / 0.095;
        impactRing.visible = true;
        impactRing.position.set(0, data.teeHeightM, 0);
        impactRing.lookAt(camera.position);
        const sc = 0.7 + ringT * 3.8;
        impactRing.scale.set(sc, sc, 1);
        impactMat.opacity = (1 - ringT) * 0.75;
        impactMat.color.setHex(data.qualityColor);
      } else {
        impactRing.visible = false;
      }

      // Broadcast camera preset + subtle pointer drag orbit + 3/4 Follow ball tracking
      const mode = angleRef.current;
      const dx = pose.dirX;
      const dz = pose.dirZ;

      if (mode === 'side') {
        vDesiredCamPos.set(0.22 * dx, 1.24, 3.25 * dz);
        vDesiredTarget.set(0.08 * dx, 0.94, -0.35 * dz);
      } else if (mode === 'catcher') {
        vDesiredCamPos.set(-2.85 * dx, 1.32, -0.25 * dz);
        vDesiredTarget.set(1.4 * dx, 0.96, -0.22 * dz);
      } else {
        vDesiredCamPos.set(-2.45 * dx, 1.92, 2.65 * dz);
        if (p >= 0.5) {
          const trackFrac = Math.min(0.85, (p - 0.5) * 1.6);
          vDesiredTarget.set(
            activeBallX * trackFrac,
            Math.max(0.85, activeBallY * trackFrac + 0.35 * (1 - trackFrac)),
            activeBallZ * trackFrac - 0.25 * dz * (1 - trackFrac),
          );
        } else {
          vDesiredTarget.set(0.0 * dx, 0.95, -0.3 * dz);
        }
      }

      // Apply user drag orbit rotation around target
      const orb = orbitRef.current;
      if (Math.abs(orb.yaw) > 0.001 || Math.abs(orb.pitch) > 0.001) {
        vDesiredCamPos.sub(vDesiredTarget);
        const radius = vDesiredCamPos.length();
        const baseYaw = Math.atan2(vDesiredCamPos.x, vDesiredCamPos.z);
        const basePitch = Math.asin(Math.max(-0.9, Math.min(0.9, vDesiredCamPos.y / Math.max(0.1, radius))));
        const ny = Math.max(-0.15, Math.min(1.15, basePitch + orb.pitch));
        const nx = baseYaw + orb.yaw;
        vDesiredCamPos.set(
          Math.sin(nx) * Math.cos(ny) * radius,
          Math.sin(ny) * radius,
          Math.cos(nx) * Math.cos(ny) * radius,
        );
        vDesiredCamPos.add(vDesiredTarget);
      }

      if (firstFrame) {
        camera.position.copy(vDesiredCamPos);
        vCamTarget.copy(vDesiredTarget);
        firstFrame = false;
      } else {
        camera.position.lerp(vDesiredCamPos, 0.14);
        vCamTarget.lerp(vDesiredTarget, 0.14);
      }
      camera.lookAt(vCamTarget);

      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(renderLoop);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('dblclick', onDoubleClick);

      if (batRibbonMesh) {
        batRibbonMesh.geometry.dispose();
        (batRibbonMesh.material as THREE.Material).dispose();
      }
      if (batTipLine) {
        batTipLine.geometry.dispose();
        (batTipLine.material as THREE.Material).dispose();
      }
      if (flightTubeMesh) {
        flightTubeMesh.geometry.dispose();
        (flightTubeMesh.material as THREE.Material).dispose();
      }
      for (const g of geometriesToDispose) g.dispose();
      for (const m of materialsToDispose) m.dispose();
      for (const t of texturesToDispose) t.dispose();
      renderer.dispose();
    };
  }, []);

  if (webglError) {
    return (
      <div
        className={`relative aspect-video rounded-2xl bg-[#080C12] border border-[#24303F] flex items-center justify-center p-6 text-center ${className}`}
      >
        <div className="space-y-1.5">
          <div className="text-sm font-semibold text-[#F4F7FA]">3D Statcast Preview Unavailable</div>
          <p className="text-xs text-[#8FA1B3]">{webglError}</p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="swing-sim-3d"
      className={`relative w-full aspect-video bg-[#080C12] overflow-hidden select-none ${className}`}
    >
      <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

      {/* Top Overlay Bar (non-overlapping flex layout across compact Split & full 3D) */}
      <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-start justify-between gap-2">
        <div className={`flex ${compact ? 'flex-col items-start gap-1' : 'flex-wrap items-center gap-1.5'} min-w-0`}>
          <span className="px-2 py-0.5 rounded-md bg-[#0B0F14]/85 border border-[#24303F] text-[10px] sm:text-[11px] font-mono-tabular font-semibold text-amber-300 backdrop-blur-sm whitespace-nowrap">
            {phaseInfo.label.toUpperCase()}
          </span>
          {!compact && (
            <span className="px-2.5 py-0.5 rounded-md bg-[#0B0F14]/85 border border-[#24303F] text-[11px] font-mono-tabular text-sky-300 backdrop-blur-sm whitespace-nowrap">
              X-Factor {livePose.xFactorDeg >= 0 ? '+' : ''}
              {livePose.xFactorDeg.toFixed(0)}°
            </span>
          )}
          <span
            className="px-1.5 py-0.5 rounded-md bg-[#0B0F14]/85 border text-[9px] sm:text-[10px] font-mono-tabular font-semibold backdrop-blur-sm whitespace-nowrap"
            style={{ color: quality.cssColor, borderColor: `${quality.cssColor}66` }}
          >
            {quality.badge}
          </span>
        </div>

        {/* Broadcast Camera Angle Switcher */}
        <div className="pointer-events-auto flex items-center gap-0.5 p-0.5 rounded-xl bg-[#0B0F14]/88 border border-[#24303F] backdrop-blur-sm shrink-0">
          {CAMERA_OPTIONS.map((opt) => {
            const isCurrent = activeAngle === opt.id;
            const shortLabel =
              compact && opt.id === 'side'
                ? 'Side'
                : compact && opt.id === 'catcher'
                  ? 'Catcher'
                  : compact && opt.id === 'follow'
                    ? '3/4'
                    : opt.label;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setAngle(opt.id)}
                className={`px-2 py-1 rounded-lg text-[10px] sm:text-[11px] font-medium whitespace-nowrap transition-colors ${
                  isCurrent
                    ? 'bg-amber-500 text-[#0B0F14] font-semibold'
                    : 'text-[#CBD5E1] hover:text-[#F4F7FA] hover:bg-[#1A232E]'
                }`}
              >
                {shortLabel}
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom-Left Compact Telemetry Overlay */}
      {!compact && (
        <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex items-end justify-between gap-2 text-[11px] font-mono-tabular">
          <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#0B0F14]/78 border border-[#24303F]/80 backdrop-blur-sm">
            <span className="text-[#8FA1B3]">
              ATK{' '}
              <strong className="text-sky-300">
                {clip.metrics.attackAngleDeg >= 0 ? '+' : ''}
                {clip.metrics.attackAngleDeg.toFixed(1)}°
              </strong>
            </span>
            <span className="text-[#8FA1B3]">
              LA{' '}
              <strong style={{ color: quality.cssColor }}>
                {clip.metrics.launchAngleDeg.toFixed(1)}°
              </strong>
            </span>
            <span className="text-[#8FA1B3]">
              EV{' '}
              <strong className="text-[#F4F7FA]">
                {clip.metrics.exitVelocityMph.toFixed(1)} mph
              </strong>
            </span>
            {clip.metrics.estimatedDistanceFt > 0 && (
              <span className="text-[#8FA1B3]">
                CARRY <strong className="text-amber-300">{clip.metrics.estimatedDistanceFt} ft</strong>
              </span>
            )}
          </div>
          <span className="hidden sm:inline text-[10px] text-[#64748B] bg-[#0B0F14]/70 px-2 py-1 rounded">
            Drag to orbit · Double-click to reset
          </span>
        </div>
      )}
    </div>
  );
};
