<div align="center">
  <img src="web/public/favicon.svg" width="72" height="72" alt="Ferry" />
  <h1>Ferry</h1>
  <p><strong>Send files. Directly.</strong></p>
  <p>
    <a href="https://ferry.kuberbassi.com"><strong>ferry.kuberbassi.com</strong></a>
  </p>
</div>

---

Ferry transfers files and folders **strictly peer-to-peer** between browsers over encrypted WebRTC data channels. A lightweight Rust/Axum signalling service coordinates session creation, 6-digit pairing code lookup, and SDP/ICE negotiation; it never receives, caches, hosts, or stores file payloads. Depending on the network, WebRTC connects peers directly or uses an optional configured TURN relay to forward encrypted packets transiently.

```mermaid
sequenceDiagram
    participant S as Sender browser
    participant API as Rust/Axum signalling
    participant R as Recipient browser
    S->>API: Create session (tokens + CSPRNG 6-digit code)
    S->>R: Share QR, link (#t= fragment), or 6-digit code
    R->>API: Resolve code (if used) and join session
    S->>API: Send offer and ICE candidates
    API->>R: Forward signalling messages
    R->>API: Send answer and ICE candidates
    API->>S: Forward signalling messages
    S->>R: WebRTC DataChannel (direct or TURN-relayed)
    R-->>S: Receiver chunk_ack, SHA-256 verification and completion
```

### Architecture & Pairing

- **Signalling vs. data path:** The Rust/Axum service stores ephemeral session metadata in memory only, enforces bounded outgoing WebSocket queues (`MAX_OUTGOING_SIGNAL_QUEUE = 128`), a strict **1 active recipient per session** policy (`MAX_RECIPIENTS_PER_SESSION = 1`), and configurable trusted-proxy IP extraction (`TRUST_PROXY`). All file bytes travel over the DTLS-protected WebRTC `RTCDataChannel`.
- **Three pairing methods, one session:** Share via themed QR code (with embedded Ferry logo), copyable URL link (access key kept in the `#t=...` fragment), or a CSPRNG-generated 6-digit pairing code (`POST /api/sessions/resolve-code`). Pairing codes are never logged, expire with the session, and enforce per-IP rate limiting (6 failures per 2 minutes) with progressive lockouts (30s to 300s).
- **Sender availability:** Because Ferry never stores files on a server, the sender's browser tab must remain open and online until transfer and verification complete.

### Transfer Engine

- **64-bit binary framing:** Frames use magic `FRY1` (20-byte header), `BigUint64` byte offsets (safe for 40 GB+ files), and strict decoder bounds (`MAX_FRAME_PAYLOAD_BYTES = 256 KB`, non-zero length, `Number.isSafeInteger` offset checks).
- **Negotiated 128 KB SCTP chunks:** Targets `PREFERRED_SCTP_CHUNK_SIZE = 128 KB` (clamped safely below `pc.sctp.maxMessageSize - 64`, with `CHUNK_SIZE = 64 KB` fallback).
- **Bounded double buffering:** Sender reads in 4 MB batches (`DISK_READ_SIZE`), prefetching the next 4 MB batch while the current batch hashes and sends (strict 2 x 4 MB = 8 MB read-ahead ceiling).
- **DataChannel backpressure + AIMD ACK flow control:** Uses an 8 MB `MAX_BUFFERED_AMOUNT` ceiling (2 MB `BUFFERED_LOW_THRESHOLD`) paired with an event-driven receiver-ACK in-flight window starting at `16 MB`, scaling between `4 MB` and `32 MB` (`IN_FLIGHT_WINDOW_STEP_BYTES = 2 MB` growth on healthy ACKs, x0.75 shrink on stalls >2.5 s).
- **Cancellation & timeout safety:** ACK waiters wake immediately on cancel, stream supersede, disconnect, or `ACK_WAIT_TIMEOUT_MS` (15 s) so a silent peer never deadlocks the sender.
- **Sequential single-file streaming:** Processes one file at a time (`MAX_CONCURRENT_FILES = 1`) to avoid contention on multi-GB transfers.
- **Incremental integrity & diagnostics:** Both peers compute incremental SHA-256 checksums via `@noble/hashes/sha2.js`. Visible speed reflects receiver-confirmed `chunk_ack` throughput when flowing, with an expandable local **Transfer diagnostics** panel (ICE route, candidate types, RTT, sender enqueue vs. receiver ACK rate, DC buffered bytes, in-flight window, negotiated chunk size, and I/O / hash wait times).

### Storage & Recovery

- **Direct-to-folder writes (desktop Chromium):** Streams incoming files directly to disk via the File System Access API (`showDirectoryPicker`), flushed in contiguous 2 MB batches (`WRITE_BATCH_BYTES`).
- **OPFS streaming fallback (mobile & non-picker browsers):** For files over 64 MB without a selected folder, streams directly to the browser's Origin Private File System (`ferry-downloads/*.part`) in 2 MB batches. Once verified, Ferry triggers the download from the disk-backed `File` object and deletes the temp file.
- **Safe in-memory limit:** If neither direct folder writing nor OPFS is available, files over 512 MB (`SAFE_IN_MEMORY_LIMIT_BYTES`) are rejected early with a clear message instead of exhausting RAM.
- **IndexedDB resume persistence:** On supported non-streaming paths, temporary blocks and acknowledged offsets are persisted locally in `IndexedDB`. `saveResumeBlock` returns a boolean and `chunk_ack` is only sent after transaction completion succeeds (`tx.onabort` and `tx.onerror` handled).
- **Explicit cleanup & error handling:** `QuotaExceededError` aborts writes, removes partial OPFS files, cancels the sender stream, and displays a clear error. Stale OPFS cleanup checks the embedded 13-digit timestamp and removes only temp files older than **24 hours**, leaving active transfers in other tabs untouched.
- **Idempotent finalization:** Duplicate `file_eof` messages re-ACK already-verified files cleanly without re-downloading. Zero-byte files and hash mismatches are handled explicitly.

