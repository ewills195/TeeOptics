import type {
  BattedBallType,
  HittingSession,
  SessionSummary,
  SwingClip,
} from '../types/baseball';

export interface ProfileProgressPoint {
  sessionId: string;
  dateLabel: string;
  startedAtIso: string;
  swingCount: number;
  avgExitVeloMph: number;
  peakExitVeloMph: number;
  avgBatSpeedMph: number;
  sweetSpotPct: number;
}

export interface ProfileProgressSummary {
  totalSessions: number;
  totalSwings: number;
  allTimePeakExitVelo: number;
  allTimePeakBatSpeed: number;
  avgSweetSpotPct: number;
  exitVeloTrendMph: number; // Latest session minus earliest session
  batSpeedTrendMph: number;
  timeline: ProfileProgressPoint[];
}

export function computeSessionSummary(swings: SwingClip[]): SessionSummary {
  const counts: Record<BattedBallType, number> = {
    'Ground Ball': 0,
    'Line Drive': 0,
    'Fly Ball': 0,
    'Pop Up': 0,
  };

  if (swings.length === 0) {
    return {
      swingCount: 0,
      avgExitVeloMph: 0,
      peakExitVeloMph: 0,
      avgBatSpeedMph: 0,
      peakBatSpeedMph: 0,
      avgLaunchAngleDeg: 0,
      avgAttackAngleDeg: 0,
      avgSmashFactor: 0,
      sweetSpotPct: 0,
      exitVeloStdDev: 0,
      battedBallCounts: counts,
      earlyAvgExitVelo: 0,
      lateAvgExitVelo: 0,
      exitVeloDeltaEarlyToLate: 0,
      launchAngleDeltaEarlyToLate: 0,
      insights: [],
    };
  }

  const measuredEvSwings = swings.filter((s) => s.metrics.exitVelocityMph > 0);
  const measuredBatSwings = swings.filter((s) => s.metrics.batSpeedMph > 0);
  const measuredSmashSwings = swings.filter((s) => s.metrics.smashFactor > 0);

  let sumEv = 0;
  let peakEv = 0;
  let sumBat = 0;
  let peakBat = 0;
  let sumLa = 0;
  let sumAa = 0;
  let sumSmash = 0;
  let sweetSpots = 0;

  for (const s of swings) {
    const m = s.metrics;
    if (m.exitVelocityMph > 0) {
      sumEv += m.exitVelocityMph;
      if (m.exitVelocityMph > peakEv) peakEv = m.exitVelocityMph;
      sumLa += m.launchAngleDeg;
      counts[m.battedBallType]++;
      if (m.isSweetSpot) sweetSpots++;
    }
    if (m.batSpeedMph > 0) {
      sumBat += m.batSpeedMph;
      if (m.batSpeedMph > peakBat) peakBat = m.batSpeedMph;
      sumAa += m.attackAngleDeg;
    }
    if (m.smashFactor > 0) {
      sumSmash += m.smashFactor;
    }
  }

  const n = swings.length;
  const nEv = measuredEvSwings.length;
  const nBat = measuredBatSwings.length;
  const nSmash = measuredSmashSwings.length;

  const avgEv = nEv > 0 ? round1(sumEv / nEv) : 0;
  const avgBat = nBat > 0 ? round1(sumBat / nBat) : 0;
  const avgLa = nEv > 0 ? round1(sumLa / nEv) : 0;
  const avgAa = nBat > 0 ? round1(sumAa / nBat) : 0;
  const avgSmash = nSmash > 0 ? Math.round((sumSmash / nSmash) * 100) / 100 : 0;
  const sweetSpotPct = nEv > 0 ? Math.round((sweetSpots / nEv) * 100) : 0;

  const varianceEv =
    nEv > 0
      ? measuredEvSwings.reduce((acc, s) => acc + Math.pow(s.metrics.exitVelocityMph - avgEv, 2), 0) /
        nEv
      : 0;
  const exitVeloStdDev = round1(Math.sqrt(varianceEv));

  // Early half vs late half trend comparison (over measured exit-velocity swings)
  const splitIdx = Math.max(1, Math.floor(nEv / 2));
  const earlySlice = measuredEvSwings.slice(0, splitIdx);
  const lateSlice = measuredEvSwings.slice(splitIdx);

  const earlyAvgExitVelo =
    earlySlice.length > 0
      ? round1(earlySlice.reduce((a, b) => a + b.metrics.exitVelocityMph, 0) / earlySlice.length)
      : 0;
  const lateAvgExitVelo =
    lateSlice.length > 0
      ? round1(lateSlice.reduce((a, b) => a + b.metrics.exitVelocityMph, 0) / lateSlice.length)
      : earlyAvgExitVelo;

  const earlyAvgLa =
    earlySlice.length > 0
      ? earlySlice.reduce((a, b) => a + b.metrics.launchAngleDeg, 0) / earlySlice.length
      : 0;
  const lateAvgLa =
    lateSlice.length > 0
      ? lateSlice.reduce((a, b) => a + b.metrics.launchAngleDeg, 0) / lateSlice.length
      : earlyAvgLa;

  const exitVeloDeltaEarlyToLate = round1(lateAvgExitVelo - earlyAvgExitVelo);
  const launchAngleDeltaEarlyToLate = round1(lateAvgLa - earlyAvgLa);

  const insights = buildCoachingInsights({
    swings,
    avgEv,
    peakEv,
    avgBat,
    avgLa,
    avgAa,
    avgSmash,
    sweetSpotPct,
    exitVeloStdDev,
    exitVeloDeltaEarlyToLate,
    launchAngleDeltaEarlyToLate,
    counts,
  });

  return {
    swingCount: n,
    avgExitVeloMph: avgEv,
    peakExitVeloMph: round1(peakEv),
    avgBatSpeedMph: avgBat,
    peakBatSpeedMph: round1(peakBat),
    avgLaunchAngleDeg: avgLa,
    avgAttackAngleDeg: avgAa,
    avgSmashFactor: avgSmash,
    sweetSpotPct,
    exitVeloStdDev,
    battedBallCounts: counts,
    earlyAvgExitVelo,
    lateAvgExitVelo,
    exitVeloDeltaEarlyToLate,
    launchAngleDeltaEarlyToLate,
    insights,
  };
}

