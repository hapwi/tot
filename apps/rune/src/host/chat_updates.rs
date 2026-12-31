use super::{Host, HistoryPage};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::{
    future::{Future, poll_fn},
    pin::pin,
    sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU8, Ordering}},
    task::Poll,
    time::Duration,
};

pub(crate) const MAIN: u8 = 1;
pub(crate) const PROJECTS: u8 = 2;
pub(crate) const THREADS: u8 = 4;
pub(crate) const ACTIVITY: u8 = 8;
pub(crate) const MAIN_STATUS: u8 = 16;
pub(crate) const SUGGESTION: u8 = 32;
pub(crate) const PULL_REQUESTS: u8 = 64;
const LIVE: u8 = 128;

#[derive(Default)]
struct Pending {
    flags: AtomicU8,
    suggestion: Mutex<Option<super::PromptSuggestion>>,
    content_live: AtomicBool,
    /// The event stream is open. Each (re)connect starts with a full `ready` signal.
    connected: AtomicBool,
    history: Mutex<(Option<HistoryPage>, bool)>,
    live: crate::live_replies::LiveReplies,
}

pub(crate) struct ChatUpdates {
    pending: Arc<Pending>,
    pub(crate) live_main: bool,
    pub(crate) viewed_thread: Option<String>,
    // Dropping the view closes the channel even when no event or heartbeat arrives.
    _stop: tokio::sync::watch::Sender<()>,
}

async fn while_subscribed<T>(
    stop: &mut tokio::sync::watch::Receiver<()>,
    request: impl Future<Output = T>,
) -> Option<T> {
    let mut stop = pin!(stop.changed());
    let mut request = pin!(request);
    poll_fn(|cx| {
        if stop.as_mut().poll(cx).is_ready() {
            Poll::Ready(None)
        } else {
            request.as_mut().poll(cx).map(Some)
        }
    }).await
}

// Keep both streams responsive throughout a normal host replacement. Back off
// for prolonged outages so a disconnected laptop doesn't keep polling rapidly.
fn reconnect_delay(failures: u32) -> Duration {
    Duration::from_millis(match failures {
        0 => 100,
        1 => 200,
        2 => 400,
        3..=10 => 500,
        11..=66 => 1_000,
        67..=96 => 2_000,
        97..=108 => 5_000,
        _ => 15_000,
    })
}

#[test]
fn reconnect_stays_prompt_through_host_replacement_then_backs_off() {
    assert_eq!(reconnect_delay(0), Duration::from_millis(100));
    assert!((0..11).all(|n| reconnect_delay(n) <= Duration::from_millis(500)));
    assert!((0..97).all(|n| reconnect_delay(n) <= Duration::from_secs(2)));
    assert!((0..97).map(reconnect_delay).sum::<Duration>() >= Duration::from_secs(120));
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
    append: Option<ReplyAppend>,
    meta: Option<Map<String, Value>>,
    #[serde(default)]
    reset: bool,
}

/// New text for the first item after the kept prefix, which must be `item_id`. `at` is its prior UTF-8 length.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplyAppend {
    item_id: String,
    at: usize,
    text: String,
    updated_at: String,
}

const HISTORY_PAGE_LIMIT: usize = 128 * 1024;

struct HistoryBudget(usize);

