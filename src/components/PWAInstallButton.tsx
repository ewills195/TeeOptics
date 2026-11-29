import React, { useState } from 'react';
import { Download, Smartphone, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="min-h-[44px] px-3.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#F4F7FA] hover:bg-[#1A232E] transition-colors flex items-center gap-1.5 whitespace-nowrap"
      >
        <Download className="w-4 h-4 text-amber-400" />
        Install Android App
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className="min-h-[44px] px-3.5 rounded-xl bg-[#131A22] border border-[#24303F] text-xs font-medium text-[#CBD5E1] hover:bg-[#1A232E] transition-colors flex items-center gap-1.5 whitespace-nowrap"
      >
        <Smartphone className="w-4 h-4 text-amber-400" />
        Install on Phone
      </button>

      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Install TeeOptics on your phone"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-sm rounded-2xl bg-[#131A22] border border-[#24303F] p-6 space-y-4">
            <h3 className="text-base font-semibold text-[#F4F7FA]">
              Install TeeOptics as a Mobile App
            </h3>
            {isIOS ? (
              <p className="text-xs text-[#8FA1B3] leading-relaxed">
                1. Tap the <strong className="text-[#F4F7FA]">Share</strong> icon in Safari.<br />
                2. Select <strong className="text-[#F4F7FA]">Add to Home Screen</strong> for full-screen tripod capture and offline cage use.
              </p>
            ) : (
              <p className="text-xs text-[#8FA1B3] leading-relaxed">
                1. Open this app in <strong className="text-[#F4F7FA]">Chrome for Android</strong>.<br />
                2. Tap the menu (<strong className="text-[#F4F7FA]">⋮</strong>) and choose{' '}
                <strong className="text-[#F4F7FA]">Install app</strong> or{' '}
                <strong className="text-[#F4F7FA]">Add to Home screen</strong>.
              </p>
            )}
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full min-h-[44px] rounded-xl bg-amber-500 text-[#0B0F14] text-sm font-semibold hover:bg-amber-400 transition-colors"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 md:bottom-4 left-4 z-40 flex items-center gap-2 rounded-xl bg-[#1A232E] border border-amber-500/50 px-3 py-2 text-xs font-medium text-amber-300"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Local capture & profiles active</span>
    </div>
  );
};
