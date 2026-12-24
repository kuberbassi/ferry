<div align="center">
  <img src="web/public/favicon.svg" width="72" height="72" alt="Ferry" />
  <h1>Ferry</h1>
  <p><strong>Send files. Directly.</strong></p>
  <p>
    <a href="https://ferry.kuberbassi.com"><strong>ferry.kuberbassi.com</strong></a>
  </p>
</div>

---

Ferry transfers files and folders directly between browsers over encrypted WebRTC data channels. A lightweight Rust/Axum signalling service coordinates session discovery, 6-digit pairing code lookup, and WebRTC negotiation; it never receives, caches, or stores file contents. Depending on the network, WebRTC connects peers directly or uses an optional configured TURN relay.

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
    S->>R: WebRTC data channel (direct or TURN-relayed)
    R-->>S: Batched write ACKs, SHA-256 verification and completion
```

### Pairing, transfer and recovery

- **Three pairing methods, one session:** Share via QR code (with the Ferry logo embedded), copyable URL link (`#t=...` fragment), or a CSPRNG-generated 6-digit pairing code (`POST /api/sessions/resolve-code`). Pairing codes are never written to logs, are bound to the live session lifecycle, and use per-IP rate limiting (6 failures per 2 minutes) with progressive lockouts (30s to 300s).
- **High-throughput bounded P2P pipeline:** File bytes use the DTLS-protected WebRTC data channel, not the signalling server. Offsets are encoded as 64-bit unsigned integers (`BigUint64`). The sender reads in 4 MB batches, sends SCTP-safe 64 KB frames with an 8 MB backpressure ceiling (2 MB resume threshold), and streams one file at a time (`MAX_CONCURRENT_FILES = 1`) to avoid contention on large files.
- **Batched disk writes & large-file safety:** When the recipient uses **Save directly to folder** (File System Access API), incoming chunks are flushed in contiguous 2 MB batches instead of awaiting a disk write per 64 KB frame. When direct disk streaming is unavailable, files above 512 MB are blocked early to prevent silent browser out-of-memory crashes.
- **Truthful speed, integrity & diagnostics:** Visible throughput tracks receiver-confirmed `chunk_ack` progress when flowing, with an expandable local **Transfer diagnostics** panel (route type, candidate types, RTT, sender enqueue vs. receiver ACK rate, DC buffered bytes, and disk I/O / hash wait times). Both sides compute incremental SHA-256 checksums; mismatches are reported as failures.
- **Interruption recovery:** On supported paths, temporary resume blocks and acknowledged offsets are kept in local `IndexedDB` so interrupted transfers can recover automatically on reconnect. Session metadata is purged when the sender ends the transfer, closes the tab, or hits the configured expiry (`15 min`, `1 hour`, `Auto-close`, or `Manual`).

### Installed sharing

Install the PWA on a supported Android browser, then choose Ferry from the Android share sheet. On Windows, install Ferry through Microsoft Edge and share a supported file from File Explorer's Share menu. The service worker hands shared files to the app locally. The sender must keep Ferry open while files are transferred.

### Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS, Bricolage Grotesque & DM Sans (self-hosted), Phosphor Icons, GSAP (`@gsap/react`), `motion` (`CodeSlots`), `qrcode.react`, `@noble/hashes`
- **Signalling:** Rust, Tokio, Axum, WebSockets, Serde, `rand`

### Run Locally

Requires **Rust (Cargo)** and **Node.js 18+**.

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
# Signalling unit tests (including pairing code resolution & lockout)
cd server && cargo test

# TypeScript check + production build
cd web && npm run build
```

### Environment Variables (Optional)

| Variable | Description |
| --- | --- |
| `PORT` | Server listen port (default `8787`) |
| `STATIC_DIR` | Path to built frontend (`web/dist`) served by Axum |
| `ALLOWED_ORIGINS` | Comma-separated CORS origins (optional; same-origin works without it) |
| `TURN_URL` | Optional TURN server URL(s), comma-separated (e.g. `turns:...,turn:...`) |
| `TURN_USERNAME` | Optional TURN username |
| `TURN_CREDENTIAL` | Optional TURN credential |

### Deploy

Single-container build via `Dockerfile` (serves frontend + `/api` + `/ws` on `PORT=8787`).

Copyright © 2026 Kuber Bassi. Original project source code is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). Third-party components and assets retain their own licenses and notices.