impl std::io::Write for HistoryBudget {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0 = self.0.checked_sub(buf.len()).ok_or(std::io::ErrorKind::InvalidData)?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

#[derive(Default)]
struct ScopedHistory {
    base: Option<(u64, Value)>,
}

impl ScopedHistory {
    fn apply(&mut self, data: &str, project: bool) -> Result<Option<(HistoryPage, bool)>, ()> {
        let frame: HistoryFrame = serde_json::from_str(data).map_err(|_| ())?;
        if frame.v != 1 { return Err(()); }
        if self.base.as_ref().is_some_and(|(sequence, _)| *sequence >= frame.sequence) { return Ok(None); }
        let page = if let Some(base) = frame.base {
            let (_, prior) = self.base.as_ref().filter(|(sequence, _)| *sequence == base).ok_or(())?;
            let prior = prior.as_object().ok_or(())?;
            if frame.reset || frame.page.is_some() { return Err(()); }
            let items = prior.get("items").and_then(Value::as_array).ok_or(())?;
            let drop = frame.drop.ok_or(())?;
            let end = drop.checked_add(frame.keep.ok_or(())?).ok_or(())?;
            let mut replacement = items.get(drop..end).ok_or(())?.to_vec();
            match (frame.items, frame.append) {
                (Some(changed), None) => replacement.extend(changed),
                (None, Some(append)) => {
                    let mut reply = items.get(end).ok_or(())?.clone();
                    if reply["itemId"].as_str() != Some(append.item_id.as_str()) { return Err(()); }
                    let Some(Value::String(text)) = reply.get_mut("text") else { return Err(()) };
                    if text.len() != append.at { return Err(()); }
                    text.push_str(&append.text);
                    reply["updatedAt"] = Value::String(append.updated_at);
                    replacement.push(reply);
                }
                _ => return Err(()),
            }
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
            if frame.append.is_some() { return Err(()); }
            let page = frame.page.ok_or(())?;
            page.get("items").and_then(Value::as_array).ok_or(())?;
            page
        };
        let page = Value::Object(page);
        // Keep the existing serialized byte limit without allocating and reparsing a JSON buffer.
        serde_json::to_writer(HistoryBudget(HISTORY_PAGE_LIMIT), &page).map_err(|_| ())?;
        let presented = HistoryPage::from_thread_value(&page, project).map_err(|_| ())?;
        self.base = Some((frame.sequence, page));
        Ok(Some((presented, frame.reset)))
    }

