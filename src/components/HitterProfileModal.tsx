import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type {
  AgeDivision,
  BallType,
  Handedness,
  PlayerProfile,
  ProfileHandedness,
} from '../types/baseball';
import {
  DEFAULT_TARGET_LAUNCH_ANGLE,
  PROFILE_ACCENT_COLORS,
} from '../store/storage';
import { BALL_TYPE_PRESETS } from '../engine/physics';

export interface HitterProfileDraft {
  name: string;
  nickname?: string;
  jerseyNumber: string;
  accentColor: string;
  handedness: ProfileHandedness;
  bats: Handedness;
  ballType: BallType;
  ageDivision: AgeDivision;
  batSpec?: { lengthIn: number; weightOz: number };
  batSpecLabel?: string;
  targetLaunchAngle: { min: number; max: number };
}

interface HitterProfileModalProps {
  open: boolean;
  initialProfile?: PlayerProfile | null;
  suggestedColorIndex?: number;
  suggestedJerseyNumber?: string;
  onClose: () => void;
  onSave: (draft: HitterProfileDraft, editingProfileId?: string) => void;
}

const AGE_DIVISIONS: AgeDivision[] = ['6U', '8U', '10U', '12U', '14U+'];
const BALL_OPTIONS: BallType[] = ['baseball', 'softball_11', 'softball_12'];

