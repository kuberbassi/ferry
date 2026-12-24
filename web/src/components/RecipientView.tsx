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
} from '@phosphor-icons/react';
import { formatBytes } from '../lib/protocol';
import { useRecipientSession } from '../hooks/useRecipientSession';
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
}

export const RecipientView: React.FC<RecipientViewProps> = ({
  sessionId,
  recipientToken,
  onExitToSender,
}) => {
  const { state, requestFiles, cancelFile, cancelAll, reconnect } =
    useRecipientSession(sessionId, recipientToken);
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

  return (
    <div className="mx-auto flex w-full max-w-[460px] flex-col items-center space-y-4">
      <div className="flex w-full items-center justify-between px-1">
        <button
          type="button"
          onClick={onExitToSender}
          className="ferry-pill jiggle-hover jiggle-tap inline-flex cursor-pointer items-center gap-1 rounded-full px-3.5 py-1.5 text-[13px] font-semibold text-slate-800 dark:text-white"
        >
          <CaretLeft size={15} weight="bold" />
          Back
        </button>

        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/80 px-3 py-1 font-mono text-[11px] font-medium text-slate-600 shadow-xs dark:bg-white/10 dark:text-slate-300">
          {state.connectionMode === 'direct'
            ? 'Direct P2P'
            : state.connectionMode === 'relayed'
              ? 'Relayed'
              : sessionId.slice(0, 8)}
        </span>
      </div>

      {state.lifecycle === 'connecting' && (
        <div className="ferry-card animate-pop-in w-full rounded-[28px] px-6 py-12 text-center">
          <CircleNotch size={34} className="mx-auto animate-spin text-[#3b6ef5]" />
          <h1 className="font-display mt-4 text-[26px] font-bold tracking-[-0.03em] text-slate-900 dark:text-white">
            Connecting…
          </h1>
          <p className="mt-1 text-[14px] text-slate-500 dark:text-slate-400">
            Setting up encrypted peer-to-peer channel
          </p>
        </div>
      )}

      {(state.lifecycle === 'failed' || state.lifecycle === 'ended') && (
        <div className="ferry-card animate-pop-in w-full rounded-[28px] px-6 py-10 text-center">
          <Warning size={40} weight="duotone" className="jiggle-float mx-auto text-amber-500" />
          <h1 className="font-display mt-3 text-[26px] font-bold tracking-[-0.03em] text-slate-900 dark:text-white">
            {state.lifecycle === 'ended' ? 'Session ended' : 'Could not connect'}
          </h1>
          <p className="mx-auto mt-1.5 max-w-sm text-[14px] text-slate-500 dark:text-slate-400">
            {state.errorMessage ||
              'The sender closed their tab or the session expired. Ask for a new link or code.'}
          </p>
          <button
            type="button"
            onClick={reconnect}
            className="btn-primary jiggle-hover jiggle-tap mt-6 inline-flex cursor-pointer items-center gap-1.5 rounded-full px-6 py-2.5 text-[14px] font-semibold"
          >
            <ArrowsClockwise size={16} weight="bold" />
            Try again
          </button>
        </div>
      )}

      {isConnected && (
        <>
          {(state.lifecycle === 'transferring' || state.lifecycle === 'completed') && (
            <SpeedSparkline
              speedBps={state.speedBps}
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
            <div className="px-6 pb-5 pt-7">
              <div className="text-center">
                <h1 className="font-display text-[28px] font-bold leading-[1.1] tracking-[-0.03em] text-slate-900 dark:text-white">
                  {state.manifestLabel || 'Incoming files'}
                </h1>
                <p className="tabular-nums mt-1 text-[14px] text-slate-500 dark:text-slate-400">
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
                <div className="mt-4 flex items-center gap-3 rounded-2xl bg-emerald-50 px-4 py-3 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300">
                  <CheckCircle size={24} weight="fill" className="jiggle-float shrink-0 text-emerald-500" />
                  <div className="text-[13px]">
                    <div className="font-bold">Download verified</div>
                    <div className="opacity-80">Every file passed SHA-256 check.</div>
                  </div>
                </div>
              )}

              {state.files.length > 1 && state.lifecycle !== 'transferring' && (
                <div className="mt-4 flex justify-end">
                  <button
                    type="button"
                    onClick={toggleAll}
                    className="jiggle-tap cursor-pointer text-[12px] font-semibold text-[#3b6ef5] hover:underline dark:text-[#8eb0ff]"
                  >
                    {selectedIds.size === state.files.length ? 'Deselect all' : 'Select all'}
                  </button>
                </div>
              )}

              <div className="mt-3 max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-2xl border border-slate-100 bg-white dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-white/[0.03]">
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
                      className="btn-primary jiggle-hover jiggle-tap inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-full py-3 text-[15px] font-semibold disabled:opacity-45"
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
                        className="ferry-pill jiggle-hover jiggle-tap inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-full py-2.5 text-[13px] font-semibold text-slate-700 disabled:opacity-45 dark:text-white"
                      >
                        <FolderOpen size={17} weight="duotone" className="text-[#3b6ef5] dark:text-[#7da3ff]" />
                        Save directly to folder (best for large files)
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="ferry-card-well flex items-center justify-center gap-2 border-t border-slate-200/70 px-6 py-3.5 text-[12px] font-medium text-slate-600 dark:border-white/[0.06] dark:text-slate-300">
              {state.lifecycle === 'completed' ? (
                <ShieldCheck size={15} weight="fill" className="text-emerald-500" />
              ) : (
                <CloudSlash size={15} weight="duotone" className="text-[#3b6ef5] dark:text-[#7da3ff]" />
              )}
              <span>
                {state.lifecycle === 'completed'
                  ? 'SHA-256 verified on your device'
                  : 'Direct peer-to-peer · SHA-256 verified'}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
