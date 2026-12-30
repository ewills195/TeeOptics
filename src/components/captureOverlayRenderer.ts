import type {
  ActivityClassification,
  BallStreakDetection,
  CalibrationConfig,
  Point2D,
} from '../types/baseball';

export interface LiveOverlayTelemetry {
  teeBallPos: Point2D | null;
  ballPos: Point2D | null;
  ballStreak: BallStreakDetection | null;
  barrelTip: Point2D | null;
  flickerCompensated: boolean;
  cooldownRemainingMs: number;
  globalLumaMean?: number;
}

export interface TripodOverlayExtras {
  showFramingGrid?: boolean;
  tiltDeg?: number | null;
  cameraTag?: string;
  /** Default false so canvas ribbons never collide with DOM CaptureHudOverlay pills */
  showCanvasRibbon?: boolean;
  /** Show detailed optical tracking vectors/reticles (off by default to keep viewfinder uncluttered) */
  showCvDebug?: boolean;
}

export function drawTripodCalibrationOverlay(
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
  const showCvDebug = extras?.showCvDebug ?? false;
  const showCanvasRibbon = extras?.showCanvasRibbon ?? false;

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
    ctx.fillStyle = 'rgba(56, 189, 248, 0.72)';
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.fillText('BATTER ZONE', boxX + 6, boxY + 13);

    // Horizon tilt gauge across center line
    if (extras.tiltDeg !== null && extras.tiltDeg !== undefined) {
      const tilt = extras.tiltDeg;
      const isLevel = Math.abs(tilt) <= 2;
      const tiltColor = isLevel ? '#10B981' : Math.abs(tilt) <= 4.5 ? '#F59E0B' : '#F43F5E';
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
  ctx.strokeStyle = 'rgba(244, 247, 250, 0.14)';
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

  if (showCvDebug) {
    ctx.fillStyle = reticleColor;
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillText(live.teeBallPos ? 'BALL LOCKED' : 'TEE ROI', teeX - 24, teeY - 24);
  }

  // Live tracked ball on tee highlight ring
  if (live.teeBallPos) {
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(live.teeBallPos.x * w, live.teeBallPos.y * h, 11, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Live tracked motion-blur ball streak in forward launch cone (always visible during streaks or CV debug)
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

  // Live tracked leading-edge barrel tip (only in CV debug mode to reduce clutter)
  if (showCvDebug && live.barrelTip) {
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
  } else if (cfg.scaleReference && (showCvDebug || scaleCalibMode)) {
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

  // Optional legacy canvas ribbon (disabled by default when CaptureHudOverlay DOM pills are active)
  if (showCanvasRibbon) {
    const scaleTag = cfg.scaleReference ? `${cfg.pixelsPerMeter} px/m (2-TAP)` : `${cfg.pixelsPerMeter} px/m`;
    const lensPrefix = extras?.cameraTag ? `${extras.cameraTag} · ` : '';
    const ribbonText = `${lensPrefix}90° TRIPOD · ${cfg.cameraDistanceM.toFixed(1)}m · ${scaleTag}`;
    ctx.font = '500 11px "JetBrains Mono", monospace';
    const ribbonW = ctx.measureText(ribbonText).width + 18;
    ctx.fillStyle = 'rgba(11, 15, 20, 0.76)';
    ctx.fillRect(12, 12, ribbonW, 24);
    ctx.fillStyle = '#CBD5E1';
    ctx.fillText(ribbonText, 20, 28);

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
  }

  ctx.restore();
}
