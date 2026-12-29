//! One silent, revision-bound recording per desktop. Keep frames in memory
//! until an explicit stop. An aborted save never publishes a partial file.
use super::{
    movie::{LIMIT_MS, Movie},
    *,
};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::{
    fs::{self, DirBuilder, OpenOptions},
    path::PathBuf,
    sync::mpsc::{Receiver, TryRecvError, sync_channel},
};

const INTERVAL: Duration = Duration::from_millis(125);

fn timestamp() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

struct Saved {
    path: Option<PathBuf>,
    data: Value,
}

impl Drop for Saved {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = fs::remove_file(path);
        }
    }
}

fn save(id: uuid::Uuid, movie: Movie, elapsed: u32) -> std::io::Result<Saved> {
    let root = crate::development_directory()
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
                .map(|p| p.join("Downloads"))
        })
        .ok_or(std::io::ErrorKind::NotFound)?;
    let directory = root.join("Tot Recordings");
    let mut builder = DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder.recursive(true).create(&directory)?;
    if !directory.symlink_metadata()?.is_dir() {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let path = directory.join(format!("{id}.mov"));
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.write(true).create_new(true).open(&path)?;
    let mut saved = Saved { path: Some(path), data: Value::Null };
    let (duration, bytes) = movie.write(&mut file, elapsed)?;
    saved.data = json!({
        "id":id.to_string(), "path":saved.path, "sizeBytes":bytes, "mimeType":"video/quicktime",
        "durationMs":duration, "frames":movie.len(), "createdAt":timestamp(),
        "truncated":movie.truncated, "recording":false,
    });
    Ok(saved)
}

pub(super) struct Recording {
    tab: TabId,
    key: Key,
    revision: u64,
    session: Session,
    id: uuid::Uuid,
    start_request: Option<String>,
    stop_request: Option<(String, Instant)>,
    started_at: String,
    started: Instant,
    next: Instant,
    in_flight: Option<(u64, Instant)>,
    movie: Movie,
    saving: Option<Receiver<std::io::Result<Saved>>>,
}

impl Recording {
    fn owns(&self, tab: &Tab) -> bool {
        self.session.live()
            && tab.id == self.tab
            && tab.shareable()
            && !tab.floating
            && !tab.extension_page
            && tab.binding.as_ref().is_some_and(|b| {
                b.key == self.key && b.revision == self.revision && b.control == Control::Tot
            })
    }

    fn elapsed(&self, at: Instant) -> u32 {
        at.saturating_duration_since(self.started).as_millis().min(u128::from(LIMIT_MS)) as u32
    }

    fn respond(&self, request: &str, mut data: Value) {
        data["tabId"] = json!(self.key.tab_id);
        reply(&self.session, request, json!({"status":"acted", "data":data}));
    }

    fn abort(&self) {
        for request in self.start_request.iter().chain(self.stop_request.iter().map(|(r, _)| r)) {
            reply(&self.session, request, fail("recording-ended"));
        }
    }

    pub(super) fn wake(&self, now: Instant) -> Duration {
        if self.saving.is_some() {
            return Duration::from_millis(30);
        }
        if self.movie.truncated {
            return Duration::from_secs(1);
        }
        if self.in_flight.is_some() {
            return Duration::from_millis(250);
        }
        self.next.saturating_duration_since(now)
    }
}

impl Browser {
    pub(crate) fn recording_tab(&self, id: TabId) -> bool {
        self.device.recording.as_ref().is_some_and(|r| r.tab == id && r.saving.is_none())
    }

    pub(super) fn recording_status(&self, index: usize, data: &mut Value) {
        let recording = self.device.recording.as_ref().filter(|r| r.owns(&self.tabs[index]));
        data["recording"] = json!(recording.is_some());
        data["startedAt"] = json!(recording.map(|r| &r.started_at));
    }

    fn recording_active(&self, id: TabId, active: bool) {
        #[cfg(all(feature = "chromium", any(target_os = "linux", target_os = "macos")))]
        if let Some(engine) = self.engine.as_ref().and_then(|e| e.chromium.as_ref()) {
            engine.set_recording(id, active);
        }
        #[cfg(not(all(feature = "chromium", any(target_os = "linux", target_os = "macos"))))]
        let _ = (id, active);
    }

    pub(super) fn cancel_recording(&mut self, message: &Value) -> bool {
        if self.device.recording.as_ref().is_none_or(|r| {
            local_id(&message["recordingId"]) != Some(r.id)
                || Some(&r.key) != Key::from_json(message).as_ref()
        }) {
            return false;
        }
        self.discard_recording()
    }

    pub(in crate::browser) fn discard_recording(&mut self) -> bool {
        let Some(r) = self.device.recording.take() else {
            return false;
        };
        self.recording_active(r.tab, false);
        r.abort();
        if r.start_request.is_none() && self.tabs.iter().any(|tab| r.owns(tab)) {
            r.session.send(json!({
                "type":"recording-ended", "threadId":r.key.thread_id,
                "tabId":r.key.tab_id, "recordingId":r.id.to_string()
            }));
        }
        true
    }

