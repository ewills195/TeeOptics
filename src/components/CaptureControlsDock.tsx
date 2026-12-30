import React, { useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Crosshair,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Trophy,
  Upload,
  Volume2,
  VolumeX,
  Users,
} from 'lucide-react';
import type {
  AutoRotateInterval,
  CameraSourceMode,
  CaptureSessionSettings,
  PlayerProfile,
} from '../types/baseball';
import type { SimActionType } from '../engine/syntheticCage';

interface CaptureControlsDockProps {
  sourceMode: CameraSourceMode;
  onChangeSourceMode: (mode: CameraSourceMode) => void;
  activeProfile: PlayerProfile;
  profilesCount: number;
  paused: boolean;
  captureSettings: CaptureSessionSettings;
  advancedOpen: boolean;
  onSwitchProfileOffset: (delta: -1 | 1) => void;
  onTogglePause: () => void;
  onReplayLast: () => void;
  hasSwings: boolean;
  onToggleMute: () => void;
  onCycleAutoRotate: () => void;
  onToggleDerby: () => void;
  onOpenWizard: () => void;
  onToggleAdvanced: () => void;
  onTriggerSimAction: (action: SimActionType) => void;
  swingsSinceRotate: number;
}

const ROTATE_LABELS: Record<AutoRotateInterval, string> = {
  off: 'Solo',
  '1': '1/sw',
  '3': '3/sw',
  '5': '5/sw',
};

