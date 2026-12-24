import React from 'react';
import {
  Desktop,
  DeviceMobile,
  LockSimple,
  Broadcast,
} from '@phosphor-icons/react';
import { ConnectionMode } from '../lib/protocol';

export const FerryMark: React.FC<{ className?: string }> = ({ className = 'h-8 w-9' }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 600 500"
    className={className}
    role="img"
    aria-label="Ferry logo mark"
  >
    <defs>
      <linearGradient id="ferryMarkUpper" x1="95" y1="100" x2="510" y2="300" gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="#36D7F4" />
        <stop offset=".48" stopColor="#258BFA" />
        <stop offset="1" stopColor="#08CFE5" />
      </linearGradient>
      <linearGradient id="ferryMarkLower" x1="100" y1="260" x2="425" y2="455" gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="#35D4F2" />
        <stop offset=".5" stopColor="#648BFA" />
        <stop offset="1" stopColor="#A56AF4" />
      </linearGradient>
    </defs>
    <path
      fill="url(#ferryMarkUpper)"
      d="M 92 438 C 107 365, 117 291, 147 221 C 181 142, 244 101, 322 101 H 507 C 516 101, 520 108, 516 116 C 497 157, 478 186, 453 204 C 431 220, 404 225, 368 225 H 279 C 225 225, 184 250, 154 294 C 127 334, 109 391, 92 438 Z"
    />
    <path
      fill="url(#ferryMarkLower)"
      d="M 92 438 C 111 365, 135 315, 171 283 C 201 257, 237 246, 280 246 H 433 C 442 246, 446 253, 441 262 C 424 296, 405 322, 382 339 C 361 355, 337 360, 307 360 H 260 C 214 360, 176 379, 143 411 C 124 429, 107 450, 91 474 C 85 483, 76 478, 79 467 C 82 456, 87 446, 92 438 Z"
    />
  </svg>
);

export const FerryLogo: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`jiggle-icon-hover group inline-flex items-center gap-2 select-none ${className}`}>
    <FerryMark className="jiggle-target h-7 w-8 shrink-0" />
    <span className="font-display text-[20px] font-bold tracking-[-0.035em] text-slate-900 dark:text-white">
      Ferry
    </span>
  </div>
);

interface PeerLinkVisualizerProps {
  connected: boolean;
  transferring: boolean;
  connectionMode: ConnectionMode;
  role: 'sender' | 'recipient';
}

export const PeerLinkVisualizer: React.FC<PeerLinkVisualizerProps> = ({
  connected,
  transferring,
  connectionMode,
  role,
}) => {
  const modeLabel =
    connectionMode === 'direct'
      ? 'Direct P2P · Encrypted'
      : connectionMode === 'relayed'
      ? 'Relayed (TURN) · Encrypted'
      : connected
      ? 'Connected · Encrypted'
      : 'Waiting for peer';

  return (
    <div className="frosted-card jiggle-soft-hover w-full min-w-0 overflow-hidden rounded-[24px] p-4">
      <div className="flex w-full min-w-0 items-center justify-between gap-2 sm:gap-3">
        <div className="flex items-center gap-2.5 sm:gap-3">
          <div className="relative flex h-10 w-10 shrink-0 items-center justify-center sm:h-11 sm:w-11">
            {!connected && (
              <span className="animate-airdrop-ripple absolute inset-0 rounded-full border border-[#258bfa]/45 dark:border-[#36d7f4]/45" />
            )}
            <div
              className={`jiggle-hover relative flex h-10 w-10 items-center justify-center rounded-2xl transition-colors sm:h-11 sm:w-11 ${
                connected
                  ? 'bg-[#258bfa]/15 text-[#1d6df2] dark:bg-[#36d7f4]/18 dark:text-[#36d7f4]'
                  : 'bg-slate-900/[0.06] text-slate-500 dark:bg-white/[0.09] dark:text-slate-300'
              }`}
            >
              {role === 'sender' ? (
                <Desktop size={20} weight="duotone" />
              ) : (
                <DeviceMobile size={20} weight="duotone" />
              )}
            </div>
          </div>
          <div className="hidden xs:block sm:block">
            <div className="text-[13px] font-semibold text-slate-900 dark:text-white">
              This device
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {role === 'sender' ? 'Sender' : 'Recipient'}
            </div>
          </div>
        </div>

        <div className="relative min-w-0 flex-1 px-1 sm:px-2">
          <svg className="h-5 w-full overflow-visible" viewBox="0 0 120 20" preserveAspectRatio="none">
            <line
              x1="4"
              y1="10"
              x2="116"
              y2="10"
              stroke="currentColor"
              strokeWidth="2"
              className={
                connected
                  ? 'text-[#258bfa]/30 dark:text-[#36d7f4]/30'
                  : 'text-slate-400/35 dark:text-slate-500/35'
              }
            />
            {connected && (
              <line
                x1="4"
                y1="10"
                x2="116"
                y2="10"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                className={
                  transferring
                    ? 'animate-dash-flow text-[#258bfa] dark:text-[#36d7f4]'
                    : 'text-[#0d8a4b] dark:text-[#34d399]'
                }
              />
            )}
          </svg>
          <div className="mt-1 flex items-center justify-center">
            {connected ? (
              <span
                title={
                  connectionMode === 'relayed'
                    ? 'Packets forwarded via TURN relay (no storage); WebRTC DTLS encrypts file contents.'
                    : 'Direct peer-to-peer WebRTC connection encrypted with DTLS.'
                }
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  connectionMode === 'relayed'
                    ? 'bg-amber-500/15 text-amber-800 dark:bg-amber-400/18 dark:text-amber-300'
                    : 'bg-emerald-500/15 text-emerald-800 dark:bg-emerald-400/18 dark:text-emerald-300'
                }`}
              >
                <LockSimple size={11} weight="bold" className="shrink-0" />
                {modeLabel}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-slate-900/[0.06] px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-white/[0.1] dark:text-slate-300">
                <Broadcast size={12} weight="bold" className="shrink-0 animate-pulse text-[#258bfa] dark:text-[#36d7f4]" />
                {modeLabel}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3">
          <div className="hidden text-right xs:block sm:block">
            <div className="text-[13px] font-semibold text-slate-900 dark:text-white">
              {role === 'sender' ? 'Recipient' : 'Sender'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {connected ? 'Connected' : 'Pending'}
            </div>
          </div>
          <div
            className={`jiggle-hover flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl transition-all sm:h-11 sm:w-11 ${
              connected
                ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/18 dark:text-emerald-300'
                : 'border border-dashed border-slate-400/45 bg-slate-900/[0.03] text-slate-400 dark:border-white/20 dark:bg-white/[0.04]'
            }`}
          >
            {role === 'sender' ? (
              <DeviceMobile size={20} weight="duotone" />
            ) : (
              <Desktop size={20} weight="duotone" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
