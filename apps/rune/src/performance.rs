//! Opt-in, bounded local sampling. No window identifiers, URLs, arguments or content.
use std::{
    collections::HashMap,
    io::Write,
    sync::{
        OnceLock,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};

static START: OnceLock<Instant> = OnceLock::new();
static FIRST_VIEW: AtomicU64 = AtomicU64::new(0);
static FIRST_DRAW: AtomicU64 = AtomicU64::new(0);
static VIEWS: AtomicU64 = AtomicU64::new(0);
static DRAWS: AtomicU64 = AtomicU64::new(0);
static TABS: AtomicU64 = AtomicU64::new(0);

// Only the active main chat send is sampled. Never send an identifier, text
// or other user data to the sampler, and never block a frame on log I/O.
enum ChatEvent { Acknowledged(u64), FirstReplyView(u64) }
static CHAT: OnceLock<std::sync::mpsc::SyncSender<ChatEvent>> = OnceLock::new();

pub(crate) struct ChatTiming {
    id: String,
    start: Instant,
    ack: std::cell::Cell<bool>,
    reply: std::cell::Cell<bool>,
    events: std::sync::mpsc::SyncSender<ChatEvent>,
}

impl ChatTiming {
    pub(crate) fn start(id: &str, start: Instant) -> Option<Self> {
        let events = CHAT.get()?;
        if START.get()?.elapsed() >= Duration::from_secs(3600) { return None; }
        Some(Self { id: id.into(), start, events: events.clone(), ack: false.into(), reply: false.into() })
    }

    pub(crate) fn acknowledged(&self, id: &str) {
        if id == self.id && !self.ack.replace(true) {
            let _ = self.events.try_send(ChatEvent::Acknowledged(self.start.elapsed().as_micros() as u64));
        }
    }

    pub(crate) fn reply_view(&self, work: Option<&str>, body: &str) {
        if !self.reply.get() && work == Some(&self.id) && !body.trim().is_empty() {
            self.reply.set(true);
            let _ = self.events.try_send(ChatEvent::FirstReplyView(self.start.elapsed().as_micros() as u64));
        }
    }
}

pub(crate) fn view() {
    if let Some(start) = START.get() {
        if FIRST_VIEW.load(Relaxed) == 0 {
            FIRST_VIEW.store(start.elapsed().as_micros() as u64, Relaxed);
        }
        VIEWS.fetch_add(1, Relaxed);
    }
}

#[cfg(feature = "chromium")]
pub(crate) fn draw(tabs: usize) {
    if let Some(start) = START.get() {
        if FIRST_DRAW.load(Relaxed) == 0 {
            FIRST_DRAW.store(start.elapsed().as_micros() as u64, Relaxed);
        }
        TABS.store(tabs as u64, Relaxed);
        DRAWS.fetch_add(1, Relaxed);
    }
}

#[derive(Default)]
struct Sample {
    desktop_kib: u64,
    browser_kib: u64,
    browser_cpu: f64,
}

fn sample(root: u32, rows: &str) -> Sample {
    let mut stats = Sample::default();
    let mut processes = HashMap::new();
    for line in rows.lines() {
        let mut parts = line.split_whitespace();
        let (Some(pid), Some(parent), Some(rss), Some(cpu)) = (
            parts.next().and_then(|v| v.parse::<u32>().ok()),
            parts.next().and_then(|v| v.parse::<u32>().ok()),
            parts.next().and_then(|v| v.parse::<u64>().ok()),
            parts.next().and_then(|v| v.parse::<f64>().ok()),
        ) else {
            continue;
        };
        if pid == root {
            stats.desktop_kib = rss;
        }
        let name = parts.collect::<Vec<_>>().join(" ").to_ascii_lowercase();
        let browser = [
            "chromium",
            "cef",
            "browser-pane",
            "tot helper",
            "browser-engine",
        ]
        .iter()
        .any(|part| name.contains(part));
        processes.insert(pid, (parent, rss, cpu, browser));
    }
    for &(mut parent, rss, cpu, mut browser) in processes.values() {
        for _ in 0..32 {
            if parent == root {
                if browser {
                    stats.browser_kib += rss;
                    stats.browser_cpu += cpu;
                }
                break;
            }
            let Some(&(next, _, _, helper)) = processes.get(&parent) else {
                break;
            };
            browser |= helper;
            parent = next;
        }
    }
    stats
}

#[cfg(unix)]
pub fn start() {
    use std::os::unix::fs::OpenOptionsExt;
    let Some(path) = std::env::var_os("TOT_PERF_LOG").map(std::path::PathBuf::from) else {
        return;
    };
    if !path.is_absolute() {
        return;
    }
    let Ok(mut file) = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
    else {
        return;
    };
    let start = *START.get_or_init(Instant::now);
    let (sender, receiver) = std::sync::mpsc::sync_channel(128);
    let _ = CHAT.set(sender);
    std::thread::spawn(move || {
        for _ in 0..720 {
            std::thread::sleep(Duration::from_secs(5));
            let Ok(output) = std::process::Command::new("/bin/ps")
                .env("LC_ALL", "C")
                .args(["-axo", "pid=,ppid=,rss=,pcpu=,comm="])
                .output()
            else {
                break;
            };
            if !output.status.success() {
                break;
            }
            let stats = sample(std::process::id(), &String::from_utf8_lossy(&output.stdout));
            let mut ack = Vec::new();
            let mut reply = Vec::new();
            for event in receiver.try_iter().take(128) {
                match event {
                    ChatEvent::Acknowledged(us) => ack.push(us),
                    ChatEvent::FirstReplyView(us) => reply.push(us),
                }
            }
            let entry = serde_json::json!({
                "chatSendAckUs":ack, "chatFirstReplyViewUs":reply,
                "elapsedMs":start.elapsed().as_millis(), "firstViewUs": FIRST_VIEW.load(Relaxed),
                "firstDrawUs":FIRST_DRAW.load(Relaxed), "views":VIEWS.swap(0, Relaxed),
                "draws":DRAWS.swap(0, Relaxed), "tabs":TABS.load(Relaxed),
                "desktopRssKiB":stats.desktop_kib, "browserRssKiB":stats.browser_kib,
                "browserCpuPercent":stats.browser_cpu,
            });
            if writeln!(file, "{entry}").is_err() {
                break;
            }
        }
    });
}

#[test]
fn chat_timing_matches_exact_work_and_counts_each_stage_once_in_either_order() {
    let (events, receiver) = std::sync::mpsc::sync_channel(8);
    let timing = ChatTiming { id: "mine".into(), start: Instant::now(), events, ack: false.into(), reply: false.into() };
    timing.acknowledged("other");
    timing.reply_view(Some("other"), "Background reply");
    timing.reply_view(None, "Earlier reply");
    timing.reply_view(Some("mine"), " ");
    assert!(receiver.try_recv().is_err());
    for _ in 0..2 {
        timing.reply_view(Some("mine"), "Answer");
        timing.acknowledged("mine");
    }
    assert!(matches!(receiver.try_recv(), Ok(ChatEvent::FirstReplyView(_))));
    assert!(matches!(receiver.try_recv(), Ok(ChatEvent::Acknowledged(_))));
    assert!(receiver.try_recv().is_err());
}

#[test]
fn chat_timing_matches_the_visible_main_chat_reply() {
    use crate::tests::{settle, state};
    use rune::{Env, Runtime};
    use serde_json::json;

    for (visible, id, expected) in [(false, "answer", false), (true, "tot-loop:run", false), (true, "answer", true)] {
        let (events, receiver) = std::sync::mpsc::sync_channel(8);
        let mut s = state("http://127.0.0.1:1", false);
        s.window_actions.visible = visible;
        s.chat_timing = Some(ChatTiming { id: "mine".into(), start: Instant::now(), events, ack: false.into(), reply: false.into() });
        s.messages = serde_json::from_value(json!([
            {"id":"mine","work_id":"mine","role":"user","text":"Any news?"},
            {"id":"other","work_id":"other","role":"assistant","text":"Background update"},
            {"id":id,"work_id":"mine","role":"assistant","text":"The build finished."}
        ])).unwrap();
        let mut rt = Runtime::new(s, crate::view, (920., 700.), Env::new(true, 1.));
        settle(&mut rt);
        assert_eq!(matches!(receiver.try_recv(), Ok(ChatEvent::FirstReplyView(_))), expected);
        assert!(receiver.try_recv().is_err());
    }
}

#[test]
fn performance_samples_only_owned_browser_processes() {
    let s = sample(
        2,
        "2 1 99 5.2 tot\n4 3 22 1.1 renderer\n3 2 11 0.9 Tot Helper\n5 2 9 0.0 node\n6 1 88 5.0 chromium",
    );
    assert_eq!((s.desktop_kib, s.browser_kib, s.browser_cpu), (99, 33, 2.));
}