    pub(super) fn recording_action(
        &mut self,
        index: usize,
        session: &Session,
        request: &str,
        message: &Value,
    ) {
        let tab = &self.tabs[index];
        let Some(id) = local_id(&message["recordingId"]) else {
            return reply(session, request, fail("missing-recording"));
        };
        if message["input"] != json!({}) || !tab.agent_disposable || tab.extension_page {
            return reply(session, request, fail("protected"));
        }
        let now = Instant::now();
        if message["action"] == "recording_stop" {
            let Some(r) = self.device.recording.as_mut().filter(|r| {
                r.id == id && r.owns(tab) && r.stop_request.is_none() && r.start_request.is_none()
            }) else {
                return reply(session, request, fail("missing-recording"));
            };
            r.stop_request = Some((request.into(), now));
            r.next = now;
        } else {
            if self.device.recording.is_some()
                || !self.opened.contains(&tab.id)
                || tab.blank()
                || !tab.committed
                || tab.error.is_some()
                || !page_url(tab).starts_with("http")
            {
                return reply(session, request, fail("unavailable"));
            }
            let binding = tab.binding.as_ref().unwrap();
            self.device.recording = Some(Recording {
                tab: tab.id,
                key: binding.key.clone(),
                revision: binding.revision,
                session: session.clone(),
                id,
                start_request: Some(request.into()),
                stop_request: None,
                started_at: timestamp(),
                started: now,
                next: now,
                in_flight: None,
                movie: Movie::default(),
                saving: None,
            });
            self.recording_active(tab.id, true);
        }
        self.poll_recording(now);
    }

    pub(super) fn poll_recording(&mut self, now: Instant) -> bool {
        let Some(r) = self.device.recording.as_ref() else {
            return false;
        };
        let Some(index) = self.tabs.iter().position(|t| r.owns(t)) else {
            return self.discard_recording();
        };
        let tab = &self.tabs[index];
        if self.engine.is_none()
            || tab.error.is_some()
            || !tab.agent_disposable
            || now.duration_since(r.started) > Duration::from_secs(315)
            || r.start_request.is_some() && now.duration_since(r.started) > Duration::from_secs(8)
            || r.stop_request
                .as_ref()
                .is_some_and(|(_, at)| now.duration_since(*at) > Duration::from_secs(10))
        {
            return self.discard_recording();
        }
        let url = page_url(tab);
        if !url.starts_with("http")
            || reqwest::Url::parse(&url).is_ok_and(|u| {
                matches!(u.host_str(), Some("www.google.com" | "google.com"))
                    && u.path().starts_with("/sorry/")
            })
        {
            return self.discard_recording();
        }
        if let Some(required) = self.handoff_required(index) {
            if required["data"]["dialog"].is_null() {
                return self.discard_recording();
            }
            let r = self.device.recording.as_mut().unwrap();
            r.in_flight = None;
            r.next = now + INTERVAL;
            return false;
        }
        let r = self.device.recording.as_mut().unwrap();
        if let Some(saved) = &r.saving {
            return match saved.try_recv() {
                Ok(Ok(mut saved)) => {
                    r.respond(&r.stop_request.as_ref().unwrap().0, saved.data.take());
                    if r.session.live() {
                        saved.path.take();
                    }
                    self.device.recording = None;
                    true
                }
                Err(TryRecvError::Empty) => false,
                _ => self.discard_recording(),
            };
        }
        if r.elapsed(now) >= LIMIT_MS {
            r.movie.truncated = true;
        }
        if let Some((_, at)) = &r.stop_request
            && (r.movie.truncated
                || now.duration_since(*at) >= Duration::from_millis(900)
                || r.in_flight.is_none() && r.next > *at)
        {
            let elapsed = r.elapsed(*at);
            let (id, tab) = (r.id, r.tab);
            let movie = std::mem::take(&mut r.movie);
            let (tx, rx) = sync_channel(1);
            r.in_flight = None;
            r.saving = Some(rx);
            self.recording_active(tab, false);
            if std::thread::Builder::new()
                .name("tot-tab-movie".into())
                .spawn(move || {
                    let _ = tx.send(save(id, movie, elapsed));
                })
                .is_err()
            {
                self.discard_recording();
            }
            return true;
        }
        if r.movie.truncated || now < r.next || r.in_flight.is_some() {
            return false;
        }
        self.device.request += 1;
        let request = self.device.request | crate::browser_engine::RECORD_CAPTURE;
        r.in_flight = Some((request, now));
        r.next = now + INTERVAL;
        self.send(Cmd::AttachAnnotation { id: tab.id, url, request });
        false
    }

    pub(in crate::browser) fn finish_recording_frame(
        &mut self,
        request: u64,
        bytes: Result<Vec<u8>, String>,
    ) {
        let Some(r) = self.device.recording.as_mut() else {
            return;
        };
        let Some((expected, at)) = r.in_flight else {
            return;
        };
        if expected != request {
            return;
        }
        r.in_flight = None;
        if !self.tabs.iter().any(|t| r.owns(t)) {
            self.discard_recording();
            return;
        }
        if let Ok(bytes) = bytes
            && r.movie.push(r.elapsed(at), bytes)
            && let Some(start) = r.start_request.take()
        {
            r.respond(&start, json!({"recording":true,"startedAt":r.started_at,"maxSizeBytes":super::movie::LIMIT_BYTES}));
        }
    }
}