function buildCoachingInsights(data: {
  swings: SwingClip[];
  avgEv: number;
  peakEv: number;
  avgBat: number;
  avgLa: number;
  avgAa: number;
  avgSmash: number;
  sweetSpotPct: number;
  exitVeloStdDev: number;
  exitVeloDeltaEarlyToLate: number;
  launchAngleDeltaEarlyToLate: number;
  counts: Record<BattedBallType, number>;
}): SessionSummary['insights'] {
  const insights: SessionSummary['insights'] = [];

  if (data.sweetSpotPct >= 65) {
    insights.push({
      id: 'sweet-spot-strong',
      category: 'strength',
      title: 'Consistent barrel alignment through contact',
      detail: `${data.sweetSpotPct}% of swings landed in the 8°–32° sweet-spot window with an average ${data.avgSmash.toFixed(2)} smash factor.`,
    });
  } else if (data.counts['Ground Ball'] / data.swings.length >= 0.4) {
    insights.push({
      id: 'ground-ball-heavy',
      category: 'adjustment',
      title: 'Elevated ground-ball rate off the tee',
      detail: `Average launch angle is ${data.avgLa}° with an attack angle of ${data.avgAa}°. Try matching the barrel plane slightly upward (+6° to +12°) through the tee.`,
    });
  } else if (data.counts['Pop Up'] / data.swings.length >= 0.25) {
    insights.push({
      id: 'popup-undercut',
      category: 'adjustment',
      title: 'Barrel dropping under the ball plane',
      detail: `${data.counts['Pop Up']} pop-ups detected above 50° launch angle. Focus on staying above the baseball and keeping lead shoulder level through impact.`,
    });
  } else {
    insights.push({
      id: 'contact-efficiency',
      category: 'strength',
      title: `Peak output reached ${data.peakEv} mph`,
      detail: `Average bat speed of ${data.avgBat} mph converted to ${data.avgEv} mph exit velocity (σ = ${data.exitVeloStdDev} mph consistency).`,
    });
  }

  if (data.swings.length >= 4) {
    if (data.exitVeloDeltaEarlyToLate <= -3.5) {
      insights.push({
        id: 'fatigue-drop',
        category: 'trend',
        title: 'Late-session velocity drop-off',
        detail: `Exit velocity decreased ${Math.abs(data.exitVeloDeltaEarlyToLate)} mph in the second half of the round. Consider shorter high-intent sets of 8–10 swings.`,
      });
    } else if (data.exitVeloDeltaEarlyToLate >= 2.5) {
      insights.push({
        id: 'warmup-ramp',
        category: 'trend',
        title: 'Strong mechanical ramp-up across the session',
        detail: `Exit velocity climbed +${data.exitVeloDeltaEarlyToLate} mph in the second half as timing and rotation synced up.`,
      });
    } else {
      insights.push({
        id: 'steady-output',
        category: 'trend',
        title: 'Stable velocity profile from start to finish',
        detail: `Early vs. late exit velocity stayed within ${Math.abs(data.exitVeloDeltaEarlyToLate)} mph, indicating strong endurance and repeatable mechanics.`,
      });
    }

    if (Math.abs(data.launchAngleDeltaEarlyToLate) >= 4.5) {
      const dir = data.launchAngleDeltaEarlyToLate > 0 ? 'upward' : 'downward';
      insights.push({
        id: 'la-drift',
        category: 'adjustment',
        title: `Launch angle drifted ${dir} late in round`,
        detail: `Launch angle shifted ${data.launchAngleDeltaEarlyToLate > 0 ? '+' : ''}${data.launchAngleDeltaEarlyToLate}° between early and late swings. Re-check tee depth and front-foot landing.`,
      });
    }
  }

  return insights;
}

