import React, { useEffect, useMemo, useState } from 'react';
import {
  DownloadSimple,
  FolderOpen,
  CircleNotch,
  ArrowsClockwise,
  Warning,
  CheckCircle,
  CaretLeft,
  ShieldCheck,
  CloudSlash,
  LockSimple,
} from '@phosphor-icons/react';
import { formatBytes } from '../lib/protocol';
import { useRecipientSession } from '../hooks/useRecipientSession';
import { BackendStatusState } from '../hooks/useBackendStatus';
import { ServerWakingCard } from './ServerWakingCard';
import { FileRow } from './FileRow';
import { SpeedSparkline } from './SpeedSparkline';
import {
  acquireWakeLock,
  clearTransferNotification,
  releaseWakeLock,
  requestNotificationPermission,
  updateTransferNotification,
} from '../lib/transferNotifier';

interface RecipientViewProps {
  sessionId: string;
  recipientToken: string;
  onExitToSender: () => void;
  backendStatus: BackendStatusState;
}

export const RecipientView: React.FC<RecipientViewProps> = ({
  sessionId,
  recipientToken,
  onExitToSender,
  backendStatus,
}) => {
  const { state, requestFiles, cancelFile, cancelAll, reconnect } =
    useRecipientSession(sessionId, recipientToken, backendStatus.isOnline);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const supportsDirectoryPicker = 'showDirectoryPicker' in window;
  const hasFolders = useMemo(
    () => state.files.some((f) => f.relativePath.includes('/')),
    [state.files]
  );

  useEffect(() => {
    if (state.files.length > 0 && selectedIds.size === 0) {
      setSelectedIds(new Set(state.files.map((f) => f.id)));
    }
  }, [state.files, selectedIds.size]);

  const totalSize = useMemo(
    () => state.files.reduce((sum, f) => sum + f.size, 0),
    [state.files]
  );

  const selectedSize = useMemo(
    () =>
      state.files
        .filter((f) => selectedIds.has(f.id))
        .reduce((sum, f) => sum + f.size, 0),
    [state.files, selectedIds]
  );

  const transferredBytes = useMemo(
    () => Object.values(state.fileProgress).reduce((sum, p) => sum + p.bytesTransferred, 0),
    [state.fileProgress]
  );

  const requestedTotalBytes = useMemo(() => {
    const tracked = Object.values(state.fileProgress);
    if (tracked.length === 0) return selectedSize || totalSize;
    return tracked.reduce((sum, p) => sum + p.totalBytes, 0);
  }, [selectedSize, state.fileProgress, totalSize]);

  const activeFileInfo = useMemo(() => {
    const entries = Object.values(state.fileProgress);
    const activeIdx = entries.findIndex(
      (p) => p.status === 'transferring' || p.status === 'verifying'
    );
    if (activeIdx === -1) return null;
    const item = state.files.find((f) => f.id === entries[activeIdx].fileId);
    return {
      name: item?.name,
      index: activeIdx + 1,
      count: entries.length,
    };
  }, [state.fileProgress, state.files]);

  useEffect(() => {
    if (state.lifecycle === 'transferring') {
      acquireWakeLock();
      updateTransferNotification({
        role: 'recipient',
        transferredBytes,
        totalBytes: requestedTotalBytes,
        speedBps: state.speedBps,
      });
    } else if (state.lifecycle === 'completed') {
      releaseWakeLock();
      updateTransferNotification({
        role: 'recipient',
        transferredBytes: requestedTotalBytes,
        totalBytes: requestedTotalBytes,
        speedBps: 0,
        completed: true,
      });
    } else {
      releaseWakeLock();
      clearTransferNotification();
    }
  }, [state.lifecycle, transferredBytes, requestedTotalBytes, state.speedBps]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (state.lifecycle === 'transferring') {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onVisibility = () => {
      if (!document.hidden && state.lifecycle === 'completed') clearTransferNotification();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [state.lifecycle]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedIds.size === state.files.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(state.files.map((f) => f.id)));
  };

  const isConnected =
    state.lifecycle === 'waiting' ||
    state.lifecycle === 'transferring' ||
    state.lifecycle === 'completed';

  const routeLabel =
    state.connectionMode === 'direct'
      ? 'Direct P2P'
      : state.connectionMode === 'relayed'
        ? 'Relayed (TURN)'
        : isConnected
          ? 'Encrypted'
          : sessionId.slice(0, 8);

  return (
    <div className="mx-auto flex w-full max-w-[460px] flex-col items-center space-y-4">
      <div className="flex w-full items-center justify-between gap-2 px-0.5">
        <button
          type="button"
          onClick={onExitToSender}
          className="ferry-pill jiggle-hover jiggle-tap inline-flex cursor-pointer items-center gap-1 rounded-full px-3.5 py-1.5 text-[13px] font-semibold text-slate-800 dark:text-zinc-100"
        >
          <CaretLeft size={15} weight="bold" />
          Back
        </button>

        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/90 px-3 py-1 text-[11px] font-semibold text-slate-700 shadow-xs dark:bg-[#18181b] dark:text-zinc-200 dark:ring-1 dark:ring-white/10">
          {isConnected && <LockSimple size={11} weight="bold" className="text-emerald-600 dark:text-emerald-400" />}
          <span>{routeLabel}</span>
        </span>
      </div>

      {state.lifecycle === 'connecting' && (
        !backendStatus.isOnline ? (
          <ServerWakingCard
            status={backendStatus.status}
            elapsedSeconds={backendStatus.elapsedSeconds}
            onRetry={backendStatus.retry}
          />
        ) : (
          <div
            role="status"
            aria-live="polite"
            className="ferry-card animate-pop-in w-full rounded-[28px] px-6 py-12 text-center"
          >
            <CircleNotch size={34} className="mx-auto animate-spin text-[#3b6ef5] dark:text-[#6b95ff]" />
            <h1 className="font-display mt-4 text-[26px] font-bold tracking-[-0.03em] text-slate-900 dark:text-white">
              Connecting...
            </h1>
            <p className="mt-1 text-[14px] text-slate-500 dark:text-zinc-400">
              Setting up encrypted peer-to-peer channel
            </p>
          </div>
        )
      )}

      {(state.lifecycle === 'failed' || state.lifecycle === 'ended') && (
        <div
          role="alert"
          className="ferry-card animate-pop-in w-full rounded-[28px] px-6 py-10 text-center"
        >
          <Warning size={40} weight="duotone" className="jiggle-float mx-auto text-amber-500" />
          <h1 className="font-display mt-3 text-[26px] font-bold tracking-[-0.03em] text-slate-900 dark:text-white">
            {state.lifecycle === 'ended' ? 'Session ended' : 'Could not connect'}
          </h1>
          <p className="mx-auto mt-1.5 max-w-sm text-[14px] text-slate-500 dark:text-zinc-400">
            {state.errorMessage ||
              'The sender closed their tab or the session expired. Ask for a new link or code.'}
          </p>
          <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
            <button
              type="button"
              onClick={reconnect}
              className="btn-primary jiggle-hover jiggle-tap inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full px-6 py-2.5 text-[14px] font-semibold"
            >
              <ArrowsClockwise size={16} weight="bold" />
              Try again
            </button>
            <button
              type="button"
              onClick={onExitToSender}
              className="ferry-pill jiggle-tap inline-flex cursor-pointer items-center justify-center rounded-full px-5 py-2.5 text-[14px] font-semibold text-slate-800 dark:text-zinc-100"
            >
              Home
            </button>
          </div>
        </div>
      )}

      {isConnected && (
        <>
          {(state.lifecycle === 'transferring' || state.lifecycle === 'completed') && (
            <SpeedSparkline
              speedBps={state.speedBps}
              etaBps={state.etaBps}
              peerHealth={state.peerHealth}
              peerLabel="Sender"
              history={state.speedHistory}
              transferredBytes={transferredBytes}
              totalBytes={requestedTotalBytes}
              label={state.lifecycle === 'completed' ? 'Saved & verified' : 'Receiving'}
              diagnostics={state.diagnostics}
              currentFileName={activeFileInfo?.name}
              fileIndex={activeFileInfo?.index}
              fileCount={activeFileInfo?.count}
            />
          )}

          <div className="ferry-card animate-pop-in w-full overflow-hidden rounded-[28px]">
            <div className="px-5 pb-5 pt-6 sm:px-6 sm:pt-7">
              <div className="text-center">
                <h1 className="font-display text-[26px] font-bold leading-[1.1] tracking-[-0.03em] text-slate-900 sm:text-[28px] dark:text-white">
                  {state.manifestLabel || 'Incoming files'}
                </h1>
                <p className="tabular-nums mt-1 text-[13.5px] text-slate-500 sm:text-[14px] dark:text-zinc-400">
                  {state.files.length} {state.files.length === 1 ? 'file' : 'files'} ·{' '}
                  {formatBytes(totalSize)}
                </p>
              </div>

              {state.errorMessage && state.lifecycle !== 'transferring' && (
                <div
                  role="alert"
                  className="mt-4 flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-[12px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
                >
                  <Warning size={16} weight="fill" className="mt-0.5 shrink-0 text-amber-500" />
                  <span>{state.errorMessage}</span>
                </div>
              )}

              {state.lifecycle === 'completed' && (
                <div
                  role="status"
                  aria-live="polite"
                  className="mt-4 flex items-center gap-3 rounded-2xl bg-emerald-50 px-4 py-3 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300"
                >
                  <CheckCircle size={24} weight="fill" className="jiggle-float shrink-0 text-emerald-500" />
                  <div className="text-[13px]">
                    <div className="font-bold">Download verified</div>
                    <div className="opacity-85">Every file passed SHA-256 integrity check.</div>
                  </div>
                </div>
              )}

              {state.files.length > 1 && state.lifecycle !== 'transferring' && (
                <div className="mt-4 flex items-center justify-between px-1">
                  <span className="text-[12px] text-slate-500 dark:text-zinc-400">
                    {selectedIds.size} of {state.files.length} selected
                  </span>
                  <button
                    type="button"
                    onClick={toggleAll}
                    className="jiggle-tap cursor-pointer text-[12px] font-semibold text-[#3b6ef5] hover:underline dark:text-[#6b95ff]"
                  >
                    {selectedIds.size === state.files.length ? 'Deselect all' : 'Select all'}
                  </button>
                </div>
              )}

              <div className="mt-2.5 max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-2xl border border-slate-100 bg-white p-1 dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#121215]">
                {state.files.map((file) => (
                  <FileRow
                    key={file.id}
                    file={file}
                    progress={state.fileProgress[file.id]}
                    isNew={state.newlyAddedIds.includes(file.id)}
                    selectable={state.lifecycle !== 'transferring'}
                    selected={selectedIds.has(file.id)}
                    onToggleSelect={() => toggleSelect(file.id)}
                    onCancel={() => cancelFile(file.id)}
                  />
                ))}
              </div>

              {hasFolders && !supportsDirectoryPicker && (
                <p className="mt-3 text-center text-[12px] text-amber-700 dark:text-amber-300">
                  Your browser will download folder items individually.
                </p>
              )}

              <div className="mt-5 flex flex-col gap-2.5">
                {state.lifecycle === 'transferring' ? (
                  <button
                    type="button"
                    onClick={cancelAll}
                    className="jiggle-tap inline-flex w-full cursor-pointer items-center justify-center rounded-full border border-rose-200 bg-rose-50 py-3 text-[14px] font-semibold text-rose-600 transition-colors hover:bg-rose-100 dark:border-rose-500/25 dark:bg-rose-500/15 dark:text-rose-300"
                  >
                    Cancel transfer
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={selectedIds.size === 0}
                      onClick={() => {
                        requestNotificationPermission();
                        requestFiles(Array.from(selectedIds), false);
                      }}
                      className="btn-primary jiggle-hover jiggle-tap inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-full py-3 text-[14.5px] font-semibold disabled:opacity-45 sm:text-[15px]"
                    >
                      <DownloadSimple size={18} weight="bold" />
                      {selectedIds.size === state.files.length
                        ? `Download all (${formatBytes(selectedSize)})`
                        : `Download ${selectedIds.size} (${formatBytes(selectedSize)})`}
                    </button>

                    {supportsDirectoryPicker && (
                      <button
                        type="button"
                        disabled={selectedIds.size === 0}
                        onClick={() => {
                          requestNotificationPermission();
                          requestFiles(Array.from(selectedIds), true);
                        }}
                        className="ferry-pill jiggle-hover jiggle-tap inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-full px-4 py-2.5 text-[13px] font-semibold text-slate-700 disabled:opacity-45 dark:text-zinc-100"
                      >
                        <FolderOpen size={17} weight="duotone" className="shrink-0 text-[#3b6ef5] dark:text-[#6b95ff]" />
                        <span>Save directly to folder (best for large files)</span>
                      </button>
                    )}

                    {state.lifecycle === 'completed' && (
                      <button
                        type="button"
                        onClick={onExitToSender}
                        className="jiggle-tap mt-1 cursor-pointer text-[13px] font-semibold text-slate-500 transition-colors hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white"
                      >
                        Send files of your own
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="ferry-card-well flex items-center justify-center gap-2 border-t border-slate-200/70 px-5 py-3.5 text-center text-[12px] font-medium text-slate-600 dark:border-white/[0.06] dark:text-zinc-300">
              {state.lifecycle === 'completed' ? (
                <ShieldCheck size={15} weight="fill" className="shrink-0 text-emerald-500" />
              ) : (
                <CloudSlash size={15} weight="duotone" className="shrink-0 text-[#3b6ef5] dark:text-[#6b95ff]" />
              )}
              <span>
                {state.lifecycle === 'completed'
                  ? 'SHA-256 verified on your device'
                  : 'Direct peer-to-peer | SHA-256 verified'}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
