import { useCallback, useEffect, useRef, useState } from 'react';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  ACK_INTERVAL_BYTES,
  ConnectionMode,
  DataControlMessage,
  decodeChunkFrame,
  FileProgressState,
  PROTOCOL_VERSION,
  RouteDiagnostics,
  SAFE_IN_MEMORY_LIMIT_BYTES,
  sanitizeRelativePath,
  SessionLifecycle,
  TransferDiagnostics,
  TransferFile,
  WRITE_BATCH_BYTES,
} from '../lib/protocol';
import {
  fetchClientConfig,
  fetchPublicSession,
  PublicSessionInfo,
  SignallingClient,
} from '../lib/signalling';
import {
  detectRouteDiagnostics,
  getStunOnlyIceServers,
  hasTurnServer,
} from '../lib/rtcStats';
import { createBgInterval } from '../lib/bgTimer';
import {
  clearResumeFile,
  getResumeMeta,
  purgeExpiredResumeData,
  readResumeBlocks,
  saveResumeBlock,
} from '../lib/resumeStore';

const EMPTY_ROUTE: RouteDiagnostics = {
  mode: 'unknown',
  localCandidateType: null,
  remoteCandidateType: null,
  relayProtocol: null,
  roundTripTimeMs: null,
};

interface IncomingFileWriter {
  fileId: string;
  meta: TransferFile;
  hasher: ReturnType<typeof sha256.create> | null;
  useWorkerHash: boolean;
  receivedBytes: number;
  savedBytes: number;
  lastAckedBytes: number;
  resumedFromBytes: number;
  // Pre-allocated 2 MB staging buffer eliminates per-chunk allocations & double copies
  stagingBuf: Uint8Array;
  stagingOffset: number;
  pendingBlockChunks: Uint8Array[];
  pendingBlockBytes: number;
  nextBlockIdx: number;
  chunks: BlobPart[];
  writable: FileSystemWritableFileStream | null;
  opfsHandle: FileSystemFileHandle | null;
  opfsDir: FileSystemDirectoryHandle | null;
  opfsName: string | null;
}

const OPFS_TEMP_DIR = 'ferry-downloads';
const OPFS_STALE_AGE_MS = 24 * 60 * 60 * 1000; // Only reap temp files older than 24h

async function openOpfsWriter(
  sessionId: string,
  fileId: string
): Promise<{
  writable: FileSystemWritableFileStream;
  handle: FileSystemFileHandle;
  dir: FileSystemDirectoryHandle;
  name: string;
} | null> {
  try {
    if (!('storage' in navigator) || typeof navigator.storage.getDirectory !== 'function') {
      return null;
    }
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(OPFS_TEMP_DIR, { create: true });
    const safeName = `${sessionId.slice(0, 8)}_${fileId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}_${Date.now()}.part`;
    const handle = await dir.getFileHandle(safeName, { create: true });
    if (typeof handle.createWritable !== 'function') {
      await dir.removeEntry(safeName).catch(() => {});
      return null;
    }
    const writable = await handle.createWritable();
    return { writable, handle, dir, name: safeName };
  } catch {
    return null;
  }
}

async function cleanupOpfsEntry(
  dir: FileSystemDirectoryHandle | null,
  name: string | null
): Promise<void> {
  if (!dir || !name) return;
  try {
    await dir.removeEntry(name);
  } catch {
    // Ignore already-deleted entries
  }
}

async function purgeStaleOpfsTempFiles(): Promise<void> {
  try {
    if (!('storage' in navigator) || typeof navigator.storage.getDirectory !== 'function') {
      return;
    }
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(OPFS_TEMP_DIR, { create: false });
    const iter = (dir as unknown as { keys?: () => AsyncIterable<string> }).keys;
    if (typeof iter !== 'function') return;
    const cutoff = Date.now() - OPFS_STALE_AGE_MS;
    for await (const key of iter.call(dir)) {
      // Only remove abandoned files whose embedded timestamp is older than 24h
      // so active transfers running in another tab are never touched.
      const match = key.match(/_(\d{13})\.part$/);
      if (match) {
        const createdMs = Number(match[1]);
        if (Number.isFinite(createdMs) && createdMs < cutoff) {
          await dir.removeEntry(key).catch(() => {});
        }
      }
    }
  } catch {
    // Directory does not exist yet or OPFS unsupported
  }
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014;
}

export type PeerHealth = 'active' | 'buffering' | 'stalled';

export interface RecipientSessionState {
  lifecycle: SessionLifecycle;
  sessionInfo: PublicSessionInfo | null;
  manifestLabel: string | null;
  files: TransferFile[];
  newlyAddedIds: string[];
  connectionMode: ConnectionMode;
  fileProgress: Record<string, FileProgressState>;
  speedBps: number;
  etaBps: number;
  peerHealth: PeerHealth;
  speedHistory: number[];
  errorMessage: string | null;
  directoryMode: boolean;
  diagnostics: TransferDiagnostics;
}

