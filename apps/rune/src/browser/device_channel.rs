//! The paired host's ticketed WebSocket. Each connection owns its replies, so a
//! reconnect cannot replay an action or send an old reply on the new channel.
use crate::host::Host;
use serde_json::Value;
use std::{
    io::{ErrorKind, Read, Write},
    net::{TcpStream, ToSocketAddrs},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    time::{Duration, Instant},
};
use tungstenite::{Error, Message, client::IntoClientRequest, http::header::SEC_WEBSOCKET_PROTOCOL};
use tungstenite::protocol::WebSocketConfig;

const PROTOCOL: &str = "tot-browser-v1";
const PATH: &str = "/api/desktop-browser/socket";
const FRAME_LIMIT: usize = 64 * 1024;
const REPLY_LIMIT: usize = 3 * 1024 * 1024;
const OUTBOX_LIMIT: usize = 16 * 1024 * 1024;
const QUEUE_LIMIT: usize = 192;

pub(super) struct Channel {
    pub incoming: Receiver<Incoming>,
    stop: Arc<AtomicBool>,
}

#[derive(Clone)]
pub(super) struct Session {
    alive: Arc<AtomicBool>,
    reply: SyncSender<String>,
    queued: Arc<AtomicUsize>,
}

impl Session {
    pub fn live(&self) -> bool { self.alive.load(Ordering::Acquire) }
    pub fn guard(&self) -> Arc<AtomicBool> { self.alive.clone() }

    pub fn send(&self, value: Value) {
        if !self.live() { return; }
        let text = value.to_string();
        let size = text.len();
        let queued = self.queued.fetch_add(size, Ordering::AcqRel);
        if size > REPLY_LIMIT || queued + size > OUTBOX_LIMIT || self.reply.try_send(text).is_err() {
            self.queued.fetch_sub(size, Ordering::AcqRel);
            self.alive.store(false, Ordering::Release);
        }
    }
    #[cfg(test)]
    pub fn fixture() -> (Self, Receiver<String>) {
        let (reply, outgoing) = sync_channel(QUEUE_LIMIT);
        (Self { alive: Arc::new(AtomicBool::new(true)), reply, queued: Default::default() }, outgoing)
    }
}
impl Drop for Channel {
    fn drop(&mut self) { self.stop.store(true, Ordering::Release); }
}

pub(super) enum Incoming {
    Registered(String),
    Disconnected,
    Command(Session, Value),
}

