import React, { useState } from 'react';
import {
  Plus,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
  Trophy,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  CageModeConfig,
  CageSessionMode,
  Handedness,
  PlayerProfile,
} from '../types/baseball';
import { getBallPhysicsPreset } from '../engine/physics';

interface PlayerSwitcherBarProps {
  profiles: PlayerProfile[];
  activeProfile: PlayerProfile;
  activeHandedness: Handedness;
  cageMode: CageModeConfig;
  turnSwingCount: number;
  onSwitchProfile: (profileId: string) => void;
  onAddHitter: () => void;
  onSwitchSideToggle: (side: Handedness) => void;
  onUpdateCageMode: (next: CageModeConfig) => void;
  onResetDerby: () => void;
}

function getDisplayFirstName(profile: PlayerProfile): string {
  if (profile.nickname?.trim()) return profile.nickname.trim();
  return profile.name.trim().split(/\s+/)[0] || profile.name;
}

export const PlayerSwitcherBar: React.FC<PlayerSwitcherBarProps> = ({
  profiles,
  activeProfile,
  activeHandedness,
  cageMode,
  turnSwingCount,
  onSwitchProfile,
  onAddHitter,
  onSwitchSideToggle,
  onUpdateCageMode,
  onResetDerby,
}) => {
  const [configOpen, setConfigOpen] = useState(false);

  const preset = getBallPhysicsPreset(activeProfile.ballType);
  const isYellowBall = preset.ballColorMode === 'yellow';
  const showTurnCounter =
    (cageMode.mode === 'auto_rotate' || cageMode.mode === 'derby') &&
    cageMode.participantIds.length >= 2;

  const toggleParticipant = (profileId: string) => {
    const exists = cageMode.participantIds.includes(profileId);
    const nextIds = exists
      ? cageMode.participantIds.filter((id) => id !== profileId)
      : [...cageMode.participantIds, profileId];
    onUpdateCageMode({
      ...cageMode,
      participantIds: nextIds,
    });
  };

  const handleModeSelect = (nextMode: CageSessionMode) => {
    let nextIds = cageMode.participantIds.filter((id) => profiles.some((p) => p.id === id));
    if (nextMode !== 'free_hit' && nextIds.length < Math.min(2, profiles.length)) {
      nextIds = profiles.map((p) => p.id);
    }
    const nextSwingsPerTurn =
      nextMode === 'derby' && cageMode.swingsPerTurn !== 5 && cageMode.swingsPerTurn !== 10
        ? 5
        : cageMode.swingsPerTurn;

    onUpdateCageMode({
      ...cageMode,
      mode: nextMode,
      participantIds: nextIds,
      swingsPerTurn: nextSwingsPerTurn,
    });

    if (nextMode !== 'free_hit') {
      setConfigOpen(true);
    } else {
      setConfigOpen(false);
    }
  };

  return (
    <div className="bg-[#0E141B] border-b border-[#24303F]">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2">
        {/* Left: 1-Tap Kid Switcher Pills + Add Button */}
        <div
          className="flex items-center gap-1.5 overflow-x-auto pb-0.5 max-w-full"
          role="group"
          aria-label="Active hitter switcher"
        >
          {profiles.map((p) => {
            const isActive = p.id === activeProfile.id;
            const pPreset = getBallPhysicsPreset(p.ballType);
            const pYellow = pPreset.ballColorMode === 'yellow';
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => onSwitchProfile(p.id)}
                className={`min-h-[40px] pl-1.5 pr-3 rounded-full border text-xs font-semibold flex items-center gap-2 transition-all whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-[#1A2430] text-[#F4F7FA] shadow-sm'
                    : 'bg-[#131A22]/80 border-[#24303F] text-[#CBD5E1] hover:bg-[#1A232E]'
                }`}
                style={{
                  borderColor: isActive ? p.accentColor : undefined,
                  boxShadow: isActive ? `0 0 0 1px ${p.accentColor}40` : undefined,
                }}
              >
                <span
                  className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-mono-tabular font-bold text-[#0B0F14] shrink-0"
                  style={{
                    backgroundColor: p.accentColor,
                    opacity: isActive ? 1 : 0.78,
                  }}
                >
                  #{p.jerseyNumber}
                </span>
                <span>{getDisplayFirstName(p)}</span>
                <span
                  className="w-2 h-2 rounded-full border border-black/40 shrink-0"
                  title={pPreset.label}
                  style={{ backgroundColor: pYellow ? '#EFFE16' : '#F8FAFC' }}
                />
              </button>
            );
          })}

          <button
            type="button"
            aria-label="Add new hitter"
            onClick={onAddHitter}
            className="min-h-[40px] min-w-[40px] rounded-full border border-dashed border-[#3B4A5E] bg-[#131A22] text-[#CBD5E1] hover:text-amber-300 hover:border-amber-400/60 flex items-center justify-center transition-colors shrink-0"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        {/* Right: Switch-Hitter Toggle, PR Badge & Cage Mode Selector */}
        <div className="flex items-center gap-2 flex-wrap">
          {activeProfile.handedness === 'S' && (
            <div
              className="inline-flex items-center rounded-lg bg-[#131A22] border border-[#24303F] p-0.5"
              role="group"
              aria-label="Switch hitter side"
            >
              {(['LHH', 'RHH'] as const).map((side) => {
                const selected = activeHandedness === side;
                return (
                  <button
                    key={side}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onSwitchSideToggle(side)}
                    className={`min-h-[32px] px-2 rounded-md text-[11px] font-mono-tabular font-bold transition-colors ${
                      selected
                        ? 'bg-amber-500 text-[#0B0F14]'
                        : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                    }`}
                  >
                    {side === 'LHH' ? 'L' : 'R'}
                  </button>
                );
              })}
            </div>
          )}

          {/* Active PR Benchmark Badge */}
          <div className="hidden sm:flex items-center gap-1.5 min-h-[36px] px-2.5 rounded-lg bg-[#131A22] border border-[#24303F] text-[11px] font-mono-tabular text-[#CBD5E1] whitespace-nowrap">
            <span
              className="w-2 h-2 rounded-full border border-black/40"
              style={{ backgroundColor: isYellowBall ? '#EFFE16' : '#F8FAFC' }}
            />
            <span>{preset.shortLabel}</span>
            <span className="text-[#475569]">·</span>
            <span className="text-amber-400 font-semibold">
              PR {activeProfile.personalRecords.maxExitVelo > 0
                ? `${activeProfile.personalRecords.maxExitVelo.toFixed(1)} mph`
                : '—'}
            </span>
          </div>

          {/* Cage Mode Selector */}
          <div className="inline-flex items-center rounded-xl bg-[#131A22] border border-[#24303F] p-0.5">
            {(
              [
                ['free_hit', 'Free', Users],
                ['auto_rotate', 'Rotate', Repeat],
                ['derby', 'Derby', Trophy],
              ] as const
            ).map(([modeId, label, Icon]) => {
              const active = cageMode.mode === modeId;
              return (
                <button
                  key={modeId}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleModeSelect(modeId)}
                  className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap ${
                    active
                      ? modeId === 'derby'
                        ? 'bg-amber-500 text-[#0B0F14]'
                        : modeId === 'auto_rotate'
                          ? 'bg-sky-500 text-[#0B0F14]'
                          : 'bg-[#24303F] text-[#F4F7FA]'
                      : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {cageMode.mode !== 'free_hit' && (
            <button
              type="button"
              aria-label="Configure rotation or derby mode"
              onClick={() => setConfigOpen((v) => !v)}
              className={`min-h-[36px] px-2.5 rounded-lg border text-[11px] font-mono-tabular font-semibold flex items-center gap-1 transition-colors ${
                configOpen
                  ? 'bg-[#24303F] border-amber-500/60 text-amber-300'
                  : 'bg-[#131A22] border-[#24303F] text-[#CBD5E1] hover:bg-[#1A232E]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {showTurnCounter ? `${turnSwingCount}/${cageMode.swingsPerTurn}` : 'Setup'}
            </button>
          )}
        </div>
      </div>

      {/* Inline Sibling Rotation / Derby Setup Drawer */}
      {cageMode.mode !== 'free_hit' && configOpen && (
        <div className="border-t border-[#24303F]/80 bg-[#0B0F14]/90">
          <div className="max-w-7xl mx-auto px-3 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            {/* Participant Picker */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[#8FA1B3] mr-1">Lineup:</span>
              {profiles.map((p) => {
                const included = cageMode.participantIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={included}
                    onClick={() => toggleParticipant(p.id)}
                    className={`min-h-[32px] px-2.5 rounded-full border font-medium flex items-center gap-1.5 transition-colors ${
                      included
                        ? 'bg-[#1A232E] text-[#F4F7FA]'
                        : 'bg-transparent border-[#24303F] text-[#64748B] hover:text-[#CBD5E1]'
                    }`}
                    style={{ borderColor: included ? p.accentColor : undefined }}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: p.accentColor, opacity: included ? 1 : 0.4 }}
                    />
                    #{p.jerseyNumber} {getDisplayFirstName(p)}
                  </button>
                );
              })}
              {profiles.length < 2 && (
                <span className="text-amber-300 text-[11px] ml-1">
                  Add 1 more kid to rotate!
                </span>
              )}
            </div>

            {/* Turn Length, Audio Callout, & Derby Scoring */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1">
                <span className="text-[#8FA1B3]">Swings:</span>
                {(cageMode.mode === 'derby' ? [5, 10] : [3, 5, 8, 10]).map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => onUpdateCageMode({ ...cageMode, swingsPerTurn: cnt })}
                    className={`min-h-[30px] px-2 rounded-lg font-mono-tabular border ${
                      cageMode.swingsPerTurn === cnt
                        ? 'bg-amber-500 text-[#0B0F14] border-amber-500 font-bold'
                        : 'bg-[#131A22] text-[#CBD5E1] border-[#24303F]'
                    }`}
                  >
                    {cnt}
                  </button>
                ))}
              </div>

              {cageMode.mode === 'derby' && (
                <>
                  <div className="inline-flex items-center rounded-lg bg-[#131A22] border border-[#24303F] p-0.5">
                    {(
                      [
                        ['age_fair', 'Age-Fair'],
                        ['raw', 'Raw'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onUpdateCageMode({ ...cageMode, derbyScoring: id })}
                        className={`min-h-[28px] px-2 rounded-md text-[11px] font-semibold ${
                          cageMode.derbyScoring === id
                            ? 'bg-emerald-500 text-[#0B0F14]'
                            : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={onResetDerby}
                    className="min-h-[30px] px-2.5 rounded-lg bg-[#131A22] border border-[#24303F] text-[#CBD5E1] hover:text-amber-300 flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                </>
              )}

              <button
                type="button"
                aria-pressed={cageMode.audioCalloutEnabled}
                onClick={() =>
                  onUpdateCageMode({
                    ...cageMode,
                    audioCalloutEnabled: !cageMode.audioCalloutEnabled,
                  })
                }
                className={`min-h-[30px] px-2.5 rounded-lg border flex items-center gap-1 ${
                  cageMode.audioCalloutEnabled
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-[#131A22] border-[#24303F] text-[#8FA1B3]'
                }`}
              >
                {cageMode.audioCalloutEnabled ? (
                  <Volume2 className="w-3.5 h-3.5" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5" />
                )}
                Voice
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