### Synthetic Benchmarks

Measured with **256 MB synthetic workloads** in Node.js (CPU and memory micro-benchmarks only; **not** real-world WebRTC or network transfer speeds). Script: `web/scripts/benchmark-protocol.mjs`.

| Benchmark | Config | Time (256 MB) | Throughput | Notes |
| --- | --- | ---: | ---: | --- |
| **SHA-256 (`@noble/hashes`)** | 64 KB / 128 KB / 2 MB updates | 1.182 s / 1.164 s / 1.162 s | **~216.6 - 220.3 MB/s** | Dominant CPU stage (~83%) |
| **Frame Codec (enc+dec)** | 64 KB | 0.177 s | 1,442.7 MB/s | 4,096 frames |
| **Frame Codec (enc+dec)** | **128 KB** *(default)* | **0.168 s** | **1,525.5 MB/s** | 2,048 frames |
| **Frame Codec (enc+dec)** | 256 KB | 0.142 s | 1,798.9 MB/s | 1,024 frames (0.026 s faster than 128 KB) |
| **Receiver Batch Merge** | 128 KB -> **2 MB** *(default)* | **0.082 s** | **3,120.0 MB/s** | Balanced RAM and speed |
| **Receiver Batch Merge** | 128 KB -> 4 MB | 0.081 s | 3,175.7 MB/s | +1.7% for 2x RAM |
| **Receiver Batch Merge** | 128 KB -> 8 MB | 0.079 s | 3,249.1 MB/s | +4.1% for 4x RAM |

*A standalone dedicated OPFS `FileSystemSyncAccessHandle` worker (`web/src/workers/opfsWriter.worker.ts`) is included for future live-device comparison against `FileSystemWritableFileStream`.*

### Installed Sharing (PWA)

Install Ferry via Chrome on Android or Microsoft Edge on Windows to appear in the native OS Share menu (`share_target` in `manifest.webmanifest`, handled by `sw.js` cache `ferry-shell-v7`). To prevent the Service Worker from stalling or OOM-crashing on huge mobile shares, `POST /share-target` checks `Content-Length` and total file size against a **500 MB** handoff limit with a **10-second timeout**; larger files redirect immediately with a clear prompt to pick them directly via **Choose files**. Stale pending shares older than 10 minutes are discarded.

### Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS, Bricolage Grotesque & DM Sans (self-hosted), Phosphor Icons, GSAP (`@gsap/react`), `motion` (`CodeSlots`), `qrcode.react`, `@noble/hashes`
- **Signalling:** Rust, Tokio, Axum, WebSockets, Serde, `rand`

### Run Locally

Requires **Rust (Cargo)** and **Node.js 24+** (for native TypeScript unit tests).

```bash
git clone https://github.com/kuberbassi/ferry.git
cd ferry

# 1. Signalling server (:8787) - terminal 1
cd server && cargo run

# 2. Frontend (:5173) - terminal 2
cd web && npm install && npm run dev
```

### Verification

```bash
# Signalling unit tests (pairing codes, lockout, single-recipient limit, headers)
cd server && cargo test

# Frontend unit tests (binary framing, 40 GB+ offsets, path sanitization, formatting)
cd web && npm test

# Codec micro-benchmark
cd web && node scripts/benchmark-protocol.mjs

# TypeScript check + production build
cd web && npm run build
```

GitHub Actions (`.github/workflows/ci.yml`) runs Rust tests/release build and frontend tests/production build on pushes and PRs to `main`.

### Environment Variables (Optional)

| Variable | Description |
| --- | --- |
| `PORT` | Server listen port (default `8787`) |
| `STATIC_DIR` | Path to built frontend (`web/dist`) served by Axum |
| `ALLOWED_ORIGINS` | Comma-separated CORS origins (optional; same-origin works without it) |
| `TRUST_PROXY` | Set `true` behind a reverse proxy (e.g. Cloudflare) to trust `CF-Connecting-IP` / `X-Forwarded-For` |
| `TURN_URL` | Optional TURN server URL(s), comma-separated (e.g. `turns:...,turn:...`) |
| `TURN_USERNAME` | Optional TURN username |
| `TURN_CREDENTIAL` | Optional TURN credential |
| `VITE_API_BASE` | Optional frontend override for signalling API origin (when split across domains) |
| `VITE_WS_BASE` | Optional frontend override for WebSocket origin (when split across domains) |

### Deploy

Single-container build via `Dockerfile` (serves frontend + `/api` + `/ws` on `PORT=8787`), or host `web/dist` on Cloudflare Pages alongside the containerized Rust signalling server.

Copyright © 2026 Kuber Bassi. Original project source code is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). Third-party components and assets retain their own licenses and notices.
