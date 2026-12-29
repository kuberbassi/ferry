import { useCallback, useEffect, useRef, useState } from 'react';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  ACK_WAIT_TIMEOUT_MS,
  BUFFERED_LOW_THRESHOLD,
  CHUNK_SIZE,
  ConnectionMode,
  DataControlMessage,
  DISK_READ_SIZE,
  encodeChunkFrame,
  ExpiryPolicy,
  FileProgressState,
  IN_FLIGHT_WINDOW_STEP_BYTES,
  INITIAL_IN_FLIGHT_WINDOW_BYTES,
  MAX_BUFFERED_AMOUNT,
  MAX_CONCURRENT_FILES,
  MAX_IN_FLIGHT_WINDOW_BYTES,
  MIN_IN_FLIGHT_WINDOW_BYTES,
  PREFERRED_SCTP_CHUNK_SIZE,
  PROTOCOL_VERSION,
  RouteDiagnostics,
  SessionLifecycle,
  TransferDiagnostics,
} from '../lib/protocol';
import { LocalTransferItem } from '../lib/fileCollector';
import {
  createTransferSession,
  fetchClientConfig,
  revokeTransferSession,
  SignallingClient,
} from '../lib/signalling';
import {
  detectRouteDiagnostics,
  getStunOnlyIceServers,
  hasTurnServer,
  STUN_ONLY_TIMEOUT_MS,
} from '../lib/rtcStats';
import { createBgInterval } from '../lib/bgTimer';

const EMPTY_ROUTE: RouteDiagnostics = {
  mode: 'unknown',
  localCandidateType: null,
  remoteCandidateType: null,
  relayProtocol: null,
  roundTripTimeMs: null,
};

export type PeerHealth = 'active' | 'buffering' | 'stalled';

export interface SenderSessionState {
  lifecycle: SessionLifecycle;
  sessionId: string | null;
  senderToken: string | null;
  pairingCode: string | null;
  shareUrl: string | null;
  expiresAtMs: number | null;
  expiryPolicy: ExpiryPolicy;
  hasTurnRelay: boolean;
  connectionMode: ConnectionMode;
  recipientConnected: boolean;
  fileProgress: Record<string, FileProgressState>;
  speedBps: number;
  etaBps: number;
  peerHealth: PeerHealth;
  speedHistory: number[];
  errorMessage: string | null;
  diagnostics: TransferDiagnostics;
}