impl Channel {
    pub fn start(host: Host, hosting: bool, wake: Option<rune::Waker>) -> Option<Self> {
        if !crate::browser_engine::chromium_requested() { return None; }
        let (dispatch, incoming) = sync_channel(QUEUE_LIMIT);
        let stop = Arc::new(AtomicBool::new(false));
        let cancelled = stop.clone();
        let publish = move |event| {
            if cancelled.load(Ordering::Acquire) || dispatch.try_send(event).is_err() { return false; }
            if let Some(wake) = &wake { wake(); }
            true
        };
        let cancelled = stop.clone();
        std::thread::Builder::new().name("tot-browser-device".into()).spawn(move || {
            let Some(instance) = super::library::storage_path()
                .and_then(|p| identity_at(&p.with_file_name("browser-device-id")).ok())
            else { return; };
            while !cancelled.load(Ordering::Acquire) {
                if let Ok((url, client, ticket)) = host.browser_registration(&instance, hosting)
                    && client.len() == 64
                    && client.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                {
                    // Preserve this routing ID while reconnecting. Falling back to another
                    // device when this socket is offline would change the request's scope.
                    if publish(Incoming::Registered(client)) {
                        connect(url, &ticket, &cancelled, &publish);
                        let _ = publish(Incoming::Disconnected);
                    }
                }
                for _ in 0..15 {
                    if cancelled.load(Ordering::Acquire) { break; }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        }).ok()?;
        Some(Self { incoming, stop })
    }
}

fn identity_at(path: &std::path::Path) -> std::io::Result<String> {
    use std::fs::{self, File, OpenOptions};
    let read_id = || {
        let mut value = String::new();
        File::open(path)?.take(64).read_to_string(&mut value)?;
        uuid::Uuid::parse_str(value.trim()).ok().filter(|id| id.get_version_num() == 4)
            .map(|id| id.to_string()).ok_or_else(|| std::io::Error::from(ErrorKind::InvalidData))
    };
    match read_id() {
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        other => return other,
    }
    let dir = path.parent().ok_or(ErrorKind::InvalidInput)?;
    fs::create_dir_all(dir)?;
    let id = uuid::Uuid::new_v4().to_string();
    let staging = dir.join(format!(".browser-device-id-{id}"));
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&staging)?;
    let result = file.write_all(id.as_bytes()).and_then(|_| fs::hard_link(&staging, path));
    let _ = fs::remove_file(staging);
    match result {
        Ok(()) => Ok(id),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => read_id(),
        Err(e) => Err(e),
    }
}

fn endpoint_valid(url: &reqwest::Url, ticket: &str) -> bool {
    (url.scheme() == "wss" || (url.scheme() == "ws"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
        && url.host().is_some()
        && url.path() == PATH && url.query().is_none() && url.fragment().is_none()
        && url.username().is_empty() && url.password().is_none()
        && ticket.len() == 43
        && ticket.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

fn connect(url: reqwest::Url, ticket: &str, stopped: &AtomicBool, publish: &impl Fn(Incoming) -> bool) {
    if !endpoint_valid(&url, ticket) { return; }
    let host = url.host_str().unwrap().trim_matches(['[', ']']);
    let Ok(addresses) = (host, url.port_or_known_default().unwrap()).to_socket_addrs() else { return; };
    let timeout = Duration::from_secs(5);
    let Some(tcp) = addresses.take(8).find_map(|addr| {
        if stopped.load(Ordering::Acquire) || (url.scheme() == "ws" && !addr.ip().is_loopback()) {
            return None;
        }
        TcpStream::connect_timeout(&addr, timeout).ok()
    }) else { return; };
    let Ok(mut request) = url.as_str().into_client_request() else { return; };
    let Ok(protocols) = format!("{PROTOCOL}, ticket.{ticket}").parse() else { return; };
    request.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, protocols);
    if tcp.set_read_timeout(Some(timeout)).is_err() || tcp.set_write_timeout(Some(timeout)).is_err() {
        return;
    }
    let config = WebSocketConfig::default().max_message_size(Some(FRAME_LIMIT))
        .max_frame_size(Some(FRAME_LIMIT)).max_write_buffer_size(REPLY_LIMIT + FRAME_LIMIT);
    // This API does not follow redirects. TLS verification is always enabled for wss.
    let Ok((mut socket, response)) = tungstenite::client_tls_with_config(request, tcp, Some(config), None)
        else { return; };
    if response.headers().get(SEC_WEBSOCKET_PROTOCOL).and_then(|v| v.to_str().ok()) != Some(PROTOCOL) {
        return;
    }
    let tcp = match socket.get_ref() {
        tungstenite::stream::MaybeTlsStream::Plain(stream) => stream,
        tungstenite::stream::MaybeTlsStream::NativeTls(stream) => stream.get_ref(),
        _ => return,
    };
    if tcp.set_read_timeout(Some(Duration::from_millis(60))).is_err() { return; }
    let (reply, outgoing) = sync_channel(QUEUE_LIMIT);
    let session = Session { alive: Arc::new(AtomicBool::new(true)), reply, queued: Default::default() };
    let mut deadline = Instant::now() + Duration::from_secs(10);
    let mut heartbeat = None;
    while session.live() && !stopped.load(Ordering::Acquire) && Instant::now() < deadline {
        // Each direction makes progress even during a steady stream of messages.
        let sent = outgoing.try_iter().take(QUEUE_LIMIT).try_for_each(|text| {
            session.queued.fetch_sub(text.len(), Ordering::AcqRel);
            socket.send(Message::Text(text.into()))
        });
        if sent.is_err() { break; }
        match socket.read() {
            Ok(Message::Text(text)) => {
                let Ok(value @ Value::Object(_)) = serde_json::from_str(&text) else { break; };
                let kind = value["type"].as_str();
                if heartbeat.is_none() {
                    if kind != Some("ready") { break; }
                    let Some(interval) = value["heartbeatMs"].as_u64()
                        .filter(|ms| (1_000..=60_000).contains(ms)) else { break; };
                    heartbeat = Some(Duration::from_millis(interval * 3));
                } else if kind != Some("heartbeat") && !publish(Incoming::Command(session.clone(), value)) {
                    break;
                }
                deadline = Instant::now() + heartbeat.unwrap();
            }
            Ok(Message::Ping(_)) => { if socket.flush().is_err() { break; } }
            Ok(Message::Pong(_)) => {}
            Err(Error::Io(e)) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
            _ => break,
        }
    }
    session.alive.store(false, Ordering::Release);
    let _ = socket.close(None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_endpoint_requires_a_scoped_ticket_and_safe_origin() {
        let ticket = "a".repeat(43);
        for (origin, allowed) in [
            ("wss://tot.example/api/desktop-browser/socket", true),
            ("ws://127.0.0.1:5000/api/desktop-browser/socket", true),
            ("ws://[::1]:5000/api/desktop-browser/socket", true),
            ("ws://tot.example/api/desktop-browser/socket", false),
            ("wss://tot.example/api/desktop-browser/socket?ticket=x", false),
            ("wss://user@tot.example/api/desktop-browser/socket", false),
            ("wss://tot.example/other", false),
        ] {
            let url = reqwest::Url::parse(origin).unwrap();
            assert_eq!(endpoint_valid(&url, &ticket), allowed, "{origin}");
            assert!(!endpoint_valid(&url, "not-a-ticket"));
        }
    }
}
