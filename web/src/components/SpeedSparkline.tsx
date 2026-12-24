import React, { useState } from 'react';
import { CaretDown, CaretUp } from '@phosphor-icons/react';
import { formatBytes, formatEta, formatSpeed, TransferDiagnostics } from '../lib/protocol';

interface SpeedSparklineProps {
  speedBps: number;
  etaBps?: number;
  peerHealth?: 'active' | 'buffering' | 'stalled';
  peerLabel?: string;
  history: number[];
  transferredBytes: number;
  totalBytes: number;
  label?: string;
  diagnostics?: TransferDiagnostics;
  currentFileName?: string;
  fileIndex?: number;
  fileCount?: number;
}

export const SpeedSparkline: React.FC<SpeedSparklineProps> = ({
  speedBps,
  etaBps,
  peerHealth = 'active',
  peerLabel = 'Peer',
  history,
  transferredBytes,
  totalBytes,
  label = 'Transferring',
  diagnostics,
  currentFileName,
  fileIndex,
  fileCount,
}) => {
  const [showDiag, setShowDiag] = useState(false);

  const safeSpeed = Number.isFinite(speedBps) && speedBps > 0 ? speedBps : 0;
  const safeEtaSpeed = Number.isFinite(etaBps) && (etaBps ?? 0) > 0 ? (etaBps as number) : safeSpeed;
  const safeTransferred =
    Number.isFinite(transferredBytes) && transferredBytes > 0 ? transferredBytes : 0;
  const safeTotal = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0;
  const remaining = Math.max(0, safeTotal - safeTransferred);
  const pct = safeTotal > 0 ? Math.min(100, (safeTransferred / safeTotal) * 100) : 0;
  const pctLabel = Math.round(pct);

  const cleanHistory = history.filter((v) => Number.isFinite(v) && v >= 0);
  const points = cleanHistory.length > 1 ? cleanHistory : [0, safeSpeed];
  const maxVal = Math.max(...points, 1024);
  const width = 220;
  const height = 42;

  const coords = points.map((val, idx) => {
    const x = (idx / Math.max(1, points.length - 1)) * width;
    const y = height - (val / maxVal) * (height - 6) - 3;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const linePath = `M ${coords.join(' L ')}`;
  const areaPath = `${linePath} L ${width},${height} L 0,${height} Z`;
  const etaStable = cleanHistory.length >= 4 && safeEtaSpeed >= 1024;
  const isActiveTransfer = remaining > 0 && label !== 'Transfer complete' && label !== 'Saved & verified';

  return (
    <div className="ferry-card animate-pop-in w-full min-w-0 overflow-hidden rounded-[28px] p-6 text-center">
      <div className="inline-flex items-center gap-1.5 rounded-full bg-[#eef2ff] px-3 py-1 text-[12px] font-semibold text-[#3b6ef5] dark:bg-[#3b6ef5]/20 dark:text-[#8eb0ff]">
        <span>{label}</span>
        {fileCount && fileCount > 1 && fileIndex !== undefined && (
          <span>
            · {fileIndex} of {fileCount}
          </span>
        )}
      </div>

      {isActiveTransfer && (
        <div className="mt-2.5 flex justify-center">
          <span
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
              peerHealth === 'stalled'
                ? 'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                : peerHealth === 'buffering'
                  ? 'bg-amber-500/15 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                  : 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                peerHealth === 'stalled'
                  ? 'animate-ping bg-rose-500'
                  : peerHealth === 'buffering'
                    ? 'animate-pulse bg-amber-500'
                    : 'bg-emerald-500'
              }`}
            />
            {peerHealth === 'stalled'
              ? `${peerLabel} unresponsive - waiting...`
              : peerHealth === 'buffering'
                ? `Network buffering - ${peerLabel.toLowerCase()} still connected`
                : `${peerLabel} online`}
          </span>
        </div>
      )}

      {/* Big Bricolage Grotesque percentage anchor */}
      <div className="font-display tabular-nums mt-3 text-[58px] font-bold leading-none tracking-[-0.04em] text-slate-900 dark:text-white">
        {pctLabel}
        <span className="ml-0.5 text-[30px] font-semibold text-slate-400">%</span>
      </div>

      {currentFileName && (
        <p className="mx-auto mt-2 max-w-[360px] truncate text-[13px] font-medium text-slate-600 dark:text-slate-300">
          {currentFileName}
        </p>
      )}

      {/* Smooth Progress Track */}
      <div
        className="mt-5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.1]"
        role="progressbar"
        aria-valuenow={pctLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${label} progress`}
      >
        <div
          className="ferry-progress-track h-full rounded-full transition-all duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>

      {/* Metrics */}
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        <div>
          <div className="text-[11px] font-medium text-slate-400">Speed</div>
          <div className="tabular-nums mt-0.5 text-[15px] font-bold text-slate-900 dark:text-white">
            {formatSpeed(safeSpeed)}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-slate-400">Remaining</div>
          <div className="tabular-nums mt-0.5 text-[15px] font-bold text-slate-900 dark:text-white">
            {etaStable ? formatEta(remaining, safeEtaSpeed) : 'Calculating...'}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-slate-400">Data</div>
          <div className="tabular-nums mt-0.5 truncate text-[14px] font-bold text-slate-900 dark:text-white">
            {formatBytes(safeTransferred)}
          </div>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mx-auto mt-4 h-10 w-full overflow-visible text-[#3b6ef5] dark:text-[#7da3ff]"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="ferrySparkGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.0" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#ferrySparkGrad)" />
        <path d={linePath} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>

      {diagnostics && (
        <div className="mt-3 border-t border-slate-100 pt-2.5 text-left dark:border-white/[0.07]">
          <button
            type="button"
            onClick={() => setShowDiag((v) => !v)}
            className="jiggle-tap inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            {showDiag ? <CaretUp size={12} weight="bold" /> : <CaretDown size={12} weight="bold" />}
            Transfer diagnostics
          </button>

          {showDiag && (
            <div className="mt-2 grid grid-cols-2 gap-2 rounded-2xl bg-slate-50 p-3 text-[11px] text-slate-600 dark:bg-white/[0.04] dark:text-slate-300">
              <div>
                <div className="text-slate-400">Route</div>
                <div className="font-mono font-medium">
                  {diagnostics.route.mode}
                  {diagnostics.route.localCandidateType
                    ? ` (${diagnostics.route.localCandidateType}→${diagnostics.route.remoteCandidateType ?? '?'})`
                    : ''}
                </div>
              </div>
              <div>
                <div className="text-slate-400">RTT</div>
                <div className="font-mono font-medium">
                  {diagnostics.route.roundTripTimeMs !== null ? `${diagnostics.route.roundTripTimeMs} ms` : '-'}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Sender enqueue</div>
                <div className="font-mono font-medium">{formatSpeed(diagnostics.senderQueueBps)}</div>
              </div>
              <div>
                <div className="text-slate-400">Receiver ACKed</div>
                <div className="font-mono font-medium">{formatSpeed(diagnostics.receiverAckedBps)}</div>
              </div>
              <div>
                <div className="text-slate-400">DC buffered</div>
                <div className="font-mono font-medium">{formatBytes(diagnostics.bufferedAmount)}</div>
              </div>
              <div>
                <div className="text-slate-400">I/O / Hash</div>
                <div className="font-mono font-medium">
                  {diagnostics.diskIoWaitMs}ms / {diagnostics.hashMs}ms
                </div>
              </div>
              {diagnostics.chunkSizeBytes !== undefined && (
                <div>
                  <div className="text-slate-400">Chunk / Max SCTP</div>
                  <div className="font-mono font-medium">
                    {Math.round(diagnostics.chunkSizeBytes / 1024)} KB /{' '}
                    {diagnostics.maxMessageSize ? `${Math.round(diagnostics.maxMessageSize / 1024)} KB` : '?'}
                  </div>
                </div>
              )}
              {diagnostics.inFlightWindowBytes !== undefined && (
                <div>
                  <div className="text-slate-400">In-flight / Window</div>
                  <div className="font-mono font-medium">
                    {formatBytes(diagnostics.inFlightBytes ?? 0)} / {formatBytes(diagnostics.inFlightWindowBytes)}
                  </div>
                </div>
              )}
              <div>
                <div className="text-slate-400">Backpressure wait</div>
                <div className="font-mono font-medium">{diagnostics.backpressureWaitMs} ms</div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