    fn identities(&self) -> Vec<(u64, String)> {
        self.base.as_ref().and_then(|(_, page)| page.get("items")).and_then(Value::as_array)
            .into_iter().flatten().filter_map(|item| {
                Some((item["position"].as_u64()?, item["itemId"].as_str()?.to_owned()))
            }).collect()
    }
}

#[test]
fn compact_history_preserves_window_metadata_and_exact_reply_identity() {
    use serde_json::json;
    let mut compact = ScopedHistory::default();
    let first = json!({"type":"assistant_message","position":9,"itemId":"old","text":"Old"});
    let second = json!({"type":"assistant_message","position":10,"itemId":"keep","text":"Café"});
    let early_image = json!({"type":"assistant_message","position":11,"itemId":"early",
        "text":"", "photos":[{"id":"image","name":"Preview.png"}],
        "attachmentRunPending":true,"sourceThreadId":"thread","runId":"exact"});
    let initial = json!({"v":1,"sequence":20,"reset":true,"page":{"items":[first,second],"historyBefore":9}});
    let (page, reset) = compact.apply(&initial.to_string(), true).unwrap().unwrap();
    assert!(reset);
    assert_eq!(page.older, Some(crate::host::HistoryCursor::Project { position: 9, item_id: "old".into() }));

    let delta = json!({"v":1,"sequence":21,"base":20,"drop":1,"keep":1,"items":[early_image],
        "meta":{"historyBefore":10,"trackedSend":{"id":"accepted","working":true,"phase":"working"},
            "earlierConversation":{"type":"assistant_message","itemId":"context","text":"Earlier context"}}});
    let (page, reset) = compact.apply(&delta.to_string(), true).unwrap().unwrap();
    let expected = json!({"items":[second,early_image],"historyBefore":10,
        "trackedSend":{"id":"accepted","working":true,"phase":"working"},
        "earlierConversation":{"type":"assistant_message","itemId":"context","text":"Earlier context"}});
    let decoded = HistoryPage::from_thread_event(&expected.to_string(), true).unwrap();
    assert!(!reset);
    assert!(page.messages == decoded.messages);
    assert!(page.earlier_conversation == decoded.earlier_conversation);
    assert_eq!(page.older, decoded.older);
    assert_eq!(page.tracked_send.unwrap().id, "accepted");
    assert_eq!(compact.identities(), vec![(10, "keep".into()), (11,"early".into())]);
    assert!(compact.apply(&delta.to_string(), true).unwrap().is_none());
}

#[test]
fn compact_history_appends_reply_text_and_rejects_a_different_base() {
    use serde_json::json;
    let mut compact = ScopedHistory::default();
    let old = json!({"type":"user_message","position":3,"itemId":"ask","text":"Go"});
    let reply = json!({"type":"assistant_message","position":4,"itemId":"r","text":"Café 👩","streaming":true,"updatedAt":"1"});
    let snapshot = json!({"v":1,"sequence":5,"page":{"items":[old,reply],"nextPosition":4}}).to_string();
    let append = |sequence: u64, at: usize, text: &str| json!({"v":1,"sequence":sequence,"base":sequence - 1,
        "drop":0,"keep":1,"append":{"itemId":"r","at":at,"text":text,"updatedAt":"2"}}).to_string();
    assert!(compact.apply(&append(5, 0, "x"), true).is_err(), "no base yet");
    compact.apply(&snapshot, true).unwrap().unwrap();
    let (page, reset) = compact.apply(&append(6, "Café 👩".len(), "\u{200d}💻\n\"done\""), true).unwrap().unwrap();
    assert!(!reset);
    let mut expected = reply.clone();
    expected["text"] = json!("Café 👩\u{200d}💻\n\"done\"");
    expected["updatedAt"] = json!("2");
    let full = json!({"items":[old,expected],"nextPosition":4});
    assert_eq!(compact.base.as_ref().unwrap().1, full);
    assert!(page.messages == HistoryPage::from_thread_event(&full.to_string(), true).unwrap().messages);
    // A replay is ignored. Wrong lengths, gaps, missing rows and mixed frames reopen the stream.
    assert!(compact.apply(&append(6, 0, "again"), true).unwrap().is_none());
    assert!(compact.apply(&append(7, "Café 👩".len(), "x"), true).is_err());
    assert!(compact.apply(&append(8, full["items"][1]["text"].as_str().unwrap().len(), "x"), true).is_err());
    for change in [json!({"keep":2}), json!({"items":[]}), json!({"page":{"items":[]}}), json!({"base":null,"page":{"items":[]}})] {
        let mut frame: Value = serde_json::from_str(&append(7, 0, "x")).unwrap();
        frame["append"]["at"] = json!(full["items"][1]["text"].as_str().unwrap().len());
        for (key, value) in change.as_object().unwrap() { frame[key] = value.clone(); }
        assert!(compact.apply(&frame.to_string(), true).is_err(), "{frame}");
    }
    let end = full["items"][1]["text"].as_str().unwrap().len();
    assert!(compact.apply(&append(7, end, "x").replace("\"r\"", "\"other\""), true).is_err(), "another reply");
    assert_eq!(compact.base.as_ref().unwrap().1, full, "a rejected frame leaves the last good page");
    compact = ScopedHistory::default();
    compact.apply(&snapshot, true).unwrap().unwrap();
    assert!(compact.apply(&append(6, "Café 👩".len(), "!"), true).is_ok(), "a new connection starts from its snapshot");
}

#[test]
fn append_feed_survives_edits_and_duplicates_then_recovers_from_a_gap() {
    use serde_json::json;
    use std::{io::{BufRead, BufReader, Write}, net::TcpListener, sync::mpsc, time::Instant};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (send, frames) = mpsc::channel::<Option<Value>>();
    let served = std::thread::spawn(move || {
        // None ends one connection's script. The client must close it, then reconnect.
        for _ in 0..2 {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.contains("delta=1&append=1"), "{line}");
            while line.trim() != "" { line.clear(); reader.read_line(&mut line).unwrap(); }
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").unwrap();
            while let Some(frame) = frames.recv().unwrap() {
                let event = format!("event: thread-history-v1\ndata: {frame}\n\n");
                // Split inside multibyte text as a slow link can.
                for part in event.as_bytes().chunks(7) { stream.write_all(part).unwrap(); }
            }
            line.clear();
            assert!(reader.read_line(&mut line).map_or(true, |read| read == 0), "the client kept a broken feed");
        }
    });
    let host = Host::new(super::Connection { endpoint, instance_id: String::new(), access_token: String::new() }, None).unwrap();
    let feed = ChatUpdates::for_thread(host, Arc::new(|| {}), "bot".into(), None, true, false).unwrap();
    let see = |text: &str| {
        let started = Instant::now();
        loop {
            if let Some(page) = feed.history().0 {
                let shown = page.messages.last().unwrap().text.clone();
                if shown == text { return; }
                assert!(text.starts_with(&shown), "showed {shown:?} before {text:?}");
            }
            assert!(started.elapsed() < Duration::from_secs(10), "{text:?} never arrived");
            std::thread::sleep(Duration::from_millis(1));
        }
    };
    let row = |text: &str| json!({"type":"assistant_message","itemId":"r","position":1,"text":text,"streaming":true,"updatedAt":"1"});
    let full = |text: &str| json!({"v":1,"sequence":1,"page":{"items":[row(text)]}});
    let patch = |sequence: u64, text: &str| json!({"v":1,"sequence":sequence,"base":sequence - 1,"drop":0,"keep":0,"items":[row(text)]});
    let append = |sequence: u64, at: usize, text: &str| json!({"v":1,"sequence":sequence,"base":sequence - 1,"drop":0,"keep":0,
        "append":{"itemId":"r","at":at,"text":text,"updatedAt":"2"}});
    let push = |frame: Value| send.send(Some(frame)).unwrap();
    push(full("Café 1"));
    see("Café 1");
    push(append(2, 7, " 👩"));
    see("Café 1 👩");
    push(append(2, 7, " 👩"));
    push(full("stale"));
    // Same byte length, different words. The next append must extend the edit.
    push(patch(3, "Cafe\u{301}1👩"));
    see("Cafe\u{301}1👩");
    push(append(4, "Cafe\u{301}1👩".len(), "\u{200d}💻"));
    see("Cafe\u{301}1👩\u{200d}💻");
    // Frame 5 is missing, so nothing from frame 6 may appear.
    push(append(6, "Cafe\u{301}1👩\u{200d}💻".len(), "lost"));
    send.send(None).unwrap();
    push(full("Recovered"));
    see("Recovered");
    push(append(2, 9, " reply"));
    see("Recovered reply");
    send.send(None).unwrap();
    drop(feed);
    served.join().unwrap();
}

