<div align="center">
  <img src="web/public/favicon.svg" width="72" height="72" alt="Ferry" />
  <h1>Ferry</h1>
  <p><strong>Send files. Directly.</strong></p>
  <p>
    <a href="https://ferry.kuberbassi.com"><strong>ferry.kuberbassi.com</strong></a>
  </p>
</div>

---

Ferry transfers files and folders **strictly peer-to-peer** between browsers over encrypted WebRTC data channels. A lightweight Rust/Axum signalling service coordinates session creation, 6-digit pairing code lookup, and SDP/ICE negotiation; it never receives, caches, hosts, or stores file payloads. Connections attempt **STUN-only direct P2P first (4 s)** and only fall back to an optional configured TURN relay if direct connectivity fails.

```mermaid
sequenceDiagram
    participant S as Sender browser
    participant API as Rust/Axum signalling
    participant R as Recipient browser
    S->>API: GET /healthz (cold-start wake-up check)
    S->>API: Create session (tokens + CSPRNG 6-digit code)
    S->>R: Share QR, link (#t= fragment), or 6-digit code
    R->>API: Resolve code (if used) and join session
    S->>API: Offer + STUN-only ICE candidates (Phase 1)
    API->>R: Forward signalling messages
    R->>API: Answer + STUN-only ICE candidates
    API->>S: Forward signalling messages
    alt Direct fails or times out after 4 s
        S->>API: ICE restart offer (STUN + TURN enabled)
        API->>R: Forward restart offer
        R->>API: Restart answer (STUN + TURN enabled)
        API->>S: Forward restart answer
    end
    S->>R: WebRTC DataChannel (FRY1 64-bit frames, direct or TURN-relayed)
    R-->>S: Receiver chunk_ack, SHA-256 verification, and completion
```

```mermaid
flowchart LR
    A["File Read (2 x 4 MB double buffer)"] --> B["FRY1 Codec (128 KB SCTP target)"]
    B --> C["DataChannel (8 MB ceiling | 4-32 MB AIMD ACK window)"]
    C --> D["Receiver Staging Buffer (2 MB)"]
    D --> E["SHA-256 Web Worker (transferable)"]
    D --> F["Batched Disk Write (2 MB | Folder or OPFS)"]
    F --> G["chunk_ack + final verification"]
```

### Architecture & Pairing

- **Signalling vs. data path:** The Rust/Axum service stores ephemeral session metadata in memory only, exposes lightweight `GET /health` and `GET /healthz` (`Cache-Control: no-store`) readiness endpoints, enforces bounded outgoing WebSocket queues (`MAX_OUTGOING_SIGNAL_QUEUE = 128`), a strict **1 active recipient per session** policy (`MAX_RECIPIENTS_PER_SESSION = 1`), and configurable trusted-proxy IP extraction (`TRUST_PROXY`). All file bytes travel over the DTLS-protected WebRTC `RTCDataChannel`, and losing the signalling socket never tears down an already-open data channel.
- **STUN-first, TURN-fallback ICE:** Both peers create their `RTCPeerConnection` with **STUN-only** ICE servers initially so TURN is never allocated or nominated early. The sender starts a 4 s timer (`STUN_ONLY_TIMEOUT_MS`) once the answer arrives (or ICE enters `checking`). Direct paths cancel the timer immediately (`0` TURN bytes); only if direct fails or times out does the sender upgrade via `pc.setConfiguration(...)` and trigger an ICE restart with TURN enabled.
- **Cold-start availability UX:** On load, `useBackendStatus` probes `GET /healthz` (`checking`, `waking`, `online`, `reconnecting`, `unavailable`) with a fast 3.5 s initial timeout and bounded retries (~75 s window). While a sleeping host starts up (typically 15-30 s on free hosting), Ferry displays a themed `ServerWakingCard` with an indeterminate beam (no fake percentages) and keeps queued files intact.
- **Three pairing methods, one session:** Share via monochrome `#1e3a8a` QR code with an integrated tightly-cropped Ferry mark (`web/public/ferry-qr-mark.svg`, `level="H"`, `excavate: true`), copyable URL link (access key kept in the `#t=...` fragment), or a CSPRNG-generated 6-digit pairing code (`POST /api/sessions/resolve-code`). Pairing codes are never logged, expire with the session, and enforce per-IP rate limiting (6 failures per 2 minutes) with progressive lockouts (30s to 300s).
- **Sender availability:** Because Ferry never stores files on a server, the sender's browser tab must remain open and online until transfer and verification complete.

### Transfer Engine