export const CaptureControlsDock: React.FC<CaptureControlsDockProps> = ({
  sourceMode,
  onChangeSourceMode,
  activeProfile,
  profilesCount,
  paused,
  captureSettings,
  advancedOpen,
  onSwitchProfileOffset,
  onTogglePause,
  onReplayLast,
  hasSwings,
  onToggleMute,
  onCycleAutoRotate,
  onToggleDerby,
  onOpenWizard,
  onToggleAdvanced,
  onTriggerSimAction,
  swingsSinceRotate,
}) => {
  const [showFilterTests, setShowFilterTests] = useState(false);

  const accentColor =
    activeProfile.accentColor ?? (activeProfile.bats === 'LHH' ? '#10B981' : '#38BDF8');
  const jerseyNumber =
    activeProfile.jerseyNumber ??
    String(((activeProfile.name.charCodeAt(0) + activeProfile.name.length) % 88) + 2);
  const firstName = activeProfile.name.trim().split(/\s+/)[0] || activeProfile.name;

  return (
    <div className="space-y-2.5">
      {/* Row 1: Source Mode + Active Batter Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Optical input source"
          className="grid grid-cols-3 sm:inline-flex items-center p-1 bg-[#131A22] border border-[#24303F] rounded-xl"
        >
          {(
            [
              ['simulator', 'Sim', 'Simulator', Play],
              ['camera', 'Cam', 'Camera', Camera],
              ['video', 'Clip', 'Slow-Mo', Upload],
            ] as const
          ).map(([mode, shortLabel, longLabel, Icon]) => {
            const active = sourceMode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onChangeSourceMode(mode)}
                className={`min-h-[38px] px-2.5 sm:px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 ${
                  active
                    ? 'bg-[#24303F] text-[#F4F7FA]'
                    : 'text-[#8FA1B3] hover:text-[#F4F7FA]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="sm:hidden">{shortLabel}</span>
                <span className="hidden sm:inline">{longLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Active Kid Switcher Pill */}
        <div className="flex items-center justify-between sm:justify-end gap-1.5">
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#131A22] border border-[#24303F] flex-1 sm:flex-none justify-between">
            <button
              type="button"
              disabled={profilesCount <= 1}
              aria-label="Previous batter"
              onClick={() => onSwitchProfileOffset(-1)}
              className="min-h-[36px] min-w-[34px] rounded-lg hover:bg-[#1A232E] text-[#CBD5E1] disabled:opacity-35 flex items-center justify-center"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 px-1 min-w-0">
              <span
                className="w-6 h-6 rounded-md flex items-center justify-center text-[11px] font-display font-bold text-[#0B0F14] shrink-0"
                style={{ backgroundColor: accentColor }}
              >
                {jerseyNumber}
              </span>
              <span className="text-xs font-semibold text-[#F4F7FA] truncate max-w-[110px]">
                {firstName}
              </span>
              <span className="text-[10px] font-mono-tabular text-[#8FA1B3] hidden sm:inline">
                {activeProfile.bats}
              </span>
            </div>
            <button
              type="button"
              disabled={profilesCount <= 1}
              aria-label="Next batter"
              onClick={() => onSwitchProfileOffset(1)}
              className="min-h-[36px] min-w-[34px] rounded-lg hover:bg-[#1A232E] text-[#CBD5E1] disabled:opacity-35 flex items-center justify-center"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={onCycleAutoRotate}
            title="Cycle Auto-Rotate batter turn interval"
            className={`min-h-[44px] px-2.5 rounded-xl border text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              captureSettings.autoRotateInterval !== 'off'
                ? 'bg-sky-500/15 border-sky-500/50 text-sky-300'
                : 'bg-[#131A22] border-[#24303F] text-[#8FA1B3] hover:text-[#F4F7FA]'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            {ROTATE_LABELS[captureSettings.autoRotateInterval]}
            {captureSettings.autoRotateInterval !== 'off' && (
              <span className="text-[10px] opacity-80">
                ({swingsSinceRotate}/{captureSettings.autoRotateInterval})
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleDerby}
            title="Toggle Home Run Derby mode"
            className={`min-h-[44px] px-2.5 rounded-xl border text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              captureSettings.derbyMode
                ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                : 'bg-[#131A22] border-[#24303F] text-[#8FA1B3] hover:text-[#F4F7FA]'
            }`}
          >
            <Trophy className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Derby</span>
          </button>
        </div>
      </div>

      {/* Row 2: Clean Primary Actions Only */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <button
          type="button"
          onClick={onTogglePause}
          className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            paused
              ? 'bg-emerald-500 text-[#0B0F14] border-emerald-500 hover:bg-emerald-400'
              : 'bg-[#131A22] border-[#24303F] text-[#F4F7FA] hover:bg-[#1A232E]'
          }`}
        >
          {paused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4 text-amber-400" />}
          {paused ? 'Resume' : 'Pause'}
        </button>

        <button
          type="button"
          disabled={!hasSwings}
          onClick={onReplayLast}
          className="min-h-[44px] px-3 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-semibold text-[#F4F7FA] hover:bg-[#1A232E] disabled:opacity-40 flex items-center justify-center gap-1.5 transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5 text-sky-400" />
          Replay Last
        </button>

        <button
          type="button"
          onClick={onToggleMute}
          className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            captureSettings.audioMuted
              ? 'bg-[#131A22] border-[#24303F] text-[#8FA1B3] hover:text-[#F4F7FA]'
              : 'bg-emerald-500/12 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/20'
          }`}
        >
          {captureSettings.audioMuted ? (
            <VolumeX className="w-4 h-4" />
          ) : (
            <Volume2 className="w-4 h-4" />
          )}
          {captureSettings.audioMuted ? 'Muted' : 'Voice On'}
        </button>

        <button
          type="button"
          onClick={onOpenWizard}
          className="min-h-[44px] px-3 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-semibold text-[#F4F7FA] hover:bg-[#1A232E] flex items-center justify-center gap-1.5 transition-colors"
        >
          <Crosshair className="w-3.5 h-3.5 text-amber-400" />
          Calibrate
        </button>

        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={onToggleAdvanced}
          className={`col-span-2 sm:col-span-1 min-h-[44px] px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            advancedOpen
              ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
              : 'bg-[#131A22] border-[#24303F] text-[#CBD5E1] hover:bg-[#1A232E]'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>Settings</span>
          {advancedOpen ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Mode-specific compact Simulator Test Strip */}
      {sourceMode === 'simulator' && (
        <div className="p-3 rounded-xl bg-[#131A22] border border-[#24303F] space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onTriggerSimAction('swing_line_drive')}
              className="min-h-[40px] px-3.5 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 active:scale-[0.98] transition-all whitespace-nowrap"
            >
              Simulate Line Drive
            </button>
            <button
              type="button"
              onClick={() => onTriggerSimAction('swing_fly_ball')}
              className="min-h-[40px] px-3 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#24303F] whitespace-nowrap"
            >
              Fly Ball
            </button>
            <button
              type="button"
              onClick={() => onTriggerSimAction('swing_ground_ball')}
              className="min-h-[40px] px-3 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#24303F] whitespace-nowrap"
            >
              Ground Ball
            </button>
            <button
              type="button"
              onClick={() => setShowFilterTests((v) => !v)}
              className="ml-auto min-h-[36px] px-2.5 rounded-lg text-[11px] font-medium text-[#8FA1B3] hover:text-[#F4F7FA] inline-flex items-center gap-1"
            >
              Test Filters
              {showFilterTests ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          </div>

          {showFilterTests && (
            <div className="pt-2 border-t border-[#24303F]/70 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => onTriggerSimAction('setting_ball')}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-[11px] text-[#CBD5E1] hover:border-[#3B4C63]"
              >
                Set Ball
              </button>
              <button
                type="button"
                onClick={() => onTriggerSimAction('getting_set')}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-[11px] text-[#CBD5E1] hover:border-[#3B4C63]"
              >
                Stance Waggle
              </button>
              <button
                type="button"
                onClick={() => onTriggerSimAction('practice_swing')}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-[11px] text-[#CBD5E1] hover:border-[#3B4C63]"
              >
                Practice Swing
              </button>
            </div>
          )}
        </div>
      )}

      {/* Subtle desktop remote / keyboard shortcut legend */}
      <div className="hidden md:flex items-center justify-center gap-4 text-[10px] font-mono-tabular text-[#64748B] pt-0.5">
        <span><kbd className="px-1 py-0.5 rounded bg-[#131A22] border border-[#24303F] text-[#CBD5E1]">Space</kbd> Pause / Hold</span>
        <span><kbd className="px-1 py-0.5 rounded bg-[#131A22] border border-[#24303F] text-[#CBD5E1]">←/→</kbd> Switch Kid</span>
        <span><kbd className="px-1 py-0.5 rounded bg-[#131A22] border border-[#24303F] text-[#CBD5E1]">R</kbd> Reassign Last</span>
        <span><kbd className="px-1 py-0.5 rounded bg-[#131A22] border border-[#24303F] text-[#CBD5E1]">Del</kbd> Undo Last</span>
      </div>
    </div>
  );
};