#[test]
fn compact_history_still_rejects_oversized_materialized_windows() {
    use serde_json::json;
    let mut compact = ScopedHistory::default();
    let mut row = json!({"type":"assistant_message","position":1,"itemId":"r","text":"Café \"{}"});
    let overhead = json!({"items":[row]}).to_string().len();
    row["text"] = Value::String(format!("Café \"{{}}{}", "x".repeat(HISTORY_PAGE_LIMIT - overhead)));
    let page = json!({"items":[row]});
    assert_eq!(page.to_string().len(), HISTORY_PAGE_LIMIT);
    let snapshot = json!({"v":1,"sequence":1,"page":page});
    assert!(compact.apply(&snapshot.to_string(), false).unwrap().is_some());
    let delta = json!({"v":1,"sequence":2,"base":1,"drop":0,"keep":1,
        "items":[{"type":"assistant_message","position":2,"itemId":"s","text":"too long"}]});
    assert!(compact.apply(&delta.to_string(), false).is_err());
    assert_eq!(compact.identities(), vec![(1, "r".into())]);
}

// Allow the host's 900 KB main snapshot plus SSE framing. Scoped pages
// retain their smaller wire and materialized budgets.
const MAIN_LINE_LIMIT: usize = 900_016;
const SSE_LINE_LIMIT: usize = 132_000;