export function computeProfileProgress(
  sessions: HittingSession[],
): ProfileProgressSummary {
  const nonEmpty = sessions
    .filter((s) => s.swings.length > 0)
    .sort((a, b) => a.startedAtIso.localeCompare(b.startedAtIso));

  if (nonEmpty.length === 0) {
    return {
      totalSessions: 0,
      totalSwings: 0,
      allTimePeakExitVelo: 0,
      allTimePeakBatSpeed: 0,
      avgSweetSpotPct: 0,
      exitVeloTrendMph: 0,
      batSpeedTrendMph: 0,
      timeline: [],
    };
  }

  let totalSwings = 0;
  let allTimePeakExitVelo = 0;
  let allTimePeakBatSpeed = 0;
  let sweetSpotWeighted = 0;

  const timeline: ProfileProgressPoint[] = nonEmpty.map((session) => {
    const summary = computeSessionSummary(session.swings);
    totalSwings += summary.swingCount;
    if (summary.peakExitVeloMph > allTimePeakExitVelo) {
      allTimePeakExitVelo = summary.peakExitVeloMph;
    }
    if (summary.peakBatSpeedMph > allTimePeakBatSpeed) {
      allTimePeakBatSpeed = summary.peakBatSpeedMph;
    }
    sweetSpotWeighted += summary.sweetSpotPct * summary.swingCount;

    const d = new Date(session.startedAtIso);
    const dateLabel = d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });

    return {
      sessionId: session.id,
      dateLabel,
      startedAtIso: session.startedAtIso,
      swingCount: summary.swingCount,
      avgExitVeloMph: summary.avgExitVeloMph,
      peakExitVeloMph: summary.peakExitVeloMph,
      avgBatSpeedMph: summary.avgBatSpeedMph,
      sweetSpotPct: summary.sweetSpotPct,
    };
  });

  const first = timeline[0];
  const last = timeline[timeline.length - 1];

  return {
    totalSessions: nonEmpty.length,
    totalSwings,
    allTimePeakExitVelo: round1(allTimePeakExitVelo),
    allTimePeakBatSpeed: round1(allTimePeakBatSpeed),
    avgSweetSpotPct: totalSwings > 0 ? Math.round(sweetSpotWeighted / totalSwings) : 0,
    exitVeloTrendMph: round1(last.avgExitVeloMph - first.avgExitVeloMph),
    batSpeedTrendMph: round1(last.avgBatSpeedMph - first.avgBatSpeedMph),
    timeline,
  };
}

export function exportSessionToCsv(session: HittingSession, playerName: string): string {
  const headers = [
    'Player',
    'Session',
    'Swing #',
    'Timestamp',
    'Bat Speed (mph)',
    'Exit Velocity (mph)',
    'Launch Angle (deg)',
    'Attack Angle (deg)',
    'Smash Factor',
    'Est Distance (ft)',
    'Batted Ball Type',
    'Sweet Spot',
    'Capture FPS',
  ];
  const rows = session.swings.map((s) => [
    `"${playerName.replace(/"/g, '""')}"`,
    `"${session.label.replace(/"/g, '""')}"`,
    s.swingNumber,
    s.timestampIso,
    s.metrics.batSpeedMph,
    s.metrics.exitVelocityMph,
    s.metrics.launchAngleDeg,
    s.metrics.attackAngleDeg,
    s.metrics.smashFactor,
    s.metrics.estimatedDistanceFt,
    `"${s.metrics.battedBallType}"`,
    s.metrics.isSweetSpot ? 'Yes' : 'No',
    s.metrics.capturedFps,
  ]);
  return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
