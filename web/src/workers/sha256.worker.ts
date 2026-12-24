/// <reference lib="webworker" />
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

type HashRequest =
  | { type: 'reset'; fileId: string }
  | { type: 'update'; fileId: string; buffer: ArrayBuffer }
  | { type: 'digest'; fileId: string; requestId: number }
  | { type: 'delete'; fileId: string };

type HashResponse =
  | { type: 'digest_result'; fileId: string; requestId: number; digest: string; elapsedMs: number }
  | { type: 'progress'; fileId: string; elapsedMs: number };

const hashers = new Map<string, ReturnType<typeof sha256.create>>();
const hashTimes = new Map<string, number>();

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<HashRequest>) => {
  const req = event.data;
  if (req.type === 'reset') {
    hashers.set(req.fileId, sha256.create());
    hashTimes.set(req.fileId, 0);
  } else if (req.type === 'update') {
    let hasher = hashers.get(req.fileId);
    if (!hasher) {
      hasher = sha256.create();
      hashers.set(req.fileId, hasher);
    }
    const t0 = performance.now();
    hasher.update(new Uint8Array(req.buffer));
    const dt = performance.now() - t0;
    const total = (hashTimes.get(req.fileId) ?? 0) + dt;
    hashTimes.set(req.fileId, total);
    scope.postMessage({ type: 'progress', fileId: req.fileId, elapsedMs: Math.round(total) } satisfies HashResponse);
  } else if (req.type === 'digest') {
    const hasher = hashers.get(req.fileId) ?? sha256.create();
    const t0 = performance.now();
    const digest = bytesToHex(hasher.digest());
    const dt = performance.now() - t0;
    const total = (hashTimes.get(req.fileId) ?? 0) + dt;
    hashers.delete(req.fileId);
    hashTimes.delete(req.fileId);
    scope.postMessage({
      type: 'digest_result',
      fileId: req.fileId,
      requestId: req.requestId,
      digest,
      elapsedMs: Math.round(total),
    } satisfies HashResponse);
  } else if (req.type === 'delete') {
    hashers.delete(req.fileId);
    hashTimes.delete(req.fileId);
  }
};