fn next_event_line<'a>(buffer: &'a [u8], consumed: &mut usize, limit: usize) -> Result<Option<&'a str>, ()> {
    let rest = &buffer[*consumed..];
    let Some(newline) = rest.iter().position(|&byte| byte == b'\n') else {
        return if rest.len() > limit { Err(()) } else { Ok(None) };
    };
    if newline >= limit {
        return Err(());
    }
    let line = std::str::from_utf8(&rest[..newline]).map_err(|_| ())?;
    *consumed += newline + 1;
    Ok(Some(line.trim_end_matches('\r')))
}

#[test]
fn event_lines_consume_complete_lines_and_keep_the_split_tail() {
    let mut buffer = b"id: 1\r\nevent: thread-history-v1\r\ndata: caf\xc3".to_vec();
    let mut consumed = 0;
    assert_eq!(next_event_line(&buffer, &mut consumed, SSE_LINE_LIMIT), Ok(Some("id: 1")));
    assert_eq!(
        next_event_line(&buffer, &mut consumed, SSE_LINE_LIMIT),
        Ok(Some("event: thread-history-v1"))
    );
    assert_eq!(next_event_line(&buffer, &mut consumed, SSE_LINE_LIMIT), Ok(None));
    buffer.drain(..consumed);
    assert_eq!(buffer, b"data: caf\xc3");
    buffer.extend_from_slice(b"\xa9\r\n\r\n");
    consumed = 0;
    assert_eq!(next_event_line(&buffer, &mut consumed, SSE_LINE_LIMIT), Ok(Some("data: café")));
    assert_eq!(next_event_line(&buffer, &mut consumed, SSE_LINE_LIMIT), Ok(Some("")));
    assert_eq!(next_event_line(&buffer, &mut consumed, SSE_LINE_LIMIT), Ok(None));
    assert_eq!(consumed, buffer.len());
}

#[test]
fn event_line_limit_applies_after_previous_lines_in_the_same_chunk() {
    let mut buffer = b"id: 1\n".to_vec();
    buffer.resize(buffer.len() + SSE_LINE_LIMIT - 1, b'x');
    let mut consumed = 0;
    assert_eq!(next_event_line(&buffer, &mut consumed, SSE_LINE_LIMIT), Ok(Some("id: 1")));
    assert_eq!(next_event_line(&buffer, &mut consumed, SSE_LINE_LIMIT), Ok(None));
    buffer.push(b'\n');
    assert_eq!(
        next_event_line(&buffer, &mut consumed, SSE_LINE_LIMIT).unwrap().unwrap().len(),
        SSE_LINE_LIMIT - 1
    );

    let mut consumed = 0;
    let mut at_limit = vec![b'x'; SSE_LINE_LIMIT];
    assert_eq!(next_event_line(&at_limit, &mut consumed, SSE_LINE_LIMIT), Ok(None));
    at_limit.push(b'\n');
    assert_eq!(next_event_line(&at_limit, &mut consumed, SSE_LINE_LIMIT), Err(()));
}

