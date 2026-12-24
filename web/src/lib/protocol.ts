export const PROTOCOL_VERSION = 1;
export const CHUNK_SIZE = 64 * 1024; // 64 KB conservative baseline SCTP payload
export const PREFERRED_SCTP_CHUNK_SIZE = 128 * 1024; // 128 KB negotiated target (halves framing overhead)
export const DISK_READ_SIZE = 4 * 1024 * 1024; // 4 MB disk read-ahead batch (bounded 2x double buffer = 8 MB)
export const WRITE_BATCH_BYTES = 2 * 1024 * 1024; // 2 MB batched writable stream flush
export const MAX_WRITE_QUEUE_BYTES = 16 * 1024 * 1024; // 16 MB receiver buffer ceiling
export const SAFE_IN_MEMORY_LIMIT_BYTES = 512 * 1024 * 1024; // 512 MB cap for Blob fallback
export const MAX_BUFFERED_AMOUNT = 8 * 1024 * 1024; // 8 MB ceiling to keep SCTP pipe saturated
export const BUFFERED_LOW_THRESHOLD = 2 * 1024 * 1024; // 2 MB resume threshold
export const ACK_INTERVAL_BYTES = 2 * 1024 * 1024; // 2 MB chunk acknowledgement & retention boundary
export const MIN_IN_FLIGHT_WINDOW_BYTES = 4 * 1024 * 1024; // 4 MB floor for slow receivers
export const INITIAL_IN_FLIGHT_WINDOW_BYTES = 16 * 1024 * 1024; // 16 MB initial ACK-paced window
export const MAX_IN_FLIGHT_WINDOW_BYTES = 32 * 1024 * 1024; // 32 MB ceiling for fast links
export const IN_FLIGHT_WINDOW_STEP_BYTES = 2 * 1024 * 1024; // 2 MB AIMD-style growth step
export const ACK_WAIT_TIMEOUT_MS = 15_000; // Safety ceiling so a silent peer never deadlocks sender
export const MAX_CONCURRENT_FILES = 1; // Sequential single-file avoids contention on large files
export const FRAME_MAGIC = 0x46525931; // "FRY1"
export const FRAME_HEADER_BYTES = 20;
export const MAX_FRAME_PAYLOAD_BYTES = 256 * 1024; // Hard upper bound for incoming SCTP frames

export type ExpiryPolicy = 'manual' | 'duration' | 'after_download' | 'inactivity';

export type SessionLifecycle =
  | 'draft'
  | 'creating'
  | 'waiting'
  | 'connecting'
  | 'transferring'
  | 'completed'
  | 'ended'
  | 'failed';

export type ConnectionMode = 'unknown' | 'direct' | 'relayed';

export interface RouteDiagnostics {
  mode: ConnectionMode;
  localCandidateType: string | null;
  remoteCandidateType: string | null;
  relayProtocol: string | null;
  roundTripTimeMs: number | null;
}

export interface TransferDiagnostics {
  route: RouteDiagnostics;
  bufferedAmount: number;
  maxMessageSize: number | null;
  chunkSizeBytes?: number;
  senderQueueBps: number;
  receiverAckedBps: number;
  backpressureWaitMs: number;
  diskIoWaitMs: number;
  hashMs: number;
  inFlightBytes?: number;
  inFlightWindowBytes?: number;
}

export interface TransferFile {
  id: string;
  name: string;
  relativePath: string;
  size: number;
  mimeType: string;
  lastModified?: number;
}

export type FileTransferStatus =
  | 'queued'
  | 'transferring'
  | 'verifying'
  | 'verified'
  | 'hash_mismatch'
  | 'failed'
  | 'cancelled';

export interface FileProgressState {
  fileId: string;
  bytesTransferred: number;
  totalBytes: number;
  status: FileTransferStatus;
  sha256?: string;
  error?: string;
}

export type DataControlMessage =
  | {
      v: number;
      type: 'hello';
      role: 'sender' | 'recipient';
      capabilities: {
        directoryPicker: boolean;
      };
    }
  | {
      v: number;
      type: 'manifest';
      version: number;
      label?: string;
      files: TransferFile[];
    }
  | {
      v: number;
      type: 'request_files';
      requests: { fileId: string; startOffset: number }[];
    }
  | {
      v: number;
      type: 'file_start';
      fileId: string;
      fileSeq: number;
      startOffset: number;
      size: number;
    }
  | {
      v: number;
      type: 'file_eof';
      fileId: string;
      fileSeq: number;
      sha256: string;
      totalBytes: number;
    }
  | {
      v: number;
      type: 'file_ack';
      fileId: string;
      status: 'verified' | 'hash_mismatch' | 'error';
      receivedBytes: number;
      message?: string;
    }
  | {
      v: number;
      type: 'chunk_ack';
      fileId: string;
      ackedBytes: number;
    }
  | {
      v: number;
      type: 'file_cancel';
      fileId: string;
    }
  | {
      v: number;
      type: 'transfer_complete';
    };

/**
 * Encodes a binary chunk frame:
 * [0..4]   magic (0x46525931 = "FRY1")
 * [4..8]   fileSeq (uint32 BE)
 * [8..16]  offset (uint64 BE)
 * [16..20] length (uint32 BE)
 * [20..]   payload bytes
 */
export function encodeChunkFrame(
  fileSeq: number,
  offset: number,
  payload: Uint8Array
): ArrayBuffer {
  const buffer = new ArrayBuffer(FRAME_HEADER_BYTES + payload.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, FRAME_MAGIC, false);
  view.setUint32(4, fileSeq >>> 0, false);
  view.setBigUint64(8, BigInt(offset), false);
  view.setUint32(16, payload.byteLength >>> 0, false);
  new Uint8Array(buffer, FRAME_HEADER_BYTES).set(payload);
  return buffer;
}

export interface DecodedChunkFrame {
  fileSeq: number;
  offset: number;
  payload: Uint8Array;
}

export function decodeChunkFrame(buffer: ArrayBuffer): DecodedChunkFrame | null {
  if (buffer.byteLength < FRAME_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  if (view.getUint32(0, false) !== FRAME_MAGIC) return null;
  const fileSeq = view.getUint32(4, false);
  const rawOffset = view.getBigUint64(8, false);
  if (rawOffset > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const offset = Number(rawOffset);
  if (!Number.isSafeInteger(offset) || offset < 0) return null;
  const length = view.getUint32(16, false);
  if (length === 0 || length > MAX_FRAME_PAYLOAD_BYTES) return null;
  if (FRAME_HEADER_BYTES + length > buffer.byteLength) return null;
  const payload = new Uint8Array(buffer, FRAME_HEADER_BYTES, length);
  return { fileSeq, offset, payload };
}

/**
 * Normalizes and sanitizes relative paths to prevent path traversal or unsafe names.
 */
export function sanitizeRelativePath(rawPath: string, fallbackName: string): string {
  const normalized = rawPath.replace(/\\/g, '/').trim();
  const segments = normalized
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..');
  if (segments.length === 0) {
    return sanitizeFileName(fallbackName);
  }
  return segments.map(sanitizeFileName).join('/');
}

export function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return cleaned.length > 0 ? cleaned : 'unnamed_file';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.max(
    0,
    Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  );
  const value = bytes / Math.pow(1024, exp);
  return `${value >= 100 || exp === 0 ? value.toFixed(0) : value.toFixed(value >= 10 ? 1 : 2)} ${units[exp]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(remainingBytes: number, bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec < 1024 || remainingBytes <= 0) {
    return '-';
  }
  const secs = Math.ceil(remainingBytes / bytesPerSec);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return `${mins}m ${remSecs}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}
