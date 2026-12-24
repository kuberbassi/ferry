import { performance } from 'node:perf_hooks';
import {
  decodeChunkFrame,
  encodeChunkFrame,
} from '../src/lib/protocol.ts';

const TOTAL_BYTES = 256 * 1024 * 1024; // 256 MB synthetic transfer per chunk size
const CHUNK_SIZES = [64 * 1024, 128 * 1024, 256 * 1024];

console.log(`Ferry frame codec benchmark (${TOTAL_BYTES / (1024 * 1024)} MB per size)\n`);
console.log('Chunk Size | Frames | Encode+Decode Time | Throughput (MB/s) | Header Overhead');
console.log('-----------+--------+--------------------+-------------------+----------------');

for (const size of CHUNK_SIZES) {
  const payload = new Uint8Array(size);
  payload.fill(0xab);
  const frames = Math.floor(TOTAL_BYTES / size);

  const start = performance.now();
  let offset = 0;
  for (let i = 0; i < frames; i++) {
    const encoded = encodeChunkFrame(1, offset, payload);
    const decoded = decodeChunkFrame(encoded);
    if (!decoded || decoded.payload.byteLength !== size) {
      throw new Error(`Invalid frame at index ${i}`);
    }
    offset += size;
  }
  const elapsedSec = (performance.now() - start) / 1000;
  const mbps = (TOTAL_BYTES / (1024 * 1024)) / elapsedSec;
  const overheadPct = (20 / (size + 20)) * 100;

  console.log(
    `${String(size / 1024 + ' KB').padEnd(10)} | ${String(frames).padEnd(6)} | ${elapsedSec.toFixed(3).padStart(16)} s | ${mbps.toFixed(1).padStart(17)} | ${overheadPct.toFixed(4)}%`
  );
}
