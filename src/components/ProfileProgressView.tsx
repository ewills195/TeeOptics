import React, { useMemo, useRef, useState } from 'react';
import {
  Download,
  Edit3,
  FileSpreadsheet,
  HardDrive,
  HardDriveDownload,
  HardDriveUpload,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type {
  ClipStorageStats,
  HittingSession,
  PlayerProfile,
} from '../types/baseball';
import {
  computeProfileProgress,
  computeSessionSummary,
  exportProfileSwingsToCsv,
  formatBatSpec,
} from '../engine/analytics';
import { getBallPhysicsPreset, getFrameRateAssessment } from '../engine/physics';
import { PWAInstallButton } from './PWAInstallButton';

interface ProfileProgressViewProps {
  profiles: PlayerProfile[];
  activeProfileId: string;
  sessions: HittingSession[];
  storageStats?: ClipStorageStats | null;
  onPruneOldClips?: () => Promise<{ deletedCount: number; freedBytes: number }>;
  onSwitchProfile: (profileId: string) => void;
  onOpenAddModal: () => void;
  onOpenEditModal: (profile: PlayerProfile) => void;
  onDeleteProfile: (profileId: string) => void;
  onOpenSessionReport: (sessionId: string) => void;
  onExportBackupJson: () => void;
  onImportBackupJson: (jsonText: string) => { ok: boolean; message: string };
}

export const ProfileProgressView: React.FC<ProfileProgressViewProps> = ({
  profiles,
  activeProfileId,
  sessions,
  storageStats = null,
  onPruneOldClips,
  onSwitchProfile,
  onOpenAddModal,
  onOpenEditModal,
  onDeleteProfile,
  onOpenSessionReport,
  onExportBackupJson,
  onImportBackupJson,
}) => {
  const [pruning, setPruning] = useState(false);
  const [pruneNotice, setPruneNotice] = useState<string | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ?? profiles[0];

  const profileSessions = useMemo(
    () => sessions.filter((s) => s.profileId === activeProfile.id),
    [sessions, activeProfile.id],
  );

  const allProfileSwings = useMemo(
    () => profileSessions.flatMap((s) => s.swings),
    [profileSessions],
  );

  const progress = useMemo(
    () => computeProfileProgress(profileSessions),
    [profileSessions],
  );

  const overallSummary = useMemo(
    () => computeSessionSummary(allProfileSwings),
    [allProfileSwings],
  );

  const ballPreset = getBallPhysicsPreset(activeProfile.ballType);
  const targetLa = activeProfile.targetLaunchAngle ?? { min: 8, max: 22 };
  const measuredSwings = useMemo(
    () => allProfileSwings.filter((s) => s.metrics.exitVelocityMph > 0),
    [allProfileSwings],
  );

  const handleExportCsv = () => {
    const csv = exportProfileSwingsToCsv(activeProfile, sessions);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `teeoptics-${activeProfile.name.toLowerCase().replace(/\s+/g, '-')}-all-swings.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const result = onImportBackupJson(text);
      setBackupFeedback({ ok: result.ok, text: result.message });
    } catch {
      setBackupFeedback({ ok: false, text: 'Could not read the selected JSON file.' });
    }
  };

  const fpsTable = [30, 60, 120, 240].map((fps) => getFrameRateAssessment(fps));

  return (
    <div className="space-y-8">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#24303F]">
        <div className="flex items-start gap-3.5">
          <span
            className="w-12 h-12 rounded-2xl flex items-center justify-center text-base font-mono-tabular font-bold text-[#0B0F14] shrink-0 mt-0.5"
            style={{ backgroundColor: activeProfile.accentColor }}
          >
            #{activeProfile.jerseyNumber}
          </span>
          <div>
            <p className="text-xs text-[#8FA1B3]">
              Player Profiles & Longitudinal Tracking
            </p>
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#F4F7FA]">
              {activeProfile.name}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#8FA1B3] mt-1">
              <span>
                {activeProfile.handedness === 'S'
                  ? `Switch (${activeProfile.bats})`
                  : activeProfile.bats}
              </span>
              <span aria-hidden="true">·</span>
              <span>{activeProfile.ageDivision}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1">
                <span
                  className="w-2 h-2 rounded-full border border-black/40"
                  style={{
                    backgroundColor: ballPreset.ballColorMode === 'yellow' ? '#EFFE16' : '#F8FAFC',
                  }}
                />
                {ballPreset.label}
              </span>
              <span aria-hidden="true">·</span>
              <span>{formatBatSpec(activeProfile)}</span>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-400">
                Sweet spot {targetLa.min}°–{targetLa.max}°
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PWAInstallButton />
          <button
            type="button"
            onClick={() => onOpenEditModal(activeProfile)}
            className="min-h-[42px] px-3.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#1A232E] transition-colors flex items-center gap-1.5 whitespace-nowrap"
          >
            <Edit3 className="w-3.5 h-3.5" />
            Edit Hitter
          </button>
          <button
            type="button"
            onClick={onOpenAddModal}
            className="min-h-[42px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 transition-colors flex items-center gap-1.5 whitespace-nowrap"
          >
            <UserPlus className="w-4 h-4" />
            Add Hitter
          </button>
        </div>
      </div>

      {/* Main Split: Roster Column + Longitudinal Progress Column */}
      <div className="grid grid-cols-1 lg:grid-cols-[300px_1fr] gap-6 items-start">
        {/* Saved Profiles Roster */}
        <section className="rounded-2xl bg-[#131A22] border border-[#24303F] overflow-hidden">
          <div className="px-4 py-3.5 border-b border-[#24303F]">
            <h2 className="text-sm font-semibold text-[#F4F7FA]">
              Roster ({profiles.length})
            </h2>
          </div>
          <div className="divide-y divide-[#24303F]/70" data-testid="profile-list">
            {profiles.map((p) => {
              const isSelected = p.id === activeProfile.id;
              const pPreset = getBallPhysicsPreset(p.ballType);
              const pSwings = sessions
                .filter((s) => s.profileId === p.id)
                .reduce((acc, s) => acc + s.swings.length, 0);
              return (
                <div
                  key={p.id}
                  className={`flex items-center justify-between gap-2 px-4 py-3 transition-colors ${
                    isSelected ? 'bg-[#1A232E]' : 'hover:bg-[#161F29]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSwitchProfile(p.id)}
                    className="flex-1 text-left min-h-[44px] flex items-center gap-3"
                  >
                    <span
                      className="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-mono-tabular font-bold text-[#0B0F14] shrink-0"
                      style={{ backgroundColor: p.accentColor }}
                    >
                      #{p.jerseyNumber}
                    </span>
                    <div className="min-w-0">
                      <div
                        className={`text-sm font-semibold truncate ${
                          isSelected ? 'text-amber-400' : 'text-[#F4F7FA]'
                        }`}
                      >
                        {p.name}
                      </div>
                      <div className="text-xs text-[#8FA1B3] truncate">
                        {p.handedness} · {p.ageDivision} · {pPreset.shortLabel} · {pSwings} swings
                      </div>
                    </div>
                  </button>

                  {profiles.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Delete profile ${p.name}`}
                      onClick={() => onDeleteProfile(p.id)}
                      className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-[#8FA1B3] hover:text-rose-400 hover:bg-[#0B0F14] transition-colors shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Progress Analytics & Session History */}
        <div className="space-y-6">
          {/* 4 Key Trend Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Avg Exit Velo</div>
              <div className="text-2xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1">
                {overallSummary.avgExitVeloMph.toFixed(1)}
                <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
              </div>
              <div
                className={`text-[11px] font-mono-tabular mt-1 ${
                  progress.exitVeloTrendMph >= 0 ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {progress.exitVeloTrendMph >= 0 ? '+' : ''}
                {progress.exitVeloTrendMph.toFixed(1)} mph trend
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Max EV (PR)</div>
              <div className="text-2xl font-display font-bold font-mono-tabular text-amber-400 mt-1">
                {activeProfile.personalRecords.maxExitVelo.toFixed(1)}
                <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
              </div>
              <div className="text-[11px] font-mono-tabular text-[#8FA1B3] mt-1">
                Bat {activeProfile.personalRecords.maxBatSpeed.toFixed(1)} mph ·{' '}
                {activeProfile.personalRecords.maxDistance} ft
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Barrel %</div>
              <div className="text-2xl font-display font-bold font-mono-tabular text-emerald-400 mt-1">
                {overallSummary.sweetSpotPct}%
              </div>
              <div className="text-[11px] font-mono-tabular text-[#8FA1B3] mt-1">
                Best streak: {activeProfile.personalRecords.bestBarrelStreak}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Avg Launch Angle</div>
              <div className="text-2xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1">
                {overallSummary.avgLaunchAngleDeg.toFixed(1)}°
              </div>
              <div className="text-[11px] font-mono-tabular text-[#8FA1B3] mt-1">
                {progress.totalSwings} swings / {progress.totalSessions} sess
              </div>
            </div>
          </div>

          {/* Dual Charts: Session Progression + Launch Angle vs EV Scatter */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            {/* Session-over-Session Progression */}
            <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#F4F7FA]">
                    Velocity Progression Over Time
                  </h2>
                  <p className="text-xs text-[#8FA1B3]">
                    Peak EV, Avg EV & Bat Speed
                  </p>
                </div>
                <div className="flex items-center gap-2.5 text-[10px] font-mono-tabular">
                  <span className="text-emerald-400">— Peak</span>
                  <span className="text-[#F4F7FA]">— Avg</span>
                  <span className="text-amber-400">- - Bat</span>
                </div>
              </div>

              {progress.timeline.length === 0 ? (
                <p className="text-sm text-[#8FA1B3] py-8 text-center">
                  No completed swings for {activeProfile.name} yet.
                </p>
              ) : (
                <svg viewBox="0 0 520 200" className="w-full h-52 overflow-visible">
                  {(() => {
                    const pts = progress.timeline;
                    const vals = pts.flatMap((t) => [
                      t.peakExitVeloMph,
                      t.avgExitVeloMph,
                      t.avgBatSpeedMph,
                    ]);
                    const minV = Math.floor((Math.min(...vals) - 6) / 5) * 5;
                    const maxV = Math.ceil((Math.max(...vals) + 6) / 5) * 5;
                    const span = Math.max(10, maxV - minV);
                    const padL = 38;
                    const padR = 20;
                    const padT = 14;
                    const padB = 30;
                    const w = 520 - padL - padR;
                    const h = 200 - padT - padB;

                    const gx = (i: number) =>
                      pts.length === 1 ? padL + w / 2 : padL + (i / (pts.length - 1)) * w;
                    const gy = (v: number) => padT + h - ((v - minV) / span) * h;

                    return (
                      <>
                        {[0, 1, 2, 3, 4].map((step) => {
                          const v = minV + (span / 4) * step;
                          const y = gy(v);
                          return (
                            <g key={step}>
                              <line x1={padL} y1={y} x2={520 - padR} y2={y} stroke="#24303F" />
                              <text
                                x={padL - 8}
                                y={y + 4}
                                textAnchor="end"
                                fill="#8FA1B3"
                                fontSize="10"
                                fontFamily="JetBrains Mono, monospace"
                              >
                                {Math.round(v)}
                              </text>
                            </g>
                          );
                        })}

                        <polyline
                          fill="none"
                          stroke="#10B981"
                          strokeWidth="2"
                          points={pts.map((t, i) => `${gx(i)},${gy(t.peakExitVeloMph)}`).join(' ')}
                        />
                        <polyline
                          fill="none"
                          stroke="#F4F7FA"
                          strokeWidth="2.5"
                          points={pts.map((t, i) => `${gx(i)},${gy(t.avgExitVeloMph)}`).join(' ')}
                        />
                        <polyline
                          fill="none"
                          stroke="#F59E0B"
                          strokeWidth="2"
                          strokeDasharray="5 4"
                          points={pts.map((t, i) => `${gx(i)},${gy(t.avgBatSpeedMph)}`).join(' ')}
                        />

                        {pts.map((t, i) => (
                          <g
                            key={t.sessionId}
                            className="cursor-pointer"
                            onClick={() => onOpenSessionReport(t.sessionId)}
                          >
                            <circle cx={gx(i)} cy={gy(t.peakExitVeloMph)} r="3.5" fill="#10B981" />
                            <circle cx={gx(i)} cy={gy(t.avgExitVeloMph)} r="4" fill="#F4F7FA" />
                            <circle cx={gx(i)} cy={gy(t.avgBatSpeedMph)} r="3.5" fill="#F59E0B" />
                            <text
                              x={gx(i)}
                              y={190}
                              textAnchor="middle"
                              fill="#8FA1B3"
                              fontSize="10"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {t.dateLabel}
                            </text>
                          </g>
                        ))}
                      </>
                    );
                  })()}
                </svg>
              )}
            </section>

            {/* Launch Angle vs. Exit Velocity Scatter Plot */}
            <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#F4F7FA]">
                    Launch Angle vs. Exit Velocity
                  </h2>
                  <p className="text-xs text-[#8FA1B3]">
                    Green band marks {activeProfile.name}&apos;s {targetLa.min}°–{targetLa.max}° target zone
                  </p>
                </div>
              </div>

              {measuredSwings.length === 0 ? (
                <p className="text-sm text-[#8FA1B3] py-8 text-center">
                  No measured swings to plot yet.
                </p>
              ) : (
                <svg
                  viewBox="0 0 520 200"
                  className="w-full h-52 overflow-visible"
                  data-testid="la-ev-scatter"
                >
                  {(() => {
                    const padL = 42;
                    const padR = 16;
                    const padT = 14;
                    const padB = 30;
                    const w = 520 - padL - padR;
                    const h = 200 - padT - padB;

                    const evs = measuredSwings.map((s) => s.metrics.exitVelocityMph);
                    const minEv = Math.floor((Math.min(...evs) - 6) / 5) * 5;
                    const maxEv = Math.ceil((Math.max(...evs) + 6) / 5) * 5;
                    const spanEv = Math.max(10, maxEv - minEv);

                    const minLa = -10;
                    const maxLa = 45;
                    const spanLa = maxLa - minLa;

                    const gx = (la: number) =>
                      padL + (Math.max(minLa, Math.min(maxLa, la)) - minLa) / spanLa * w;
                    const gy = (ev: number) => padT + h - ((ev - minEv) / spanEv) * h;

                    const bandX1 = gx(targetLa.min);
                    const bandX2 = gx(targetLa.max);

                    return (
                      <>
                        {/* Green sweet-spot vertical zone */}
                        <rect
                          x={bandX1}
                          y={padT}
                          width={Math.max(2, bandX2 - bandX1)}
                          height={h}
                          fill="rgba(16, 185, 129, 0.14)"
                          stroke="rgba(16, 185, 129, 0.35)"
                          strokeDasharray="4 3"
                        />

                        {/* Horizontal EV gridlines */}
                        {[0, 1, 2, 3, 4].map((step) => {
                          const v = minEv + (spanEv / 4) * step;
                          const y = gy(v);
                          return (
                            <g key={step}>
                              <line x1={padL} y1={y} x2={520 - padR} y2={y} stroke="#24303F" />
                              <text
                                x={padL - 8}
                                y={y + 4}
                                textAnchor="end"
                                fill="#8FA1B3"
                                fontSize="10"
                                fontFamily="JetBrains Mono, monospace"
                              >
                                {Math.round(v)}
                              </text>
                            </g>
                          );
                        })}

                        {/* Launch angle axis ticks */}
                        {[-10, 0, 10, 20, 30, 40].map((deg) => (
                          <g key={deg}>
                            <line
                              x1={gx(deg)}
                              y1={padT + h}
                              x2={gx(deg)}
                              y2={padT + h + 4}
                              stroke="#475569"
                            />
                            <text
                              x={gx(deg)}
                              y={190}
                              textAnchor="middle"
                              fill="#8FA1B3"
                              fontSize="10"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              {deg}°
                            </text>
                          </g>
                        ))}

                        {/* Scatter points */}
                        {measuredSwings.map((s) => {
                          const inZone =
                            s.metrics.launchAngleDeg >= targetLa.min &&
                            s.metrics.launchAngleDeg <= targetLa.max;
                          return (
                            <circle
                              key={s.id}
                              cx={gx(s.metrics.launchAngleDeg)}
                              cy={gy(s.metrics.exitVelocityMph)}
                              r="4.5"
                              fill={inZone ? '#10B981' : activeProfile.accentColor}
                              fillOpacity="0.9"
                              stroke="#0B0F14"
                              strokeWidth="1.2"
                            >
                              <title>
                                #{s.swingNumber}: {s.metrics.exitVelocityMph.toFixed(1)} mph @{' '}
                                {s.metrics.launchAngleDeg.toFixed(1)}°
                              </title>
                            </circle>
                          );
                        })}
                      </>
                    );
                  })()}
                </svg>
              )}
            </section>
          </div>

          {/* Data Export & Full JSON Backup / Restore */}
          <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[#F4F7FA]">
                  Export & Local Backup
                </h2>
                <p className="text-xs text-[#8FA1B3]">
                  Google Sheets-ready CSV or full multi-kid JSON backup & restore.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={allProfileSwings.length === 0}
                  onClick={handleExportCsv}
                  className="min-h-[40px] px-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40 flex items-center gap-1.5"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  Export CSV
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onExportBackupJson();
                    setBackupFeedback({
                      ok: true,
                      text: 'Backup JSON downloaded.',
                    });
                  }}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#0B0F14] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#1A232E] flex items-center gap-1.5"
                >
                  <HardDriveDownload className="w-4 h-4 text-sky-400" />
                  Backup JSON
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#0B0F14] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#1A232E] flex items-center gap-1.5"
                >
                  <HardDriveUpload className="w-4 h-4 text-amber-400" />
                  Restore JSON
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={(e) => void handleImportFile(e)}
                  className="sr-only"
                />
              </div>
            </div>
            {backupFeedback && (
              <p
                role="status"
                className={`text-xs font-medium ${
                  backupFeedback.ok ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {backupFeedback.text}
              </p>
            )}
          </section>

          {/* Session History List */}
          <section className="rounded-2xl bg-[#131A22] border border-[#24303F] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#24303F] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#F4F7FA]">
                Session History
              </h2>
              {allProfileSwings.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="text-xs text-[#8FA1B3] hover:text-emerald-300 flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>
              )}
            </div>
            {progress.timeline.length === 0 ? (
              <p className="p-5 text-xs text-[#8FA1B3]">No historical sessions saved yet.</p>
            ) : (
              <div className="divide-y divide-[#24303F]/70">
                {progress.timeline
                  .slice()
                  .reverse()
                  .map((item) => (
                    <button
                      key={item.sessionId}
                      type="button"
                      onClick={() => onOpenSessionReport(item.sessionId)}
                      className="w-full min-h-[56px] px-5 py-3 flex items-center justify-between gap-4 text-left hover:bg-[#1A232E] transition-colors"
                    >
                      <div>
                        <div className="text-sm font-semibold text-[#F4F7FA]">
                          {item.dateLabel} · {item.swingCount} swings
                        </div>
                        <div className="text-xs font-mono-tabular text-[#8FA1B3]">
                          Bat {item.avgBatSpeedMph.toFixed(1)} mph · Sweet Spot {item.sweetSpotPct}%
                        </div>
                      </div>
                      <div className="text-right font-mono-tabular">
                        <div className="text-sm font-bold text-[#F4F7FA]">
                          {item.avgExitVeloMph.toFixed(1)} mph avg
                        </div>
                        <div className="text-xs text-emerald-400">
                          Peak {item.peakExitVeloMph.toFixed(1)} mph
                        </div>
                      </div>
                    </button>
                  ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Mobile Sensor & Computer Vision Engineering Reference */}
      <section className="p-6 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-[#F4F7FA]">
            Mobile Camera Frame-Rate & Optical Accuracy Reference
          </h2>
          <p className="text-xs text-[#8FA1B3] max-w-3xl leading-relaxed">
            Mount the phone on a tripod strictly perpendicular (90°) to the batting tee, 2.2–3.0 m away at tee height, to eliminate perspective foreshortening. At lower Android camera frame rates (30–60 fps), motion-blur streak length supplements multi-frame centroid tracking.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#24303F] text-[#8FA1B3] font-mono-tabular">
                <th className="py-2.5 pr-4 font-medium">Frame Rate</th>
                <th className="py-2.5 px-4 font-medium">Interval</th>
                <th className="py-2.5 px-4 font-medium">90 mph Ball Travel</th>
                <th className="py-2.5 px-4 font-medium">75 mph Bat Travel</th>
                <th className="py-2.5 px-4 font-medium">Est. Uncertainty</th>
                <th className="py-2.5 pl-4 font-medium">Optical Strategy</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#24303F]/60">
              {fpsTable.map((row) => (
                <tr key={row.fps}>
                  <td className="py-3 pr-4 font-mono-tabular font-semibold text-[#F4F7FA]">
                    {row.fps} fps
                  </td>
                  <td className="py-3 px-4 font-mono-tabular text-[#CBD5E1]">
                    {row.frameIntervalMs} ms
                  </td>
                  <td className="py-3 px-4 font-mono-tabular text-[#CBD5E1]">
                    {row.ballTravelPerFrameInchesAt90Mph}&quot; / fr
                  </td>
                  <td className="py-3 px-4 font-mono-tabular text-[#CBD5E1]">
                    {row.batTravelPerFrameInchesAt75Mph}&quot; / fr
                  </td>
                  <td className="py-3 px-4 font-mono-tabular text-amber-400">
                    ±{row.expectedVelocityErrorMph} mph
                  </td>
                  <td className="py-3 pl-4 text-[#8FA1B3]">{row.tierLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Device & Video Clip Storage Guard */}
      <section
        data-testid="storage-guard-card"
        className="p-6 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <HardDrive className="w-5 h-5 text-sky-400 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-[#F4F7FA]">
                Device Video Clip Storage Guard
              </h2>
              <p className="text-xs text-[#8FA1B3]">
                Rolling cap keeps raw slow-mo video blobs for the newest{' '}
                {storageStats?.maxRegularClips ?? 30} swings plus all starred ★ Favorites. Numeric swing history is kept forever.
              </p>
            </div>
          </div>

          {onPruneOldClips && (
            <button
              type="button"
              disabled={pruning}
              onClick={async () => {
                setPruning(true);
                setPruneNotice(null);
                try {
                  const res = await onPruneOldClips();
                  const mb = (res.freedBytes / (1024 * 1024)).toFixed(1);
                  setPruneNotice(
                    res.deletedCount === 0
                      ? 'Storage is clean — no old non-favorite clips to prune.'
                      : `Pruned ${res.deletedCount} clip${res.deletedCount === 1 ? '' : 's'}, freed ${mb} MB. Favorites & metrics preserved.`,
                  );
                } finally {
                  setPruning(false);
                }
              }}
              className="min-h-[42px] px-4 rounded-xl bg-[#0B0F14] border border-[#24303F] text-xs font-semibold text-[#F4F7FA] hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Trash2 className="w-4 h-4" />
              {pruning ? 'Pruning…' : 'Prune Old Clips'}
            </button>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-mono-tabular text-[#CBD5E1]">
            <span>
              {storageStats?.regularClips ?? 0} / {storageStats?.maxRegularClips ?? 30} rolling clips
              {storageStats && storageStats.favoriteClips > 0
                ? ` · ${storageStats.favoriteClips} ★ favorites`
                : ''}
            </span>
            <span>
              {((storageStats?.estimatedBytes ?? 0) / (1024 * 1024)).toFixed(1)} MB cached
              {storageStats?.quotaBytes
                ? ` / ${(storageStats.quotaBytes / (1024 * 1024 * 1024)).toFixed(1)} GB device quota`
                : ''}
            </span>
          </div>

          <div className="h-2.5 w-full rounded-full bg-[#0B0F14] border border-[#24303F] overflow-hidden">
            {(() => {
              const reg = storageStats?.regularClips ?? 0;
              const cap = Math.max(1, storageStats?.maxRegularClips ?? 30);
              const pct = Math.min(100, Math.round((reg / cap) * 100));
              return (
                <div
                  className={`h-full transition-all ${
                    pct >= 90 ? 'bg-rose-400' : pct >= 65 ? 'bg-amber-400' : 'bg-emerald-400'
                  }`}
                  style={{ width: `${Math.max(3, pct)}%` }}
                />
              );
            })()}
          </div>
        </div>

        {pruneNotice && (
          <p className="text-xs font-medium text-emerald-300">{pruneNotice}</p>
        )}
      </section>
    </div>
  );
};
