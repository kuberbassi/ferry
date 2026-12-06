import React from 'react';
import { ConnectionMode } from '../lib/protocol';
import { Laptop, Smartphone, Lock, Radio } from 'lucide-react';

export const FerryLogo: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`group inline-flex items-center gap-2.5 select-none ${className}`}>
    {/* Apple App-Icon Squircle containing the custom Ferry mark */}
    <div className="relative flex h-9 w-9 items-center justify-center overflow-hidden rounded-[10px] bg-gradient-to-b from-[#38BDF8] via-[#0071e3] to-[#082870] shadow-[inset_0_1px_1px_rgba(255,255,255,0.6),inset_0_-1px_2px_rgba(0,0,0,0.28),0_4px_14px_rgba(0,113,227,0.35)] ring-1 ring-white/20 ring-inset transition-transform duration-300 group-hover:scale-[1.06]">
      {/* Seamless top radial specular sheen */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 6%, rgba(255,255,255,0.34) 0%, rgba(255,255,255,0.08) 55%, transparent 100%)',
        }}
      />

      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 600 480"
        className="relative h-[26px] w-[30px] translate-y-[0.5px] drop-shadow-[0_1px_2px_rgba(4,22,66,0.28)]"
        role="img"
        aria-label="Ferry icon"
      >
        <g fill="#ffffff">
          {/* Four-point navigation star */}
          <path
            d="M446 18 C454 63 467 76 512 84 C467 92 454 105 446 150 C438 105 425 92 380 84 C425 76 438 63 446 18 Z"
            className="origin-[446px_84px] transition-transform duration-500 group-hover:scale-110"
          />
          {/* Sweeping crescent navigation arc */}
          <path d="M89 358 C56 294 38 198 92 114 C146 32 278 14 398 66 C304 42 210 60 148 130 C96 188 86 276 89 358 Z" />
          {/* Upper bridge & radar fin */}
          <path d="M216 186 C252 172 298 166 336 168 C356 170 368 178 384 198 C350 200 304 206 246 221 C254 205 256 196 216 186 Z" />
          {/* Mid cabin arch */}
          <path d="M106 359 C130 318 154 282 177 258 C185 250 198 245 216 240 C272 225 344 212 398 214 C418 215 430 220 444 231 L475 255 L450 256 L422 237 C382 235 330 242 276 254 C266 257 258 264 250 276 L232 305 C192 319 148 338 106 359 Z" />
          {/* Main hull */}
          <path d="M174 349 C292 296 440 264 579 271 C583 271 584 274 581 277 C548 317 516 356 486 400 C448 400 412 388 368 370 C306 344 242 338 174 349 Z" />
          {/* Sweeping wave */}
          <path d="M13 447 C72 386 134 358 194 362 C252 366 308 400 370 410 C426 420 482 414 534 401 C488 448 432 468 374 462 C314 456 260 412 196 402 C136 392 74 408 13 447 Z" />
        </g>
      </svg>
    </div>

    <span className="text-[18px] font-semibold tracking-[-0.025em] text-[#1d1d1f] dark:text-[#ffffff]">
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
      ? 'TURN Relayed · Encrypted'
      : connected
      ? 'Connected · Encrypted'
      : 'Waiting for Peer';

  return (
    <div className="liquid-glass w-full min-w-0 overflow-hidden rounded-[22px] p-3.5 sm:p-4">
      <div className="flex w-full min-w-0 items-center justify-between gap-2 sm:gap-3">
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center sm:h-11 sm:w-11">
            {!connected && (
              <span className="animate-airdrop-ripple absolute inset-0 rounded-full border border-[#0071e3]/45 dark:border-[#2997ff]/45" />
            )}
            <div
              className={`relative flex h-9 w-9 items-center justify-center rounded-full transition-colors sm:h-11 sm:w-11 ${
                connected
                  ? 'bg-[#0071e3]/15 text-[#0066cc] dark:bg-[#2997ff]/20 dark:text-[#2997ff]'
                  : 'bg-black/[0.05] text-[#7a7a7a] dark:bg-white/[0.08] dark:text-[#cccccc]'
              }`}
            >
              {role === 'sender' ? (
                <Laptop className="h-4 w-4 sm:h-5 sm:w-5" />
              ) : (
                <Smartphone className="h-4 w-4 sm:h-5 sm:w-5" />
              )}
            </div>
          </div>
          <div className="hidden xs:block sm:block">
            <div className="text-[12px] font-semibold tracking-[-0.01em] text-[#1d1d1f] sm:text-[13px] dark:text-white">
              This Device
            </div>
            <div className="text-[10px] text-[#7a7a7a] sm:text-[11px] dark:text-[#cccccc]/70">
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
              strokeWidth="1.75"
              className={
                connected
                  ? 'text-[#0071e3]/30 dark:text-[#2997ff]/30'
                  : 'text-black/[0.08] dark:text-white/[0.12]'
              }
            />
            {connected && (
              <line
                x1="4"
                y1="10"
                x2="116"
                y2="10"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                className={
                  transferring
                    ? 'animate-dash-flow text-[#0071e3] dark:text-[#2997ff]'
                    : 'text-[#34C759] dark:text-[#30D158]'
                }
              />
            )}
          </svg>
          <div className="mt-1 flex items-center justify-center">
            {connected ? (
              <span
                title={
                  connectionMode === 'relayed'
                    ? 'Traffic routed via TURN relay; WebRTC DTLS still encrypts file contents end-to-end.'
                    : 'Direct peer-to-peer WebRTC connection encrypted with DTLS.'
                }
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium sm:px-2.5 sm:text-[11px] ${
                  connectionMode === 'relayed'
                    ? 'bg-[#FF9500]/15 text-[#FF9500]'
                    : 'bg-[#34C759]/15 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                }`}
              >
                <Lock className="h-2.5 w-2.5 shrink-0" />
                {modeLabel}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-black/[0.05] px-2 py-0.5 text-[10px] font-medium text-[#7a7a7a] sm:px-2.5 sm:text-[11px] dark:bg-white/[0.08] dark:text-[#cccccc]">
                <Radio className="h-2.5 w-2.5 shrink-0 animate-pulse text-[#0071e3] dark:text-[#2997ff]" />
                {modeLabel}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          <div className="hidden text-right xs:block sm:block">
            <div className="text-[12px] font-semibold tracking-[-0.01em] text-[#1d1d1f] sm:text-[13px] dark:text-white">
              {role === 'sender' ? 'Recipient' : 'Sender'}
            </div>
            <div className="text-[10px] text-[#7a7a7a] sm:text-[11px] dark:text-[#cccccc]/70">
              {connected ? 'Connected' : 'Pending'}
            </div>
          </div>
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-all sm:h-11 sm:w-11 ${
              connected
                ? 'bg-[#34C759]/15 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                : 'border border-dashed border-black/15 bg-black/[0.03] text-[#AEAEB2] dark:border-white/20 dark:bg-white/[0.04]'
            }`}
          >
            {role === 'sender' ? (
              <Smartphone className="h-4 w-4 sm:h-5 sm:w-5" />
            ) : (
              <Laptop className="h-4 w-4 sm:h-5 sm:w-5" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
