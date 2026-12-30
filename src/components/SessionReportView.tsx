import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, Plus, TrendingDown, TrendingUp, Trophy } from 'lucide-react';
import type { DerbyStanding, HittingSession, PlayerProfile } from '../types/baseball';
import { computeSessionSummary, exportSessionToCsv } from '../engine/analytics';

interface SessionReportViewProps {
  profile: PlayerProfile;
  session: HittingSession;
  allProfileSessions: HittingSession[];
  onSelectSession: (sessionId: string) => void;
  onCompleteSession: () => void;
  onStartNewSession: () => void;
  onInspectSwing: (clipId: string) => void;
  profiles?: PlayerProfile[];
  onReassignSwing?: (clipId: string, targetProfileId: string) => void;
  derbyStandings?: DerbyStanding[];
}

export const SessionReportView: React.FC<SessionReportViewProps> = ({
  profile,
  session,
  allProfileSessions,
  onSelectSession,
  onCompleteSession,
  onStartNewSession,
  onInspectSwing,
  profiles = [],
  onReassignSwing,
  derbyStandings = [],
}) => {
  const [hoveredSwingIdx, setHoveredSwingIdx] = useState<number | null>(null);
  const summary = useMemo(() => computeSessionSummary(session.swings), [session.swings]);

  const handleDownloadCsv = () => {
    const csv = exportSessionToCsv(session, profile.name);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `teeoptics-${profile.name.toLowerCase().replace(/\s+/g, '-')}-${session.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isCompleted = Boolean(session.endedAtIso);
  const dateStr = new Date(session.startedAtIso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  return (
    <div className="space-y-6">
      {/* Report Header & Session Selector */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-[#24303F]">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#8FA1B3]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#F4F7FA]">
              <span
                className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-mono-tabular font-bold text-[#0B0F14]"
                style={{ backgroundColor: profile.accentColor }}
              >
                #{profile.jerseyNumber}
              </span>
              {profile.name}
            </span>
            <span aria-hidden="true">·</span>
            <span>{dateStr}</span>
            <span aria-hidden="true">·</span>
            <span>{session.teeLocation} Tee</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">{session.fps} fps</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">{session.ignoredEventsCount} non-swings filtered</span>
          </div>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#F4F7FA]">
            {session.label} Summary Report
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {allProfileSessions.length > 1 && (
            <select
              aria-label="Inspect session report"
              value={session.id}
              onChange={(e) => onSelectSession(e.target.value)}
              className="min-h-[44px] px-3 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA]"
            >
              {allProfileSessions
                .slice()
                .reverse()
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {new Date(s.startedAtIso).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                    })}{' '}
                    · {s.label} ({s.swings.length})
                  </option>
                ))}
            </select>
          )}

          {!isCompleted ? (
            <button
              type="button"
              onClick={onCompleteSession}
              className="min-h-[44px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <CheckCircle2 className="w-4 h-4" />
              Finalize Session
            </button>
          ) : (
            <button
              type="button"
              onClick={onStartNewSession}
              className="min-h-[44px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              New Session
            </button>
          )}

          <button
            type="button"
            disabled={session.swings.length === 0}
            onClick={handleDownloadCsv}
            className="min-h-[44px] px-3.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#1A232E] disabled:opacity-40 transition-colors flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Optional Derby Leaderboard Summary */}
      {derbyStandings.length > 0 && (
        <section className="p-5 rounded-2xl bg-[#131A22] border border-amber-500/40 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-300">
            <Trophy className="w-4 h-4" />
            <span>Home Run / Barrel Derby Standings</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {derbyStandings.map((entry, idx) => (
              <div
                key={entry.profileId}
                className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#0B0F14] border border-[#24303F]"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-xs font-mono-tabular text-[#8FA1B3]">#{idx + 1}</span>
                  <span
                    className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-mono-tabular font-bold text-[#0B0F14] shrink-0"
                    style={{ backgroundColor: entry.accentColor }}
                  >
                    #{entry.jerseyNumber}
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#F4F7FA] truncate">{entry.name}</div>
                    <div className="text-[11px] font-mono-tabular text-[#8FA1B3]">
                      {entry.ageDivision} · {entry.swingsTaken}/{entry.swingsLimit} · {entry.barrels} barrels
                    </div>
                  </div>
                </div>
                <div className="text-right font-mono-tabular">
                  <div className="text-lg font-display font-bold text-amber-400">
                    {entry.points.toFixed(0)}
                  </div>
                  <div className="text-[10px] text-[#8FA1B3]">{entry.maxExitVeloMph.toFixed(1)} mph</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {summary.swingCount === 0 ? (
        <div className="p-10 rounded-2xl bg-[#131A22] border border-[#24303F] text-center space-y-2">
          <h2 className="text-lg font-semibold text-[#F4F7FA]">No Swings Recorded Yet</h2>
          <p className="text-sm text-[#8FA1B3]">
            Capture at least one tee swing in Capture mode to generate performance trends and launch dispersion analytics.
          </p>
        </div>
      ) : (
        <>
          {/* 4-Column Session KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Avg Exit Velocity</div>
              <div className="text-3xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1">
                {summary.avgExitVeloMph.toFixed(1)}
                <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
              </div>
              <div className="text-xs font-mono-tabular text-[#8FA1B3] mt-1">
                Peak {summary.peakExitVeloMph.toFixed(1)} mph · σ {summary.exitVeloStdDev.toFixed(1)}
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Avg Bat Speed</div>
              <div className="text-3xl font-display font-bold font-mono-tabular text-amber-400 mt-1">
                {summary.avgBatSpeedMph.toFixed(1)}
                <span className="text-xs font-normal text-[#8FA1B3] ml-1">mph</span>
              </div>
              <div className="text-xs font-mono-tabular text-[#8FA1B3] mt-1">
                Peak {summary.peakBatSpeedMph.toFixed(1)} mph · {summary.avgSmashFactor.toFixed(2)}× smash
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Avg Launch / Bat Angle</div>
              <div className="text-3xl font-display font-bold font-mono-tabular text-[#F4F7FA] mt-1">
                {summary.avgLaunchAngleDeg.toFixed(1)}°
              </div>
              <div className="text-xs font-mono-tabular text-sky-400 mt-1">
                Bat plane {summary.avgAttackAngleDeg >= 0 ? '+' : ''}
                {summary.avgAttackAngleDeg.toFixed(1)}°
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F]">
              <div className="text-xs text-[#8FA1B3]">Sweet-Spot Rate</div>
              <div className="text-3xl font-display font-bold font-mono-tabular text-emerald-400 mt-1">
                {summary.sweetSpotPct}%
              </div>
              <div className="text-xs font-mono-tabular text-[#8FA1B3] mt-1 flex items-center gap-1">
                {summary.exitVeloDeltaEarlyToLate >= 0 ? (
                  <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <TrendingDown className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span>
                  {summary.exitVeloDeltaEarlyToLate >= 0 ? '+' : ''}
                  {summary.exitVeloDeltaEarlyToLate.toFixed(1)} mph early→late
                </span>
              </div>
            </div>
          </div>

          {/* Dual Scientific Visualizations */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Chart 1: Dual-Series Velocity Trend */}
            <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#F4F7FA]">
                    Exit Velocity & Bat Speed Trend
                  </h2>
                  <p className="text-xs text-[#8FA1B3]">
                    Swing-by-swing output across {summary.swingCount} swings
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px] font-mono-tabular">
                  <span className="text-[#F4F7FA]">— Exit Velo</span>
                  <span className="text-amber-400">- - Bat Speed</span>
                </div>
              </div>

              <div className="relative">
                <svg viewBox="0 0 520 210" className="w-full h-52 overflow-visible">
                  {(() => {
                    const swings = session.swings;
                    const allVals = swings.flatMap((s) => [
                      s.metrics.exitVelocityMph,
                      s.metrics.batSpeedMph,
                    ]);
                    const minY = Math.floor((Math.min(...allVals) - 6) / 5) * 5;
                    const maxY = Math.ceil((Math.max(...allVals) + 6) / 5) * 5;
                    const spanY = Math.max(10, maxY - minY);
                    const padL = 40;
                    const padR = 16;
                    const padT = 16;
                    const padB = 28;
                    const chartW = 520 - padL - padR;
                    const chartH = 210 - padT - padB;

                    const getX = (i: number) =>
                      swings.length === 1
                        ? padL + chartW / 2
                        : padL + (i / (swings.length - 1)) * chartW;
                    const getY = (val: number) =>
                      padT + chartH - ((val - minY) / spanY) * chartH;

                    const evLine = swings
                      .map((s, i) => `${getX(i)},${getY(s.metrics.exitVelocityMph)}`)
                      .join(' ');
                    const batLine = swings
                      .map((s, i) => `${getX(i)},${getY(s.metrics.batSpeedMph)}`)
                      .join(' ');

                    const gridSteps = 4;
                    return (
                      <>
                        {Array.from({ length: gridSteps + 1 }).map((_, gi) => {
                          const val = minY + (spanY / gridSteps) * gi;
                          const y = getY(val);
                          return (
                            <g key={gi}>
                              <line
                                x1={padL}
                                y1={y}
                                x2={520 - padR}
                                y2={y}
                                stroke="#24303F"
                                strokeWidth="1"
                              />
                              <text
                                x={padL - 8}
                                y={y + 4}
                                textAnchor="end"
                                fill="#8FA1B3"
                                fontSize="10"
                                fontFamily="JetBrains Mono, monospace"
                              >
                                {Math.round(val)}
                              </text>
                            </g>
                          );
                        })}

                        <polyline
                          fill="none"
                          stroke="#F59E0B"
                          strokeWidth="2"
                          strokeDasharray="5 4"
                          points={batLine}
                        />
                        <polyline
                          fill="none"
                          stroke="#F4F7FA"
                          strokeWidth="2.5"
                          points={evLine}
                        />

                        {swings.map((s, i) => {
                          const cx = getX(i);
                          const cyEv = getY(s.metrics.exitVelocityMph);
                          const cyBat = getY(s.metrics.batSpeedMph);
                          const active = hoveredSwingIdx === i;
                          return (
                            <g
                              key={s.id}
                              className="cursor-pointer"
                              onMouseEnter={() => setHoveredSwingIdx(i)}
                              onMouseLeave={() => setHoveredSwingIdx(null)}
                              onClick={() => onInspectSwing(s.id)}
                            >
                              {active && (
                                <line
                                  x1={cx}
                                  y1={padT}
                                  x2={cx}
                                  y2={padT + chartH}
                                  stroke="#475569"
                                  strokeDasharray="3 3"
                                />
                              )}
                              <circle
                                cx={cx}
                                cy={cyBat}
                                r={active ? 5 : 3.5}
                                fill="#F59E0B"
                              />
                              <circle
                                cx={cx}
                                cy={cyEv}
                                r={active ? 6 : 4}
                                fill={s.metrics.isSweetSpot ? '#10B981' : '#F4F7FA'}
                                stroke="#0B0F14"
                                strokeWidth="1.5"
                              />
                              <text
                                x={cx}
                                y={204}
                                textAnchor="middle"
                                fill="#8FA1B3"
                                fontSize="10"
                                fontFamily="JetBrains Mono, monospace"
                              >
                                #{s.swingNumber}
                              </text>
                            </g>
                          );
                        })}
                      </>
                    );
                  })()}
                </svg>

                {hoveredSwingIdx !== null && session.swings[hoveredSwingIdx] && (
                  <div className="mt-2 text-xs font-mono-tabular text-[#CBD5E1] flex items-center justify-between px-3 py-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F]">
                    <span>Swing #{session.swings[hoveredSwingIdx].swingNumber}</span>
                    <span>
                      EV {session.swings[hoveredSwingIdx].metrics.exitVelocityMph.toFixed(1)} mph ·
                      Bat {session.swings[hoveredSwingIdx].metrics.batSpeedMph.toFixed(1)} mph · LA{' '}
                      {session.swings[hoveredSwingIdx].metrics.launchAngleDeg.toFixed(1)}°
                    </span>
                  </div>
                )}
              </div>
            </section>

            {/* Chart 2: Vertical Launch Angle Dispersion Fan */}
            <section className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#F4F7FA]">
                    Launch Angle Dispersion
                  </h2>
                  <p className="text-xs text-[#8FA1B3]">
                    Batted-ball vertical launch cone (green zone = 8°–32° sweet spot)
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-[1.35fr_1fr] gap-4 items-center">
                <svg viewBox="0 0 260 210" className="w-full h-52">
                  {(() => {
                    const ox = 28;
                    const oy = 160;
                    const radius = 148;
                    const toPt = (deg: number, r: number) => {
                      const rad = (deg * Math.PI) / 180;
                      return {
                        x: ox + Math.cos(rad) * r,
                        y: oy - Math.sin(rad) * r,
                      };
                    };
                    const s1 = toPt(8, radius);
                    const s2 = toPt(32, radius);
                    return (
                      <>
                        {/* Optimal sweet-spot wedge */}
                        <path
                          d={`M ${ox} ${oy} L ${s1.x} ${s1.y} A ${radius} ${radius} 0 0 0 ${s2.x} ${s2.y} Z`}
                          fill="rgba(16, 185, 129, 0.14)"
                        />
                        {/* Reference angle rays */}
                        {[-10, 0, 10, 25, 45, 65].map((deg) => {
                          const p = toPt(deg, radius);
                          const lp = toPt(deg, radius + 16);
                          return (
                            <g key={deg}>
                              <line
                                x1={ox}
                                y1={oy}
                                x2={p.x}
                                y2={p.y}
                                stroke="#24303F"
                                strokeWidth="1"
                                strokeDasharray={deg === 0 ? undefined : '4 4'}
                              />
                              <text
                                x={lp.x}
                                y={lp.y + 3}
                                fill="#8FA1B3"
                                fontSize="9.5"
                                fontFamily="JetBrains Mono, monospace"
                              >
                                {deg}°
                              </text>
                            </g>
                          );
                        })}

                        {/* Actual swing launch rays scaled by exit velocity */}
                        {session.swings.map((s) => {
                          const clampedLen =
                            Math.max(0.45, Math.min(1, s.metrics.exitVelocityMph / 105)) * radius;
                          const end = toPt(s.metrics.launchAngleDeg, clampedLen);
                          const color = s.metrics.isSweetSpot ? '#10B981' : '#F59E0B';
                          return (
                            <g
                              key={s.id}
                              className="cursor-pointer"
                              onClick={() => onInspectSwing(s.id)}
                            >
                              <line
                                x1={ox}
                                y1={oy}
                                x2={end.x}
                                y2={end.y}
                                stroke={color}
                                strokeWidth="2"
                                opacity="0.82"
                              />
                              <circle cx={end.x} cy={end.y} r="3.5" fill={color} />
                            </g>
                          );
                        })}

                        <circle cx={ox} cy={oy} r="4.5" fill="#F4F7FA" />
                      </>
                    );
                  })()}
                </svg>

                <dl className="space-y-2.5 text-xs">
                  {(
                    [
                      ['Line Drive', '10°–25°', 'text-emerald-400'],
                      ['Fly Ball', '25°–50°', 'text-sky-400'],
                      ['Ground Ball', '< 10°', 'text-amber-400'],
                      ['Pop Up', '> 50°', 'text-rose-400'],
                    ] as const
                  ).map(([label, range, color]) => {
                    const count = summary.battedBallCounts[label];
                    const pct = Math.round((count / summary.swingCount) * 100);
                    return (
                      <div key={label} className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className={`font-medium ${color}`}>
                            {label} <span className="text-[#8FA1B3] font-normal">({range})</span>
                          </span>
                          <span className="font-mono-tabular text-[#F4F7FA]">
                            {count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-[#0B0F14] overflow-hidden">
                          <div
                            className="h-full bg-[#334155]"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </dl>
              </div>
            </section>
          </div>

          {/* Coaching Takeaways */}
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-[#F4F7FA]">
              Performance Trends & Coaching Notes
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {summary.insights.map((ins) => (
                <article
                  key={ins.id}
                  className="p-5 rounded-2xl bg-[#131A22] border border-[#24303F] space-y-1.5"
                >
                  <div
                    className={`text-xs font-mono-tabular font-semibold ${
                      ins.category === 'strength'
                        ? 'text-emerald-400'
                        : ins.category === 'trend'
                          ? 'text-sky-400'
                          : 'text-amber-400'
                    }`}
                  >
                    {ins.category === 'strength'
                      ? 'Strength'
                      : ins.category === 'trend'
                        ? 'Session Trend'
                        : 'Mechanical Focus'}
                  </div>
                  <h3 className="text-sm font-semibold text-[#F4F7FA]">{ins.title}</h3>
                  <p className="text-xs text-[#8FA1B3] leading-relaxed">{ins.detail}</p>
                </article>
              ))}
            </div>
          </section>

          {/* Complete Swing-by-Swing Table */}
          <section className="rounded-2xl bg-[#131A22] border border-[#24303F] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#24303F] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#F4F7FA]">
                Swing Log ({summary.swingCount})
              </h2>
              <span className="text-xs text-[#8FA1B3]">Click any row to open slow-motion replay</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#24303F] text-[#8FA1B3] font-mono-tabular">
                    <th className="py-3 px-4 font-medium">Swing</th>
                    <th className="py-3 px-4 font-medium">Exit Velo</th>
                    <th className="py-3 px-4 font-medium">Bat Speed</th>
                    <th className="py-3 px-4 font-medium">Launch</th>
                    <th className="py-3 px-4 font-medium">Bat Angle</th>
                    <th className="py-3 px-4 font-medium">Smash</th>
                    <th className="py-3 px-4 font-medium">Est. Carry</th>
                    <th className="py-3 px-4 font-medium">Result</th>
                    {profiles.length > 1 && onReassignSwing && (
                      <th className="py-3 px-4 font-medium">Move</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#24303F]/70 font-mono-tabular">
                  {session.swings.map((clip) => (
                    <tr
                      key={clip.id}
                      onClick={() => onInspectSwing(clip.id)}
                      className="hover:bg-[#1A232E] cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-4 font-semibold text-[#F4F7FA]">
                        #{clip.swingNumber}
                      </td>
                      <td className="py-3 px-4 font-semibold text-[#F4F7FA]">
                        {clip.metrics.exitVelocityMph.toFixed(1)} mph
                      </td>
                      <td className="py-3 px-4 text-amber-400">
                        {clip.metrics.batSpeedMph.toFixed(1)} mph
                      </td>
                      <td className="py-3 px-4 text-[#CBD5E1]">
                        {clip.metrics.launchAngleDeg.toFixed(1)}°
                      </td>
                      <td className="py-3 px-4 text-sky-400">
                        {clip.metrics.attackAngleDeg >= 0 ? '+' : ''}
                        {clip.metrics.attackAngleDeg.toFixed(1)}°
                      </td>
                      <td className="py-3 px-4 text-[#CBD5E1]">
                        {clip.metrics.smashFactor.toFixed(2)}×
                      </td>
                      <td className="py-3 px-4 text-[#CBD5E1]">
                        {clip.metrics.estimatedDistanceFt} ft
                      </td>
                      <td
                        className={`py-3 px-4 font-sans ${
                          clip.metrics.isSweetSpot ? 'text-emerald-400 font-medium' : 'text-[#8FA1B3]'
                        }`}
                      >
                        {clip.metrics.battedBallType}
                      </td>
                      {profiles.length > 1 && onReassignSwing && (
                        <td
                          className="py-2 px-4 font-sans"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <select
                            aria-label={`Reassign swing #${clip.swingNumber} to another hitter`}
                            value={session.profileId}
                            onChange={(e) => {
                              if (e.target.value !== session.profileId) {
                                onReassignSwing(clip.id, e.target.value);
                              }
                            }}
                            className="min-h-[34px] px-2 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs text-[#F4F7FA]"
                          >
                            {profiles.map((p) => (
                              <option key={p.id} value={p.id}>
                                #{p.jerseyNumber} {p.nickname?.trim() || p.name.split(/\s+/)[0]}
                              </option>
                            ))}
                          </select>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
};