#[test]
fn switching_threads_releases_a_silent_sse_connection_without_waiting_for_heartbeat() {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        sync::mpsc,
        time::Instant,
    };
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let (closing, close_time) = mpsc::channel();
    let served = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert!(line.contains("threadId=first-project"));
        loop {
            line.clear();
            if reader.read_line(&mut line).unwrap() <= 2 { break; }
        }
        stream.write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n: one heartbeat\n\n",
        ).unwrap();
        // No new frame until after the test. A switch must cancel the blocked body read.
        stream.set_read_timeout(Some(Duration::from_millis(750))).unwrap();
        let result = stream.read(&mut [0]);
        closing.send((Instant::now(), result)).unwrap();
    });
    let host = Host::new(
        super::Connection { endpoint, instance_id: String::new(), access_token: String::new() },
        None,
    ).unwrap();
    let updates = ChatUpdates::for_thread(host, Arc::new(|| {}), "first-project".into(), None, true, false).unwrap();
    let started = Instant::now();
    while !updates.connected() {
        assert!(started.elapsed() < Duration::from_secs(2), "fixture never opened its SSE feed");
        std::thread::sleep(Duration::from_millis(1));
    }
    let dropped = Instant::now();
    drop(updates);
    let (closed_at, read) = close_time.recv_timeout(Duration::from_secs(2)).unwrap();
    served.join().unwrap();
    println!("dropped scoped SSE socket after {} ms", closed_at.saturating_duration_since(dropped).as_millis());
    assert!(
        matches!(read, Ok(0))
            || read.as_ref().is_err_and(|error| matches!(
                error.kind(),
                std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
            )),
        "old thread was still connected after switching: {read:?}",
    );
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
    #[cfg(test)]
    pub(crate) fn start(host: Host, wake: rune::Waker, live_main: bool) -> Option<Self> {
        Self::for_chat(host, wake, live_main, None)
    }

    pub(crate) fn for_chat(host: Host, wake: rune::Waker, live_main: bool, viewed_thread: Option<&str>) -> Option<Self> {
        Self::connect(host, wake, None, live_main, viewed_thread.map(str::to_owned))
    }

    pub(crate) fn for_thread(host: Host, wake: rune::Waker, thread: String, environment: Option<String>, project: bool, messages_first: bool) -> Option<Self> {
        Self::connect(host, wake, Some((thread, environment, project, messages_first)), false, None)
    }

    fn connect(host: Host, wake: rune::Waker, scope: Option<(String, Option<String>, bool, bool)>, live_main: bool, viewed_thread: Option<String>) -> Option<Self> {
        let viewer = viewed_thread.clone();
        let pending = Arc::new(Pending::default());
        let owner = Arc::downgrade(&pending);
        let (stop, mut stopped) = tokio::sync::watch::channel(());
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
                        request.query(&[("content", "recent"), ("delta", "1"), ("append", "1"), ("view", if *project { "messages" } else { "worker-progress" })])
                    }
                } else {
                    let path = if live_main { "/api/events?chatUpdates=1&live=1&delta=1" } else { "/api/events?chatUpdates=1" };
                    let request = host.sse_client.get(host.origin.join(path).unwrap());
                    match &viewer {
                        Some(thread) => request.query(&[("viewThreadId", thread)]),
                        None => request,
                    }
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
                let Some(live_response) = runtime.block_on(while_subscribed(&mut stopped, async {
                    // A stale route can accept TCP but never send headers.
                    // Bound only the handshake, not the lifetime of the feed.
                    let response = tokio::time::timeout(Duration::from_secs(15), request.send())
                        .await.ok()?.ok()?;
                    if !response.status().is_success() { return None; }
                    let instance_matches = host.instance.is_empty()
                        || response.headers().get("x-tot-instance").and_then(|v| v.to_str().ok()) == Some(host.instance.as_str());
                    if !instance_matches { return None; }
                    if !response.headers().get("content-type").is_some_and(|value| value == "text/event-stream") {
                        return None;
                    }
                    Some(response)
                })) else { return };
                if let Some(mut response) = live_response {
                    if let Some(pending) = owner.upgrade() { pending.connected.store(true, Ordering::Release); }
                    let mut buf: Vec<u8> = Vec::new();
                    let mut history_event = None;
                    let mut compact = ScopedHistory::default();
                    let mut history_data = None;
                    let mut thread_event = false;
                    let mut suggestion_event = false;
                    'stream: loop {
                        let chunk = match runtime.block_on(while_subscribed(&mut stopped, response.chunk())) {
                            Some(Ok(Some(bytes))) => bytes,
                            None => return,
                            _ => break,
                        };
                        // The retained tail has no newline. Scan only the new
                        // bytes until a complete line is available.
                        if !chunk.contains(&b'\n') {
                            let limit = if thread_event && live_main { MAIN_LINE_LIMIT } else { SSE_LINE_LIMIT };
                            if buf.len() + chunk.len() > limit { break 'stream; }
                            buf.extend_from_slice(&chunk);
                            continue;
                        }
                        buf.extend_from_slice(&chunk);
                        let mut consumed = 0;
                        loop {
                            let limit = if thread_event && live_main { MAIN_LINE_LIMIT } else { SSE_LINE_LIMIT };
                            let line = match next_event_line(&buf, &mut consumed, limit) {
                                Ok(Some(line)) => line,
                                Ok(None) => break,
                                Err(()) => break 'stream,
                            };
                            let Some(pending) = owner.upgrade() else { return };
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
                                    match pending.live.receive(data) {
                                        Ok(true) => {
                                            if pending.flags.fetch_or(LIVE, Ordering::AcqRel) & LIVE == 0 { wake(); }
                                        }
                                        Ok(false) => {}
                                        Err(()) => {
                                            if pending.flags.fetch_or(MAIN, Ordering::AcqRel) & MAIN == 0 { wake(); }
                                            break 'stream;
                                        }
                                    }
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
                                    match compact.apply(&data, *project) {
                                        Ok(Some((page, reset))) => {
                                            let identity = compact.identities();
                                            let replaced = replaces_history(&observed, &identity);
                                            observed = identity;
                                            (page, reset || replaced)
                                        }
                                        Ok(None) => continue,
                                        Err(()) => break 'stream,
                                    }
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
                                "data: pull-requests" => PULL_REQUESTS,
                                "data: ready" => MAIN | MAIN_STATUS | PROJECTS | THREADS | ACTIVITY | PULL_REQUESTS,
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
                        if consumed != 0 {
                            buf.drain(..consumed);
                        }
                    }
                }
                if let Some(pending) = owner.upgrade()
                    && pending.connected.swap(false, Ordering::AcqRel) && live_main {
                    pending.live.reset();
                }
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
                let delay = reconnect_delay(retry);
                if runtime.block_on(while_subscribed(&mut stopped, async {
                    tokio::time::sleep(delay).await;
                })).is_none() {
                    return;
                }
                retry = retry.saturating_add(1);
            }
        }).ok()?;
        Some(Self { pending, live_main, viewed_thread, _stop: stop })
    }

    pub(crate) fn take(&self, flag: u8) -> bool {
        self.pending.flags.fetch_and(!flag, Ordering::AcqRel) & flag != 0
    }
    pub(crate) fn suggestion(&self) -> Option<super::PromptSuggestion> {
        self.pending.suggestion.lock().unwrap().clone()
    }
    pub(crate) fn history(&self) -> (Option<HistoryPage>, bool) { std::mem::take(&mut *self.pending.history.lock().unwrap()) }
    /// Whether a streaming reply has recently received text.
    pub(crate) fn flowing(&self) -> bool { self.pending.live.flowing() }
    pub(crate) fn overlay(&self, messages: &mut [crate::transcript::Message], fresh_page: bool) -> bool {
        (self.take(LIVE) || fresh_page) && self.pending.live.overlay(messages)
    }
    pub(crate) fn content_live(&self) -> bool { self.pending.content_live.load(Ordering::Acquire) }
    pub(crate) fn connected(&self) -> bool { self.pending.connected.load(Ordering::Acquire) }
    #[cfg(test)]
    pub(crate) fn set_suggestion_for_test(&self, hint: Option<super::PromptSuggestion>) {
        *self.pending.suggestion.lock().unwrap() = hint;
    }
    #[cfg(test)]
    pub(crate) fn detached_for_test(connected: bool) -> Self {
        let pending = Pending::default();
        pending.connected.store(connected, Ordering::Release);
        Self { pending: Arc::new(pending), live_main: true, viewed_thread: None, _stop: tokio::sync::watch::channel(()).0 }
    }
    pub(crate) fn pending(&self, flags: u8) -> bool {
        self.pending.flags.load(Ordering::Acquire) & flags != 0
    }
}
