import React, { useMemo, useState } from 'react';
import { HardDrive, Trash2, UserPlus } from 'lucide-react';
import type {
  ClipStorageStats,
  Handedness,
  HittingSession,
  PlayerProfile,
} from '../types/baseball';
import { computeProfileProgress } from '../engine/analytics';
import { getFrameRateAssessment } from '../engine/physics';
import { PWAInstallButton } from './PWAInstallButton';

interface ProfileProgressViewProps {
  profiles: PlayerProfile[];
  activeProfileId: string;
  sessions: HittingSession[];
  storageStats?: ClipStorageStats | null;
  onPruneOldClips?: () => Promise<{ deletedCount: number; freedBytes: number }>;
  onSwitchProfile: (profileId: string) => void;
  onCreateProfile: (profile: Omit<PlayerProfile, 'id' | 'createdAtIso'>) => void;
  onDeleteProfile: (profileId: string) => void;
  onOpenSessionReport: (sessionId: string) => void;
}

export const ProfileProgressView: React.FC<ProfileProgressViewProps> = ({
  profiles,
  activeProfileId,
  sessions,
  storageStats = null,
  onPruneOldClips,
  onSwitchProfile,
  onCreateProfile,
  onDeleteProfile,
  onOpenSessionReport,
}) => {
  const [pruning, setPruning] = useState(false);
  const [pruneNotice, setPruneNotice] = useState<string | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [name, setName] = useState('');
  const [bats, setBats] = useState<Handedness>('RHH');
  const [ageGroup, setAgeGroup] = useState<PlayerProfile['ageGroup']>('High School');
  const [batSpec, setBatSpec] = useState('33" / 30 oz BBCOR');
  const [heightLabel, setHeightLabel] = useState(`5'10"`);
  const [formError, setFormError] = useState<string | null>(null);

  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ?? profiles[0];

  const profileSessions = useMemo(
    () => sessions.filter((s) => s.profileId === activeProfile.id),
    [sessions, activeProfile.id],
  );

  const progress = useMemo(
    () => computeProfileProgress(profileSessions),
    [profileSessions],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setFormError('Please enter a player name (at least 2 characters).');
      return;
    }
    if (!batSpec.trim()) {
      setFormError('Please enter a bat specification (e.g. 32" / 29 oz).');
      return;
    }
    setFormError(null);
    onCreateProfile({
      name: trimmed,
      bats,
      ageGroup,
      batSpec: batSpec.trim(),
      heightLabel: heightLabel.trim() || `5'10"`,
    });
    setName('');
    setShowNewForm(false);
  };

  const fpsTable = [30, 60, 120, 240].map((fps) => getFrameRateAssessment(fps));

  return (
    <div className="space-y-8">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#24303F]">
        <div>
          <p className="text-xs text-[#8FA1B3]">
            Player Profiles & Longitudinal Tracking
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#F4F7FA]">
            {activeProfile.name}
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#8FA1B3] mt-1">
            <span>{activeProfile.bats}</span>
            <span aria-hidden="true">·</span>
            <span>{activeProfile.ageGroup}</span>
            <span aria-hidden="true">·</span>
            <span>{activeProfile.batSpec}</span>
            <span aria-hidden="true">·</span>
            <span>{activeProfile.heightLabel}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <PWAInstallButton />
          <button
            type="button"
            onClick={() => setShowNewForm((v) => !v)}
            className="min-h-[44px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 transition-colors flex items-center gap-1.5 whitespace-nowrap"
          >
            <UserPlus className="w-4 h-4" />
            {showNewForm ? 'Cancel' : 'New Player Profile'}
          </button>
        </div>
      </div>

      {/* Create New Player Form */}
      {showNewForm && (
        <form
          onSubmit={handleSubmit}
          noValidate
          className="p-6 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4"
        >
          <h2 className="text-base font-semibold text-[#F4F7FA]">Create Player Profile</h2>

          {formError && (
            <p role="alert" className="text-xs font-medium text-rose-400">
              {formError}
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="lg:col-span-2">
              <label htmlFor="player-name" className="block text-xs text-[#8FA1B3] mb-1.5">
                Player Name
              </label>
              <input
                id="player-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Jordan Alvarez"
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-sm text-[#F4F7FA] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label htmlFor="player-bats" className="block text-xs text-[#8FA1B3] mb-1.5">
                Handedness
              </label>
              <select
                id="player-bats"
                value={bats}
                onChange={(e) => setBats(e.target.value as Handedness)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-sm text-[#F4F7FA]"
              >
                <option value="RHH">Right (RHH)</option>
                <option value="LHH">Left (LHH)</option>
              </select>
            </div>

            <div>
              <label htmlFor="player-age" className="block text-xs text-[#8FA1B3] mb-1.5">
                Level
              </label>
              <select
                id="player-age"
                value={ageGroup}
                onChange={(e) => setAgeGroup(e.target.value as PlayerProfile['ageGroup'])}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-sm text-[#F4F7FA]"
              >
                <option value="Youth (10-12U)">Youth (10-12U)</option>
                <option value="High School">High School</option>
                <option value="Collegiate">Collegiate</option>
                <option value="Adult / Pro">Adult / Pro</option>
              </select>
            </div>

            <div>
              <label htmlFor="player-bat-spec" className="block text-xs text-[#8FA1B3] mb-1.5">
                Bat Size / Drop
              </label>
              <input
                id="player-bat-spec"
                type="text"
                value={batSpec}
                onChange={(e) => setBatSpec(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-sm text-[#F4F7FA]"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <div className="w-40">
              <label htmlFor="player-height" className="block text-xs text-[#8FA1B3] mb-1">
                Height
              </label>
              <input
                id="player-height"
                type="text"
                value={heightLabel}
                onChange={(e) => setHeightLabel(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-xs text-[#F4F7FA]"
              />
            </div>
            <button
              type="submit"
              className="min-h-[44px] px-5 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold hover:bg-amber-400 transition-colors"
            >
              Save Profile
            </button>
          </div>
        </form>
      )}

      {/* Main Split: Roster Column + Longitudinal Progress Column */}
      <div className="grid grid-cols-1 lg:grid-cols-[300px_1fr] gap-6 items-start">
        {/* Saved Profiles Roster */}
        <section className="rounded-2xl bg-[#131A22] border border-[#24303F] overflow-hidden">
          <div className="px-4 py-3.5 border-b border-[#24303F]">
            <h2 className="text-sm font-semibold text-[#F4F7FA]">
              Saved Profiles ({profiles.length})
            </h2>
          </div>
          <div className="divide-y divide-[#24303F]/70" data-testid="profile-list">
            {profiles.map((p) => {
              const isSelected = p.id === activeProfile.id;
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
                    className="flex-1 text-left min-h-[44px] flex flex-col justify-center"
                  >
                    <span
                      className={`text-sm font-semibold ${
                        isSelected ? 'text-amber-400' : 'text-[#F4F7FA]'
                      }`}
                    >
                      {p.name}
                    </span>
                    <span className="text-xs text-[#8FA1B3]">
                      {p.bats} · {p.ageGroup} · {pSwings} swings
                    </span>
                  </button>

                  {profiles.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Delete profile ${p.name}`}
                      onClick={() => onDeleteProfile(p.id)}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[#8FA1B3] hover:text-rose-400 hover:bg-[#0B0F14] transition-colors"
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
          {/* Career / Longitudinal KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">All-Time Peak EV</div>
              <div className="text-2xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1">
                {progress.allTimePeakExitVelo.toFixed(1)}
                <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
              </div>
            </div>
            <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Peak Bat Speed</div>
              <div className="text-2xl font-display font-bold font-mono-tabular text-amber-400 mt-1">
                {progress.allTimePeakBatSpeed.toFixed(1)}
                <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
              </div>
            </div>
            <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">EV Progression</div>
              <div
                className={`text-2xl font-display font-bold font-mono-tabular mt-1 ${
                  progress.exitVeloTrendMph >= 0 ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {progress.exitVeloTrendMph >= 0 ? '+' : ''}
                {progress.exitVeloTrendMph.toFixed(1)}
                <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
              </div>
            </div>
            <div className="p-4 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Logged Volume</div>
              <div className="text-2xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1">
                {progress.totalSwings}
                <span className="text-xs font-normal text-[#8FA1B3] ml-1">
                  / {progress.totalSessions} sess
                </span>
              </div>
            </div>
          </div>

          {/* Multi-Session Longitudinal Chart */}
          <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#F4F7FA]">
                  Velocity Progression Over Time
                </h2>
                <p className="text-xs text-[#8FA1B3]">
                  Session-over-session Peak EV, Avg EV, and Avg Bat Speed
                </p>
              </div>
              <div className="flex items-center gap-3 text-[11px] font-mono-tabular">
                <span className="text-emerald-400">— Peak EV</span>
                <span className="text-[#F4F7FA]">— Avg EV</span>
                <span className="text-amber-400">- - Bat Speed</span>
              </div>
            </div>

            {progress.timeline.length === 0 ? (
              <p className="text-sm text-[#8FA1B3] py-6 text-center">
                No completed swings for {activeProfile.name} yet. Switch to Capture to record a session.
              </p>
            ) : (
              <svg viewBox="0 0 600 200" className="w-full h-52 overflow-visible">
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
                  const padL = 42;
                  const padR = 24;
                  const padT = 16;
                  const padB = 30;
                  const w = 600 - padL - padR;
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
                            <line x1={padL} y1={y} x2={600 - padR} y2={y} stroke="#24303F" />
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
                            y={192}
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

          {/* Session History List */}
          <section className="rounded-2xl bg-[#131A22] border border-[#24303F] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#24303F]">
              <h2 className="text-sm font-semibold text-[#F4F7FA]">
                Session History
              </h2>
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
