import React, { useEffect, useRef } from 'react';
import type { OverlaySettings, SwingClip } from '../types/baseball';
import { renderCageFrameAtState } from '../engine/syntheticCage';

interface ReplayCanvasProps {
  clip: SwingClip;
  frameIndex: number;
  overlays: OverlaySettings;
  className?: string;
  canvasRef?: React.RefObject<HTMLCanvasElement | null>;
  isHdmi?: boolean;
}

export const ReplayCanvas: React.FC<ReplayCanvasProps> = ({
  clip,
  frameIndex,
  overlays,
  className = '',
  canvasRef,
  isHdmi = false,
}) => {
  const internalRef = useRef<HTMLCanvasElement | null>(null);
  const activeRef = canvasRef ?? internalRef;
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());

  useEffect(() => {
    const canvas = activeRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    const totalFrames = clip.frames.length > 0 ? clip.frames.length : 26;
    const safeIdx = Math.max(0, Math.min(totalFrames - 1, frameIndex));
    const frame = clip.frames[safeIdx];

    const drawAllOverlays = (
      currentBarrelTip: { x: number; y: number } | null,
      currentBallPos: { x: number; y: number } | null,
      timestampMs: number,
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

        // Barrel trail markers
        clip.barrelTrail.forEach((pt, idx) => {
          ctx.fillStyle = idx === clip.barrelTrail.length - 1 ? '#FDE68A' : '#F59E0B';
          ctx.beginPath();
          ctx.arc(pt.x * width, pt.y * height, isHdmi ? 4.5 : 3.5, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();
      }

      // 3. Attack angle (bat / club angle) protractor at tee contact
      if (overlays.showAttackAngle) {
        ctx.save();
        const atkRad = (clip.metrics.attackAngleDeg * Math.PI) / 180;
        const lineLen = width * 0.14;
        // Horizontal reference through tee
        ctx.strokeStyle = 'rgba(244, 247, 250, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(teeX - dir * lineLen, teeY);
        ctx.lineTo(teeX + dir * lineLen * 0.4, teeY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Bat plane angle vector entering tee
        const bx1 = teeX - dir * Math.cos(atkRad) * lineLen;
        const by1 = teeY + Math.sin(atkRad) * lineLen;
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = isHdmi ? 3 : 2.5;
        ctx.beginPath();
        ctx.moveTo(bx1, by1);
        ctx.lineTo(teeX, teeY);
        ctx.stroke();

        // Label with clean dark scrim positioned clear of the angle line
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
      if (overlays.showLaunchVector) {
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

        // Actual launch trajectory line
        ctx.strokeStyle = clip.metrics.isSweetSpot ? '#10B981' : '#F59E0B';
        ctx.lineWidth = isHdmi ? 3.5 : 2.5;
        ctx.beginPath();
        ctx.moveTo(teeX, teeY);
        ctx.lineTo(endX, endY);
        ctx.stroke();

        // Arrowhead
        const headLen = 10;
        const angle = Math.atan2(endY - teeY, endX - teeX);
        ctx.beginPath();
        ctx.moveTo(endX, endY);
        ctx.lineTo(endX - headLen * Math.cos(angle - 0.4), endY - headLen * Math.sin(angle - 0.4));
        ctx.lineTo(endX - headLen * Math.cos(angle + 0.4), endY - headLen * Math.sin(angle + 0.4));
        ctx.closePath();
        ctx.fillStyle = clip.metrics.isSweetSpot ? '#10B981' : '#F59E0B';
        ctx.fill();

        // Launch angle text label
        ctx.font = `600 ${isHdmi ? 16 : 12}px "JetBrains Mono", monospace`;
        const textX = Math.max(12, Math.min(width - 140, endX - (dir === 1 ? 60 : -10)));
        const textY = Math.max(24, Math.min(height - 20, endY - 10));
        ctx.fillText(`LA ${clip.metrics.launchAngleDeg.toFixed(1)}°`, textX, textY);
        ctx.restore();
      }

      // Highlight live frame barrel & ball tracking reticles
      if (currentBarrelTip) {
        ctx.save();
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(currentBarrelTip.x * width, currentBarrelTip.y * height, 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      if (currentBallPos && safeIdx >= clip.contactFrameIndex) {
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
          { label: 'BAT SPEED', val: `${clip.metrics.batSpeedMph.toFixed(1)} mph`, color: '#F59E0B' },
          { label: 'EXIT VELO', val: `${clip.metrics.exitVelocityMph.toFixed(1)} mph`, color: '#F4F7FA' },
          { label: 'LAUNCH', val: `${clip.metrics.launchAngleDeg.toFixed(1)}°`, color: clip.metrics.isSweetSpot ? '#10B981' : '#F4F7FA' },
          { label: 'BAT ANGLE', val: `${clip.metrics.attackAngleDeg >= 0 ? '+' : ''}${clip.metrics.attackAngleDeg.toFixed(1)}°`, color: '#38BDF8' },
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

        // Top-left swing timestamp tag
        ctx.fillStyle = 'rgba(11, 15, 20, 0.72)';
        ctx.fillRect(12, 12, isHdmi ? 230 : 185, isHdmi ? 30 : 24);
        ctx.fillStyle = '#F4F7FA';
        ctx.font = `600 ${isHdmi ? 13 : 11}px "JetBrains Mono", monospace`;
        ctx.fillText(
          `SWING #${clip.swingNumber} · ${clip.metrics.capturedFps} FPS · F${safeIdx + 1}/${totalFrames}`,
          20,
          isHdmi ? 31 : 28,
        );
        ctx.restore();
      }
    };

    // If clip has real captured JPEG frames, draw the captured image
    if (frame && frame.dataUrl) {
      const cached = imageCacheRef.current.get(frame.dataUrl);
      if (cached && cached.complete) {
        ctx.drawImage(cached, 0, 0, width, height);
        drawAllOverlays(frame.telemetry.barrelTip, frame.telemetry.ballPos, frame.telemetry.timestampMs);
      } else {
        const img = new Image();
        img.onload = () => {
          imageCacheRef.current.set(frame.dataUrl, img);
          ctx.drawImage(img, 0, 0, width, height);
          drawAllOverlays(frame.telemetry.barrelTip, frame.telemetry.ballPos, frame.telemetry.timestampMs);
        };
        img.src = frame.dataUrl;
      }
      return;
    }

    // Fallback for historical persisted clips (frames array trimmed for localStorage):
    // Reconstruct exact biomechanical frame on the fly from the swing's recorded metrics!
    const progress = 0.2 + (safeIdx / Math.max(1, totalFrames - 1)) * 0.68;
    const dtMs = Math.round(1000 / Math.max(30, clip.metrics.capturedFps));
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
        action: 'swing_line_drive',
        progress,
        ballOnTee: true,
        preset: {
          targetBatSpeedMph: clip.metrics.batSpeedMph,
          targetExitVeloMph: clip.metrics.exitVelocityMph,
          launchAngleDeg: clip.metrics.launchAngleDeg,
          attackAngleDeg: clip.metrics.attackAngleDeg,
        },
        idlePhase: 0,
      },
    );
    drawAllOverlays(tel.barrelTip, tel.ballPos, (safeIdx - clip.contactFrameIndex) * dtMs);
  }, [clip, frameIndex, overlays, activeRef, isHdmi]);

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
