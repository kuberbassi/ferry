import React, { useEffect, useMemo, useRef, useState } from 'react';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowCircleUp,
  FolderPlus,
  FilePlus,
  Copy,
  Check,
  ShareNetwork,
  Power,
  WarningCircle,
  CircleNotch,
  CheckCircle,
  LinkSimple,
  CloudSlash,
  CaretDown,
  CaretUp,
  SlidersHorizontal,
  ArrowRight,
  PaperPlaneTilt,
  DownloadSimple,
} from '@phosphor-icons/react';
import {
  collectFromDataTransfer,
  collectFromDirectoryHandle,
  collectFromFileList,
  LocalTransferItem,
  mergeLocalItems,
} from '../lib/fileCollector';
import { consumePendingSharedPayload } from '../lib/shareTarget';
import { ExpiryPolicy, formatBytes } from '../lib/protocol';
import { resolvePairingCode } from '../lib/signalling';
import { useSenderSession } from '../hooks/useSenderSession';
import { BackendStatusState } from '../hooks/useBackendStatus';
import { BackendStatusBadge } from './BackendStatusBadge';
import { ServerWakingCard } from './ServerWakingCard';
import { FileRow } from './FileRow';
import { SpeedSparkline } from './SpeedSparkline';
import CodeSlots from './CodeSlots';
import {
  acquireWakeLock,
  clearTransferNotification,
  releaseWakeLock,
  requestNotificationPermission,
  updateTransferNotification,
} from '../lib/transferNotifier';

gsap.registerPlugin(useGSAP);

const EXPIRY_OPTIONS: { policy: ExpiryPolicy; ttl: number; label: string; hint: string }[] = [
  { policy: 'duration', ttl: 900, label: '15 min', hint: 'Expires in 15 min' },
  { policy: 'duration', ttl: 3600, label: '1 hour', hint: 'Expires in 1 hour' },
  { policy: 'after_download', ttl: 3600, label: 'Auto-close', hint: 'Ends after download' },
  { policy: 'manual', ttl: 86400, label: 'Manual', hint: 'Active until closed' },
];

type HomeMode = 'send' | 'receive';

interface SenderViewProps {
  onJoinSession?: (sessionId: string, recipientToken: string) => void;
  backendStatus: BackendStatusState;
}

