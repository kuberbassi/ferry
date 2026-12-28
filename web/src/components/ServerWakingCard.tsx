import React from 'react';
import { ArrowsClockwise, CircleNotch, CloudSlash, File } from '@phosphor-icons/react';
import { BackendAvailability } from '../hooks/useBackendStatus';
import { FerryMark } from './FerryLogo';
import { BackendStatusBadge } from './BackendStatusBadge';
import { formatBytes } from '../lib/protocol';

interface ServerWakingCardProps {
  status: BackendAvailability;
  elapsedSeconds: number;
  onRetry: () => void;
  preservedFileCount?: number;
  preservedTotalBytes?: number;
  shareLoading?: boolean;
}

export const ServerWakingCard: React.FC<ServerWakingCardProps> = ({
  status,
  elapsedSeconds,
  onRetry,
  preservedFileCount = 0,
  preservedTotalBytes = 0,
  shareLoading = false,
}) => {
  const isUnavailable = status === 'unavailable';

  const heading =
    status === 'checking'
      ? 'Connecting to Ferry'
      : status === 'waking'
        ? 'Waking up server'
        : status === 'reconnecting'
          ? 'Reconnecting'
          : 'Server unavailable';

  const description =
    status === 'checking'
      ? 'Checking the signalling server before opening transfers.'
      : status === 'waking'
        ? 'The signalling server is starting up. This usually takes 15-30 seconds on free hosting.'
        : status === 'reconnecting'
          ? 'Lost contact with signalling. Retrying automatically in the background.'
          : 'Could not reach the signalling server right now. Check your connection and try again.';

  return (
    <div
      role="status"
      aria-live="polite"
      className="ferry-card animate-pop-in w-full max-w-[460px] overflow-hidden rounded-[28px] text-center"
    >
      <div className="px-6 pb-8 pt-10 sm:px-8">
        {/* Soft themed breathing emblem */}
        <div className="relative mx-auto mb-6 flex h-20 w-20 items-center justify-center">
          {!isUnavailable && (
            <>
              <span className="animate-airdrop-ripple absolute inset-0 rounded-full border border-[#3b6ef5]/35 dark:border-[#6b95ff]/35" />
              <span
                className="animate-airdrop-ripple absolute inset-2 rounded-full border border-[#36d7f4]/35 dark:border-[#36d7f4]/30"
                style={{ animationDelay: '1.1s' }}
              />
            </>
          )}
          <div
            className={`relative flex h-16 w-16 items-center justify-center rounded-[20px] shadow-sm transition-colors ${
              isUnavailable
                ? 'bg-rose-500/10 ring-1 ring-rose-500/20'
                : 'bg-[#f1f5ff] ring-1 ring-[#3b6ef5]/15 dark:bg-[#222227] dark:ring-white/10'
            }`}
          >
            <FerryMark
              className={`h-9 w-10 ${isUnavailable ? 'opacity-55 grayscale' : ''}`}
            />
          </div>
        </div>

        <h1 className="font-display text-[28px] font-bold leading-[1.1] tracking-[-0.03em] text-slate-900 sm:text-[31px] dark:text-white">
          {heading}
        </h1>
        <p className="mx-auto mt-2 max-w-[330px] text-[14px] leading-relaxed text-slate-500 dark:text-zinc-400">
          {description}
        </p>

        {/* Unobtrusive indeterminate gradient beam (never fake percentage progress) */}
        {!isUnavailable && (
          <div
            className="mx-auto mt-6 h-1.5 w-48 overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.08]"
            aria-hidden="true"
          >
            <div className="ferry-indeterminate-bar h-full w-2/5 rounded-full" />
          </div>
        )}

        <div className="mt-5 flex justify-center">
          <BackendStatusBadge
            status={status}
            elapsedSeconds={elapsedSeconds}
            onRetry={onRetry}
          />
        </div>

        {preservedFileCount > 0 ? (
          <div className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-[12px] font-medium text-slate-700 dark:bg-[#232327] dark:text-zinc-200">
            <File size={13} weight="duotone" className="text-[#3b6ef5] dark:text-[#6b95ff]" />
            <span className="tabular-nums">
              {preservedFileCount} {preservedFileCount === 1 ? 'file' : 'files'} kept ready (
              {formatBytes(preservedTotalBytes)})
            </span>
          </div>
        ) : shareLoading ? (
          <div className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[#eef2ff] px-3 py-1 text-[12px] font-medium text-[#3b6ef5] dark:bg-[#232327] dark:text-[#6b95ff]">
            <CircleNotch size={13} className="animate-spin shrink-0" />
            <span>Receiving shared file...</span>
          </div>
        ) : null}

        {isUnavailable && (
          <button
            type="button"
            onClick={onRetry}
            className="btn-primary jiggle-hover jiggle-tap mt-6 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-full py-3 text-[15px] font-semibold"
          >
            <ArrowsClockwise size={17} weight="bold" />
            Try again
          </button>
        )}
      </div>

      <div className="ferry-card-well flex items-center justify-center gap-2 border-t border-slate-200/70 px-6 py-3.5 text-[12px] font-medium text-slate-600 dark:border-white/[0.06] dark:text-zinc-300">
        <CloudSlash size={15} weight="duotone" className="shrink-0 text-[#3b6ef5] dark:text-[#7da3ff]" />
        <span>Peer-to-peer WebRTC | zero cloud storage</span>
      </div>
    </div>
  );
};
