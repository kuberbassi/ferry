<div align="center">
  <img src="web/public/favicon.svg" width="72" height="72" alt="Ferry" />
  <h1>Ferry</h1>
  <p><strong>Big files. One scan. Zero storage.</strong></p>
  <p>
    <a href="https://ferry.kuberbassi.com"><strong>ferry.kuberbassi.com</strong></a>
  </p>
</div>

---

Ferry transfers files and folders between browsers using WebRTC data channels. A Rust/Axum signalling service coordinates the connection; it does not receive or store the transferred file contents. Depending on the network, WebRTC may connect peers directly or use a configured TURN relay.

```mermaid
sequenceDiagram
    participant S as Sender browser
    participant API as Rust/Axum signalling
    participant R as Recipient browser
    S->>API: Create session and sender/recipient tokens
    S->>R: Share link or QR with recipient token in fragment
    R->>API: Authenticate and join
    S->>API: Send offer and ICE candidates
    API->>R: Forward signalling messages
    R->>API: Send answer and ICE candidates
    API->>S: Forward signalling messages
    S->>R: WebRTC data channel (direct or TURN-relayed)
    R-->>S: Progress, SHA-256 result and acknowledgements
```

### Connection, transfer and recovery

- The signalling service holds temporary session state in memory and exchanges connection messages over WebSockets. File bytes use the DTLS-protected WebRTC data channel, not the signalling server. TURN, if configured, forwards encrypted traffic when a direct route is unavailable; a relay is not guaranteed to be present or reachable.
- The sender reads files in batches, sends framed chunks with backpressure, and queues up to three file streams at a time. Both sides show progress. The receiver compares its incremental SHA-256 and byte count with the sender's final values; a mismatch is shown as a failure, not a verified transfer.
- On interruption, the receiver can retain temporary blocks and acknowledged offsets in local IndexedDB and request a resume after reconnection. The sender tab and the session must remain available. Browser storage limits, private mode and network conditions can prevent recovery. Folder-picker writes restart from the beginning when the existing writer cannot be resumed; memory-based downloads may use substantial RAM.
- Separate sender and recipient tokens protect the session. The share link places the recipient token in the URL fragment, which is not sent in the initial HTTP request. Anyone with the complete link can request the selected files while the session is active; treat it as a secret.

### Installed sharing

Install the PWA on a supported Android browser, then choose Ferry from the Android share sheet. On Windows, install Ferry through Microsoft Edge and share a supported file from File Explorer's Share menu. The service worker hands shared files to the app locally. Availability depends on the browser and operating system; ordinary browser tabs are not registered as share targets. The sender must keep Ferry open while files are transferred.

### Stack

- **Frontend** — React, TypeScript, Vite, Tailwind CSS, GSAP
- **Signalling** — Rust, Tokio, Axum, WebSockets

### Run Locally

Requires **Rust (Cargo)** and **Node.js 18+**.

```bash
git clone https://github.com/kuberbassi/ferry.git
cd ferry

# 1. Signalling server (:8787) — terminal 1
cd server && cargo run

# 2. Frontend (:5173) — terminal 2
cd web && npm install && npm run dev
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