export const SenderView: React.FC<SenderViewProps> = ({ onJoinSession, backendStatus }) => {
  const [homeMode, setHomeMode] = useState<HomeMode>('send');
  const [items, setItems] = useState<LocalTransferItem[]>([]);
  const [label, setLabel] = useState('');
  const [selectedExpiryIdx, setSelectedExpiryIdx] = useState(1);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showFilesDrawer, setShowFilesDrawer] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [addedToast, setAddedToast] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareLoading, setShareLoading] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  // 6-digit code join state (react-bits CodeSlots)
  const [joinCode, setJoinCode] = useState('');
  const [joinStatus, setJoinStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const coreIconRef = useRef<HTMLDivElement>(null);

  const activeExpiry = EXPIRY_OPTIONS[selectedExpiryIdx];
  const { state, startSession, endSession } = useSenderSession(
    items,
    label,
    activeExpiry.policy,
    activeExpiry.ttl
  );

  const showAddedToast = (collected: LocalTransferItem[]) => {
    if (collected.length === 0) return;
    const addedBytes = collected.reduce((sum, item) => sum + item.meta.size, 0);
    const message =
      collected.length === 1
        ? `Added ${collected[0].meta.name} (${formatBytes(addedBytes)})`
        : `Added ${collected.length} files (${formatBytes(addedBytes)})`;
    setAddedToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setAddedToast(null);
      toastTimerRef.current = null;
    }, 2600);
  };

  // PWA share target support: instant redirect + zero-copy SW postMessage handoff
  // with IndexedDB fallback so files survive SW restarts while a sleeping server wakes up.
  useEffect(() => {
    let active = true;
    let receivedSharedPayload = false;
    let waitingForPending = new URL(window.location.href).searchParams.get('shared') === 'pending';
    let shareTimeoutId: number | null = null;

    const clearShareTimeout = () => {
      if (shareTimeoutId !== null) {
        window.clearTimeout(shareTimeoutId);
        shareTimeoutId = null;
      }
    };

    const startShareTimeout = () => {
      clearShareTimeout();
      shareTimeoutId = window.setTimeout(async () => {
        shareTimeoutId = null;
        if (!active || receivedSharedPayload) return;
        const fallback = await consumePendingSharedPayload();
        if (!active) return;
        if (fallback?.files?.length) {
          applySharedPayload(fallback);
          return;
        }
        setShareLoading(false);
        setHomeMode('send');
        setShareError(
          'The OS Share menu handoff timed out. Tap "Choose files" below to pick your file directly.'
        );
        waitingForPending = false;
        cleanShareUrl();
      }, 15_000);
    };

    const cleanShareUrl = () => {
      const url = new URL(window.location.href);
      if (url.searchParams.has('shared') || url.searchParams.has('share_error') || url.pathname === '/share-target') {
        url.searchParams.delete('shared');
        url.searchParams.delete('share_error');
        if (url.pathname === '/share-target') url.pathname = '/';
        window.history.replaceState({}, '', url.toString());
      }
    };

    const applySharedPayload = (payload: { files?: File[]; label?: string }) => {
      if (!active) return;
      clearShareTimeout();
      waitingForPending = false;
      setShareLoading(false);
      if (payload?.files?.length) {
        const collected = collectFromFileList(payload.files);
        if (collected.length > 0) {
          receivedSharedPayload = true;
          setItems((prev) => mergeLocalItems(prev, collected));
          setHomeMode('send');
          setShareError(null);
          showAddedToast(collected);
        }
        if (payload.label) setLabel((prev) => prev || payload.label || '');
      }
      cleanShareUrl();
    };

    const claimFromSw = () => {
      if ('serviceWorker' in navigator) {
        const target = navigator.serviceWorker.controller;
        if (target) {
          target.postMessage({ type: 'claim_shared' });
        } else {
          navigator.serviceWorker.ready
            .then((reg) => {
              reg.active?.postMessage({ type: 'claim_shared' });
            })
            .catch(() => {});
        }
      }
    };

    const onSwMessage = async (event: MessageEvent) => {
      if (!active) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'shared_payload' && msg.payload) {
        applySharedPayload(msg.payload);
      } else if (msg.type === 'shared_ready') {
        claimFromSw();
      } else if (msg.type === 'shared_loading') {
        if (!receivedSharedPayload) {
          setShareLoading(true);
          startShareTimeout();
        }
      } else if (msg.type === 'shared_empty') {
        if (receivedSharedPayload) {
          clearShareTimeout();
          setShareLoading(false);
          return;
        }
        // SW may have restarted while the server was waking up; check IndexedDB backup.
        const fallback = await consumePendingSharedPayload();
        if (!active) return;
        if (fallback?.files?.length) {
          applySharedPayload(fallback);
          return;
        }
        clearShareTimeout();
        setShareLoading(false);
        if (waitingForPending) {
          waitingForPending = false;
          setHomeMode('send');
          setShareError(
            'The OS Share menu handoff expired before the app opened. Tap "Choose files" below to pick your file directly.'
          );
          cleanShareUrl();
        }
      } else if (msg.type === 'shared_error') {
        clearShareTimeout();
        waitingForPending = false;
        setShareLoading(false);
        setHomeMode('send');
        setShareError(
          msg.reason === 'empty'
            ? 'No readable file was received from the OS Share menu. Tap "Choose files" below to pick your file directly.'
            : 'Your browser could not pass that file through the OS Share menu. Tap "Choose files" below to stream it directly from disk.'
        );
        cleanShareUrl();
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }

    const loadShared = async () => {
      const initialUrl = new URL(window.location.href);
      const errParam = initialUrl.searchParams.get('share_error');
      if (errParam) {
        clearShareTimeout();
        waitingForPending = false;
        setHomeMode('send');
        setShareLoading(false);
        setShareError(
          'Your browser could not pass that file through the OS Share menu. Tap "Choose files" below to stream it directly from disk.'
        );
        cleanShareUrl();
        return;
      }

      if (waitingForPending) {
        setShareLoading(true);
        startShareTimeout();
      }

      // Check IndexedDB backup immediately (covers SW restart after OS handoff)
      const payload = await consumePendingSharedPayload();
      if (payload?.files?.length) {
        applySharedPayload(payload);
        return;
      }

      claimFromSw();
    };

    loadShared();

    const onFocus = () => {
      if (!receivedSharedPayload) {
        claimFromSw();
      }
    };
    const onVisibility = () => {
      if (!document.hidden && !receivedSharedPayload) {
        claimFromSw();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      active = false;
      clearShareTimeout();
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const totalSize = useMemo(
    () => items.reduce((sum, item) => sum + item.meta.size, 0),
    [items]
  );

  const transferredBytes = useMemo(
    () => Object.values(state.fileProgress).reduce((sum, p) => sum + p.bytesTransferred, 0),
    [state.fileProgress]
  );

  const requestedTotalBytes = useMemo(() => {
    const tracked = Object.values(state.fileProgress);
    if (tracked.length === 0) return totalSize;
    return tracked.reduce((sum, p) => sum + p.totalBytes, 0);
  }, [state.fileProgress, totalSize]);

  const activeFileInfo = useMemo(() => {
    const entries = Object.values(state.fileProgress);
    const activeIdx = entries.findIndex(
      (p) => p.status === 'transferring' || p.status === 'verifying'
    );
    if (activeIdx === -1) return null;
    const item = items.find((i) => i.meta.id === entries[activeIdx].fileId);
    return {
      name: item?.meta.name,
      index: activeIdx + 1,
      count: entries.length,
    };
  }, [items, state.fileProgress]);

  useEffect(() => {
    if (state.lifecycle === 'transferring') {
      acquireWakeLock();
      updateTransferNotification({
        role: 'sender',
        transferredBytes,
        totalBytes: requestedTotalBytes,
        speedBps: state.speedBps,
      });
    } else if (state.lifecycle === 'completed') {
      releaseWakeLock();
      updateTransferNotification({
        role: 'sender',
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

  const isSessionActive =
    state.lifecycle === 'waiting' ||
    state.lifecycle === 'connecting' ||
    state.lifecycle === 'transferring' ||
    state.lifecycle === 'completed';

  // GSAP elastic card entrance on state or mode switch
  useGSAP(
    () => {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced || !cardRef.current) return;
      gsap.fromTo(
        cardRef.current,
        { y: 18, opacity: 0, scale: 0.975 },
        { y: 0, opacity: 1, scale: 1, duration: 0.52, ease: 'back.out(1.18)' }
      );
    },
    { scope: containerRef, dependencies: [isSessionActive, homeMode, state.lifecycle === 'transferring'] }
  );

  // Drag-over elastic bounce
  useEffect(() => {
    if (!coreIconRef.current) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    gsap.to(coreIconRef.current, {
      scale: isDragging ? 1.12 : 1,
      y: isDragging ? -4 : 0,
      duration: 0.36,
      ease: 'back.out(1.4)',
    });
  }, [isDragging]);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const collected = await collectFromDataTransfer(e.dataTransfer);
    if (collected.length > 0) {
      setItems((prev) => mergeLocalItems(prev, collected));
      setHomeMode('send');
      showAddedToast(collected);
    }
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const collected = collectFromFileList(e.target.files);
      setItems((prev) => mergeLocalItems(prev, collected));
      showAddedToast(collected);
      e.target.value = '';
    }
  };

  const handleFolderPick = async () => {
    if ('showDirectoryPicker' in window) {
      try {
        const picker = (
          window as Window & {
            showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
          }
        ).showDirectoryPicker;
        const dirHandle = await picker({ mode: 'read' });
        const collected = await collectFromDirectoryHandle(dirHandle);
        if (collected.length > 0) {
          setItems((prev) => mergeLocalItems(prev, collected));
          setHomeMode('send');
          showAddedToast(collected);
        }
        return;
      } catch (err) {
        // User cancelled the OS folder picker - do nothing
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Otherwise fall back to the standard webkitdirectory input
      }
    }
    folderInputRef.current?.click();
  };

  const handleCopyLink = async () => {
    if (!state.shareUrl) return;
    await navigator.clipboard.writeText(state.shareUrl);
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  };

  const handleCopyCode = async () => {
    if (!state.pairingCode) return;
    await navigator.clipboard.writeText(state.pairingCode);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1800);
  };

  const handleNativeShare = async () => {
    if (!state.shareUrl || !navigator.share) return;
    await navigator
      .share({
        title: label ? `Ferry: ${label}` : 'Ferry Transfer',
        text: `Download ${items.length} file(s) (${formatBytes(totalSize)})${state.pairingCode ? ` | Code: ${state.pairingCode}` : ''}`,
        url: state.shareUrl,
      })
      .catch(() => {});
  };

  const handleJoinByCode = async (codeToTry: string) => {
    const clean = codeToTry.replace(/\D/g, '').slice(0, 6);
    if (clean.length !== 6 || joinLoading || !backendStatus.isOnline) return;
    setJoinLoading(true);
    setJoinError(null);
    try {
      const resolved = await resolvePairingCode(clean);
      setJoinStatus('success');
      window.setTimeout(() => {
        if (onJoinSession) {
          onJoinSession(resolved.session_id, resolved.recipient_token);
        } else {
          window.location.href = `/?s=${encodeURIComponent(resolved.session_id)}#t=${encodeURIComponent(resolved.recipient_token)}`;
        }
      }, 420);
    } catch (err) {
      setJoinStatus('error');
      setJoinError(err instanceof Error ? err.message : 'Invalid or expired pairing code.');
      window.setTimeout(() => setJoinStatus('idle'), 900);
    } finally {
      setJoinLoading(false);
    }
  };

  const displayShortUrl = state.shareUrl
    ? state.shareUrl.replace(/^https?:\/\//, '')
    : '';

  const formattedCode = state.pairingCode
    ? `${state.pairingCode.slice(0, 3)} ${state.pairingCode.slice(3, 6)}`
    : '--- ---';

  return (
    <div ref={containerRef} className="flex w-full flex-col items-center">
      {addedToast && (
        <div
          role="status"
          aria-live="polite"
          className="ferry-pill animate-pop-in pointer-events-none fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium text-slate-900 shadow-lg dark:text-white"
        >
          <CheckCircle size={18} weight="fill" className="shrink-0 text-emerald-500" />
          <span className="truncate">{addedToast}</span>
        </div>
      )}

      <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFilePick} />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory is widely supported
        webkitdirectory=""
        className="hidden"
        onChange={handleFilePick}
      />

      {!isSessionActive ? (
        !backendStatus.isOnline ? (
          <ServerWakingCard
            status={backendStatus.status}
            elapsedSeconds={backendStatus.elapsedSeconds}
            onRetry={backendStatus.retry}
            preservedFileCount={items.length}
            preservedTotalBytes={totalSize}
            shareLoading={shareLoading}
          />
        ) : (
        /* =========================================================
           HOME: Single Clean Centered Card (Send | Receive)
           ========================================================= */
        <div
          ref={cardRef}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`ferry-card w-full max-w-[460px] overflow-hidden rounded-[28px] transition-shadow ${
            isDragging ? 'ring-4 ring-white/70' : ''
          }`}
        >
          {/* Mode Switcher */}
          <div className="px-6 pt-6 sm:px-7">
            <div className="grid grid-cols-2 gap-1 rounded-full bg-slate-100 p-1 dark:bg-[#101012]">
              <button
                type="button"
                onClick={() => setHomeMode('send')}
                className={`jiggle-tap inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full py-2 text-[13px] font-semibold transition-all ${
                  homeMode === 'send'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#27272a] dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                <PaperPlaneTilt size={15} weight={homeMode === 'send' ? 'fill' : 'regular'} />
                Send files
              </button>
              <button
                type="button"
                onClick={() => setHomeMode('receive')}
                className={`jiggle-tap inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full py-2 text-[13px] font-semibold transition-all ${
                  homeMode === 'receive'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#27272a] dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                <DownloadSimple size={15} weight={homeMode === 'receive' ? 'bold' : 'regular'} />
                Enter code
              </button>
            </div>
          </div>

          {homeMode === 'send' ? (
            <>
              <div className="px-6 pb-6 pt-6 text-center sm:px-7">
                <h1 className="font-display text-[32px] font-bold leading-[1.08] tracking-[-0.03em] text-slate-900 sm:text-[36px] dark:text-white">
                  {isDragging ? 'Drop it here' : 'Send files directly'}
                </h1>
                <p className="mt-1.5 text-[14px] text-slate-500 dark:text-slate-400">
                  Peer-to-peer between browsers. Zero storage.
                </p>

                <div className="mt-3 flex justify-center">
                  <BackendStatusBadge
                    status={backendStatus.status}
                    elapsedSeconds={backendStatus.elapsedSeconds}
                    onRetry={backendStatus.retry}
                    showHint
                  />
                </div>

                {shareLoading && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="mt-4 flex items-center justify-center gap-2 rounded-2xl bg-[#eef2ff] px-3.5 py-2.5 text-[12px] font-medium text-[#3b6ef5] dark:bg-[#232327] dark:text-[#6b95ff]"
                  >
                    <CircleNotch size={15} className="animate-spin shrink-0" />
                    <span>Loading shared file from OS menu...</span>
                  </div>
                )}

                {shareError && (
                  <div
                    role="alert"
                    className="mt-4 flex items-start gap-2 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-left text-[12px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
                  >
                    <WarningCircle size={16} weight="fill" className="mt-0.5 shrink-0 text-amber-500" />
                    <span className="flex-1">{shareError}</span>
                    <button
                      type="button"
                      onClick={() => setShareError(null)}
                      className="cursor-pointer text-amber-700 hover:underline dark:text-amber-200"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Dynamic Drop Area: spacious initially, compact bar once files are queued */}
                {items.length === 0 ? (
                  <div
                    className={`mt-5 flex flex-col items-center rounded-[22px] border border-dashed px-4 py-7 transition-all duration-300 ${
                      isDragging
                        ? 'border-[#3b6ef5] bg-[#f0f4ff] dark:border-[#628ff8] dark:bg-[#222226]'
                        : 'border-slate-300/90 bg-slate-50/70 dark:border-white/[0.14] dark:bg-[#121215]'
                    }`}
                  >
                    <div
                      ref={coreIconRef}
                      className="jiggle-float mb-3.5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#eef2ff] text-[#3b6ef5] dark:bg-[#232327] dark:text-[#6b95ff]"
                    >
                      <ArrowCircleUp size={32} weight="duotone" />
                    </div>

                    <div className="flex w-full flex-col justify-center gap-2 sm:flex-row">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="btn-primary jiggle-hover jiggle-tap inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full px-5 py-2.5 text-[14px] font-semibold"
                      >
                        <FilePlus size={17} weight="bold" />
                        Choose files
                      </button>
                      <button
                        type="button"
                        onClick={handleFolderPick}
                        className="ferry-pill jiggle-hover jiggle-tap inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 py-2.5 text-[14px] font-semibold text-slate-700 dark:text-zinc-100"
                      >
                        <FolderPlus size={17} weight="duotone" className="text-[#3b6ef5] dark:text-[#6b95ff]" />
                        Folder
                      </button>
                    </div>

                    <p className="mt-3 text-[12px] text-slate-500 dark:text-zinc-400">
                      or drag and drop anywhere on this card
                    </p>
                  </div>
                ) : (
                  <div
                    className={`mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-dashed px-3.5 py-2.5 transition-all duration-300 ${
                      isDragging
                        ? 'border-[#3b6ef5] bg-[#f0f4ff] dark:border-[#628ff8] dark:bg-[#222226]'
                        : 'border-slate-300/90 bg-slate-50/70 dark:border-white/[0.14] dark:bg-[#121215]'
                    }`}
                  >
                    <span className="text-[12px] font-medium text-slate-500 dark:text-zinc-400">
                      {isDragging ? 'Drop to add more' : 'Drop more files'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="ferry-pill jiggle-tap inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1.5 text-[12px] font-semibold text-slate-800 dark:text-zinc-100"
                      >
                        <FilePlus size={14} weight="bold" className="text-[#3b6ef5] dark:text-[#6b95ff]" />
                        Add files
                      </button>
                      <button
                        type="button"
                        onClick={handleFolderPick}
                        className="ferry-pill jiggle-tap inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1.5 text-[12px] font-semibold text-slate-800 dark:text-zinc-100"
                      >
                        <FolderPlus size={14} weight="duotone" className="text-[#3b6ef5] dark:text-[#6b95ff]" />
                        Folder
                      </button>
                    </div>
                  </div>
                )}

                {/* Selected Files List */}
                {items.length > 0 && (
                  <div className="animate-pop-in mt-5 text-left">
                    <div className="flex items-center justify-between px-1 pb-2">
                      <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-200">
                        {items.length} {items.length === 1 ? 'file' : 'files'} ·{' '}
                        <span className="tabular-nums font-normal text-slate-500 dark:text-slate-400">
                          {formatBytes(totalSize)}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setItems([])}
                        className="jiggle-tap cursor-pointer text-[12px] font-medium text-rose-500 hover:underline"
                      >
                        Clear
                      </button>
                    </div>

                    <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-2xl border border-slate-100 bg-white p-1 dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#121215]">
                      {items.map((item) => (
                        <FileRow
                          key={item.meta.id}
                          file={item.meta}
                          onRemove={() =>
                            setItems((prev) => prev.filter((i) => i.meta.id !== item.meta.id))
                          }
                        />
                      ))}
                    </div>

                    {/* Optional Settings Disclosure */}
                    <div className="mt-3 px-1">
                      <button
                        type="button"
                        onClick={() => setShowAdvanced((v) => !v)}
                        className="jiggle-tap inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white"
                      >
                        <SlidersHorizontal size={13} />
                        Options
                        {showAdvanced ? <CaretUp size={12} /> : <CaretDown size={12} />}
                      </button>

                      {showAdvanced && (
                        <div className="animate-pop-in mt-2.5 space-y-3 rounded-2xl bg-slate-50 p-3 dark:bg-[#121215]">
                          <input
                            type="text"
                            value={label}
                            onChange={(e) => setLabel(e.target.value)}
                            placeholder="Label (optional, e.g. Project zip)"
                            maxLength={80}
                            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 placeholder:text-slate-400 focus:border-[#3b6ef5] focus:outline-none dark:border-white/10 dark:bg-[#1e1e22] dark:text-white dark:placeholder:text-zinc-500"
                          />
                          <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-200/70 p-0.5 dark:bg-[#0c0c0e]">
                            {EXPIRY_OPTIONS.map((opt, idx) => (
                              <button
                                key={opt.label}
                                type="button"
                                onClick={() => setSelectedExpiryIdx(idx)}
                                className={`jiggle-tap cursor-pointer rounded-lg py-1.5 text-[11px] font-semibold transition-all ${
                                  selectedExpiryIdx === idx
                                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#27272a] dark:text-white'
                                    : 'text-slate-500 dark:text-zinc-400'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {state.lifecycle === 'failed' && state.errorMessage && (
                      <div className="mt-3 flex items-center gap-2 rounded-xl bg-rose-50 px-3 py-2.5 text-[12px] font-medium text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                        <WarningCircle size={16} weight="fill" className="shrink-0" />
                        {state.errorMessage}
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={state.lifecycle === 'creating' || !backendStatus.isOnline}
                      onClick={() => {
                        if (!backendStatus.isOnline) return;
                        requestNotificationPermission();
                        startSession();
                      }}
                      className="btn-primary jiggle-hover jiggle-tap mt-4 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-full py-3 text-[15px] font-semibold disabled:cursor-not-allowed disabled:opacity-55"
                    >
                      {state.lifecycle === 'creating' ? (
                        <>
                          <CircleNotch size={18} className="animate-spin" />
                          Creating link...
                        </>
                      ) : !backendStatus.isOnline ? (
                        <>
                          {backendStatus.status === 'unavailable' ? (
                            'Server unavailable'
                          ) : (
                            <>
                              <CircleNotch size={17} className="animate-spin" />
                              {backendStatus.status === 'reconnecting'
                                ? 'Reconnecting...'
                                : backendStatus.status === 'waking'
                                  ? 'Waiting for server...'
                                  : 'Checking server...'}
                            </>
                          )}
                        </>
                      ) : (
                        <>
                          Create transfer link
                          <ArrowRight size={17} weight="bold" />
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>

              {/* Subtle Bottom Well */}
              <div className="ferry-card-well flex items-center justify-center gap-2 border-t border-slate-200/70 px-6 py-3.5 text-[12px] font-medium text-slate-600 dark:border-white/[0.06] dark:text-slate-300">
                <CloudSlash size={15} weight="duotone" className="shrink-0 text-[#3b6ef5] dark:text-[#7da3ff]" />
                <span>Encrypted P2P | files never touch our servers</span>
              </div>
            </>
          ) : (
            /* Receive via 6-digit CodeSlots */
            <div className="px-6 pb-8 pt-7 text-center sm:px-7">
              <h1 className="font-display text-[30px] font-bold leading-[1.1] tracking-[-0.03em] text-slate-900 dark:text-white">
                Enter transfer code
              </h1>
              <p className="mt-1.5 text-[14px] text-slate-500 dark:text-slate-400">
                Type or paste the 6-digit code from the sender.
              </p>

              <div className="mt-3 flex justify-center">
                <BackendStatusBadge
                  status={backendStatus.status}
                  elapsedSeconds={backendStatus.elapsedSeconds}
                  onRetry={backendStatus.retry}
                  showHint
                />
              </div>

              <div className="mt-5 flex justify-center">
                <CodeSlots
                  length={6}
                  value={joinCode}
                  onChange={(val) => {
                    setJoinCode(val);
                    if (joinError) setJoinError(null);
                    if (joinStatus === 'error') setJoinStatus('idle');
                  }}
                  onComplete={(val) => {
                    if (backendStatus.isOnline) handleJoinByCode(val);
                  }}
                  status={joinStatus}
                  disabled={joinLoading}
                  autoFocus
                  size={48}
                  gap={8}
                  radius={14}
                  className="ferry-code-slots"
                  aria-label="Six-digit pairing code"
                />
              </div>

              {joinError && (
                <p role="alert" className="mt-3 text-[13px] font-medium text-rose-600 dark:text-rose-400">
                  {joinError}
                </p>
              )}

              <button
                type="button"
                disabled={joinCode.replace(/\D/g, '').length !== 6 || joinLoading || !backendStatus.isOnline}
                onClick={() => handleJoinByCode(joinCode)}
                className="btn-primary jiggle-hover jiggle-tap mt-6 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-full py-3 text-[15px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
              >
                {joinLoading ? (
                  <>
                    <CircleNotch size={18} className="animate-spin" />
                    Connecting...
                  </>
                ) : !backendStatus.isOnline ? (
                  backendStatus.status === 'unavailable' ? 'Server unavailable' : 'Waiting for server...'
                ) : (
                  <>
                    Join transfer
                    <ArrowRight size={17} weight="bold" />
                  </>
                )}
              </button>
            </div>
          )}
        </div>
        )
      ) : state.lifecycle === 'transferring' || state.lifecycle === 'completed' ? (
        /* =========================================================
           TRANSFERRING / COMPLETED: Focused Single Card
           ========================================================= */
        <div ref={cardRef} className="w-full max-w-[460px] space-y-4">
          <SpeedSparkline
            speedBps={state.speedBps}
            etaBps={state.etaBps}
            peerHealth={state.peerHealth}
            peerLabel="Recipient"
            history={state.speedHistory}
            transferredBytes={transferredBytes}
            totalBytes={requestedTotalBytes}
            label={state.lifecycle === 'completed' ? 'Transfer complete' : 'Sending'}
            diagnostics={state.diagnostics}
            currentFileName={activeFileInfo?.name}
            fileIndex={activeFileInfo?.index}
            fileCount={activeFileInfo?.count}
          />

          <div className="ferry-card overflow-hidden rounded-[26px]">
            <div className="p-5">
              {state.lifecycle === 'completed' && (
                <div className="mb-4 flex items-center gap-3 rounded-2xl bg-emerald-50 px-4 py-3 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300">
                  <CheckCircle size={24} weight="fill" className="jiggle-float shrink-0 text-emerald-500" />
                  <div className="text-[13px]">
                    <div className="font-bold">All files received &amp; verified</div>
                    <div className="opacity-80">SHA-256 integrity check passed.</div>
                  </div>
                </div>
              )}

              <div className="max-h-60 divide-y divide-slate-100 overflow-y-auto dark:divide-white/[0.06]">
                {items.map((item) => (
                  <FileRow
                    key={item.meta.id}
                    file={item.meta}
                    progress={state.fileProgress[item.meta.id]}
                  />
                ))}
              </div>
            </div>

            <div className="ferry-card-well flex items-center justify-between gap-3 border-t border-slate-200/70 px-5 py-3.5 dark:border-white/[0.06]">
              <span className="text-[12px] font-medium text-slate-600 dark:text-slate-300">
                {state.lifecycle === 'completed'
                  ? 'You can safely close this tab.'
                  : 'Keep this tab open while sending.'}
              </span>
              <button
                type="button"
                onClick={() => {
                  endSession();
                  if (state.lifecycle === 'completed') setItems([]);
                }}
                className="ferry-pill jiggle-hover jiggle-tap cursor-pointer rounded-full px-3.5 py-1.5 text-[12px] font-semibold text-slate-800 dark:text-white"
              >
                {state.lifecycle === 'completed' ? 'Send another' : 'End'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* =========================================================
           READY TO SEND: Iconic Single Centered Card
           (QR + Copy Link + Big Bricolage 6-digit Code + Status)
           ========================================================= */
        <div ref={cardRef} className="ferry-card w-full max-w-[440px] overflow-hidden rounded-[28px] text-center">
          <div className="px-6 pb-6 pt-8 sm:px-8">
            <h1 className="font-display text-[30px] font-bold leading-[1.08] tracking-[-0.03em] text-slate-900 sm:text-[34px] dark:text-white">
              {state.recipientConnected ? 'Connected' : 'Ready to send'}
            </h1>
            <p className="mt-1.5 text-[14px] text-slate-500 dark:text-slate-400">
              {label ? `${label} · ` : ''}Open this link on the other device.
            </p>

            {/* Monochrome Integrated QR with Official Ferry Mark */}
            <div className="jiggle-soft-hover mx-auto my-6 inline-flex items-center justify-center rounded-[24px] border border-slate-200/80 bg-white p-4 shadow-[0_8px_28px_-10px_rgba(30,58,138,0.2)]">
              {state.shareUrl && (
                <QRCodeSVG
                  value={state.shareUrl}
                  size={184}
                  level="H"
                  bgColor="#ffffff"
                  fgColor="#1e3a8a"
                  imageSettings={{
                    src: '/ferry-qr-mark.svg',
                    width: 36,
                    height: 31,
                    excavate: true,
                  }}
                />
              )}
            </div>

            {/* Inline Copy Link Pill + Share */}
            <div className="flex w-full items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-slate-200 bg-slate-50/90 py-1.5 pl-3.5 pr-1.5 dark:border-white/10 dark:bg-white/[0.06]">
                <LinkSimple size={15} className="shrink-0 text-slate-400" />
                <span className="min-w-0 flex-1 truncate text-left text-[12px] text-slate-600 dark:text-slate-300">
                  {displayShortUrl}
                </span>
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="ferry-pill jiggle-tap inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-3 py-1.5 text-[12px] font-semibold text-slate-900 dark:text-white"
                >
                  {copiedLink ? <Check size={13} weight="bold" className="text-emerald-600" /> : <Copy size={13} />}
                  {copiedLink ? 'Copied' : 'Copy'}
                </button>
              </div>

              {'share' in navigator && (
                <button
                  type="button"
                  onClick={handleNativeShare}
                  aria-label="Share link"
                  title="Share link"
                  className="ferry-pill jiggle-hover jiggle-tap flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-slate-700 dark:text-white"
                >
                  <ShareNetwork size={16} weight="bold" />
                </button>
              )}
            </div>

            {/* Big Expressive Bricolage Grotesque 6-Digit Code */}
            <button
              type="button"
              onClick={handleCopyCode}
              title="Click to copy 6-digit code"
              className="jiggle-hover jiggle-tap group mt-6 block w-full cursor-pointer rounded-2xl py-1 transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.04]"
            >
              <div className="font-display tabular-nums text-[44px] font-bold leading-none tracking-[0.06em] text-slate-900 sm:text-[48px] dark:text-white">
                {formattedCode}
              </div>
              <div className="mt-1.5 text-[12px] text-slate-500 dark:text-slate-400">
                {copiedCode ? (
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                    Code copied!
                  </span>
                ) : (
                  'Or type this code on the other device'
                )}
              </div>
            </button>

            {/* Status Pill */}
            <div className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#eef2ff] px-3.5 py-1.5 text-[12px] font-semibold text-[#3b6ef5] dark:bg-[#3b6ef5]/20 dark:text-[#8eb0ff]">
              <span
                className={`h-2 w-2 rounded-full ${
                  state.recipientConnected
                    ? 'bg-emerald-500'
                    : 'animate-pulse bg-[#3b6ef5] dark:bg-[#7da3ff]'
                }`}
              />
              {state.recipientConnected
                ? 'Peer connected - ready to send'
                : 'Waiting for the other device'}
            </div>

            {!backendStatus.isOnline && !state.recipientConnected && (
              <div className="mt-3 flex justify-center">
                <BackendStatusBadge
                  status={backendStatus.status}
                  elapsedSeconds={backendStatus.elapsedSeconds}
                  onRetry={backendStatus.retry}
                />
              </div>
            )}
          </div>

          {/* Tinted Bottom Strip (Honest P2P lifecycle + files drawer) */}
          <div className="ferry-card-well border-t border-slate-200/70 px-6 py-4 dark:border-white/[0.06]">
            <div className="flex items-center justify-center gap-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200">
              <CloudSlash size={15} weight="duotone" className="shrink-0 text-[#3b6ef5] dark:text-[#7da3ff]" />
              <span>This link stops working when you close this tab.</span>
            </div>

            <div className="mt-3 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setShowFilesDrawer((v) => !v)}
                className="ferry-pill jiggle-hover jiggle-tap inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-semibold text-slate-800 dark:text-white"
              >
                <span>
                  {items.length} {items.length === 1 ? 'file' : 'files'} · {formatBytes(totalSize)}
                </span>
                {showFilesDrawer ? <CaretUp size={12} /> : <CaretDown size={12} />}
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="ferry-pill jiggle-hover jiggle-tap inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1.5 text-[12px] font-semibold text-[#3b6ef5] dark:text-[#8eb0ff]"
              >
                <FilePlus size={14} weight="bold" />
                Add
              </button>

              <button
                type="button"
                onClick={endSession}
                className="jiggle-tap inline-flex cursor-pointer items-center gap-1 rounded-full px-3 py-1.5 text-[12px] font-semibold text-rose-600 transition-colors hover:bg-rose-500/10 dark:text-rose-400"
              >
                <Power size={14} weight="bold" />
                End
              </button>
            </div>

            {showFilesDrawer && (
              <div className="animate-pop-in mt-3 max-h-48 divide-y divide-slate-200/60 overflow-y-auto rounded-2xl bg-white p-1.5 text-left dark:divide-white/[0.06] dark:bg-white/[0.04]">
                {items.map((item) => (
                  <FileRow
                    key={item.meta.id}
                    file={item.meta}
                    progress={state.fileProgress[item.meta.id]}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
