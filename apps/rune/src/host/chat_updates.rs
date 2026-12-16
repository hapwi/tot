use super::{Host, HistoryPage};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::{
    sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU8, Ordering}},
    time::Duration,
};

pub(crate) const MAIN: u8 = 1;
pub(crate) const PROJECTS: u8 = 2;
pub(crate) const THREADS: u8 = 4;
pub(crate) const ACTIVITY: u8 = 8;
pub(crate) const MAIN_STATUS: u8 = 16;
pub(crate) const SUGGESTION: u8 = 32;

#[derive(Default)]
struct Pending {
    flags: AtomicU8,
    suggestion: Mutex<Option<super::PromptSuggestion>>,
    content_live: AtomicBool,
    /// The event stream is open. Each (re)connect starts with a full `ready` signal.
    connected: AtomicBool,
    history: Mutex<(Option<HistoryPage>, bool)>,
    /// Tot's live thread frames for the main conversation, oldest first, as raw JSON.
    live: Mutex<Vec<String>>,
}

pub(crate) struct ChatUpdates(Arc<Pending>);

// Keep both streams responsive throughout a normal host replacement. Back off
// for prolonged outages so a disconnected laptop doesn't keep polling rapidly.
fn reconnect_delay(failures: u32) -> Duration {
    Duration::from_millis(match failures {
        0 => 250,
        1 => 500,
        2..=31 => 1_000,
        32..=46 => 2_000,
        47..=58 => 5_000,
        _ => 15_000,
    })
}

#[test]
fn reconnect_stays_prompt_through_host_replacement_then_backs_off() {
    assert_eq!(reconnect_delay(0), Duration::from_millis(250));
    assert!((0..47).all(|n| reconnect_delay(n) <= Duration::from_secs(2)));
    assert_eq!(reconnect_delay(u32::MAX), Duration::from_secs(15));
}

#[derive(Deserialize)]
struct HistoryFrame {
    v: u8,
    sequence: u64,
    base: Option<u64>,
    drop: Option<usize>,
    keep: Option<usize>,
    page: Option<Map<String, Value>>,
    items: Option<Vec<Value>>,
    meta: Option<Map<String, Value>>,
    #[serde(default)]
    reset: bool,
}

#[derive(Default)]
struct ScopedHistory {
    base: Option<(u64, Value)>,
}

struct SizeCounter {
    len: usize,
    limit: usize,
}

impl std::io::Write for SizeCounter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.len = self.len.saturating_add(buf.len());
        if self.len > self.limit {
            return Err(std::io::Error::other("limit"));
        }
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl ScopedHistory {
    fn apply(&mut self, data: &str) -> Result<Option<(&Value, bool)>, ()> {
        let frame: HistoryFrame = serde_json::from_str(data).map_err(|_| ())?;
        if frame.v != 1 { return Err(()); }
        if self.base.as_ref().is_some_and(|(sequence, _)| *sequence >= frame.sequence) { return Ok(None); }
        let page = if let Some(base) = frame.base {
            let (_, prior_val) = self.base.as_ref().filter(|(sequence, _)| *sequence == base).ok_or(())?;
            let prior = prior_val.as_object().ok_or(())?;
            if frame.reset || frame.page.is_some() { return Err(()); }
            let items = prior.get("items").and_then(Value::as_array).ok_or(())?;
            let drop = frame.drop.ok_or(())?;
            let end = drop.checked_add(frame.keep.ok_or(())?).ok_or(())?;
            let mut replacement = items.get(drop..end).ok_or(())?.to_vec();
            replacement.extend(frame.items.ok_or(())?);
            let mut page = if let Some(meta) = frame.meta {
                if meta.contains_key("items") { return Err(()); }
                meta
            } else {
                prior.iter().filter(|(key, _)| key.as_str() != "items")
                    .map(|(key, value)| (key.clone(), value.clone())).collect()
            };
            page.insert("items".into(), Value::Array(replacement));
            page
        } else {
            let page = frame.page.ok_or(())?;
            page.get("items").and_then(Value::as_array).ok_or(())?;
            page
        };
        let value = Value::Object(page);
        let mut counter = SizeCounter { len: 0, limit: 128 * 1024 };
        serde_json::to_writer(&mut counter, &value).map_err(|_| ())?;
        self.base = Some((frame.sequence, value));
        let (_, stored) = self.base.as_ref().unwrap();
        Ok(Some((stored, frame.reset)))
    }

    fn identities(&self) -> Vec<(u64, String)> {
        self.base.as_ref().and_then(|(_, page)| page.get("items")).and_then(Value::as_array)
            .into_iter().flatten().filter_map(|item| {
                Some((item["position"].as_u64()?, item["itemId"].as_str()?.to_owned()))
            }).collect()
    }
}