export const HitterProfileModal: React.FC<HitterProfileModalProps> = ({
  open,
  initialProfile = null,
  suggestedColorIndex = 0,
  suggestedJerseyNumber = '1',
  onClose,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [nickname, setNickname] = useState('');
  const [jerseyNumber, setJerseyNumber] = useState('1');
  const [accentColor, setAccentColor] = useState<string>(PROFILE_ACCENT_COLORS[0]);
  const [handedness, setHandedness] = useState<ProfileHandedness>('R');
  const [ballType, setBallType] = useState<BallType>('baseball');
  const [ageDivision, setAgeDivision] = useState<AgeDivision>('10U');
  const [batLength, setBatLength] = useState('');
  const [batWeight, setBatWeight] = useState('');
  const [laMin, setLaMin] = useState(String(DEFAULT_TARGET_LAUNCH_ANGLE.min));
  const [laMax, setLaMax] = useState(String(DEFAULT_TARGET_LAUNCH_ANGLE.max));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (initialProfile) {
      setName(initialProfile.name);
      setNickname(initialProfile.nickname ?? '');
      setJerseyNumber(initialProfile.jerseyNumber);
      setAccentColor(initialProfile.accentColor);
      setHandedness(initialProfile.handedness);
      setBallType(initialProfile.ballType);
      setAgeDivision(initialProfile.ageDivision);
      setBatLength(initialProfile.batSpec?.lengthIn ? String(initialProfile.batSpec.lengthIn) : '');
      setBatWeight(initialProfile.batSpec?.weightOz ? String(initialProfile.batSpec.weightOz) : '');
      setLaMin(String(initialProfile.targetLaunchAngle.min));
      setLaMax(String(initialProfile.targetLaunchAngle.max));
    } else {
      setName('');
      setNickname('');
      setJerseyNumber(suggestedJerseyNumber);
      setAccentColor(PROFILE_ACCENT_COLORS[suggestedColorIndex % PROFILE_ACCENT_COLORS.length]);
      setHandedness('R');
      setBallType('baseball');
      setAgeDivision('10U');
      setBatLength('');
      setBatWeight('');
      setLaMin(String(DEFAULT_TARGET_LAUNCH_ANGLE.min));
      setLaMax(String(DEFAULT_TARGET_LAUNCH_ANGLE.max));
    }
    setError(null);
  }, [open, initialProfile, suggestedColorIndex, suggestedJerseyNumber]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      setError('Enter a name (at least 2 characters).');
      return;
    }
    const cleanJersey = jerseyNumber.trim() || '0';
    const parsedMin = Number(laMin);
    const parsedMax = Number(laMax);
    const targetLaunchAngle =
      Number.isFinite(parsedMin) && Number.isFinite(parsedMax) && parsedMin < parsedMax
        ? { min: parsedMin, max: parsedMax }
        : { ...DEFAULT_TARGET_LAUNCH_ANGLE };

    const lengthNum = Number(batLength);
    const weightNum = Number(batWeight);
    const hasBatSpec =
      batLength.trim() !== '' &&
      batWeight.trim() !== '' &&
      Number.isFinite(lengthNum) &&
      Number.isFinite(weightNum) &&
      lengthNum > 0 &&
      weightNum > 0;

    const activeBats: Handedness =
      handedness === 'L'
        ? 'LHH'
        : handedness === 'R'
          ? 'RHH'
          : initialProfile?.bats ?? 'RHH';

    onSave(
      {
        name: trimmedName,
        nickname: nickname.trim() || undefined,
        jerseyNumber: cleanJersey,
        accentColor,
        handedness,
        bats: activeBats,
        ballType,
        ageDivision,
        batSpec: hasBatSpec ? { lengthIn: lengthNum, weightOz: weightNum } : undefined,
        batSpecLabel: hasBatSpec ? `${lengthNum}" / ${weightNum} oz` : initialProfile?.batSpecLabel,
        targetLaunchAngle,
      },
      initialProfile?.id,
    );
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={initialProfile ? 'Edit Hitter Profile' : 'Add Hitter Profile'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg max-h-[92dvh] overflow-y-auto rounded-2xl bg-[#131A22] border border-[#24303F] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#24303F]">
          <div className="flex items-center gap-3">
            <span
              className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-mono-tabular font-bold text-[#0B0F14] shrink-0"
              style={{ backgroundColor: accentColor }}
            >
              #{jerseyNumber.trim() || '?'}
            </span>
            <div>
              <h2 className="text-base font-semibold text-[#F4F7FA]">
                {initialProfile ? 'Edit Hitter' : 'Add Hitter'}
              </h2>
              <p className="text-xs text-[#8FA1B3]">
                Fast setup — gear & ball physics sync automatically.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close hitter modal"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[#8FA1B3] hover:text-[#F4F7FA] hover:bg-[#0B0F14]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-5 space-y-4">
          {error && (
            <p role="alert" className="text-xs font-medium text-rose-400">
              {error}
            </p>
          )}

          {/* Row 1: Name + Jersey # */}
          <div className="grid grid-cols-[1fr_92px] gap-3">
            <div>
              <label htmlFor="hitter-name" className="block text-xs text-[#8FA1B3] mb-1">
                Name *
              </label>
              <input
                id="hitter-name"
                type="text"
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Sam Rivera"
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-sm text-[#F4F7FA] focus:outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label htmlFor="hitter-jersey" className="block text-xs text-[#8FA1B3] mb-1">
                Jersey #
              </label>
              <input
                id="hitter-jersey"
                type="text"
                maxLength={3}
                value={jerseyNumber}
                onChange={(e) => setJerseyNumber(e.target.value.replace(/[^0-9A-Za-z]/g, ''))}
                placeholder="12"
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] text-sm font-mono-tabular text-[#F4F7FA] text-center focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          {/* Row 2: Accent Color Swatches */}
          <div>
            <span className="block text-xs text-[#8FA1B3] mb-1.5">Jersey & Pill Color</span>
            <div className="flex flex-wrap gap-2">
              {PROFILE_ACCENT_COLORS.map((swatch) => {
                const selected = accentColor === swatch;
                return (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`Select color ${swatch}`}
                    aria-pressed={selected}
                    onClick={() => setAccentColor(swatch)}
                    className={`w-9 h-9 rounded-full transition-transform ${
                      selected
                        ? 'ring-2 ring-white ring-offset-2 ring-offset-[#131A22] scale-110'
                        : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: swatch }}
                  />
                );
              })}
            </div>
          </div>

          {/* Row 3: Handedness Segmented Buttons */}
          <div>
            <span className="block text-xs text-[#8FA1B3] mb-1.5">Handedness</span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['R', 'Right (R)'],
                  ['L', 'Left (L)'],
                  ['S', 'Switch (S)'],
                ] as const
              ).map(([code, label]) => (
                <button
                  key={code}
                  type="button"
                  aria-pressed={handedness === code}
                  onClick={() => setHandedness(code)}
                  className={`min-h-[42px] rounded-xl text-xs font-semibold border transition-colors ${
                    handedness === code
                      ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                      : 'bg-[#0B0F14] border-[#24303F] text-[#CBD5E1] hover:bg-[#1A232E]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Row 4: Ball Type Segmented Buttons */}
          <div>
            <span className="block text-xs text-[#8FA1B3] mb-1.5">
              Ball Type (auto-sets diameter, mass & optic color gate)
            </span>
            <div className="grid grid-cols-3 gap-2">
              {BALL_OPTIONS.map((bt) => {
                const preset = BALL_TYPE_PRESETS[bt];
                const isYellow = preset.ballColorMode === 'yellow';
                return (
                  <button
                    key={bt}
                    type="button"
                    aria-pressed={ballType === bt}
                    onClick={() => setBallType(bt)}
                    className={`min-h-[46px] px-2 rounded-xl text-xs font-semibold border transition-colors flex flex-col items-center justify-center gap-0.5 ${
                      ballType === bt
                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-200'
                        : 'bg-[#0B0F14] border-[#24303F] text-[#CBD5E1] hover:bg-[#1A232E]'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <span
                        className="w-2.5 h-2.5 rounded-full border border-black/30 shrink-0"
                        style={{ backgroundColor: isYellow ? '#EFFE16' : '#F8FAFC' }}
                      />
                      {preset.shortLabel}
                    </span>
                    <span className="text-[10px] font-mono-tabular font-normal text-[#8FA1B3]">
                      {(preset.diameterM * 1000).toFixed(1)} mm
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 5: Age Division */}
          <div>
            <span className="block text-xs text-[#8FA1B3] mb-1.5">Age Division</span>
            <div className="grid grid-cols-5 gap-1.5">
              {AGE_DIVISIONS.map((div) => (
                <button
                  key={div}
                  type="button"
                  aria-pressed={ageDivision === div}
                  onClick={() => setAgeDivision(div)}
                  className={`min-h-[40px] rounded-xl text-xs font-mono-tabular font-semibold border transition-colors ${
                    ageDivision === div
                      ? 'bg-[#24303F] border-sky-400 text-[#F4F7FA]'
                      : 'bg-[#0B0F14] border-[#24303F] text-[#8FA1B3] hover:text-[#F4F7FA]'
                  }`}
                >
                  {div}
                </button>
              ))}
            </div>
          </div>

          {/* Optional Compact Details */}
          <div className="pt-2 border-t border-[#24303F]/70 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div>
              <label htmlFor="hitter-nickname" className="block text-[11px] text-[#8FA1B3] mb-1">
                Nickname (opt)
              </label>
              <input
                id="hitter-nickname"
                type="text"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="Sam"
                className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs text-[#F4F7FA]"
              />
            </div>
            <div>
              <label htmlFor="hitter-bat-len" className="block text-[11px] text-[#8FA1B3] mb-1">
                Bat (in)
              </label>
              <input
                id="hitter-bat-len"
                type="number"
                step="0.5"
                min="22"
                max="36"
                value={batLength}
                onChange={(e) => setBatLength(e.target.value)}
                placeholder="30"
                className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-mono-tabular text-[#F4F7FA]"
              />
            </div>
            <div>
              <label htmlFor="hitter-bat-wt" className="block text-[11px] text-[#8FA1B3] mb-1">
                Weight (oz)
              </label>
              <input
                id="hitter-bat-wt"
                type="number"
                step="0.5"
                min="12"
                max="35"
                value={batWeight}
                onChange={(e) => setBatWeight(e.target.value)}
                placeholder="20"
                className="w-full min-h-[38px] px-2.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-mono-tabular text-[#F4F7FA]"
              />
            </div>
            <div>
              <span className="block text-[11px] text-[#8FA1B3] mb-1">Target LA (°)</span>
              <div className="flex items-center gap-1">
                <input
                  aria-label="Target launch angle min"
                  type="number"
                  min="-10"
                  max="40"
                  value={laMin}
                  onChange={(e) => setLaMin(e.target.value)}
                  className="w-full min-h-[38px] px-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-mono-tabular text-center text-[#F4F7FA]"
                />
                <span className="text-[#8FA1B3] text-xs">–</span>
                <input
                  aria-label="Target launch angle max"
                  type="number"
                  min="0"
                  max="60"
                  value={laMax}
                  onChange={(e) => setLaMax(e.target.value)}
                  className="w-full min-h-[38px] px-1.5 rounded-lg bg-[#0B0F14] border border-[#24303F] text-xs font-mono-tabular text-center text-[#F4F7FA]"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl bg-[#0B0F14] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[44px] px-5 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-bold hover:bg-amber-400 transition-colors"
            >
              {initialProfile ? 'Save Changes' : 'Add Hitter'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
