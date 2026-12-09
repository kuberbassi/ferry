<div align="center">
  <img src="web/public/favicon.svg" width="72" height="72" alt="Ferry" />
  <h1>Ferry</h1>
  <p><strong>Big files. One scan. Zero storage.</strong></p>
  <p>
    <a href="https://ferry.kuberbassi.com"><strong>ferry.kuberbassi.com</strong></a>
  </p>
</div>

---

Direct browser-to-browser file transfer. Pick files or a folder, scan the QR, keep the tab open.

```
Sender Browser  ── WebRTC DataChannel (DTLS) ──▶  Recipient Browser
      │                                                   │
      └─────────── Rust + Axum WebSocket ─────────────────┘
                    (signalling only, 0 storage)
```

### Features

- **Direct P2P Streaming:** End-to-end DTLS-encrypted WebRTC DataChannel transfers with SHA-256 verification and automatic resume.
- **Installable PWA & System Share Sheet:** Includes Web Share Target support (`manifest.webmanifest` + `sw.js`) so installed Android PWAs and Windows PWAs appear in the system Share menu. On Windows, install Ferry from Microsoft Edge (`…` → **Apps** → **Install Ferry**) and share a supported file from File Explorer. Ferry opens with the file queued for transfer. Windows share-target support depends on Edge and the Windows share sheet; a normal browser tab is not registered.
- **Ephemeral & Token-Gated:** Separate in-memory `sender_token` and `recipient_token` (passed via URL `#t=` fragment), `no-store` API headers, and configurable CORS.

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
