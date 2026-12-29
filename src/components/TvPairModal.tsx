import React, { useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Tv,
  Wifi,
  X,
} from 'lucide-react';
import type {
  TvConnectionState,
  TvPrivacySettings,
  TvSyncDiagnostics,
} from '../types/baseball';
import { formatPairingCodeInput, normalizePairingCode } from '../engine/tvSync';

interface TvPairModalProps {
  open: boolean;
  onClose: () => void;
  connState: TvConnectionState;
  connDetail: string;
  activeCode: string | null;
  diagnostics: TvSyncDiagnostics;
  transferProgress: number | null;
  privacy: TvPrivacySettings;
  hasLatestClip: boolean;
  onChangePrivacy: (next: TvPrivacySettings) => void;
  onConnect: (code: string) => void;
  onDisconnect: () => void;
  onResendLatest: () => void;
  onClearTv: () => void;
}

export const TvPairModal: React.FC<TvPairModalProps> = ({
  open,
  onClose,
  connState,
  connDetail,
  activeCode,
  diagnostics,
  transferProgress,
  privacy,
  hasLatestClip,
  onChangePrivacy,
  onConnect,
  onDisconnect,
  onResendLatest,
  onClearTv,
}) => {
  const [inputCode, setInputCode] = useState<string>(activeCode ?? '');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  if (!open) return null;

  const tvUrl = (() => {
    if (typeof window === 'undefined') return '?mode=tv';
    const url = new URL(window.location.href);
    url.search = '?mode=tv';
    url.hash = '';
    return url.toString();
  })();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const valid = normalizePairingCode(inputCode);
    if (!valid) {
      setValidationError('Enter the 8-character code displayed on your Fire TV (e.g., K7M4-9P2X).');
      return;
    }
    setValidationError(null);
    onConnect(valid);
  };

  const handleCopyTvUrl = async () => {
    try {
      await navigator.clipboard.writeText(tvUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const transportBadge =
    diagnostics.transport === 'webrtc-lan'
      ? 'Direct LAN Wi-Fi · E2EE'
      : diagnostics.transport === 'local-tab'
        ? 'Local Tab Link'
        : diagnostics.transport === 'webrtc-direct'
          ? 'Direct WebRTC · E2EE'
          : 'Not Connected';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pair Fire TV Display"
      className="fixed inset-0 z-50 bg-[#070A0E]/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="w-full max-w-lg rounded-2xl bg-[#111720] border border-[#24303F] shadow-2xl overflow-hidden my-auto">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#24303F] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center">
              <Tv className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F4F7FA] leading-tight">
                Fire TV Live Sync
              </h2>
              <p className="text-xs text-[#8FA1B3]">
                Insignia F50 / Amazon Silk · Direct Wi-Fi P2P
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close TV pairing dialog"
            className="min-h-[38px] min-w-[38px] rounded-lg bg-[#1A232E] border border-[#24303F] text-[#CBD5E1] hover:text-[#F4F7FA] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Status Card */}
          <div className="p-3.5 rounded-xl bg-[#0B0F14] border border-[#24303F] space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span
                className={`font-mono-tabular font-semibold ${
                  connState === 'paired'
                    ? 'text-emerald-400'
                    : connState === 'error'
                      ? 'text-rose-300'
                      : connState === 'connecting' || connState === 'waiting'
                        ? 'text-amber-300'
                        : 'text-[#8FA1B3]'
                }`}
              >
                {connState === 'paired'
                  ? '● TV PAIRED & LIVE'
                  : connState === 'connecting'
                    ? '◌ CONNECTING…'
                    : connState === 'error'
                      ? '▲ CONNECTION ERROR'
                      : '○ NOT PAIRED'}
              </span>
              {connState === 'paired' && (
                <span className="font-mono-tabular text-[#8FA1B3]">{transportBadge}</span>
              )}
            </div>
            <p className="text-xs text-[#8FA1B3]">
              {activeCode && connState === 'paired'
                ? `Locked 1-to-1 to room ${activeCode}.`
                : connDetail}
            </p>
            {transferProgress !== null && (
              <div className="space-y-1 pt-1">
                <div className="flex justify-between text-[11px] font-mono-tabular text-amber-300">
                  <span>Sending clip frames…</span>
                  <span>{Math.round(transferProgress * 100)}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-[#131A22] overflow-hidden">
                  <div
                    className="h-full bg-amber-500 transition-all duration-100"
                    style={{ width: `${Math.round(transferProgress * 100)}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Pairing Form or Paired Controls */}
          {connState === 'paired' ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!hasLatestClip}
                onClick={onResendLatest}
                className="flex-1 min-h-[42px] px-3.5 rounded-xl bg-amber-500 text-[#0B0F14] text-xs font-semibold hover:bg-amber-400 disabled:opacity-40 flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Resend Latest Swing
              </button>
              <button
                type="button"
                onClick={onClearTv}
                className="min-h-[42px] px-3.5 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#24303F] flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear TV Screen
              </button>
              <button
                type="button"
                onClick={onDisconnect}
                className="min-h-[42px] px-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
              >
                Disconnect
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label
                  htmlFor="tv-pair-code-input"
                  className="block text-xs font-medium text-[#CBD5E1] mb-1.5"
                >
                  Pairing Code from Fire TV
                </label>
                <input
                  id="tv-pair-code-input"
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  placeholder="XXXX-XXXX"
                  value={inputCode}
                  onChange={(e) => {
                    setInputCode(formatPairingCodeInput(e.target.value));
                    if (validationError) setValidationError(null);
                  }}
                  className="w-full min-h-[48px] px-4 rounded-xl bg-[#0B0F14] border border-[#24303F] text-center text-xl font-mono-tabular font-bold tracking-[0.2em] text-[#F4F7FA] focus:outline-none focus:border-amber-500"
                />
                {validationError && (
                  <p className="text-xs text-rose-300 mt-1.5">{validationError}</p>
                )}
              </div>

              <div className="flex gap-2">
                <button
                  type="submit"
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold hover:bg-amber-400 transition-colors"
                >
                  {connState === 'connecting' ? 'Reconnect' : 'Connect to Fire TV'}
                </button>
                {(connState === 'connecting' || connState === 'waiting') && (
                  <button
                    type="button"
                    onClick={onDisconnect}
                    className="min-h-[44px] px-3.5 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#24303F]"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          )}

          {/* Privacy Controls */}
          <div className="space-y-2 pt-2 border-t border-[#24303F]">
            <div className="text-xs font-semibold text-[#F4F7FA] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              TV Privacy Controls
            </div>

            <label className="flex items-center justify-between gap-3 min-h-[42px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] cursor-pointer">
              <span className="text-xs text-[#CBD5E1]">Mask player name on TV (initials only)</span>
              <input
                type="checkbox"
                checked={privacy.maskPlayerName}
                onChange={(e) =>
                  onChangePrivacy({ ...privacy, maskPlayerName: e.target.checked })
                }
                className="w-4 h-4 accent-amber-500 rounded"
              />
            </label>

            <label className="flex items-center justify-between gap-3 min-h-[42px] px-3 rounded-xl bg-[#0B0F14] border border-[#24303F] cursor-pointer">
              <span className="text-xs text-[#CBD5E1]">Send slow-motion video frames to TV</span>
              <input
                type="checkbox"
                checked={privacy.includeVideoFrames}
                onChange={(e) =>
                  onChangePrivacy({ ...privacy, includeVideoFrames: e.target.checked })
                }
                className="w-4 h-4 accent-amber-500 rounded"
              />
            </label>
          </div>

          {/* Open / Copy TV Receiver URL */}
          <div className="space-y-2 pt-2 border-t border-[#24303F]">
            <div className="text-xs text-[#8FA1B3]">Open the receiver page on your Fire TV (Amazon Silk) or in a second tab to test:</div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleCopyTvUrl()}
                className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#24303F] flex items-center justify-center gap-1.5"
              >
                {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedLink ? 'Copied TV Link' : 'Copy TV Link'}
              </button>
              <a
                href={tvUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#1A232E] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#24303F] flex items-center justify-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open TV in New Tab
              </a>
            </div>
          </div>

          {/* Privacy Architecture Summary */}
          <div className="p-3 rounded-xl bg-[#0B0F14]/80 border border-[#24303F]/80 space-y-1.5 text-[11px] text-[#8FA1B3] leading-relaxed">
            <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              How your videos stay private on public GitHub Pages
            </div>
            <ul className="space-y-1 pl-4 list-disc">
              <li>GitHub Pages only serves static app code — zero video or player data is ever uploaded.</li>
              <li>Pairing uses an 8-character ephemeral code (<span className="font-mono-tabular text-[#CBD5E1]">PBKDF2 + AES-256-GCM</span>) in the URL fragment (<span className="font-mono-tabular text-[#CBD5E1]">#pair=</span>), never sent in HTTP requests.</li>
              <li>No TURN relay is configured: swing frames stream directly phone ↔ TV over DTLS-encrypted Wi-Fi (<span className="font-mono-tabular text-[#CBD5E1]">1-to-1 lock</span>).</li>
              <li>The TV stores clips in volatile RAM only — closing or tapping Disconnect &amp; Wipe clears everything immediately.</li>
            </ul>
            <div className="flex items-center gap-1.5 pt-1 text-[#64748B]">
              <Wifi className="w-3 h-3 shrink-0" />
              <span>Tip: Both devices must share the same Wi-Fi without guest client isolation.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