fn replaces_history(previous: &[(u64, String)], current: &[(u64, String)]) -> bool {
    let Some((end, _)) = previous.last() else { return false };
    let Some((first, _)) = current.first() else { return true };
    let Some((last, _)) = current.last() else { return true };
    if last < end { return true; }
    let mut current_ids = current.iter().map(|(_, id)| id);
    previous.iter().filter(|(position, _)| position >= first)
        .any(|(_, id)| !current_ids.any(|candidate| candidate == id))
}

impl ChatUpdates {
    pub(crate) fn start(host: Host, wake: rune::Waker) -> Option<Self> {
        Self::connect(host, wake, None)
    }

    pub(crate) fn for_thread(host: Host, wake: rune::Waker, thread: String, environment: Option<String>, project: bool, messages_first: bool) -> Option<Self> {
        Self::connect(host, wake, Some((thread, environment, project, messages_first)))
    }

    fn connect(host: Host, wake: rune::Waker, scope: Option<(String, Option<String>, bool, bool)>) -> Option<Self> {
        let pending = Arc::new(Pending::default());
        let owner = Arc::downgrade(&pending);
        std::thread::Builder::new().name("tot-chat-updates".into()).spawn(move || {
            let mut retry = 0;
            let mut observed = Vec::new();
            while owner.strong_count() > 0 {
                let mut request = if let Some((thread, environment, project, messages_first)) = &scope {
                    let request = host.sse_client.get(host.origin.join("/api/agent").unwrap())
                        .query(&[("threadId", thread.as_str()), ("updates", "1")]);
                    if let Some(environment) = environment {
                        request.query(&[("environmentId", environment)])
                    } else {
                        let request = if *messages_first { request.query(&[("detail", "messages")]) } else { request };
                        let request = if *project { request.query(&[("suggestions", "1")]) } else { request };
                        request.query(&[("content", "recent"), ("delta", "1"), ("view", if *project { "messages" } else { "worker-progress" })])
                    }
                } else {
                    host.sse_client.get(host.origin.join("/api/events?chatUpdates=1&live=1").unwrap())
                };
                request = request
                    .header("accept", "text/event-stream")
                    .header("origin", &host.request_origin);
                if !host.token.is_empty() {
                    request = request.bearer_auth(&host.token);
                }
                if !host.instance.is_empty() {
                    request = request.header("x-tot-instance", &host.instance);
                }
                let Some(runtime) = crate::worker_history::history_runtime() else { break };
                let live_response = runtime.block_on(async {
                    let response = request.send().await.ok()?;
                    if !response.status().is_success() { return None; }
                    let instance_matches = host.instance.is_empty()
                        || response.headers().get("x-tot-instance").and_then(|v| v.to_str().ok()) == Some(host.instance.as_str());
                    if !instance_matches { return None; }
                    if !response.headers().get("content-type").is_some_and(|value| value == "text/event-stream") {
                        return None;
                    }
                    Some(response)
                });
                if let Some(mut response) = live_response {
                    if let Some(pending) = owner.upgrade() { pending.connected.store(true, Ordering::Release); }
                    let mut buf: Vec<u8> = Vec::new();
                    let mut history_event = None;
                    let mut compact = ScopedHistory::default();
                    let mut history_data = None;
                    let mut thread_event = false;
                    let mut suggestion_event = false;
                    'stream: loop {
                        let chunk = match runtime.block_on(response.chunk()) {
                            Ok(Some(bytes)) => bytes,
                            _ => break,
                        };
                        buf.extend_from_slice(&chunk);
                        if buf.len() > 132_000 && !buf.contains(&b'\n') { break; }
                        let mut pos = 0usize;
                        while let Some(rel) = buf[pos..].iter().position(|&b| b == b'\n') {
                            if rel >= 132_000 { break 'stream; }
                            let raw_line = &buf[pos..pos + rel];
                            pos += rel + 1;
                            let Ok(line) = std::str::from_utf8(raw_line) else { break 'stream; };
                            let Some(pending) = owner.upgrade() else { return };
                            let line = line.trim_end_matches('\r');
                            if history_event.is_some() && let Some(data) = line.strip_prefix("data: ") {
                                history_data = Some(data.to_owned());
                                continue;
                            }
                            if line == "event: prompt-suggestion" {
                                suggestion_event = true;
                                continue;
                            }
                            if suggestion_event {
                                if let Some(data) = line.strip_prefix("data: ") {
                                    *pending.suggestion.lock().unwrap() = serde_json::from_str(data).ok();
                                    pending.flags.fetch_or(SUGGESTION, Ordering::AcqRel);
                                    wake();
                                }
                                if line.is_empty() { suggestion_event = false; }
                                continue;
                            }
                            if scope.is_none() && line == "event: thread" {
                                thread_event = true;
                                continue;
                            }
                            if thread_event {
                                if let Some(data) = line.strip_prefix("data: ") {
                                    let mut live = pending.live.lock().unwrap();
                                    // A client that stopped reading keeps the newest frames; a
                                    // snapshot or the next history read repairs the rest.
                                    if live.len() >= 4096 { live.drain(..2048); }
                                    live.push(data.to_owned());
                                    drop(live);
                                    wake();
                                }
                                if line.is_empty() { thread_event = false; }
                                continue;
                            }
                            if matches!(line, "event: thread-history" | "event: thread-history-v1") {
                                history_event = Some(line == "event: thread-history-v1");
                                history_data = None;
                                continue;
                            }
                            if line.is_empty() && let Some(versioned) = history_event.take() {
                                let Some((_, None, project, _)) = &scope else { break 'stream };
                                let Some(data) = history_data.take() else { break 'stream };
                                let (page, reset) = if versioned {
                                    let (page, reset) = match compact.apply(&data) {
                                        Ok(Some((window, reset))) => {
                                            let Ok(page) = HistoryPage::from_thread_value(window, *project) else { break 'stream };
                                            (page, reset)
                                        }
                                        Ok(None) => continue,
                                        Err(()) => break 'stream,
                                    };
                                    let identity = compact.identities();
                                    let replaced = replaces_history(&observed, &identity);
                                    observed = identity;
                                    (page, reset || replaced)
                                } else {
                                    compact = ScopedHistory::default();
                                    let Ok(page) = HistoryPage::from_thread_event(&data, *project) else { break 'stream };
                                    (page, false)
                                };
                                let mut latest = pending.history.lock().unwrap();
                                latest.0 = Some(page);
                                latest.1 |= reset;
                                drop(latest);
                                pending.content_live.store(true, Ordering::Release);
                                retry = 0;
                                wake();
                                continue;
                            }
                            let flags = match line {
                                "data: main" => MAIN | MAIN_STATUS,
                                "data: threads" => THREADS,
                                "data: projects" => PROJECTS | THREADS,
                                "data: activity" => ACTIVITY,
                                "data: ready" => MAIN | MAIN_STATUS | PROJECTS | THREADS | ACTIVITY,
                                "data: both" => MAIN | MAIN_STATUS | PROJECTS | THREADS,
                                _ => continue,
                            };
                            if line == "data: threads" {
                                compact = ScopedHistory::default();
                                pending.history.lock().unwrap().0 = None;
                                pending.content_live.store(false, Ordering::Release);
                            }
                            retry = 0;
                            if pending.flags.fetch_or(flags, Ordering::AcqRel) & flags != flags { wake(); }
                        }
                        if pos > 0 {
                            buf.drain(..pos);
                        }
                    }
                }
                if let Some(pending) = owner.upgrade() { pending.connected.store(false, Ordering::Release); }
                if let Some(pending) = owner.upgrade() && scope.is_some() {
                    if pending.suggestion.lock().unwrap().take().is_some() {
                        pending.flags.fetch_or(SUGGESTION, Ordering::AcqRel);
                        wake();
                    }
                    pending.history.lock().unwrap().0 = None;
                    pending.content_live.store(false, Ordering::Release);
                    if pending.flags.fetch_or(THREADS, Ordering::AcqRel) & THREADS == 0 { wake(); }
                }
                if owner.strong_count() == 0 { break; }
                std::thread::sleep(reconnect_delay(retry));
                retry = retry.saturating_add(1);
            }
        }).ok()?;
        Some(Self(pending))
    }

    pub(crate) fn take(&self, flag: u8) -> bool {
        self.0.flags.fetch_and(!flag, Ordering::AcqRel) & flag != 0
    }
    pub(crate) fn suggestion(&self) -> Option<super::PromptSuggestion> {
        self.0.suggestion.lock().unwrap().clone()
    }
    pub(crate) fn history(&self) -> (Option<HistoryPage>, bool) { std::mem::take(&mut *self.0.history.lock().unwrap()) }
    /// Live thread frames received since the last call, oldest first.
    pub(crate) fn live_frames(&self) -> Vec<String> { std::mem::take(&mut *self.0.live.lock().unwrap()) }
    pub(crate) fn content_live(&self) -> bool { self.0.content_live.load(Ordering::Acquire) }
    pub(crate) fn connected(&self) -> bool { self.0.connected.load(Ordering::Acquire) }
    #[cfg(test)]
    pub(crate) fn set_suggestion_for_test(&self, hint: Option<super::PromptSuggestion>) {
        *self.0.suggestion.lock().unwrap() = hint;
    }
    #[cfg(test)]
    pub(crate) fn detached_for_test(connected: bool) -> Self {
        let pending = Pending::default();
        pending.connected.store(connected, Ordering::Release);
        Self(Arc::new(pending))
    }
    pub(crate) fn pending(&self, flags: u8) -> bool {
        self.0.flags.load(Ordering::Acquire) & flags != 0
    }
}
