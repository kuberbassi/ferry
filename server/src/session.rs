use rand::Rng;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::{mpsc, RwLock};

pub const MAX_SESSIONS_PER_IP: usize = 12;
pub const MAX_GLOBAL_SESSIONS: usize = 2_000;
pub const DEFAULT_TTL_SECS: u64 = 3_600; // 1 hour
pub const MAX_TTL_SECS: u64 = 86_400; // 24 hours
pub const MIN_TTL_SECS: u64 = 60; // 1 minute

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExpiryPolicy {
    Manual,
    Duration,
    AfterDownload,
    Inactivity,
}

impl Default for ExpiryPolicy {
    fn default() -> Self {
        Self::Duration
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    Waiting,
    Connecting,
    Transferring,
    Completed,
    Ended,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientSignal {
    JoinSender {
        session_id: String,
        sender_token: String,
    },
    JoinRecipient {
        session_id: String,
        recipient_token: String,
    },
    Offer {
        sdp: String,
        #[serde(default)]
        recipient_id: Option<String>,
    },
    Answer {
        sdp: String,
        #[serde(default)]
        recipient_id: Option<String>,
    },
    IceCandidate {
        candidate: serde_json::Value,
        #[serde(default)]
        recipient_id: Option<String>,
    },
    StatusUpdate {
        state: SessionState,
    },
    Ping,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerSignal {
    Joined {
        role: String,
        session_id: String,
        recipient_id: Option<String>,
        sender_online: bool,
    },
    PeerJoined {
        role: String,
        recipient_id: String,
    },
    PeerLeft {
        role: String,
        recipient_id: Option<String>,
    },
    Offer {
        sdp: String,
        recipient_id: String,
    },
    Answer {
        sdp: String,
        recipient_id: String,
    },
    IceCandidate {
        candidate: serde_json::Value,
        recipient_id: String,
    },
    SessionEnded {
        reason: String,
    },
    Error {
        code: String,
        message: String,
    },
    Pong,
}

pub type SignalTx = mpsc::UnboundedSender<ServerSignal>;

#[derive(Debug)]
pub struct Session {
    pub id: String,
    pub sender_token: String,
    pub recipient_token: String,
    pub label: Option<String>,
    pub expiry_policy: ExpiryPolicy,
    pub state: SessionState,
    pub created_at_ms: u64,
    pub expires_at_ms: Option<u64>,
    pub last_activity_ms: u64,
    pub creator_ip: Option<IpAddr>,
    pub sender_tx: Option<SignalTx>,
    pub sender_conn_id: Option<u64>,
    pub sender_disconnect_seq: u64,
    pub recipients: HashMap<String, SignalTx>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicSessionInfo {
    pub session_id: String,
    pub label: Option<String>,
    pub expiry_policy: ExpiryPolicy,
    pub state: SessionState,
    pub created_at_ms: u64,
    pub expires_at_ms: Option<u64>,
    pub sender_online: bool,
    pub recipient_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct CreateSessionResponse {
    pub session_id: String,
    pub sender_token: String,
    pub recipient_token: String,
    pub expiry_policy: ExpiryPolicy,
    pub expires_at_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct SessionStore {
    inner: Arc<RwLock<HashMap<String, Session>>>,
    next_conn_id: Arc<AtomicU64>,
}

impl Default for SessionStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionStore {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(RwLock::new(HashMap::new())),
            next_conn_id: Arc::new(AtomicU64::new(1)),
        }
    }

    pub async fn active_count(&self) -> usize {
        self.inner.read().await.len()
    }

    pub async fn create_session(
        &self,
        expiry_policy: ExpiryPolicy,
        ttl_seconds: Option<u64>,
        label: Option<String>,
        creator_ip: Option<IpAddr>,
    ) -> Result<CreateSessionResponse, (&'static str, &'static str)> {
        let mut guard = self.inner.write().await;
        if guard.len() >= MAX_GLOBAL_SESSIONS {
            return Err(("capacity_exceeded", "Signalling server is at capacity. Try again shortly."));
        }

        if let Some(ip) = creator_ip {
            let ip_count = guard.values().filter(|s| s.creator_ip == Some(ip)).count();
            if ip_count >= MAX_SESSIONS_PER_IP {
                return Err((
                    "rate_limited",
                    "Too many active sessions from this address. Close an existing session first.",
                ));
            }
        }

        let now = now_ms();
        let ttl = ttl_seconds
            .unwrap_or(DEFAULT_TTL_SECS)
            .clamp(MIN_TTL_SECS, MAX_TTL_SECS);

        let expires_at_ms = match expiry_policy {
            ExpiryPolicy::Manual => Some(now + MAX_TTL_SECS * 1000),
            ExpiryPolicy::Duration | ExpiryPolicy::Inactivity | ExpiryPolicy::AfterDownload => {
                Some(now + ttl * 1000)
            }
        };

        let id = generate_token(16);
        let sender_token = generate_token(24);
        let recipient_token = generate_token(24);
        let sanitized_label = label
            .map(|l| l.trim().chars().take(80).collect::<String>())
            .filter(|l| !l.is_empty());

        let session = Session {
            id: id.clone(),
            sender_token: sender_token.clone(),
            recipient_token: recipient_token.clone(),
            label: sanitized_label,
            expiry_policy,
            state: SessionState::Waiting,
            created_at_ms: now,
            expires_at_ms,
            last_activity_ms: now,
            creator_ip,
            sender_tx: None,
            sender_conn_id: None,
            sender_disconnect_seq: 0,
            recipients: HashMap::new(),
        };

        guard.insert(id.clone(), session);

        Ok(CreateSessionResponse {
            session_id: id,
            sender_token,
            recipient_token,
            expiry_policy,
            expires_at_ms,
        })
    }

    pub async fn get_public_info(&self, session_id: &str) -> Option<PublicSessionInfo> {
        let guard = self.inner.read().await;
        let s = guard.get(session_id)?;
        if is_expired(s, now_ms()) {
            return None;
        }
        Some(PublicSessionInfo {
            session_id: s.id.clone(),
            label: s.label.clone(),
            expiry_policy: s.expiry_policy,
            state: s.state,
            created_at_ms: s.created_at_ms,
            expires_at_ms: s.expires_at_ms,
            sender_online: s.sender_tx.is_some(),
            recipient_count: s.recipients.len(),
        })
    }

    pub async fn end_session(
        &self,
        session_id: &str,
        sender_token: &str,
        reason: &str,
    ) -> Result<(), &'static str> {
        let mut guard = self.inner.write().await;
        let Some(session) = guard.get(session_id) else {
            return Err("not_found");
        };
        if !constant_time_eq(&session.sender_token, sender_token) {
            return Err("unauthorized");
        }
        if let Some(removed) = guard.remove(session_id) {
            notify_session_ended(removed, reason);
        }
        Ok(())
    }

    pub async fn join_sender(
        &self,
        session_id: &str,
        sender_token: &str,
        tx: SignalTx,
    ) -> Result<u64, (&'static str, &'static str)> {
        let mut guard = self.inner.write().await;
        let Some(session) = guard.get_mut(session_id) else {
            return Err(("not_found", "Transfer session does not exist or has expired."));
        };
        if is_expired(session, now_ms()) {
            if let Some(removed) = guard.remove(session_id) {
                notify_session_ended(removed, "expired");
            }
            return Err(("expired", "Transfer session has expired."));
        }
        if !constant_time_eq(&session.sender_token, sender_token) {
            return Err(("unauthorized", "Invalid sender token for this session."));
        }

        if let Some(prev_tx) = session.sender_tx.take() {
            let _ = prev_tx.send(ServerSignal::Error {
                code: "session_superseded".to_string(),
                message: "Sender connected from another connection.".to_string(),
            });
        }

        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        session.sender_tx = Some(tx.clone());
        session.sender_conn_id = Some(conn_id);
        session.last_activity_ms = now_ms();

        let _ = tx.send(ServerSignal::Joined {
            role: "sender".to_string(),
            session_id: session.id.clone(),
            recipient_id: None,
            sender_online: true,
        });

        for recipient_id in session.recipients.keys() {
            let _ = tx.send(ServerSignal::PeerJoined {
                role: "recipient".to_string(),
                recipient_id: recipient_id.clone(),
            });
        }

        Ok(conn_id)
    }

    pub async fn join_recipient(
        &self,
        session_id: &str,
        recipient_token: &str,
        tx: SignalTx,
    ) -> Result<String, (&'static str, &'static str)> {
        let mut guard = self.inner.write().await;
        let Some(session) = guard.get_mut(session_id) else {
            return Err(("not_found", "Transfer session does not exist or has ended."));
        };
        if is_expired(session, now_ms()) {
            if let Some(removed) = guard.remove(session_id) {
                notify_session_ended(removed, "expired");
            }
            return Err(("expired", "Transfer session has expired."));
        }
        if !constant_time_eq(&session.recipient_token, recipient_token) {
            return Err(("unauthorized", "Invalid recipient token for this session."));
        }
        if session.sender_tx.is_none() {
            return Err((
                "sender_offline",
                "The sender is not currently online for this transfer.",
            ));
        }

        // MVP supports 1 active recipient cleanly, or multiple queued; cap to 4 to prevent abuse.
        if session.recipients.len() >= 4 {
            return Err((
                "session_full",
                "This transfer already has the maximum number of connected recipients.",
            ));
        }

        let recipient_id = generate_token(8);
        session.recipients.insert(recipient_id.clone(), tx.clone());
        session.last_activity_ms = now_ms();
        session.state = SessionState::Connecting;

        let _ = tx.send(ServerSignal::Joined {
            role: "recipient".to_string(),
            session_id: session.id.clone(),
            recipient_id: Some(recipient_id.clone()),
            sender_online: true,
        });

        if let Some(sender_tx) = &session.sender_tx {
            let _ = sender_tx.send(ServerSignal::PeerJoined {
                role: "recipient".to_string(),
                recipient_id: recipient_id.clone(),
            });
        }

        Ok(recipient_id)
    }

    pub async fn relay_from_sender(
        &self,
        session_id: &str,
        conn_id: u64,
        recipient_id: Option<&str>,
        signal: ServerSignal,
    ) {
        let mut guard = self.inner.write().await;
        let Some(session) = guard.get_mut(session_id) else {
            return;
        };
        if session.sender_conn_id != Some(conn_id) {
            return;
        }
        session.last_activity_ms = now_ms();

        if let Some(rid) = recipient_id {
            if let Some(r_tx) = session.recipients.get(rid) {
                let _ = r_tx.send(signal);
            }
        } else if let Some(r_tx) = session.recipients.values().next() {
            let _ = r_tx.send(signal);
        }
    }

    pub async fn relay_from_recipient(
        &self,
        session_id: &str,
        signal: ServerSignal,
    ) {
        let mut guard = self.inner.write().await;
        let Some(session) = guard.get_mut(session_id) else {
            return;
        };
        session.last_activity_ms = now_ms();

        if let Some(sender_tx) = &session.sender_tx {
            let _ = sender_tx.send(signal);
        }
    }

    pub async fn update_state(&self, session_id: &str, conn_id: u64, state: SessionState) {
        let mut guard = self.inner.write().await;
        if let Some(session) = guard.get_mut(session_id) {
            if session.sender_conn_id == Some(conn_id) {
                session.state = state;
                session.last_activity_ms = now_ms();
            }
        }
    }

    pub async fn disconnect_sender(&self, session_id: &str, conn_id: u64) -> Option<u64> {
        let mut guard = self.inner.write().await;
        if let Some(session) = guard.get_mut(session_id) {
            if session.sender_conn_id == Some(conn_id) {
                session.sender_tx = None;
                session.sender_conn_id = None;
                session.sender_disconnect_seq += 1;
                session.last_activity_ms = now_ms();
                return Some(session.sender_disconnect_seq);
            }
        }
        None
    }

    pub async fn cleanup_sender_if_offline(&self, session_id: &str, disconnect_seq: u64) {
        let mut guard = self.inner.write().await;
        let should_remove = guard
            .get(session_id)
            .map(|s| s.sender_tx.is_none() && s.sender_disconnect_seq == disconnect_seq)
            .unwrap_or(false);
        if should_remove {
            if let Some(removed) = guard.remove(session_id) {
                notify_session_ended(removed, "sender_disconnected");
            }
        }
    }

    pub async fn disconnect_recipient(&self, session_id: &str, recipient_id: &str) {
        let mut guard = self.inner.write().await;
        if let Some(session) = guard.get_mut(session_id) {
            session.recipients.remove(recipient_id);
            session.last_activity_ms = now_ms();
            if session.recipients.is_empty() && session.state != SessionState::Completed {
                session.state = SessionState::Waiting;
            }
            if let Some(sender_tx) = &session.sender_tx {
                let _ = sender_tx.send(ServerSignal::PeerLeft {
                    role: "recipient".to_string(),
                    recipient_id: Some(recipient_id.to_string()),
                });
            }
        }
    }

    pub async fn reap_expired(&self) -> usize {
        let now = now_ms();
        let mut guard = self.inner.write().await;
        let expired_ids: Vec<String> = guard
            .iter()
            .filter(|(_, s)| is_expired(s, now))
            .map(|(id, _)| id.clone())
            .collect();

        let count = expired_ids.len();
        for id in expired_ids {
            if let Some(removed) = guard.remove(&id) {
                notify_session_ended(removed, "expired");
            }
        }
        count
    }
}

fn notify_session_ended(session: Session, reason: &str) {
    let msg = ServerSignal::SessionEnded {
        reason: reason.to_string(),
    };
    if let Some(sender_tx) = session.sender_tx {
        let _ = sender_tx.send(msg.clone());
    }
    for (_, r_tx) in session.recipients {
        let _ = r_tx.send(msg.clone());
    }
}

fn is_expired(session: &Session, now: u64) -> bool {
    // Hard ceiling: no session can outlive MAX_TTL_SECS regardless of state
    if now.saturating_sub(session.created_at_ms) >= MAX_TTL_SECS * 1000 {
        return true;
    }
    if session.state == SessionState::Transferring {
        return false;
    }
    if let Some(exp) = session.expires_at_ms {
        if now >= exp {
            return true;
        }
    }
    if session.expiry_policy == ExpiryPolicy::Inactivity
        && now.saturating_sub(session.last_activity_ms) >= 15 * 60 * 1000
    {
        return true;
    }
    false
}

pub fn is_valid_token_format(s: &str, min_len: usize, max_len: usize) -> bool {
    let len = s.len();
    len >= min_len
        && len <= max_len
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn generate_token(byte_len: usize) -> String {
    const ALPHABET: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
    let mut rng = rand::rng();
    let mut out = String::with_capacity(byte_len);
    for _ in 0..byte_len {
        let idx = rng.random_range(0..ALPHABET.len());
        out.push(ALPHABET[idx] as char);
    }
    out
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes()
        .zip(b.bytes())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[tokio::test]
    async fn create_and_end_session_enforces_token() {
        let store = SessionStore::new();
        let created = store
            .create_session(ExpiryPolicy::Duration, Some(600), Some("Build Artifacts".into()), None)
            .await
            .expect("session created");

        assert_eq!(created.session_id.len(), 16);
        assert_eq!(created.sender_token.len(), 24);
        assert!(store.get_public_info(&created.session_id).await.is_some());

        // Wrong token fails
        let err = store
            .end_session(&created.session_id, "wrong_token", "manual")
            .await
            .unwrap_err();
        assert_eq!(err, "unauthorized");

        // Correct token removes session
        store
            .end_session(&created.session_id, &created.sender_token, "manual")
            .await
            .expect("ended");
        assert!(store.get_public_info(&created.session_id).await.is_none());
    }

    #[tokio::test]
    async fn rate_limits_per_ip() {
        let store = SessionStore::new();
        let ip = IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1));
        for _ in 0..MAX_SESSIONS_PER_IP {
            store
                .create_session(ExpiryPolicy::Manual, None, None, Some(ip))
                .await
                .expect("within limit");
        }
        let err = store
            .create_session(ExpiryPolicy::Manual, None, None, Some(ip))
            .await
            .unwrap_err();
        assert_eq!(err.0, "rate_limited");
    }

    #[tokio::test]
    async fn sender_disconnect_notifies_recipient_and_cleans_up() {
        let store = SessionStore::new();
        let created = store
            .create_session(ExpiryPolicy::Duration, Some(300), None, None)
            .await
            .unwrap();

        let (s_tx, mut s_rx) = mpsc::unbounded_channel();
        let conn_id = store
            .join_sender(&created.session_id, &created.sender_token, s_tx)
            .await
            .unwrap();

        let (bad_tx, _bad_rx) = mpsc::unbounded_channel();
        let bad_err = store
            .join_recipient(&created.session_id, "wrong_recipient_token", bad_tx)
            .await
            .unwrap_err();
        assert_eq!(bad_err.0, "unauthorized");

        let (r_tx, mut r_rx) = mpsc::unbounded_channel();
        let rid = store
            .join_recipient(&created.session_id, &created.recipient_token, r_tx)
            .await
            .unwrap();

        // Sender received Joined + PeerJoined
        assert!(matches!(s_rx.recv().await, Some(ServerSignal::Joined { .. })));
        assert!(matches!(
            s_rx.recv().await,
            Some(ServerSignal::PeerJoined { recipient_id, .. }) if recipient_id == rid
        ));

        // Recipient received Joined
        assert!(matches!(r_rx.recv().await, Some(ServerSignal::Joined { .. })));

        // Sender disconnects and does not reconnect within grace period
        let seq = store.disconnect_sender(&created.session_id, conn_id).await.unwrap();
        store.cleanup_sender_if_offline(&created.session_id, seq).await;
        assert!(matches!(
            r_rx.recv().await,
            Some(ServerSignal::SessionEnded { reason }) if reason == "sender_disconnected"
        ));
        assert!(store.get_public_info(&created.session_id).await.is_none());
    }

    #[tokio::test]
    async fn superseded_sender_disconnect_does_not_drop_active_session() {
        let store = SessionStore::new();
        let created = store
            .create_session(ExpiryPolicy::Duration, Some(300), None, None)
            .await
            .unwrap();

        let (tx1, mut rx1) = mpsc::unbounded_channel();
        let conn1 = store
            .join_sender(&created.session_id, &created.sender_token, tx1)
            .await
            .unwrap();
        assert!(matches!(rx1.recv().await, Some(ServerSignal::Joined { .. })));

        // Reconnect / second connection supersedes first
        let (tx2, mut rx2) = mpsc::unbounded_channel();
        let conn2 = store
            .join_sender(&created.session_id, &created.sender_token, tx2)
            .await
            .unwrap();
        assert_ne!(conn1, conn2);
        assert!(matches!(
            rx1.recv().await,
            Some(ServerSignal::Error { code, .. }) if code == "session_superseded"
        ));
        assert!(matches!(rx2.recv().await, Some(ServerSignal::Joined { .. })));

        // Stale disconnect from conn1 must be a no-op
        assert!(store.disconnect_sender(&created.session_id, conn1).await.is_none());
        assert!(store.get_public_info(&created.session_id).await.unwrap().sender_online);

        // Disconnecting active conn2 marks offline and returns seq1
        let seq1 = store.disconnect_sender(&created.session_id, conn2).await.unwrap();

        // Reconnect and disconnect again -> seq2 != seq1, so stale cleanup(seq1) must not delete
        let (tx3, _rx3) = mpsc::unbounded_channel();
        let conn3 = store
            .join_sender(&created.session_id, &created.sender_token, tx3)
            .await
            .unwrap();
        store.cleanup_sender_if_offline(&created.session_id, seq1).await;
        assert!(store.get_public_info(&created.session_id).await.is_some());

        let seq2 = store.disconnect_sender(&created.session_id, conn3).await.unwrap();
        store.cleanup_sender_if_offline(&created.session_id, seq1).await;
        assert!(store.get_public_info(&created.session_id).await.is_some());

        store.cleanup_sender_if_offline(&created.session_id, seq2).await;
        assert!(store.get_public_info(&created.session_id).await.is_none());
    }
}
