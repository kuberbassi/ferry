import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeChunkFrame,
  encodeChunkFrame,
  formatBytes,
  formatEta,
  formatSpeed,
  FRAME_HEADER_BYTES,
  FRAME_MAGIC,
  MAX_FRAME_PAYLOAD_BYTES,
  sanitizeFileName,
  sanitizeRelativePath,
} from './protocol.ts';
import { getStunOnlyIceServers, hasTurnServer } from './rtcStats.ts';

describe('binary frame codec', () => {
  it('round-trips a valid frame including large 64-bit offsets (40 GB+)', () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5, 250, 255]);
    const fortyGbOffset = 40 * 1024 * 1024 * 1024 + 12345;
    const encoded = encodeChunkFrame(7, fortyGbOffset, payload);
    const decoded = decodeChunkFrame(encoded);

    assert.ok(decoded);
    assert.equal(decoded.fileSeq, 7);
    assert.equal(decoded.offset, fortyGbOffset);
    assert.deepEqual(Array.from(decoded.payload), Array.from(payload));
  });

  it('rejects frames shorter than header size', () => {
    assert.equal(decodeChunkFrame(new ArrayBuffer(FRAME_HEADER_BYTES - 1)), null);
  });

  it('rejects frames with invalid magic bytes', () => {
    const buf = encodeChunkFrame(1, 0, new Uint8Array([9, 8, 7]));
    const view = new DataView(buf);
    view.setUint32(0, 0xdeadbeef, false);
    assert.equal(decodeChunkFrame(buf), null);
  });

  it('rejects frames with zero payload length', () => {
    const buf = new ArrayBuffer(FRAME_HEADER_BYTES);
    const view = new DataView(buf);
    view.setUint32(0, FRAME_MAGIC, false);
    view.setUint32(4, 1, false);
    view.setBigUint64(8, 0n, false);
    view.setUint32(16, 0, false);
    assert.equal(decodeChunkFrame(buf), null);
  });

  it('rejects frames exceeding MAX_FRAME_PAYLOAD_BYTES', () => {
    const buf = new ArrayBuffer(FRAME_HEADER_BYTES);
    const view = new DataView(buf);
    view.setUint32(0, FRAME_MAGIC, false);
    view.setUint32(4, 1, false);
    view.setBigUint64(8, 0n, false);
    view.setUint32(16, MAX_FRAME_PAYLOAD_BYTES + 1, false);
    assert.equal(decodeChunkFrame(buf), null);
  });

  it('rejects frames with unsafe 64-bit offsets above MAX_SAFE_INTEGER', () => {
    const buf = encodeChunkFrame(1, 0, new Uint8Array([42]));
    const view = new DataView(buf);
    view.setBigUint64(8, BigInt(Number.MAX_SAFE_INTEGER) + 1n, false);
    assert.equal(decodeChunkFrame(buf), null);
  });

  it('rejects truncated payload frames', () => {
    const buf = encodeChunkFrame(1, 0, new Uint8Array([1, 2, 3, 4]));
    const truncated = buf.slice(0, FRAME_HEADER_BYTES + 2);
    assert.equal(decodeChunkFrame(truncated), null);
  });
});

describe('path sanitization', () => {
  it('strips path traversal segments and normalizes slashes', () => {
    assert.equal(
      sanitizeRelativePath('..\\..\\secret\\..\\docs/report.pdf', 'fallback.bin'),
      'secret/docs/report.pdf'
    );
  });

  it('falls back safely when path is empty or dots only', () => {
    assert.equal(sanitizeRelativePath('.././..', 'safe.txt'), 'safe.txt');
  });

  it('replaces unsafe filename characters', () => {
    assert.equal(sanitizeFileName('bad:name*?.txt'), 'bad_name__.txt');
  });
});

describe('formatting helpers', () => {
  it('formats byte sizes cleanly', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(1024), '1.00 KB');
    assert.equal(formatBytes(1024 * 1024 * 10), '10.0 MB');
  });

  it('formats speed and ETA safely', () => {
    assert.equal(formatSpeed(0), '0 B/s');
    assert.equal(formatSpeed(NaN), '0 B/s');
    assert.equal(formatEta(1000, 0), '-');
    assert.equal(formatEta(10 * 1024, 2 * 1024), '5s');
  });
});

describe('ICE server helpers', () => {
  it('detects turn: and turns: URLs across string and array entries', () => {
    assert.equal(hasTurnServer([{ urls: 'stun:stun.cloudflare.com:3478' }]), false);
    assert.equal(
      hasTurnServer([
        { urls: ['stun:stun.l.google.com:19302'] },
        { urls: 'turn:relay.example.com:80', username: 'u', credential: 'p' },
      ]),
      true
    );
    assert.equal(
      hasTurnServer([{ urls: ['TURNS:relay.example.com:443?transport=tcp'] }]),
      true
    );
  });

  it('filters out turn:/turns: URLs while preserving STUN servers', () => {
    const filtered = getStunOnlyIceServers([
      { urls: ['stun:stun.cloudflare.com:3478', 'turn:relay.example.com:80'] },
      { urls: ['turns:relay.example.com:443?transport=tcp'], username: 'u', credential: 'p' },
      { urls: 'stun:stun.l.google.com:19302' },
    ]);

    assert.deepEqual(filtered, [
      { urls: ['stun:stun.cloudflare.com:3478'] },
      { urls: ['stun:stun.l.google.com:19302'] },
    ]);
  });
});