export function useRecipientSession(
  sessionId: string,
  recipientToken: string,
  backendReady = true
) {
  const [state, setState] = useState<RecipientSessionState>({
    lifecycle: 'connecting',
    sessionInfo: null,
    manifestLabel: null,
    files: [],
    newlyAddedIds: [],
    connectionMode: 'unknown',
    fileProgress: {},
    speedBps: 0,
    etaBps: 0,
    peerHealth: 'active',
    speedHistory: [],
    errorMessage: null,
    directoryMode: false,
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

  const signallingRef = useRef<SignallingClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const filesRef = useRef<TransferFile[]>([]);
  const seqToFileIdRef = useRef<Map<number, string>>(new Map());
  const writersRef = useRef<Map<string, IncomingFileWriter>>(new Map());
  const dirHandleRef = useRef<FileSystemDirectoryHandle | null>(null);
  const requestedIdsRef = useRef<string[]>([]);
  const completedIdsRef = useRef<Set<string>>(new Set());
  const endedBySenderRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const bytesSinceSampleRef = useRef(0);
  const lastSampleTsRef = useRef(performance.now());
  const lastProgressUiRef = useRef(0);
  const stopStatsTimerRef = useRef<(() => void) | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const etaSamplesRef = useRef<{ ts: number; bytes: number }[]>([]);
  const lastPeerActivityTsRef = useRef(0);
  const diskIoWaitMsRef = useRef(0);
  const hashMsRef = useRef(0);
  const hashWorkerRef = useRef<Worker | null>(null);
  const hashReqIdRef = useRef(1);
  const hashPendingRef = useRef<Map<number, (digest: string) => void>>(new Map());

  const ensureHashWorker = useCallback((): Worker | null => {
    if (hashWorkerRef.current) return hashWorkerRef.current;
    if (typeof Worker === 'undefined') return null;
    try {
      const worker = new Worker(
        new URL('../workers/sha256.worker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data as
          | { type: 'digest_result'; requestId: number; digest: string; elapsedMs: number }
          | { type: 'progress'; elapsedMs: number };
        if (msg.type === 'progress') {
          hashMsRef.current = msg.elapsedMs;
        } else if (msg.type === 'digest_result') {
          hashMsRef.current = msg.elapsedMs;
          const resolver = hashPendingRef.current.get(msg.requestId);
          if (resolver) {
            hashPendingRef.current.delete(msg.requestId);
            resolver(msg.digest);
          }
        }
      };
      hashWorkerRef.current = worker;
      return worker;
    } catch {
      return null;
    }
  }, []);

  const feedHasher = useCallback(
    (writer: IncomingFileWriter, bytes: Uint8Array) => {
      if (writer.useWorkerHash && hashWorkerRef.current) {
        // Copy once into a transferable ArrayBuffer so the worker hashes in parallel
        // without blocking dc.onmessage, disk writes, or chunk_ack.
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        hashWorkerRef.current.postMessage(
          { type: 'update', fileId: writer.fileId, buffer: copy.buffer },
          [copy.buffer]
        );
      } else if (writer.hasher) {
        const hashStart = performance.now();
        writer.hasher.update(bytes);
        hashMsRef.current += performance.now() - hashStart;
      }
    },
    []
  );

  const finalizeHasher = useCallback(async (writer: IncomingFileWriter): Promise<string> => {
    if (writer.useWorkerHash && hashWorkerRef.current) {
      const requestId = hashReqIdRef.current++;
      return new Promise<string>((resolve) => {
        hashPendingRef.current.set(requestId, resolve);
        hashWorkerRef.current!.postMessage({
          type: 'digest',
          fileId: writer.fileId,
          requestId,
        });
      });
    }
    return bytesToHex((writer.hasher ?? sha256.create()).digest());
  }, []);

  const sendControl = useCallback((msg: DataControlMessage) => {
    const dc = dcRef.current;
    if (dc && dc.readyState === 'open') {
      dc.send(JSON.stringify(msg));
    }
  }, []);

  const abortAllWriters = useCallback(() => {
    for (const writer of writersRef.current.values()) {
      writer.chunks = [];
      if (writer.useWorkerHash && hashWorkerRef.current) {
        hashWorkerRef.current.postMessage({ type: 'delete', fileId: writer.fileId });
      }
      if (writer.writable) {
        writer.writable.abort().catch(() => {});
      }
      if (writer.opfsDir && writer.opfsName) {
        cleanupOpfsEntry(writer.opfsDir, writer.opfsName);
      }
    }
    writersRef.current.clear();
  }, []);

  const getResumableOffset = useCallback(async (fileId: string, allowIdb: boolean): Promise<number> => {
    const writer = writersRef.current.get(fileId);
    if (writer && writer.receivedBytes > 0) {
      return writer.receivedBytes;
    }
    if (!allowIdb) return 0;
    const meta = await getResumeMeta(sessionId, fileId);
    return meta?.ackedBytes ?? 0;
  }, [sessionId]);

  const triggerFileDownload = (meta: TransferFile, blobOrFile: Blob) => {
    const url = URL.createObjectURL(blobOrFile);
    const a = document.createElement('a');
    a.href = url;
    a.download = meta.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const triggerBlobDownload = (meta: TransferFile, chunks: BlobPart[]) => {
    const blob = new Blob(chunks, { type: meta.mimeType || 'application/octet-stream' });
    triggerFileDownload(meta, blob);
  };

  const openDirectoryWritable = async (
    rootDir: FileSystemDirectoryHandle,
    relativePath: string
  ): Promise<FileSystemWritableFileStream> => {
    const safePath = sanitizeRelativePath(relativePath, 'file');
    const parts = safePath.split('/');
    const fileName = parts.pop()!;
    let currentDir = rootDir;
    for (const folder of parts) {
      currentDir = await currentDir.getDirectoryHandle(folder, { create: true });
    }
    const fileHandle = await currentDir.getFileHandle(fileName, { create: true });
    return fileHandle.createWritable();
  };

  const flushWriteBatch = useCallback(async (writer: IncomingFileWriter) => {
    if (!writer.writable || writer.stagingOffset === 0) return;
    const batchLen = writer.stagingOffset;
    const slice = writer.stagingBuf.subarray(0, batchLen);

    // Kick off SHA-256 on background worker BEFORE awaiting disk I/O so
    // CPU hashing and storage writes execute completely in parallel.
    feedHasher(writer, slice);

    const writeStart = performance.now();
    try {
      await writer.writable.write(slice as unknown as BufferSource);
    } catch (err) {
      const msg = isQuotaError(err)
        ? `Not enough storage space on this device to save "${writer.meta.name}".`
        : `Failed writing "${writer.meta.name}" to storage.`;
      await writer.writable.abort().catch(() => {});
      await cleanupOpfsEntry(writer.opfsDir, writer.opfsName);
      if (writer.useWorkerHash && hashWorkerRef.current) {
        hashWorkerRef.current.postMessage({ type: 'delete', fileId: writer.fileId });
      }
      writersRef.current.delete(writer.fileId);
      sendControl({ v: PROTOCOL_VERSION, type: 'file_cancel', fileId: writer.fileId });
      setState((prev) => ({
        ...prev,
        lifecycle: 'waiting',
        errorMessage: msg,
        fileProgress: {
          ...prev.fileProgress,
          [writer.fileId]: {
            fileId: writer.fileId,
            bytesTransferred: writer.savedBytes,
            totalBytes: writer.meta.size,
            status: 'failed',
            error: msg,
          },
        },
      }));
      throw err;
    }
    diskIoWaitMsRef.current += performance.now() - writeStart;
    writer.stagingOffset = 0;
    writer.savedBytes += batchLen;
    if (writer.savedBytes - writer.lastAckedBytes >= ACK_INTERVAL_BYTES) {
      writer.lastAckedBytes = writer.savedBytes;
      sendControl({
        v: PROTOCOL_VERSION,
        type: 'chunk_ack',
        fileId: writer.fileId,
        ackedBytes: writer.savedBytes,
      });
    }
  }, [feedHasher, sendControl]);

  const finalizeFile = useCallback(
    async (fileId: string, expectedSha256: string, expectedTotal: number) => {
      const writer = writersRef.current.get(fileId);
      if (!writer) {
        // Idempotent duplicate EOF handling: re-ACK already verified files cleanly
        if (completedIdsRef.current.has(fileId)) {
          sendControl({
            v: PROTOCOL_VERSION,
            type: 'file_ack',
            fileId,
            status: 'verified',
            receivedBytes: expectedTotal,
          });
        }
        return;
      }

      if (writer.writable && writer.stagingOffset > 0) {
        await flushWriteBatch(writer);
      }

      let fullChunks: BlobPart[] = writer.chunks;
      let actualSha256: string;

      if (writer.resumedFromBytes > 0 && !writer.writable) {
        const retainedBlocks = await readResumeBlocks(sessionId, fileId);
        const fullHasher = sha256.create();
        for (const block of retainedBlocks) {
          fullHasher.update(block);
        }
        for (const chunk of writer.chunks) {
          if (chunk instanceof Uint8Array) {
            fullHasher.update(chunk);
          }
        }
        actualSha256 = bytesToHex(fullHasher.digest());
        fullChunks = [...(retainedBlocks as BlobPart[]), ...writer.chunks];
        if (writer.useWorkerHash && hashWorkerRef.current) {
          hashWorkerRef.current.postMessage({ type: 'delete', fileId });
        }
      } else {
        actualSha256 = await finalizeHasher(writer);
      }

      const matches = actualSha256 === expectedSha256 && writer.receivedBytes === expectedTotal;

      if (writer.writable) {
        const closeStart = performance.now();
        await writer.writable.close();
        diskIoWaitMsRef.current += performance.now() - closeStart;
        if (writer.opfsHandle) {
          if (matches) {
            const diskFile = await writer.opfsHandle.getFile();
            const typedFile =
              writer.meta.mimeType && diskFile.type !== writer.meta.mimeType
                ? new File([diskFile], writer.meta.name, { type: writer.meta.mimeType })
                : diskFile;
            triggerFileDownload(writer.meta, typedFile);
            const { opfsDir, opfsName } = writer;
            window.setTimeout(() => {
              cleanupOpfsEntry(opfsDir, opfsName);
            }, 65_000);
          } else {
            await cleanupOpfsEntry(writer.opfsDir, writer.opfsName);
          }
        }
      } else if (matches) {
        triggerBlobDownload(writer.meta, fullChunks);
      }

      writer.chunks = [];
      writer.pendingBlockChunks = [];
      writer.stagingOffset = 0;
      writersRef.current.delete(fileId);
      await clearResumeFile(sessionId, fileId);
      if (matches) {
        completedIdsRef.current.add(fileId);
      }

      sendControl({
        v: PROTOCOL_VERSION,
        type: 'file_ack',
        fileId,
        status: matches ? 'verified' : 'hash_mismatch',
        receivedBytes: writer.receivedBytes,
        message: matches ? undefined : 'SHA-256 verification failed',
      });

      setState((prev) => {
        const nextProgress: Record<string, FileProgressState> = {
          ...prev.fileProgress,
          [fileId]: {
            fileId,
            bytesTransferred: writer.receivedBytes,
            totalBytes: writer.meta.size,
            status: matches ? 'verified' : 'hash_mismatch',
            sha256: actualSha256,
            error: matches ? undefined : 'Integrity check mismatch. Retry this file.',
          },
        };

        const allDone = Object.values(nextProgress).length > 0 &&
          Object.values(nextProgress).every(
            (p) => p.status === 'verified' || p.status === 'cancelled'
          );

        if (allDone) {
          sendControl({ v: PROTOCOL_VERSION, type: 'transfer_complete' });
        }

        return {
          ...prev,
          lifecycle: allDone ? 'completed' : prev.lifecycle,
          fileProgress: nextProgress,
        };
      });
    },
    [finalizeHasher, flushWriteBatch, sendControl, sessionId]
  );

  const handleDataMessage = useCallback(
    async (data: string | ArrayBuffer) => {
      if (typeof data === 'string') {
        const msg = JSON.parse(data) as DataControlMessage;
        if (msg.type === 'manifest') {
          const prevIds = new Set(filesRef.current.map((f) => f.id));
          const added =
            filesRef.current.length > 0
              ? msg.files.filter((f) => !prevIds.has(f.id)).map((f) => f.id)
              : [];
          filesRef.current = msg.files;

          setState((prev) => ({
            ...prev,
            lifecycle: prev.lifecycle === 'connecting' ? 'waiting' : prev.lifecycle,
            manifestLabel: msg.label ?? prev.manifestLabel,
            files: msg.files,
            newlyAddedIds: [...new Set([...prev.newlyAddedIds, ...added])],
          }));
        } else if (msg.type === 'file_start') {
          seqToFileIdRef.current.set(msg.fileSeq, msg.fileId);
          const meta = filesRef.current.find((f) => f.id === msg.fileId);
          if (!meta) return;

          const existingWriter = writersRef.current.get(msg.fileId);
          if (
            existingWriter &&
            msg.startOffset > 0 &&
            existingWriter.receivedBytes === msg.startOffset
          ) {
            // Resuming existing in-memory, OPFS, or directory writer cleanly without restarting from 0
            setState((prev) => ({
              ...prev,
              lifecycle: 'transferring',
              fileProgress: {
                ...prev.fileProgress,
                [msg.fileId]: {
                  fileId: msg.fileId,
                  bytesTransferred: existingWriter.receivedBytes,
                  totalBytes: meta.size,
                  status: 'transferring',
                },
              },
            }));
            return;
          }

          let writable: FileSystemWritableFileStream | null = null;
          let opfsHandle: FileSystemFileHandle | null = null;
          let opfsDir: FileSystemDirectoryHandle | null = null;
          let opfsName: string | null = null;

          if (dirHandleRef.current) {
            writable = await openDirectoryWritable(dirHandleRef.current, meta.relativePath);
          } else {
            // Stream directly to browser Origin Private File System (OPFS) when available
            // so mobile browsers (Android Chrome/Brave, Firefox, Safari) can receive
            // multi-GB files without blowing RAM.
            const shouldPreferOpfs = meta.size > 64 * 1024 * 1024;
            if (shouldPreferOpfs) {
              const opfs = await openOpfsWriter(sessionId, msg.fileId);
              if (opfs) {
                writable = opfs.writable;
                opfsHandle = opfs.handle;
                opfsDir = opfs.dir;
                opfsName = opfs.name;
              }
            }

            if (!writable && meta.size > SAFE_IN_MEMORY_LIMIT_BYTES) {
              sendControl({
                v: PROTOCOL_VERSION,
                type: 'file_cancel',
                fileId: msg.fileId,
              });
              setState((prev) => ({
                ...prev,
                lifecycle: 'waiting',
                errorMessage: `This browser does not support streaming disk storage (OPFS) for "${meta.name}" (${Math.round(meta.size / (1024 * 1024))} MB). Try an updated browser or "Save directly to folder" on desktop.`,
                fileProgress: {
                  ...prev.fileProgress,
                  [msg.fileId]: {
                    fileId: msg.fileId,
                    bytesTransferred: 0,
                    totalBytes: meta.size,
                    status: 'failed',
                    error: 'Browser disk streaming unavailable for this file size.',
                  },
                },
              }));
              return;
            }
          }

          const startOffset = !writable ? msg.startOffset : 0;
          const nextBlockIdx =
            startOffset > 0 ? Math.floor(startOffset / ACK_INTERVAL_BYTES) : 0;

          const hashWorker = ensureHashWorker();
          const useWorkerHash = Boolean(hashWorker);
          if (useWorkerHash && hashWorker) {
            hashWorker.postMessage({ type: 'reset', fileId: msg.fileId });
          }

          writersRef.current.set(msg.fileId, {
            fileId: msg.fileId,
            meta,
            hasher: useWorkerHash ? null : sha256.create(),
            useWorkerHash,
            receivedBytes: startOffset,
            savedBytes: startOffset,
            lastAckedBytes: startOffset,
            resumedFromBytes: startOffset,
            stagingBuf: writable ? new Uint8Array(WRITE_BATCH_BYTES) : new Uint8Array(0),
            stagingOffset: 0,
            pendingBlockChunks: [],
            pendingBlockBytes: 0,
            nextBlockIdx,
            chunks: [],
            writable,
            opfsHandle,
            opfsDir,
            opfsName,
          });

          setState((prev) => ({
            ...prev,
            lifecycle: 'transferring',
            fileProgress: {
              ...prev.fileProgress,
              [msg.fileId]: {
                fileId: msg.fileId,
                bytesTransferred: startOffset,
                totalBytes: meta.size,
                status: 'transferring',
              },
            },
          }));
        } else if (msg.type === 'file_eof') {
          setState((prev) => ({
            ...prev,
            fileProgress: {
              ...prev.fileProgress,
              [msg.fileId]: {
                ...(prev.fileProgress[msg.fileId] || {
                  fileId: msg.fileId,
                  bytesTransferred: msg.totalBytes,
                  totalBytes: msg.totalBytes,
                }),
                status: 'verifying',
              },
            },
          }));
          await finalizeFile(msg.fileId, msg.sha256, msg.totalBytes);
        } else if (msg.type === 'file_cancel') {
          const writer = writersRef.current.get(msg.fileId);
          if (writer?.writable) {
            await writer.writable.abort().catch(() => {});
          }
          if (writer?.opfsDir && writer?.opfsName) {
            await cleanupOpfsEntry(writer.opfsDir, writer.opfsName);
          }
          writersRef.current.delete(msg.fileId);
          setState((prev) => ({
            ...prev,
            fileProgress: {
              ...prev.fileProgress,
              [msg.fileId]: {
                ...(prev.fileProgress[msg.fileId] || {
                  fileId: msg.fileId,
                  bytesTransferred: 0,
                  totalBytes: 0,
                }),
                status: 'cancelled',
              },
            },
          }));
        }
        return;
      }

      // Binary chunk frame
      const frame = decodeChunkFrame(data);
      if (!frame) return;
      const fileId = seqToFileIdRef.current.get(frame.fileSeq);
      if (!fileId) return;
      const writer = writersRef.current.get(fileId);
      if (!writer) return;

      // Strict offset & boundary validation: ignore duplicate frames and guard against gaps
      if (frame.offset < writer.receivedBytes) {
        return;
      }
      if (frame.offset !== writer.receivedBytes || writer.receivedBytes + frame.payload.byteLength > writer.meta.size) {
        console.warn('Unexpected frame offset/size for file', fileId, frame.offset, writer.receivedBytes);
        return;
      }

      if (writer.writable) {
        // Zero-allocation direct copy into pre-allocated 2 MB staging buffer
        let srcPos = 0;
        const src = frame.payload;
        while (srcPos < src.byteLength) {
          const space = writer.stagingBuf.byteLength - writer.stagingOffset;
          const toCopy = Math.min(space, src.byteLength - srcPos);
          writer.stagingBuf.set(src.subarray(srcPos, srcPos + toCopy), writer.stagingOffset);
          writer.stagingOffset += toCopy;
          srcPos += toCopy;
          if (writer.stagingOffset >= writer.stagingBuf.byteLength) {
            await flushWriteBatch(writer);
          }
        }
      } else {
        feedHasher(writer, frame.payload);
        const copy = new Uint8Array(frame.payload);
        writer.chunks.push(copy);
        writer.pendingBlockChunks.push(copy);
        writer.pendingBlockBytes += copy.byteLength;

        if (writer.pendingBlockBytes >= ACK_INTERVAL_BYTES) {
          const merged = new Uint8Array(writer.pendingBlockBytes);
          let pos = 0;
          for (const part of writer.pendingBlockChunks) {
            merged.set(part, pos);
            pos += part.byteLength;
          }
          const blockIdx = writer.nextBlockIdx++;
          writer.pendingBlockChunks = [];
          writer.pendingBlockBytes = 0;

          const acked = writer.receivedBytes + frame.payload.byteLength;
          const persisted = await saveResumeBlock(
            sessionId,
            fileId,
            blockIdx,
            merged,
            acked,
            writer.meta.size
          );
          if (persisted) {
            writer.savedBytes = acked;
            writer.lastAckedBytes = acked;
            sendControl({
              v: PROTOCOL_VERSION,
              type: 'chunk_ack',
              fileId,
              ackedBytes: acked,
            });
          }
        }
      }
      writer.receivedBytes += frame.payload.byteLength;
      bytesSinceSampleRef.current += frame.payload.byteLength;

      const now = performance.now();
      const uiInterval = document.hidden ? 500 : 80;
      if (now - lastProgressUiRef.current >= uiInterval || writer.receivedBytes >= writer.meta.size) {
        lastProgressUiRef.current = now;
        setState((prev) => ({
          ...prev,
          fileProgress: {
            ...prev.fileProgress,
            [fileId]: {
              fileId,
              bytesTransferred: writer.receivedBytes,
              totalBytes: writer.meta.size,
              status: 'transferring',
            },
          },
        }));
      }
    },
    [ensureHashWorker, feedHasher, finalizeFile, flushWriteBatch, sendControl, sessionId]
  );

  const connect = useCallback(async () => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (stopStatsTimerRef.current) {
      stopStatsTimerRef.current();
      stopStatsTimerRef.current = null;
    }
    dcRef.current?.close();
    pcRef.current?.close();
    signallingRef.current?.close();

    endedBySenderRef.current = false;
    if (!recipientToken) {
      setState((prev) => ({
        ...prev,
        lifecycle: 'failed',
        speedBps: 0,
        errorMessage: 'This transfer link is missing its access key. Ask the sender for the full link.',
      }));
      return;
    }
    setState((prev) => ({ ...prev, lifecycle: 'connecting', speedBps: 0, errorMessage: null }));
    try {
      const [config, sessionInfo] = await Promise.all([
        fetchClientConfig(),
        fetchPublicSession(sessionId),
      ]);

      setState((prev) => ({
        ...prev,
        sessionInfo,
        manifestLabel: sessionInfo.label,
      }));

      const turnAvailable = hasTurnServer(config.ice_servers);
      const stunOnlyServers = turnAvailable
        ? getStunOnlyIceServers(config.ice_servers)
        : config.ice_servers;
      const initialIceServers =
        stunOnlyServers.length > 0 ? stunOnlyServers : config.ice_servers;
      let turnEnabled = !turnAvailable || stunOnlyServers.length === 0;
      let hasReceivedOffer = false;

      const pc = new RTCPeerConnection({
        iceServers: initialIceServers,
        iceCandidatePoolSize: 4,
      });
      pcRef.current = pc;
      pendingCandidatesRef.current = [];

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          signallingRef.current?.send({
            type: 'ice_candidate',
            candidate: event.candidate.toJSON(),
          });
        }
      };

      let sawIceDisconnect = false;
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
          sawIceDisconnect = true;
        } else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          reconnectAttemptRef.current = 0;
          detectRouteDiagnostics(pc).then((route) => {
            setState((prev) => ({
              ...prev,
              connectionMode: route.mode,
              diagnostics: { ...prev.diagnostics, route },
            }));
          });

          // If ICE recovered on the same open DataChannel after a Wi-Fi/cellular switch,
          // re-request any pending files from their exact received byte offset (works for
          // in-memory, OPFS, AND direct-folder transfers).
          if (sawIceDisconnect && dcRef.current?.readyState === 'open') {
            sawIceDisconnect = false;
            const pendingIds = requestedIdsRef.current.filter(
              (id) => !completedIdsRef.current.has(id)
            );
            if (pendingIds.length > 0) {
              Promise.all(
                pendingIds.map(async (fileId) => ({
                  fileId,
                  startOffset: await getResumableOffset(fileId, !dirHandleRef.current),
                }))
              ).then((requests) => {
                sendControl({
                  v: PROTOCOL_VERSION,
                  type: 'request_files',
                  requests,
                });
              });
            }
          }
        }
      };

      pc.ondatachannel = (event) => {
        const dc = event.channel;
        dc.binaryType = 'arraybuffer';
        dcRef.current = dc;

        dc.onopen = () => {
          reconnectAttemptRef.current = 0;
          sendControl({
            v: PROTOCOL_VERSION,
            type: 'hello',
            role: 'recipient',
            capabilities: {
              directoryPicker: 'showDirectoryPicker' in window,
            },
          });

          detectRouteDiagnostics(pc).then((route) => {
            setState((prev) => ({
              ...prev,
              connectionMode: route.mode,
              diagnostics: { ...prev.diagnostics, route },
            }));
          });

          // Automatically resume any pending files from live writer (memory/OPFS/folder) or IndexedDB
          const pendingIds = requestedIdsRef.current.filter(
            (id) => !completedIdsRef.current.has(id)
          );
          if (pendingIds.length > 0) {
            Promise.all(
              pendingIds.map(async (fileId) => ({
                fileId,
                startOffset: await getResumableOffset(fileId, !dirHandleRef.current),
              }))
            ).then((requests) => {
              sendControl({
                v: PROTOCOL_VERSION,
                type: 'request_files',
                requests,
              });
            });
          }

          lastSampleTsRef.current = performance.now();
          bytesSinceSampleRef.current = 0;
          diskIoWaitMsRef.current = 0;
          hashMsRef.current = 0;
          etaSamplesRef.current = [];
          lastPeerActivityTsRef.current = performance.now();
          stopStatsTimerRef.current = createBgInterval(() => {
            const now = performance.now();
            const dt = Math.max(0.1, (now - lastSampleTsRef.current) / 1000);
            const sampleBytes = bytesSinceSampleRef.current;
            const rawBps = sampleBytes / dt;
            const instantBps = Number.isFinite(rawBps) && rawBps >= 0 ? rawBps : 0;
            bytesSinceSampleRef.current = 0;
            lastSampleTsRef.current = now;

            // Rolling 12-second window for steady ETA prediction
            etaSamplesRef.current.push({ ts: now, bytes: sampleBytes });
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

            // Live peer presence / stall detection
            const idleMs = lastPeerActivityTsRef.current > 0 ? now - lastPeerActivityTsRef.current : 0;
            const peerHealth: PeerHealth =
              idleMs > 10_000 ? 'stalled' : idleMs > 3_000 ? 'buffering' : 'active';

            setState((prev) => {
              const prevSafe = Number.isFinite(prev.speedBps) && prev.speedBps >= 0 ? prev.speedBps : 0;
              const smoothed = prevSafe > 0 ? prevSafe * 0.65 + instantBps * 0.35 : instantBps;
              const safeOut = Number.isFinite(smoothed) ? smoothed : 0;
              const safeEtaBps = Number.isFinite(rollingEtaBps) && rollingEtaBps > 0 ? rollingEtaBps : safeOut;
              return {
                ...prev,
                speedBps: safeOut,
                etaBps: safeEtaBps,
                peerHealth: prev.lifecycle === 'transferring' ? peerHealth : 'active',
                speedHistory: [...prev.speedHistory.slice(-29), safeOut],
                diagnostics: {
                  ...prev.diagnostics,
                  receiverAckedBps: safeOut,
                  diskIoWaitMs: Math.round(diskIoWaitMsRef.current),
                  hashMs: Math.round(hashMsRef.current),
                },
              };
            });
          }, 500);
        };

        // Serialize incoming async writes sequentially so chunks never reorder
        let chain = Promise.resolve();
        dc.onmessage = (msgEvent) => {
          lastPeerActivityTsRef.current = performance.now();
          chain = chain.then(() => handleDataMessage(msgEvent.data)).catch(console.error);
        };

        dc.onclose = () => {
          if (stopStatsTimerRef.current) {
            stopStatsTimerRef.current();
            stopStatsTimerRef.current = null;
          }

          const hasPending = requestedIdsRef.current.some(
            (id) => !completedIdsRef.current.has(id)
          );

          // If network switched mid-transfer and sender didn't end session, auto-reconnect & resume!
          if (!endedBySenderRef.current && hasPending && reconnectAttemptRef.current < 12) {
            reconnectAttemptRef.current += 1;
            const base = Math.min(8_000, 900 * Math.pow(1.4, reconnectAttemptRef.current - 1));
            const delay = Math.round(base + base * 0.2 * (Math.random() * 2 - 1));
            setState((prev) => ({
              ...prev,
              speedBps: 0,
              peerHealth: 'buffering',
              lifecycle: 'connecting',
            }));
            reconnectTimerRef.current = window.setTimeout(() => {
              connect();
            }, Math.max(400, delay));
            return;
          }

          abortAllWriters();
          setState((prev) => ({
            ...prev,
            speedBps: 0,
            lifecycle: prev.lifecycle === 'completed' ? 'completed' : 'ended',
          }));
        };
      };

      const signalClient = new SignallingClient(
        async (signal) => {
          if (signal.type === 'offer') {
            // Subsequent offers are ICE restarts (TURN fallback or network recovery):
            // upgrade to full STUN+TURN servers before creating the answer.
            if (hasReceivedOffer && !turnEnabled && turnAvailable) {
              try {
                pc.setConfiguration({
                  iceServers: config.ice_servers,
                  iceCandidatePoolSize: 4,
                });
                turnEnabled = true;
              } catch {
                // Keep existing ICE configuration if browser rejects setConfiguration
              }
            }
            hasReceivedOffer = true;
            try {
              // Handle WebRTC glare cleanly during simultaneous ICE restarts
              if (pc.signalingState === 'have-local-offer') {
                await pc.setLocalDescription({ type: 'rollback' });
              }
              await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              signallingRef.current?.send({
                type: 'answer',
                sdp: answer.sdp,
              });
              while (pendingCandidatesRef.current.length > 0) {
                const cand = pendingCandidatesRef.current.shift()!;
                await pc.addIceCandidate(cand).catch(() => {});
              }
            } catch {
              // Wait for next ICE restart offer cleanly
            }
          } else if (signal.type === 'ice_candidate') {
            if (pc.remoteDescription) {
              await pc.addIceCandidate(signal.candidate).catch(() => {});
            } else {
              pendingCandidatesRef.current.push(signal.candidate);
            }
          } else if (signal.type === 'session_ended') {
            endedBySenderRef.current = true;
            abortAllWriters();
            setState((prev) => ({
              ...prev,
              speedBps: 0,
              lifecycle: prev.lifecycle === 'completed' ? 'completed' : 'ended',
              errorMessage:
                prev.lifecycle === 'completed'
                  ? null
                  : 'The sender ended this transfer session or went offline.',
            }));
          } else if (signal.type === 'error') {
            if (signal.code === 'session_superseded') {
              return;
            }
            if (
              signal.code === 'unauthorized' ||
              signal.code === 'invalid_token' ||
              signal.code === 'not_found' ||
              signal.code === 'expired' ||
              signal.code === 'session_full'
            ) {
              endedBySenderRef.current = true;
              signallingRef.current?.close();
            }
            setState((prev) => ({
              ...prev,
              lifecycle: 'failed',
              errorMessage: signal.message,
            }));
          }
        },
        () => {
          // Keep an already-open WebRTC DataChannel transfer running even if the
          // signalling server disconnects or sleeps mid-transfer.
          const dcOpen = dcRef.current?.readyState === 'open';
          if (dcOpen) {
            return;
          }
          setState((prev) => {
            if (prev.lifecycle === 'completed' || prev.lifecycle === 'failed') return prev;
            return {
              ...prev,
              lifecycle: 'ended',
            };
          });
        }
      );

      signallingRef.current = signalClient;
      await signalClient.connect();
      signalClient.send({
        type: 'join_recipient',
        session_id: sessionId,
        recipient_token: recipientToken,
      });
    } catch (err) {
      if (!endedBySenderRef.current && reconnectAttemptRef.current < 8) {
        reconnectAttemptRef.current += 1;
        const base = Math.min(8_000, 1200 * Math.pow(1.4, reconnectAttemptRef.current - 1));
        reconnectTimerRef.current = window.setTimeout(() => {
          connect();
        }, Math.round(base));
        return;
      }
      setState((prev) => ({
        ...prev,
        lifecycle: 'failed',
        errorMessage: err instanceof Error ? err.message : 'Unable to join transfer session',
      }));
    }
  }, [abortAllWriters, getResumableOffset, handleDataMessage, recipientToken, sendControl, sessionId]);

  const hasConnectedOnceRef = useRef(false);

  useEffect(() => {
    purgeExpiredResumeData();
    purgeStaleOpfsTempFiles();
  }, []);

  useEffect(() => {
    // Wait until signalling is reachable before the initial join handshake.
    // Once connected, never tear down an active WebRTC transfer if backendReady drops.
    if (!backendReady && !hasConnectedOnceRef.current) {
      return;
    }
    if (hasConnectedOnceRef.current) {
      return;
    }
    hasConnectedOnceRef.current = true;
    connect();
  }, [backendReady, connect]);

  useEffect(() => {
    const onOnline = () => {
      const hasPending = requestedIdsRef.current.some((id) => !completedIdsRef.current.has(id));
      if (!endedBySenderRef.current && hasPending && dcRef.current?.readyState !== 'open') {
        if (reconnectTimerRef.current !== null) {
          window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        reconnectAttemptRef.current = 0;
        connect();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [connect]);

  useEffect(() => {
    return () => {
      hasConnectedOnceRef.current = false;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (stopStatsTimerRef.current) {
        stopStatsTimerRef.current();
      }
      dcRef.current?.close();
      pcRef.current?.close();
      signallingRef.current?.close();
      hashWorkerRef.current?.terminate();
      hashWorkerRef.current = null;
    };
  }, []);

  const requestFiles = useCallback(
    async (fileIds: string[], saveToFolder = false) => {
      if (saveToFolder && 'showDirectoryPicker' in window) {
        try {
          const picker = (
            window as Window & {
              showDirectoryPicker: (opts?: { mode?: string }) => Promise<FileSystemDirectoryHandle>;
            }
          ).showDirectoryPicker;
          dirHandleRef.current = await picker({ mode: 'readwrite' });
          setState((prev) => ({ ...prev, directoryMode: true }));
        } catch {
          return; // User cancelled folder picker
        }
      } else {
        dirHandleRef.current = null;
        setState((prev) => ({ ...prev, directoryMode: false }));
      }

      if (!dcRef.current || dcRef.current.readyState !== 'open') {
        // Persist requested IDs before reconnecting so dc.onopen resumes them automatically
        const sortedPending = [...fileIds].sort((a, b) => {
          const sizeA = filesRef.current.find((f) => f.id === a)?.size ?? Number.MAX_SAFE_INTEGER;
          const sizeB = filesRef.current.find((f) => f.id === b)?.size ?? Number.MAX_SAFE_INTEGER;
          return sizeA - sizeB;
        });
        requestedIdsRef.current = sortedPending;
        for (const id of sortedPending) completedIdsRef.current.delete(id);
        await connect();
        return;
      }

      // Shortest-Job-First: download smallest files first so most items finish & verify quickly
      const sortedIds = [...fileIds].sort((a, b) => {
        const sizeA = filesRef.current.find((f) => f.id === a)?.size ?? Number.MAX_SAFE_INTEGER;
        const sizeB = filesRef.current.find((f) => f.id === b)?.size ?? Number.MAX_SAFE_INTEGER;
        return sizeA - sizeB;
      });

      requestedIdsRef.current = sortedIds;
      for (const id of sortedIds) {
        completedIdsRef.current.delete(id);
      }

      setState((prev) => {
        const nextProgress = { ...prev.fileProgress };
        for (const id of sortedIds) {
          const meta = filesRef.current.find((f) => f.id === id);
          nextProgress[id] = {
            fileId: id,
            bytesTransferred: 0,
            totalBytes: meta?.size ?? 0,
            status: 'queued',
          };
        }
        return {
          ...prev,
          lifecycle: 'transferring',
          fileProgress: nextProgress,
        };
      });

      const requests = await Promise.all(
        sortedIds.map(async (fileId) => {
          if (saveToFolder) return { fileId, startOffset: 0 };
          const meta = await getResumeMeta(sessionId, fileId);
          return { fileId, startOffset: meta?.ackedBytes ?? 0 };
        })
      );
      sendControl({
        v: PROTOCOL_VERSION,
        type: 'request_files',
        requests,
      });
    },
    [connect, sendControl, sessionId]
  );

  const cancelFile = useCallback(
    (fileId: string) => {
      requestedIdsRef.current = requestedIdsRef.current.filter((id) => id !== fileId);
      sendControl({
        v: PROTOCOL_VERSION,
        type: 'file_cancel',
        fileId,
      });
      const writer = writersRef.current.get(fileId);
      if (writer) {
        writer.chunks = [];
        if (writer.writable) {
          writer.writable.abort().catch(() => {});
        }
        if (writer.opfsDir && writer.opfsName) {
          cleanupOpfsEntry(writer.opfsDir, writer.opfsName);
        }
        writersRef.current.delete(fileId);
      }
      clearResumeFile(sessionId, fileId);
      setState((prev) => {
        const nextProgress = {
          ...prev.fileProgress,
          [fileId]: {
            ...(prev.fileProgress[fileId] || {
              fileId,
              bytesTransferred: 0,
              totalBytes: 0,
            }),
            status: 'cancelled' as const,
          },
        };
        const anyActive = Object.values(nextProgress).some(
          (p) => p.status === 'transferring' || p.status === 'verifying' || p.status === 'queued'
        );
        return {
          ...prev,
          lifecycle: anyActive ? prev.lifecycle : 'waiting',
          speedBps: anyActive ? prev.speedBps : 0,
          fileProgress: nextProgress,
        };
      });
    },
    [finalizeHasher, flushWriteBatch, sendControl, sessionId]
  );

  const cancelAll = useCallback(() => {
    const toCancel = new Set<string>([
      ...requestedIdsRef.current,
      ...Array.from(writersRef.current.keys()),
    ]);
    requestedIdsRef.current = [];
    for (const fileId of toCancel) {
      sendControl({ v: PROTOCOL_VERSION, type: 'file_cancel', fileId });
      clearResumeFile(sessionId, fileId);
    }
    abortAllWriters();
    setState((prev) => ({
      ...prev,
      lifecycle: 'waiting',
      speedBps: 0,
      fileProgress: {},
    }));
  }, [abortAllWriters, sendControl]);

  return {
    state,
    requestFiles,
    cancelFile,
    cancelAll,
    reconnect: connect,
  };
}
