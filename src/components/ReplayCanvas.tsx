import React, { useEffect, useRef } from 'react';
import type { BallStreakDetection, OverlaySettings, SwingClip } from '../types/baseball';
import { renderCageFrameAtState } from '../engine/syntheticCage';
import { frameIndexToSwingProgress } from '../engine/swingKinematics';

interface ReplayCanvasProps {
  clip: SwingClip;
  frameIndex: number;
  overlays: OverlaySettings;
  className?: string;
  canvasRef?: React.RefObject<HTMLCanvasElement | null>;
  isHdmi?: boolean;
  hydratingFrames?: boolean;
  swingProgress?: number;
  accentColor?: string;
  jerseyNumber?: string;
}

export const ReplayCanvas: React.FC<ReplayCanvasProps> = ({
  clip,
  frameIndex,
  overlays,
  className = '',
  canvasRef,
  isHdmi = false,
  hydratingFrames = false,
  swingProgress,
  accentColor,
  jerseyNumber,
}) => {
  const internalRef = useRef<HTMLCanvasElement | null>(null);
  const activeRef = canvasRef ?? internalRef;
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());

  useEffect(() => {
    let cancelled = false;
    const canvas = activeRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    const isRealVideoClip = clip.sourceType === 'camera' || clip.sourceType === 'video';
    const totalFrames = clip.frames.length > 0 ? clip.frames.length : 26;
    const safeIdx = Math.max(0, Math.min(totalFrames - 1, frameIndex));
    const frame = clip.frames[safeIdx];

    // Preload immediate neighbor frames into cache so stepping & scrubbing are instantaneous
    for (const offset of [-1, 1, 2]) {
      const neighbor = clip.frames[safeIdx + offset];
      if (neighbor?.dataUrl && !imageCacheRef.current.has(neighbor.dataUrl)) {
        const pre = new Image();
        pre.src = neighbor.dataUrl;
        imageCacheRef.current.set(neighbor.dataUrl, pre);
      }
    }

    const drawAllOverlays = (
      currentBarrelTip: { x: number; y: number } | null,
      currentBallPos: { x: number; y: number } | null,
      timestampMs: number,
      ballStreak?: BallStreakDetection | null,
    ) => {
      const teeX = clip.teePoint.x * width;
      const teeY = clip.teePoint.y * height;
      const dir = clip.launchDirection === 'right' ? 1 : -1;

      // 1. Tripod perpendicular alignment grid
      if (overlays.showTripodGrid) {
        ctx.save();
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(teeX, 0);
        ctx.lineTo(teeX, height);
        ctx.moveTo(0, teeY);
        ctx.lineTo(width, teeY);
        ctx.stroke();
        ctx.restore();
      }

      // 2. Bat path arc overlay
      if (overlays.showBatPath && clip.barrelTrail.length >= 2) {
        ctx.save();
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = isHdmi ? 4 : 3;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        clip.barrelTrail.forEach((pt, idx) => {
          const px = pt.x * width;
          const py = pt.y * height;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();

        clip.barrelTrail.forEach((pt, idx) => {
          ctx.fillStyle = idx === clip.barrelTrail.length - 1 ? '#FDE68A' : '#F59E0B';
          ctx.beginPath();
          ctx.arc(pt.x * width, pt.y * height, isHdmi ? 4.5 : 3.5, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();
      }

      // 3. Attack angle (bat / club angle) protractor at tee contact
      if (overlays.showAttackAngle && clip.metrics.batSpeedMph > 0) {
        ctx.save();
        const atkRad = (clip.metrics.attackAngleDeg * Math.PI) / 180;
        const lineLen = width * 0.14;
        ctx.strokeStyle = 'rgba(244, 247, 250, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(teeX - dir * lineLen, teeY);
        ctx.lineTo(teeX + dir * lineLen * 0.4, teeY);
        ctx.stroke();
        ctx.setLineDash([]);

        const bx1 = teeX - dir * Math.cos(atkRad) * lineLen;
        const by1 = teeY + Math.sin(atkRad) * lineLen;
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = isHdmi ? 3 : 2.5;
        ctx.beginPath();
        ctx.moveTo(bx1, by1);
        ctx.lineTo(teeX, teeY);
        ctx.stroke();

        const batText = `BAT ${clip.metrics.attackAngleDeg >= 0 ? '+' : ''}${clip.metrics.attackAngleDeg.toFixed(1)}°`;
        ctx.font = `600 ${isHdmi ? 15 : 12}px "JetBrains Mono", monospace`;
        const textW = ctx.measureText(batText).width;
        const labelX = Math.max(
          12,
          Math.min(width - textW - 20, dir === 1 ? bx1 - 6 : teeX + 14),
        );
        const labelY =
          clip.metrics.attackAngleDeg >= 0 ? Math.max(by1, teeY) + 26 : Math.min(by1, teeY) - 18;
        ctx.fillStyle = 'rgba(11, 15, 20, 0.78)';
        ctx.fillRect(labelX - 5, labelY - (isHdmi ? 15 : 12), textW + 10, isHdmi ? 20 : 17);
        ctx.fillStyle = '#38BDF8';
        ctx.fillText(batText, labelX, labelY);
        ctx.restore();
      }

      // 4. Ball launch angle vector
      if (overlays.showLaunchVector && clip.metrics.exitVelocityMph > 0) {
        ctx.save();
        const laRad = (clip.metrics.launchAngleDeg * Math.PI) / 180;
        const vecLen = width * 0.32;
        const endX = teeX + dir * Math.cos(laRad) * vecLen;
        const endY = teeY - Math.sin(laRad) * vecLen;

        // Optimal barrel cone shading (10° - 28°)
        const c1 = (10 * Math.PI) / 180;
        const c2 = (28 * Math.PI) / 180;
        ctx.fillStyle = 'rgba(16, 185, 129, 0.11)';
        ctx.beginPath();
        ctx.moveTo(teeX, teeY);
        ctx.lineTo(teeX + dir * Math.cos(c1) * vecLen, teeY - Math.sin(c1) * vecLen);
        ctx.lineTo(teeX + dir * Math.cos(c2) * vecLen, teeY - Math.sin(c2) * vecLen);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = clip.metrics.isSweetSpot ? '#10B981' : '#F59E0B';
        ctx.lineWidth = isHdmi ? 3.5 : 2.5;
        ctx.beginPath();
        ctx.moveTo(teeX, teeY);
        ctx.lineTo(endX, endY);
        ctx.stroke();

        const headLen = 10;
        const angle = Math.atan2(endY - teeY, endX - teeX);
        ctx.beginPath();
        ctx.moveTo(endX, endY);
        ctx.lineTo(endX - headLen * Math.cos(angle - 0.4), endY - headLen * Math.sin(angle - 0.4));
        ctx.lineTo(endX - headLen * Math.cos(angle + 0.4), endY - headLen * Math.sin(angle + 0.4));
        ctx.closePath();
        ctx.fillStyle = clip.metrics.isSweetSpot ? '#10B981' : '#F59E0B';
        ctx.fill();

        // Dashed tracked ball-path arc & high-contrast dots (extra readable on 10-ft TV/HDMI)
        if (clip.ballTrail && clip.ballTrail.length >= 2) {
          ctx.save();
          ctx.strokeStyle = clip.metrics.isSweetSpot
            ? 'rgba(16, 185, 129, 0.72)'
            : 'rgba(34, 211, 238, 0.72)';
          ctx.lineWidth = isHdmi ? 2.5 : 2;
          ctx.setLineDash([5, 5]);
          ctx.beginPath();
          clip.ballTrail.forEach((pt, idx) => {
            const px = pt.x * width;
            const py = pt.y * height;
            if (idx === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
          ctx.setLineDash([]);

          clip.ballTrail.forEach((pt, idx) => {
            const px = pt.x * width;
            const py = pt.y * height;
            const outerR = isHdmi ? 6 : 4;
            const innerR = isHdmi ? 2.8 : 2;
            ctx.fillStyle = idx === 0 ? '#F59E0B' : clip.metrics.isSweetSpot ? '#10B981' : '#22D3EE';
            ctx.beginPath();
            ctx.arc(px, py, outerR, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#F8FAFC';
            ctx.beginPath();
            ctx.arc(px, py, innerR, 0, Math.PI * 2);
            ctx.fill();
          });
          ctx.restore();
        }

        ctx.font = `600 ${isHdmi ? 16 : 12}px "JetBrains Mono", monospace`;
        const textX = Math.max(12, Math.min(width - 140, endX - (dir === 1 ? 60 : -10)));
        const textY = Math.max(24, Math.min(height - 20, endY - 10));
        ctx.fillText(`LA ${clip.metrics.launchAngleDeg.toFixed(1)}°`, textX, textY);
        ctx.restore();
      }

      // Highlight live frame barrel, ball, and detected motion-blur streak segment
      if (currentBarrelTip) {
        ctx.save();
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(currentBarrelTip.x * width, currentBarrelTip.y * height, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      if (ballStreak) {
        ctx.save();
        ctx.strokeStyle = '#22D3EE';
        ctx.lineWidth = isHdmi ? 3.5 : 2.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ballStreak.x1 * width, ballStreak.y1 * height);
        ctx.lineTo(ballStreak.x2 * width, ballStreak.y2 * height);
        ctx.stroke();

        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(ballStreak.cx * width, ballStreak.cy * height, 10, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else if (currentBallPos && safeIdx >= clip.contactFrameIndex) {
        ctx.save();
        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(currentBallPos.x * width, currentBallPos.y * height, 9, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 5. Measured scrim HUD rendered directly onto frame
      if (overlays.showMetricsHud) {
        ctx.save();
        const hudH = isHdmi ? 64 : 50;
        const grad = ctx.createLinearGradient(0, height - hudH - 16, 0, height);
        grad.addColorStop(0, 'rgba(11, 15, 20, 0)');
        grad.addColorStop(0.45, 'rgba(11, 15, 20, 0.82)');
        grad.addColorStop(1, 'rgba(11, 15, 20, 0.94)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, height - hudH - 16, width, hudH + 16);

        const baseY = height - (isHdmi ? 18 : 14);
        const labelY = baseY - (isHdmi ? 22 : 17);
        const cols = [
          {
            label: 'BAT SPEED',
            val: clip.metrics.batSpeedMph > 0 ? `${clip.metrics.batSpeedMph.toFixed(1)} mph` : '—',
            color: '#F59E0B',
          },
          {
            label: 'EXIT VELO',
            val:
              clip.metrics.exitVelocityMph > 0
                ? `${clip.metrics.exitVelocityMph.toFixed(1)} mph`
                : '—',
            color: '#F4F7FA',
          },
          {
            label: 'LAUNCH',
            val:
              clip.metrics.exitVelocityMph > 0
                ? `${clip.metrics.launchAngleDeg.toFixed(1)}°`
                : '—',
            color: clip.metrics.isSweetSpot ? '#10B981' : '#F4F7FA',
          },
          {
            label: 'BAT ANGLE',
            val:
              clip.metrics.batSpeedMph > 0
                ? `${clip.metrics.attackAngleDeg >= 0 ? '+' : ''}${clip.metrics.attackAngleDeg.toFixed(1)}°`
                : '—',
            color: '#38BDF8',
          },
          {
            label: 'CONTACT ΔT',
            val: `${timestampMs >= 0 ? '+' : ''}${timestampMs} ms`,
            color: timestampMs === 0 ? '#F59E0B' : '#94A3B8',
          },
        ];

        const colW = (width - 32) / cols.length;
        cols.forEach((c, i) => {
          const x = 16 + i * colW;
          ctx.fillStyle = '#8FA1B3';
          ctx.font = `500 ${isHdmi ? 11 : 9.5}px "JetBrains Mono", monospace`;
          ctx.fillText(c.label, x, labelY);
          ctx.fillStyle = c.color;
          ctx.font = `700 ${isHdmi ? 18 : 14}px "JetBrains Mono", monospace`;
          ctx.fillText(c.val, x, baseY);
        });

        // Top-left swing provenance & frame tag
        const sourceTag =
          clip.sourceType === 'video'
            ? 'SLOW-MO VIDEO'
            : clip.sourceType === 'camera'
              ? 'CAMERA VIDEO'
              : clip.sourceType === 'simulator'
                ? 'SIMULATOR'
                : 'MODEL';
        const tagText = `SWING #${clip.swingNumber} · ${sourceTag} · ${clip.metrics.capturedFps} FPS · F${safeIdx + 1}/${totalFrames}`;
        ctx.font = `600 ${isHdmi ? 13 : 11}px "JetBrains Mono", monospace`;
        const tagW = ctx.measureText(tagText).width + 18;
        ctx.fillStyle = 'rgba(11, 15, 20, 0.78)';
        ctx.fillRect(12, 12, tagW, isHdmi ? 30 : 24);
        ctx.fillStyle = isRealVideoClip ? '#10B981' : '#F4F7FA';
        ctx.fillText(tagText, 20, isHdmi ? 31 : 28);
        ctx.restore();
      }
    };

    // 1. Real captured frame path — draw real JPEG video frame with race-safe async handling
    if (frame && frame.dataUrl) {
      const cached = imageCacheRef.current.get(frame.dataUrl);
      if (cached && cached.complete && cached.naturalWidth > 0) {
        ctx.drawImage(cached, 0, 0, width, height);
        drawAllOverlays(
          frame.telemetry.barrelTip,
          frame.telemetry.ballPos,
          frame.telemetry.timestampMs,
          frame.telemetry.ballStreak,
        );
      } else {
        const img = cached ?? new Image();
        img.onload = () => {
          if (cancelled) return;
          imageCacheRef.current.set(frame.dataUrl, img);
          ctx.drawImage(img, 0, 0, width, height);
          drawAllOverlays(
            frame.telemetry.barrelTip,
            frame.telemetry.ballPos,
            frame.telemetry.timestampMs,
            frame.telemetry.ballStreak,
          );
        };
        if (!cached) {
          img.src = frame.dataUrl;
          imageCacheRef.current.set(frame.dataUrl, img);
        }
      }
      return () => {
        cancelled = true;
      };
    }

    // 2. Real video clip whose frames are still hydrating from IndexedDB or were evicted —
    //    NEVER substitute a simulated stick-figure diagram for real camera/video footage.
    if (isRealVideoClip) {
      ctx.fillStyle = '#0D131B';
      ctx.fillRect(0, 0, width, height);
      drawAllOverlays(null, null, 0, null);

      ctx.save();
      ctx.fillStyle = 'rgba(11, 15, 20, 0.86)';
      ctx.fillRect(width * 0.16, height * 0.36, width * 0.68, height * 0.24);
      ctx.strokeStyle = '#24303F';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(width * 0.16, height * 0.36, width * 0.68, height * 0.24);
      ctx.fillStyle = '#F4F7FA';
      ctx.font = `600 ${isHdmi ? 16 : 13}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(
        hydratingFrames
          ? 'Loading captured slow-motion frames from device storage…'
          : 'Original video frames were cleared from local browser storage',
        width / 2,
        height * 0.46,
      );
      ctx.fillStyle = '#8FA1B3';
      ctx.font = `400 ${isHdmi ? 13 : 11}px system-ui, sans-serif`;
      ctx.fillText(
        hydratingFrames
          ? 'Real video frames will appear automatically.'
          : 'Telemetry trajectories remain saved; re-import clip to review raw frames.',
        width / 2,
        height * 0.54,
      );
      ctx.restore();
      return () => {
        cancelled = true;
      };
    }

    // 3. Simulator / historical model reconstruction path
    const progress =
      swingProgress !== undefined
        ? Math.max(0, Math.min(1, swingProgress))
        : frameIndexToSwingProgress(safeIdx, clip.contactFrameIndex, totalFrames);
    const dtMs = Math.round(1000 / Math.max(30, clip.metrics.capturedFps));
    const simAction =
      clip.metrics.launchAngleDeg >= 25
        ? 'swing_fly_ball'
        : clip.metrics.launchAngleDeg < 10
          ? 'swing_ground_ball'
          : 'swing_line_drive';
    const tel = renderCageFrameAtState(
      ctx,
      width,
      height,
      {
        teePoint: clip.teePoint,
        cameraDistanceM: 2.5,
        pixelsPerMeter: 197,
        handedness: clip.handedness,
        fps: clip.metrics.capturedFps,
        launchDirection: clip.launchDirection,
        ballDiameterM: 0.0735,
      },
      {
        action: simAction,
        progress,
        ballOnTee: true,
        preset: {
          targetBatSpeedMph: clip.metrics.batSpeedMph,
          targetExitVeloMph: clip.metrics.exitVelocityMph,
          launchAngleDeg: clip.metrics.launchAngleDeg,
          attackAngleDeg: clip.metrics.attackAngleDeg,
        },
        idlePhase: 0,
        accentColor,
        jerseyNumber,
      },
    );
    drawAllOverlays(
      tel.barrelTip,
      tel.ballPos,
      Math.round((progress - 0.5) * 2 * clip.contactFrameIndex * dtMs),
      null,
    );

    return () => {
      cancelled = true;
    };
  }, [clip, frameIndex, overlays, activeRef, isHdmi, hydratingFrames, swingProgress, accentColor, jerseyNumber]);

  return (
    <canvas
      ref={activeRef}
      width={isHdmi ? 960 : 720}
      height={isHdmi ? 540 : 405}
      data-testid="replay-canvas"
      className={`w-full h-auto block bg-[#0B0F14] ${className}`}
    />
  );
};