export function useSenderSession(
  items: LocalTransferItem[],
  label: string,
  expiryPolicy: ExpiryPolicy,
  ttlSeconds: number
) {
  const [state, setState] = useState<SenderSessionState>({
    lifecycle: 'draft',
    sessionId: null,
    senderToken: null,
    pairingCode: null,
    shareUrl: null,
    expiresAtMs: null,
    expiryPolicy,
    hasTurnRelay: false,
    connectionMode: 'unknown',
    recipientConnected: false,
    fileProgress: {},
    speedBps: 0,
    etaBps: 0,
    peerHealth: 'active',
    speedHistory: [],
    errorMessage: null,
    diagnostics: {
      route: EMPTY_ROUTE,
      bufferedAmount: 0,
      maxMessageSize: null,
      senderQueueBps: 0,
      receiverAckedBps: 0,
      backpressureWaitMs: 0,
      diskIoWaitMs: 0,
      hashMs: 0,
    },
  });

  const itemsRef = useRef<LocalTransferItem[]>(items);
  itemsRef.current = items;

  const labelRef = useRef(label);
  labelRef.current = label;

  const manifestVersionRef = useRef(1);
  const signallingRef = useRef<SignallingClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const sessionInfoRef = useRef<{ id: string; token: string } | null>(null);
  const activeRecipientIdRef = useRef<string | null>(null);
  const cancelledFilesRef = useRef<Set<string>>(new Set());
  const streamingQueueRef = useRef<{ fileId: string; startOffset: number }[]>([]);
  const activeWorkersRef = useRef(0);
  const fileSeqCounterRef = useRef(1);
  const bytesSinceSampleRef = useRef(0);
  const ackedBytesSinceSampleRef = useRef(0);
  const lastSampleTsRef = useRef(performance.now());
  const stopStatsTimerRef = useRef<(() => void) | null>(null);
  const ackedBytesRef = useRef<Map<string, number>>(new Map());
  const ackWaitersRef = useRef<Set<() => void>>(new Set());
  const hasReceivedAnyAckRef = useRef(false);
  const inFlightBytesRef = useRef(0);
  const inFlightWindowRef = useRef(INITIAL_IN_FLIGHT_WINDOW_BYTES);
  const negotiatedChunkSizeRef = useRef(CHUNK_SIZE);
  const lastAckTsRef = useRef(0);
  const etaSamplesRef = useRef<{ ts: number; bytes: number }[]>([]);
  const lastPeerActivityTsRef = useRef(0);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const turnFallbackTimerRef = useRef<number | null>(null);
  const iceDisconnectTimerRef = useRef<number | null>(null);
  const startTurnFallbackRef = useRef<(() => void) | null>(null);
  const triggerIceRestartRef = useRef<(() => void) | null>(null);
  const activeStreamGenRef = useRef<Map<string, number>>(new Map());
  const streamInterruptWaitersRef = useRef<Set<() => void>>(new Set());
  const backpressureWaitMsRef = useRef(0);
  const diskIoWaitMsRef = useRef(0);
  const hashMsRef = useRef(0);
  const lastStallRestartTsRef = useRef(0);

  const sendControl = useCallback((msg: DataControlMessage) => {
    const dc = dcRef.current;
    if (dc && dc.readyState === 'open') {
      dc.send(JSON.stringify(msg));
    }
  }, []);

  const broadcastManifest = useCallback(() => {
    manifestVersionRef.current += 1;
    sendControl({
      v: PROTOCOL_VERSION,
      type: 'manifest',
      version: manifestVersionRef.current,
      label: labelRef.current.trim() || undefined,
      files: itemsRef.current.map((i) => i.meta),
    });
  }, [sendControl]);

  // Live collection update when items change while session is active
  useEffect(() => {
    if (
      dcRef.current?.readyState === 'open' &&
      (state.lifecycle === 'waiting' ||
        state.lifecycle === 'connecting' ||
        state.lifecycle === 'transferring' ||
        state.lifecycle === 'completed')
    ) {
      broadcastManifest();
    }
  }, [items, broadcastManifest, state.lifecycle]);

  const cleanupPeer = useCallback(() => {
    if (turnFallbackTimerRef.current !== null) {
      window.clearTimeout(turnFallbackTimerRef.current);
      turnFallbackTimerRef.current = null;
    }
    if (iceDisconnectTimerRef.current !== null) {
      window.clearTimeout(iceDisconnectTimerRef.current);
      iceDisconnectTimerRef.current = null;
    }
    startTurnFallbackRef.current = null;
    triggerIceRestartRef.current = null;
    if (stopStatsTimerRef.current) {
      stopStatsTimerRef.current();
      stopStatsTimerRef.current = null;
    }
    if (dcRef.current) {
      dcRef.current.close();
      dcRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    activeWorkersRef.current = 0;
    streamingQueueRef.current = [];
    bytesSinceSampleRef.current = 0;
    cancelledFilesRef.current.clear();
    pendingCandidatesRef.current = [];
    activeStreamGenRef.current.clear();
    ackedBytesRef.current.clear();
    hasReceivedAnyAckRef.current = false;
    inFlightBytesRef.current = 0;
    inFlightWindowRef.current = INITIAL_IN_FLIGHT_WINDOW_BYTES;
    lastAckTsRef.current = 0;
    etaSamplesRef.current = [];
    lastPeerActivityTsRef.current = 0;
    lastStallRestartTsRef.current = 0;
    for (const wake of ackWaitersRef.current) wake();
    ackWaitersRef.current.clear();
    for (const interrupt of streamInterruptWaitersRef.current) interrupt();
    streamInterruptWaitersRef.current.clear();
  }, []);

  const resetInflightProgress = useCallback(() => {
    setState((prev) => {
      const next: Record<string, FileProgressState> = {};
      for (const [id, p] of Object.entries(prev.fileProgress)) {
        if (p.status === 'verified') {
          next[id] = p;
        }
      }
      return {
        ...prev,
        fileProgress: next,
        speedBps: 0,
      };
    });
  }, []);

  const waitForInFlightWindow = (
    dc: RTCDataChannel,
    fileId: string,
    sentBytes: number,
    myGen: number
  ): Promise<void> => {
    // Only pace once the receiver has started sending chunk_acks (prevents stalling
    // on tiny files or legacy receivers that don't emit chunk_ack).
    if (!hasReceivedAnyAckRef.current || dc.readyState !== 'open') {
      return Promise.resolve();
    }
    const acked = ackedBytesRef.current.get(fileId) ?? 0;
    const inFlight = Math.max(0, sentBytes - acked);
    inFlightBytesRef.current = inFlight;
    if (inFlight <= inFlightWindowRef.current) {
      return Promise.resolve();
    }
    const waitStart = performance.now();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        backpressureWaitMsRef.current += performance.now() - waitStart;
        ackWaitersRef.current.delete(wake);
        resolve();
      };
      const wake = () => {
        const curAcked = ackedBytesRef.current.get(fileId) ?? 0;
        const curInFlight = Math.max(0, sentBytes - curAcked);
        inFlightBytesRef.current = curInFlight;
        const cancelled = cancelledFilesRef.current.has(fileId);
        const superseded = activeStreamGenRef.current.get(fileId) !== myGen;
        if (
          dc.readyState !== 'open' ||
          cancelled ||
          superseded ||
          curInFlight <= inFlightWindowRef.current / 2
        ) {
          finish();
        }
      };
      const timer = window.setTimeout(finish, ACK_WAIT_TIMEOUT_MS);
      ackWaitersRef.current.add(wake);
    });
  };

  const waitForBufferDrain = (
    dc: RTCDataChannel,
    fileId: string,
    myGen: number
  ): Promise<boolean> => {
    if (dc.bufferedAmount <= MAX_BUFFERED_AMOUNT || dc.readyState !== 'open') {
      return Promise.resolve(dc.readyState === 'open');
    }
    const waitStart = performance.now();
    return new Promise((resolve) => {
      let done = false;
      let stopPoll: (() => void) | null = null;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        window.clearTimeout(timeoutId);
        backpressureWaitMsRef.current += performance.now() - waitStart;
        dc.removeEventListener('bufferedamountlow', onLow);
        streamInterruptWaitersRef.current.delete(onInterrupt);
        if (stopPoll) stopPoll();
        resolve(ok);
      };
      const onLow = () => finish(dc.readyState === 'open');
      const onInterrupt = () => {
        if (
          dc.readyState !== 'open' ||
          cancelledFilesRef.current.has(fileId) ||
          activeStreamGenRef.current.get(fileId) !== myGen
        ) {
          finish(false);
        }
      };
      // Safety ceiling so a congested/dropped path never deadlocks the sender forever
      const timeoutId = window.setTimeout(() => {
        triggerIceRestartRef.current?.();
        finish(dc.readyState === 'open');
      }, 20_000);
      dc.addEventListener('bufferedamountlow', onLow);
      streamInterruptWaitersRef.current.add(onInterrupt);
      // Unthrottled Web Worker poll so background tab switching never stalls WebRTC
      stopPoll = createBgInterval(() => {
        if (
          dc.readyState !== 'open' ||
          cancelledFilesRef.current.has(fileId) ||
          activeStreamGenRef.current.get(fileId) !== myGen
        ) {
          finish(false);
          return;
        }
        if (dc.bufferedAmount <= BUFFERED_LOW_THRESHOLD) {
          finish(true);
        }
      }, 20);
    });
  };

  const streamSingleFile = useCallback(
    async (req: { fileId: string; startOffset: number }) => {
      const dc = dcRef.current;
      if (!dc || dc.readyState !== 'open') return;
      if (cancelledFilesRef.current.has(req.fileId)) {
        cancelledFilesRef.current.delete(req.fileId);
        return;
      }

      const item = itemsRef.current.find((i) => i.meta.id === req.fileId);
      if (!item) return;

      const myGen = (activeStreamGenRef.current.get(req.fileId) ?? 0) + 1;
      activeStreamGenRef.current.set(req.fileId, myGen);

      const fileSeq = fileSeqCounterRef.current++;
      const file = item.file;
      const startOffset = Math.max(0, Math.min(req.startOffset, file.size));
      // Keep ACK baseline aligned when resuming so in-flight math never spikes falsely
      ackedBytesRef.current.set(
        req.fileId,
        Math.max(ackedBytesRef.current.get(req.fileId) ?? 0, startOffset)
      );
      const maxSctp = pcRef.current?.sctp?.maxMessageSize;
      // Negotiate up to 128 KB SCTP payload when supported (halves frame overhead vs 64 KB)
      // while always respecting a smaller negotiated pc.sctp.maxMessageSize.
      const effectiveChunkSize =
        maxSctp && maxSctp > 16384
          ? Math.min(PREFERRED_SCTP_CHUNK_SIZE, Math.max(16384, maxSctp - 64))
          : CHUNK_SIZE;
      negotiatedChunkSizeRef.current = effectiveChunkSize;

      setState((prev) => ({
        ...prev,
        lifecycle: 'transferring',
        fileProgress: {
          ...prev.fileProgress,
          [req.fileId]: {
            fileId: req.fileId,
            bytesTransferred: startOffset,
            totalBytes: file.size,
            status: 'transferring',
          },
        },
      }));

      signallingRef.current?.send({
        type: 'status_update',
        state: 'transferring',
      });

      sendControl({
        v: PROTOCOL_VERSION,
        type: 'file_start',
        fileId: req.fileId,
        fileSeq,
        startOffset,
        size: file.size,
      });

      const hasher = sha256.create();
      if (startOffset > 0) {
        let hashPos = 0;
        while (hashPos < startOffset) {
          const end = Math.min(hashPos + DISK_READ_SIZE, startOffset);
          const buf = await file.slice(hashPos, end).arrayBuffer();
          hasher.update(new Uint8Array(buf));
          hashPos = end;
        }
      }

      let offset = startOffset;
      let lastUiUpdate = performance.now();

      // Bounded double buffering: kick off the first 4 MB read immediately,
      // and prefetch the next 4 MB batch WHILE the current batch is hashing & sending.
      let pendingRead: Promise<ArrayBuffer> | null =
        offset < file.size
          ? file.slice(offset, Math.min(offset + DISK_READ_SIZE, file.size)).arrayBuffer()
          : null;

      while (offset < file.size && pendingRead) {
        if (!dcRef.current || dcRef.current.readyState !== 'open') {
          throw new Error('Data channel closed during transfer');
        }
        // If superseded by a newer resume request for the same fileId, exit silently
        if (activeStreamGenRef.current.get(req.fileId) !== myGen) {
          return;
        }
        if (cancelledFilesRef.current.has(req.fileId)) {
          cancelledFilesRef.current.delete(req.fileId);
          sendControl({
            v: PROTOCOL_VERSION,
            type: 'file_cancel',
            fileId: req.fileId,
          });
          setState((prev) => ({
            ...prev,
            fileProgress: {
              ...prev.fileProgress,
              [req.fileId]: {
                fileId: req.fileId,
                bytesTransferred: offset,
                totalBytes: file.size,
                status: 'cancelled',
              },
            },
          }));
          return;
        }

        const batchEnd = Math.min(offset + DISK_READ_SIZE, file.size);
        const readStart = performance.now();
        const batchBuf = await pendingRead;
        diskIoWaitMsRef.current += performance.now() - readStart;

        // Overlap next disk read with hashing & DataChannel sending (max 8 MB in flight)
        pendingRead =
          batchEnd < file.size
            ? file.slice(batchEnd, Math.min(batchEnd + DISK_READ_SIZE, file.size)).arrayBuffer()
            : null;

        const batchBytes = new Uint8Array(batchBuf);
        const hashStart = performance.now();
        hasher.update(batchBytes);
        hashMsRef.current += performance.now() - hashStart;

        let batchPos = 0;
        while (batchPos < batchBytes.byteLength) {
          if (!dcRef.current || dcRef.current.readyState !== 'open') {
            throw new Error('Data channel closed during transfer');
          }
          if (activeStreamGenRef.current.get(req.fileId) !== myGen) {
            return;
          }
          if (cancelledFilesRef.current.has(req.fileId)) {
            cancelledFilesRef.current.delete(req.fileId);
            sendControl({
              v: PROTOCOL_VERSION,
              type: 'file_cancel',
              fileId: req.fileId,
            });
            setState((prev) => ({
              ...prev,
              fileProgress: {
                ...prev.fileProgress,
                [req.fileId]: {
                  fileId: req.fileId,
                  bytesTransferred: offset + batchPos,
                  totalBytes: file.size,
                  status: 'cancelled',
                },
              },
            }));
            return;
          }

          const curSentOffset = offset + batchPos;
          const curAckedOffset = ackedBytesRef.current.get(req.fileId) ?? 0;
          inFlightBytesRef.current = Math.max(0, curSentOffset - curAckedOffset);
          if (
            hasReceivedAnyAckRef.current &&
            dc.readyState === 'open' &&
            inFlightBytesRef.current > inFlightWindowRef.current
          ) {
            await waitForInFlightWindow(dc, req.fileId, curSentOffset, myGen);
          }
          if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT && dc.readyState === 'open') {
            const canContinue = await waitForBufferDrain(dc, req.fileId, myGen);
            if (!canContinue) {
              if (activeStreamGenRef.current.get(req.fileId) !== myGen) {
                return;
              }
              if (cancelledFilesRef.current.has(req.fileId)) {
                continue;
              }
              throw new Error('Data channel closed while draining buffer');
            }
          }

          if (!dcRef.current || dcRef.current.readyState !== 'open') {
            throw new Error('Data channel closed during transfer');
          }
          const chunkEnd = Math.min(batchPos + effectiveChunkSize, batchBytes.byteLength);
          const chunk = batchBytes.subarray(batchPos, chunkEnd);
          const frame = encodeChunkFrame(fileSeq, offset + batchPos, chunk);
          try {
            dc.send(frame);
          } catch {
            triggerIceRestartRef.current?.();
            throw new Error('Data channel send failed during transfer');
          }

          batchPos = chunkEnd;
          bytesSinceSampleRef.current += chunk.byteLength;

          const now = performance.now();
          const uiInterval = document.hidden ? 500 : 80;
          if (now - lastUiUpdate >= uiInterval) {
            lastUiUpdate = now;
            const currentSent = offset + batchPos;
            setState((prev) => ({
              ...prev,
              fileProgress: {
                ...prev.fileProgress,
                [req.fileId]: {
                  fileId: req.fileId,
                  bytesTransferred: currentSent,
                  totalBytes: file.size,
                  status: 'transferring',
                },
              },
            }));
          }
        }

        offset = batchEnd;
      }

      if (
        offset === file.size &&
        !cancelledFilesRef.current.has(req.fileId) &&
        activeStreamGenRef.current.get(req.fileId) === myGen
      ) {
        setState((prev) => ({
          ...prev,
          fileProgress: {
            ...prev.fileProgress,
            [req.fileId]: {
              fileId: req.fileId,
              bytesTransferred: file.size,
              totalBytes: file.size,
              status: 'verifying',
            },
          },
        }));
        const digest = bytesToHex(hasher.digest());
        sendControl({
          v: PROTOCOL_VERSION,
          type: 'file_eof',
          fileId: req.fileId,
          fileSeq,
          sha256: digest,
          totalBytes: file.size,
        });
      }
    },
    [sendControl]
  );

  const processStreamQueue = useCallback(() => {
    const runWorker = async () => {
      activeWorkersRef.current += 1;
      try {
        while (streamingQueueRef.current.length > 0) {
          const dc = dcRef.current;
          if (!dc || dc.readyState !== 'open') break;
          const req = streamingQueueRef.current.shift();
          if (!req) break;
          await streamSingleFile(req);
        }
      } catch (err) {
        console.error('Streaming error:', err);
      } finally {
        activeWorkersRef.current -= 1;
      }
    };

    const needed = Math.min(
      MAX_CONCURRENT_FILES - activeWorkersRef.current,
      streamingQueueRef.current.length
    );
    for (let i = 0; i < needed; i++) {
      runWorker();
    }
  }, [streamSingleFile]);

  const setupPeerForRecipient = useCallback(
    async (recipientId: string, iceServers: RTCIceServer[]) => {
      cleanupPeer();
      activeRecipientIdRef.current = recipientId;

      const turnAvailable = hasTurnServer(iceServers);
      const stunOnlyServers = turnAvailable ? getStunOnlyIceServers(iceServers) : iceServers;
      const initialIceServers = stunOnlyServers.length > 0 ? stunOnlyServers : iceServers;
      let turnEnabled = !turnAvailable || stunOnlyServers.length === 0;

      const pc = new RTCPeerConnection({
        iceServers: initialIceServers,
        iceCandidatePoolSize: 4,
      });
      pcRef.current = pc;

      const dc = pc.createDataChannel('ferry-transfer', { ordered: true });
      dc.binaryType = 'arraybuffer';
      dc.bufferedAmountLowThreshold = BUFFERED_LOW_THRESHOLD;
      dcRef.current = dc;

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          signallingRef.current?.send({
            type: 'ice_candidate',
            candidate: event.candidate.toJSON(),
            recipient_id: recipientId,
          });
        }
      };

      const clearTurnFallbackTimer = () => {
        if (turnFallbackTimerRef.current !== null) {
          window.clearTimeout(turnFallbackTimerRef.current);
          turnFallbackTimerRef.current = null;
        }
      };

      const clearIceDisconnectTimer = () => {
        if (iceDisconnectTimerRef.current !== null) {
          window.clearTimeout(iceDisconnectTimerRef.current);
          iceDisconnectTimerRef.current = null;
        }
      };

      let iceRestarting = false;
      const triggerIceRestart = async () => {
        if (iceRestarting || pcRef.current !== pc || pc.signalingState === 'closed') return;
        clearTurnFallbackTimer();
        clearIceDisconnectTimer();
        iceRestarting = true;
        try {
          if (!turnEnabled && turnAvailable) {
            try {
              pc.setConfiguration({ iceServers, iceCandidatePoolSize: 4 });
              turnEnabled = true;
            } catch {
              // Keep existing ICE configuration if browser rejects setConfiguration
            }
          }
          const offer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(offer);
          signallingRef.current?.send({
            type: 'offer',
            sdp: offer.sdp,
            recipient_id: recipientId,
          });
        } catch {
          // Ignore transient ICE restart failure
        } finally {
          window.setTimeout(() => {
            iceRestarting = false;
          }, 3000);
        }
      };
      triggerIceRestartRef.current = () => {
        void triggerIceRestart();
      };

      startTurnFallbackRef.current = () => {
        if (
          turnEnabled ||
          !turnAvailable ||
          turnFallbackTimerRef.current !== null ||
          pcRef.current !== pc ||
          pc.signalingState === 'closed' ||
          pc.iceConnectionState === 'connected' ||
          pc.iceConnectionState === 'completed' ||
          dc.readyState === 'open'
        ) {
          return;
        }
        turnFallbackTimerRef.current = window.setTimeout(() => {
          turnFallbackTimerRef.current = null;
          if (
            !turnEnabled &&
            pcRef.current === pc &&
            pc.signalingState !== 'closed' &&
            pc.iceConnectionState !== 'connected' &&
            pc.iceConnectionState !== 'completed' &&
            dc.readyState !== 'open'
          ) {
            triggerIceRestart();
          }
        }, STUN_ONLY_TIMEOUT_MS);
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'checking') {
          startTurnFallbackRef.current?.();
        } else if (pc.iceConnectionState === 'disconnected') {
          // Debounce transient Wi-Fi jitter (1.5s) before restarting ICE
          if (iceDisconnectTimerRef.current === null) {
            iceDisconnectTimerRef.current = window.setTimeout(() => {
              iceDisconnectTimerRef.current = null;
              if (
                pcRef.current === pc &&
                pc.iceConnectionState !== 'connected' &&
                pc.iceConnectionState !== 'completed'
              ) {
                triggerIceRestart();
              }
            }, 1_500);
          }
        } else if (pc.iceConnectionState === 'failed') {
          clearIceDisconnectTimer();
          triggerIceRestart();
        } else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          clearTurnFallbackTimer();
          clearIceDisconnectTimer();
          detectRouteDiagnostics(pc).then((route) => {
            setState((prev) => ({
              ...prev,
              connectionMode: route.mode,
              diagnostics: { ...prev.diagnostics, route },
            }));
          });
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          clearTurnFallbackTimer();
          clearIceDisconnectTimer();
          detectRouteDiagnostics(pc).then((route) => {
            setState((prev) => ({
              ...prev,
              connectionMode: route.mode,
              diagnostics: { ...prev.diagnostics, route },
            }));
          });
        } else if (pc.connectionState === 'failed') {
          clearIceDisconnectTimer();
          triggerIceRestart();
        }
      };

      dc.onopen = () => {
        clearTurnFallbackTimer();
        setState((prev) => ({
          ...prev,
          recipientConnected: true,
          lifecycle: prev.lifecycle === 'waiting' || prev.lifecycle === 'connecting'
            ? 'connecting'
            : prev.lifecycle,
        }));

        sendControl({
          v: PROTOCOL_VERSION,
          type: 'hello',
          role: 'sender',
          capabilities: { directoryPicker: false },
        });
        broadcastManifest();

        detectRouteDiagnostics(pc).then((route) => {
          setState((prev) => ({
            ...prev,
            connectionMode: route.mode,
            diagnostics: { ...prev.diagnostics, route },
          }));
        });

        lastSampleTsRef.current = performance.now();
        bytesSinceSampleRef.current = 0;
        ackedBytesSinceSampleRef.current = 0;
        backpressureWaitMsRef.current = 0;
        diskIoWaitMsRef.current = 0;
        hashMsRef.current = 0;
        etaSamplesRef.current = [];
        lastPeerActivityTsRef.current = performance.now();
        let diagTick = 0;
        stopStatsTimerRef.current = createBgInterval(() => {
          diagTick += 1;
          // Refresh live ICE RTT / candidate pair every 2 seconds (4 x 500ms)
          if (diagTick % 4 === 0 && pcRef.current) {
            detectRouteDiagnostics(pcRef.current).then((route) => {
              setState((prev) => ({
                ...prev,
                connectionMode: route.mode,
                diagnostics: { ...prev.diagnostics, route },
              }));
            });
          }
          const now = performance.now();
          const dt = Math.max(0.1, (now - lastSampleTsRef.current) / 1000);
          const rawQueueBps = bytesSinceSampleRef.current / dt;
          const rawAckBps = ackedBytesSinceSampleRef.current / dt;
          const instantQueueBps = Number.isFinite(rawQueueBps) && rawQueueBps >= 0 ? rawQueueBps : 0;
          const instantAckBps = Number.isFinite(rawAckBps) && rawAckBps >= 0 ? rawAckBps : 0;
          const ackSampleDelta = ackedBytesSinceSampleRef.current;
          bytesSinceSampleRef.current = 0;
          ackedBytesSinceSampleRef.current = 0;
          lastSampleTsRef.current = now;
          const bufferedAmount = dcRef.current?.bufferedAmount ?? 0;
          const maxMessageSize = pcRef.current?.sctp?.maxMessageSize ?? null;

          // Rolling 12-second window for rock-steady ETA prediction
          const etaSampleBytes = ackSampleDelta > 0 || hasReceivedAnyAckRef.current ? ackSampleDelta : rawQueueBps * dt;
          etaSamplesRef.current.push({ ts: now, bytes: etaSampleBytes });
          const windowCutoff = now - 12_000;
          while (etaSamplesRef.current.length > 1 && etaSamplesRef.current[0].ts < windowCutoff) {
            etaSamplesRef.current.shift();
          }
          const etaSpanSec =
            etaSamplesRef.current.length >= 2
              ? Math.max(0.5, (now - etaSamplesRef.current[0].ts) / 1000)
              : dt;
          const etaTotalBytes = etaSamplesRef.current.reduce((s, e) => s + e.bytes, 0);
          const rollingEtaBps = etaTotalBytes / etaSpanSec;

          // Live peer presence / stall state based on time since last message from recipient
          const idleMs = lastPeerActivityTsRef.current > 0 ? now - lastPeerActivityTsRef.current : 0;
          const peerHealth: PeerHealth =
            idleMs > 10_000 ? 'stalled' : idleMs > 3_000 ? 'buffering' : 'active';

          // Proactively kick ICE restart if a transfer stalls silently (>12s)
          if (
            idleMs > 12_000 &&
            activeWorkersRef.current > 0 &&
            now - lastStallRestartTsRef.current > 12_000
          ) {
            lastStallRestartTsRef.current = now;
            triggerIceRestartRef.current?.();
          }

          // Adaptive 4-32 MB ACK-paced window tuning (AIMD)
          if (hasReceivedAnyAckRef.current) {
            const ackAgeMs = lastAckTsRef.current > 0 ? now - lastAckTsRef.current : 0;
            if (instantAckBps > 0 && inFlightBytesRef.current >= inFlightWindowRef.current * 0.65 && ackAgeMs < 1200) {
              inFlightWindowRef.current = Math.min(
                MAX_IN_FLIGHT_WINDOW_BYTES,
                inFlightWindowRef.current + IN_FLIGHT_WINDOW_STEP_BYTES
              );
            } else if (ackAgeMs > 2500) {
              inFlightWindowRef.current = Math.max(
                MIN_IN_FLIGHT_WINDOW_BYTES,
                Math.floor(inFlightWindowRef.current * 0.75)
              );
            }
          }

          setState((prev) => {
            const prevQueue = Number.isFinite(prev.diagnostics.senderQueueBps) ? prev.diagnostics.senderQueueBps : 0;
            const prevAck = Number.isFinite(prev.diagnostics.receiverAckedBps) ? prev.diagnostics.receiverAckedBps : 0;
            const smoothedQueue = prevQueue > 0 ? prevQueue * 0.65 + instantQueueBps * 0.35 : instantQueueBps;
            const smoothedAck = prevAck > 0 ? prevAck * 0.65 + instantAckBps * 0.35 : instantAckBps;
            // Drive visible speed from receiver-confirmed ACK throughput when flowing
            const displayBps = smoothedAck > 0 ? smoothedAck : smoothedQueue;
            const safeDisplay = Number.isFinite(displayBps) ? displayBps : 0;
            const safeEtaBps = Number.isFinite(rollingEtaBps) && rollingEtaBps > 0 ? rollingEtaBps : safeDisplay;
            return {
              ...prev,
              speedBps: safeDisplay,
              etaBps: safeEtaBps,
              peerHealth: prev.lifecycle === 'transferring' ? peerHealth : 'active',
              speedHistory: [...prev.speedHistory.slice(-29), safeDisplay],
              diagnostics: {
                ...prev.diagnostics,
                bufferedAmount,
                maxMessageSize,
                chunkSizeBytes: negotiatedChunkSizeRef.current,
                senderQueueBps: Number.isFinite(smoothedQueue) ? smoothedQueue : 0,
                receiverAckedBps: Number.isFinite(smoothedAck) ? smoothedAck : 0,
                backpressureWaitMs: Math.round(backpressureWaitMsRef.current),
                diskIoWaitMs: Math.round(diskIoWaitMsRef.current),
                hashMs: Math.round(hashMsRef.current),
                inFlightBytes: inFlightBytesRef.current,
                inFlightWindowBytes: inFlightWindowRef.current,
              },
            };
          });
        }, 500);
      };

      dc.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        lastPeerActivityTsRef.current = performance.now();
        try {
          const msg = JSON.parse(event.data) as DataControlMessage;
          if (msg.type === 'request_files') {
            for (const r of msg.requests) {
              cancelledFilesRef.current.delete(r.fileId);
              // Bump generation to immediately preempt any stalled in-flight loop for this fileId
              activeStreamGenRef.current.set(
                r.fileId,
                (activeStreamGenRef.current.get(r.fileId) ?? 0) + 1
              );
              // Deduplicate if already queued
              streamingQueueRef.current = streamingQueueRef.current.filter(
                (q) => q.fileId !== r.fileId
              );
            }
            for (const wake of ackWaitersRef.current) wake();
            for (const interrupt of streamInterruptWaitersRef.current) interrupt();
            streamingQueueRef.current.push(...msg.requests);
            processStreamQueue();
          } else if (msg.type === 'file_cancel') {
            cancelledFilesRef.current.add(msg.fileId);
            for (const wake of ackWaitersRef.current) wake();
            for (const interrupt of streamInterruptWaitersRef.current) interrupt();
          } else if (msg.type === 'chunk_ack') {
            hasReceivedAnyAckRef.current = true;
            lastAckTsRef.current = performance.now();
            const prevAck = ackedBytesRef.current.get(msg.fileId) ?? 0;
            const delta = Math.max(0, msg.ackedBytes - prevAck);
            ackedBytesRef.current.set(msg.fileId, Math.max(prevAck, msg.ackedBytes));
            ackedBytesSinceSampleRef.current += delta;
            for (const wake of ackWaitersRef.current) wake();
          } else if (msg.type === 'file_ack') {
            setState((prev) => {
              const existing = prev.fileProgress[msg.fileId];
              return {
                ...prev,
                fileProgress: {
                  ...prev.fileProgress,
                  [msg.fileId]: {
                    fileId: msg.fileId,
                    bytesTransferred: msg.receivedBytes,
                    totalBytes: existing?.totalBytes ?? msg.receivedBytes,
                    status: msg.status === 'verified' ? 'verified' : 'hash_mismatch',
                    error: msg.message,
                  },
                },
              };
            });
          } else if (msg.type === 'transfer_complete') {
            setState((prev) => ({
              ...prev,
              lifecycle: 'completed',
              speedBps: 0,
            }));
            signallingRef.current?.send({
              type: 'status_update',
              state: 'completed',
            });
            if (expiryPolicy === 'after_download' && sessionInfoRef.current) {
              // Give recipient a brief moment to finalize UI before closing signalling
              const { id, token } = sessionInfoRef.current;
              window.setTimeout(() => {
                revokeTransferSession(id, token).catch(() => {});
              }, 3000);
            }
          }
        } catch {
          // Ignore malformed control message
        }
      };

      dc.onclose = () => {
        for (const wake of ackWaitersRef.current) wake();
        for (const interrupt of streamInterruptWaitersRef.current) interrupt();
        // Keep verified & in-flight progress visible briefly so reconnect/resume feels seamless
        setState((prev) => ({
          ...prev,
          recipientConnected: false,
          speedBps: 0,
          peerHealth: prev.lifecycle === 'transferring' ? 'buffering' : 'active',
          lifecycle: prev.lifecycle === 'completed' ? 'completed' : 'waiting',
        }));
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      signallingRef.current?.send({
        type: 'offer',
        sdp: offer.sdp,
        recipient_id: recipientId,
      });
    },
    [broadcastManifest, cleanupPeer, expiryPolicy, processStreamQueue, sendControl]
  );

  const startSession = useCallback(async () => {
    if (itemsRef.current.length === 0) return;

    setState((prev) => ({
      ...prev,
      lifecycle: 'creating',
      errorMessage: null,
      fileProgress: {},
      speedBps: 0,
      speedHistory: [],
    }));

    try {
      const [config, created] = await Promise.all([
        fetchClientConfig(),
        createTransferSession({
          expiryPolicy,
          ttlSeconds,
          label: labelRef.current.trim() || undefined,
        }),
      ]);

      sessionInfoRef.current = {
        id: created.session_id,
        token: created.sender_token,
      };

      const shareUrl = `${window.location.origin}/?s=${created.session_id}#t=${created.recipient_token}`;

      const signalClient = new SignallingClient(
        async (signal) => {
          if (signal.type === 'joined') {
            setState((prev) => ({
              ...prev,
              lifecycle: 'waiting',
              sessionId: created.session_id,
              senderToken: created.sender_token,
              pairingCode: created.pairing_code ?? null,
              shareUrl,
              expiresAtMs: created.expires_at_ms,
              expiryPolicy: created.expiry_policy,
              hasTurnRelay: config.has_turn_relay,
            }));
          } else if (signal.type === 'peer_joined') {
            if (
              activeRecipientIdRef.current === signal.recipient_id &&
              dcRef.current &&
              (dcRef.current.readyState === 'open' || dcRef.current.readyState === 'connecting')
            ) {
              return;
            }
            setState((prev) => ({ ...prev, lifecycle: 'connecting' }));
            await setupPeerForRecipient(signal.recipient_id, config.ice_servers);
          } else if (signal.type === 'peer_left') {
            // Never tear down a live P2P DataChannel merely because the signalling WS blipped.
            if (dcRef.current?.readyState === 'open') {
              return;
            }
            cleanupPeer();
            resetInflightProgress();
            setState((prev) => ({
              ...prev,
              recipientConnected: false,
              connectionMode: 'unknown',
              lifecycle: prev.lifecycle === 'completed' ? 'completed' : 'waiting',
            }));
          } else if (signal.type === 'answer' && pcRef.current) {
            // Ignore stale/duplicate answers from before an ICE restart
            if (pcRef.current.signalingState !== 'have-local-offer') {
              return;
            }
            await pcRef.current.setRemoteDescription({
              type: 'answer',
              sdp: signal.sdp,
            }).catch(() => {});
            while (pendingCandidatesRef.current.length > 0) {
              const cand = pendingCandidatesRef.current.shift()!;
              await pcRef.current.addIceCandidate(cand).catch(() => {});
            }
            startTurnFallbackRef.current?.();
          } else if (signal.type === 'ice_candidate' && pcRef.current) {
            if (pcRef.current.remoteDescription) {
              await pcRef.current.addIceCandidate(signal.candidate).catch(() => {});
            } else {
              pendingCandidatesRef.current.push(signal.candidate);
            }
          } else if (signal.type === 'session_ended') {
            cleanupPeer();
            setState((prev) => ({
              ...prev,
              lifecycle: 'ended',
              recipientConnected: false,
            }));
          } else if (signal.type === 'error') {
            if (
              signal.code === 'session_superseded' ||
              signal.code === 'unauthorized' ||
              signal.code === 'not_found' ||
              signal.code === 'expired' ||
              signal.code === 'invalid_token'
            ) {
              cleanupPeer();
              signallingRef.current?.close();
            }
            setState((prev) => ({
              ...prev,
              lifecycle: 'failed',
              recipientConnected: false,
              errorMessage: signal.message,
            }));
          }
        },
        () => {
          // Never tear down an active or completed P2P DataChannel transfer just because
          // the signalling server went offline or restarted.
          const dcOpen = dcRef.current?.readyState === 'open';
          if (dcOpen) {
            return;
          }
          cleanupPeer();
          setState((prev) => {
            if (prev.lifecycle === 'ended' || prev.lifecycle === 'draft' || prev.lifecycle === 'completed') {
              return prev;
            }
            return {
              ...prev,
              lifecycle: 'ended',
              recipientConnected: false,
            };
          });
        },
        () => {
          // Signalling reconnected after a network blip: if ICE is degraded, restart right away.
          const pc = pcRef.current;
          if (
            pc &&
            pc.signalingState !== 'closed' &&
            (pc.iceConnectionState === 'disconnected' ||
              pc.iceConnectionState === 'failed' ||
              pc.iceConnectionState === 'checking' ||
              dcRef.current?.readyState !== 'open')
          ) {
            triggerIceRestartRef.current?.();
          }
        }
      );

      signallingRef.current = signalClient;
      await signalClient.connect();
      signalClient.send({
        type: 'join_sender',
        session_id: created.session_id,
        sender_token: created.sender_token,
      });
    } catch (err) {
      setState((prev) => ({
        ...prev,
        lifecycle: 'failed',
        errorMessage: err instanceof Error ? err.message : 'Failed to start transfer session',
      }));
    }
  }, [cleanupPeer, expiryPolicy, setupPeerForRecipient, ttlSeconds]);

  const endSession = useCallback(async () => {
    const info = sessionInfoRef.current;
    sessionInfoRef.current = null;
    cleanupPeer();
    signallingRef.current?.close();
    signallingRef.current = null;
    if (info) {
      await revokeTransferSession(info.id, info.token).catch(() => {});
    }
    setState((prev) => ({
      ...prev,
      lifecycle: 'draft',
      sessionId: null,
      senderToken: null,
      pairingCode: null,
      shareUrl: null,
      recipientConnected: false,
      connectionMode: 'unknown',
      speedBps: 0,
      speedHistory: [],
    }));
  }, [cleanupPeer]);

  const cancelFile = useCallback((fileId: string) => {
    cancelledFilesRef.current.add(fileId);
    for (const wake of ackWaitersRef.current) wake();
    for (const interrupt of streamInterruptWaitersRef.current) interrupt();
  }, []);

  useEffect(() => {
    const onOnline = () => {
      const pc = pcRef.current;
      if (
        pc &&
        pc.signalingState !== 'closed' &&
        (pc.iceConnectionState === 'disconnected' ||
          pc.iceConnectionState === 'failed' ||
          pc.iceConnectionState === 'checking')
      ) {
        triggerIceRestartRef.current?.();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  useEffect(() => {
    return () => {
      const info = sessionInfoRef.current;
      if (info) {
        revokeTransferSession(info.id, info.token).catch(() => {});
      }
      cleanupPeer();
      signallingRef.current?.close();
    };
  }, [cleanupPeer]);

  return {
    state,
    startSession,
    endSession,
    cancelFile,
  };
}