- **64-bit binary framing:** Frames use magic `FRY1` (20-byte header), `BigUint64` byte offsets (safe for 40 GB+ files), and strict decoder bounds (`MAX_FRAME_PAYLOAD_BYTES = 256 KB`, non-zero length, `Number.isSafeInteger` offset checks).
- **Negotiated 128 KB SCTP chunks:** Targets `PREFERRED_SCTP_CHUNK_SIZE = 128 KB` (clamped safely below `pc.sctp.maxMessageSize - 64`, with `CHUNK_SIZE = 64 KB` fallback).
- **Bounded double buffering:** Sender reads in 4 MB batches (`DISK_READ_SIZE`), prefetching the next 4 MB batch while the current batch hashes and sends (strict 2 x 4 MB = 8 MB read-ahead ceiling).
- **DataChannel backpressure + AIMD ACK flow control:** Uses an 8 MB `MAX_BUFFERED_AMOUNT` ceiling (2 MB `BUFFERED_LOW_THRESHOLD`) paired with an event-driven receiver-ACK in-flight window starting at `16 MB`, scaling between `4 MB` and `32 MB` (`IN_FLIGHT_WINDOW_STEP_BYTES = 2 MB` growth on healthy ACKs, x0.75 shrink on stalls >2.5 s).
- **Cancellation & timeout safety:** ACK waiters wake immediately on cancel, stream supersede, disconnect, or `ACK_WAIT_TIMEOUT_MS` (15 s) so a silent peer never deadlocks the sender.
- **Sequential single-file streaming:** Processes one file at a time (`MAX_CONCURRENT_FILES = 1`) to avoid contention on multi-GB transfers.
- **Offloaded integrity & live diagnostics:** Both peers compute incremental SHA-256 checksums via `@noble/hashes/sha2.js`, with the receiver running SHA-256 inside a dedicated Web Worker (`web/src/workers/sha256.worker.ts`) fed 2 MB transferable batches from a pre-allocated staging buffer to avoid per-chunk copies. Visible speed reflects receiver-confirmed `chunk_ack` throughput, ETA uses a rolling 12 s window, and both views show live peer presence/buffering state alongside an expandable local **Transfer diagnostics** panel (ICE route, candidate types, RTT, sender enqueue vs. receiver ACK rate, DC buffered bytes, in-flight window, negotiated chunk size, and I/O / hash wait times).

### Storage & Recovery

- **Direct-to-folder selection & writes (desktop Chromium):** Folder selection prefers `showDirectoryPicker({ mode: 'read' })` (falling back to `webkitdirectory`) to avoid browser upload warning prompts. On the receiver side, incoming files stream directly to disk via the File System Access API, flushed in contiguous 2 MB batches (`WRITE_BATCH_BYTES`).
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

Install Ferry via Chrome on Android or Microsoft Edge on Windows to appear in the native OS Share menu (`share_target` in `manifest.webmanifest`, handled by `sw.js` cache `ferry-shell-v11`, which also excludes `/healthz` from caching). `POST /share-target` awaits `event.request.formData()` and saves files (up to `512 MB`) to IndexedDB (`ferry-share-target`) inside `event.respondWith()` before redirecting to `/?shared=1`, so shared files survive both fast opens and sleeping-server wake-ups without Chromium aborting the POST body. Files over `512 MB` redirect immediately (`?share_error=too_large`) with a prompt to pick directly from disk via **Choose files**. Parse (`12 s`) and IndexedDB (`8 s`) timeouts ensure the share flow never hangs.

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

# Frontend unit tests (binary framing, 40 GB+ offsets, path sanitization, formatting, ICE helpers)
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
| `VITE_API_BASE` | Optional frontend override for signalling API origin (when split across domains, e.g. `https://api.ferry.kuberbassi.com`) |
| `VITE_WS_BASE` | Optional frontend override for WebSocket origin (when split across domains, e.g. `wss://api.ferry.kuberbassi.com`) |
| `VITE_BASE_PATH` | Optional Vite base path for static hosting (default `/`) |

### Deploy

- **Production topology (split hosting):**
  - **Frontend:** Built and deployed automatically to **GitHub Pages** (`https://ferry.kuberbassi.com` via `web/public/CNAME` and `.github/workflows/deploy-pages.yml`) with `VITE_API_BASE=https://api.ferry.kuberbassi.com` and `VITE_WS_BASE=wss://api.ferry.kuberbassi.com`, plus a `404.html` SPA fallback.
  - **Signalling server:** Containerized Rust/Axum service (e.g. Render at `https://api.ferry.kuberbassi.com`) handling `/healthz`, `/api/*`, and `/ws` only. Configure `ALLOWED_ORIGINS` (comma-separated, e.g. `https://ferry.kuberbassi.com,https://kuberbassi.github.io`) and `TRUST_PROXY=true` when behind a reverse proxy.
- **Single-container option:** Build via `Dockerfile` to serve `web/dist`, `/api`, `/healthz`, and `/ws` together on `PORT=8787`.

Copyright © 2026 Kuber Bassi. Original project source code is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). Third-party components and assets retain their own licenses and notices.
