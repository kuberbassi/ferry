import React from 'react';
import { ArrowsClockwise, CircleNotch } from '@phosphor-icons/react';
import { BackendAvailability } from '../hooks/useBackendStatus';

interface BackendStatusBadgeProps {
  status: BackendAvailability;
  elapsedSeconds?: number;
  onRetry?: () => void;
  showHint?: boolean;
}

export const BackendStatusBadge: React.FC<BackendStatusBadgeProps> = ({
  status,
  elapsedSeconds = 0,
  onRetry,
  showHint = false,
}) => {
  const pillStyle =
    status === 'online'
      ? 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
      : status === 'unavailable'
        ? 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
        : status === 'reconnecting'
          ? 'bg-amber-500/14 text-amber-800 dark:bg-amber-500/18 dark:text-amber-300'
          : 'bg-[#eef2ff] text-[#3b6ef5] dark:bg-[#232327] dark:text-[#7da3ff]';

  const label =
    status === 'online'
      ? 'Online'
      : status === 'checking'
        ? 'Checking server...'
        : status === 'waking'
          ? elapsedSeconds >= 1
            ? `Waking up server (${elapsedSeconds}s)`
            : 'Waking up server...'
          : status === 'reconnecting'
            ? elapsedSeconds >= 1
              ? `Reconnecting (${elapsedSeconds}s)`
              : 'Reconnecting...'
            : 'Server unavailable';

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div
        role="status"
        aria-live="polite"
        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors ${pillStyle}`}
      >
        {status === 'checking' || status === 'waking' ? (
          <CircleNotch size={12} weight="bold" className="shrink-0 animate-spin" />
        ) : (
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              status === 'online'
                ? 'bg-emerald-500'
                : status === 'reconnecting'
                  ? 'animate-pulse bg-amber-500'
                  : 'bg-rose-500'
            }`}
          />
        )}
        <span className="tabular-nums">{label}</span>

        {status === 'unavailable' && onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="jiggle-tap ml-1 inline-flex cursor-pointer items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-[10.5px] font-semibold text-white transition-colors hover:bg-rose-700 dark:bg-rose-500 dark:hover:bg-rose-400"
          >
            <ArrowsClockwise size={10} weight="bold" />
            Retry
          </button>
        )}
      </div>

      {showHint && status === 'waking' && (
        <p className="max-w-[340px] text-center text-[11.5px] leading-snug text-slate-500 dark:text-zinc-400">
          Free-tier signalling takes ~30-50 s to wake. Select your files anytime; they stay ready.
        </p>
      )}
      {showHint && status === 'unavailable' && (
        <p className="max-w-[340px] text-center text-[11.5px] leading-snug text-slate-500 dark:text-zinc-400">
          Could not reach the signalling server. Your files are safe. Tap Retry when ready.
        </p>
      )}
    </div>
  );
};
