// Tiny invalidations from the authenticated host. History and catalog reads still own
// message contents and permissions. A missed event is repaired by normal reconciliation.
use super::{Host, HistoryPage};
use std::{
    io::{BufRead, BufReader, Read},
    sync::{Arc, Mutex, atomic::{AtomicU8, Ordering}},
    time::Duration,
};

pub(crate) const MAIN: u8 = 1;
pub(crate) const PROJECTS: u8 = 2;
pub(crate) const THREADS: u8 = 4;
pub(crate) const ACTIVITY: u8 = 8;

#[derive(Default)]
struct Pending {
    flags: AtomicU8,
    history: Mutex<Option<HistoryPage>>,
}

pub(crate) struct ChatUpdates(Arc<Pending>);

impl ChatUpdates {
    pub(crate) fn start(host: Host, wake: rune::Waker) -> Option<Self> {
        Self::connect(host, wake, None)
    }

    pub(crate) fn for_thread(host: Host, wake: rune::Waker, thread: String, environment: Option<String>, project: bool) -> Option<Self> {
        Self::connect(host, wake, Some((thread, environment, project)))
    }

    fn connect(host: Host, wake: rune::Waker, scope: Option<(String, Option<String>, bool)>) -> Option<Self> {
        let pending = Arc::new(Pending::default());
        let owner = Arc::downgrade(&pending);
        std::thread::Builder::new().name("tot-chat-updates".into()).spawn(move || {
            let mut retry = 1;
            while owner.strong_count() > 0 {
                let mut request = if let Some((thread, environment, project)) = &scope {
                    let request = host.client.get(host.origin.join("/api/agent").unwrap())
                        .query(&[("threadId", thread.as_str()), ("updates", "1")]);
                    if let Some(environment) = environment {
                        request.query(&[("environmentId", environment)])
                    } else {
                        request.query(&[("content", "recent"), ("view", if *project { "messages" } else { "worker-progress" })])
                    }
                } else {
                    host.client.get(host.origin.join("/api/events?chatUpdates=1").unwrap())
                };
                request = request.header("accept", "text/event-stream")
                    .timeout(Duration::from_secs(600));
                if let Ok(response) = host.response(request)
                    && response.headers().get("content-type").is_some_and(|value| value == "text/event-stream") {
                    let mut reader = BufReader::new(response);
                    let mut line = String::new();
                    let mut wants_history = false;
                    let mut history_data = None;
                    loop {
                        line.clear();
                        if !matches!(reader.by_ref().take(132_000).read_line(&mut line), Ok(1..=131_999)) { break; }
                        let Some(pending) = owner.upgrade() else { return };
                        let line = line.trim_end_matches(['\n', '\r']);
                        if wants_history && let Some(data) = line.strip_prefix("data: ") {
                            history_data = scope.as_ref().and_then(|(_, env, project)| {
                                env.is_none().then(|| HistoryPage::from_thread_event(data, *project).ok()).flatten()
                            });
                            continue;
                        }
                        if line == "event: thread-history" {
                            wants_history = true;
                            history_data = None;
                            continue;
                        }
                        if line.is_empty() && std::mem::take(&mut wants_history) {
                            if let Some(page) = history_data.take() {
                                *pending.history.lock().unwrap() = Some(page);
                                retry = 1;
                                wake();
                                continue;
                            }
                            pending.flags.fetch_or(THREADS, Ordering::AcqRel);
                            wake();
                            continue;
                        }
                        let flags = match line {
                            "data: main" => MAIN,
                            "data: threads" => THREADS,
                            "data: projects" => PROJECTS | THREADS,
                            "data: activity" => ACTIVITY,
                            "data: ready" => MAIN | PROJECTS | THREADS | ACTIVITY,
                            "data: both" => MAIN | PROJECTS | THREADS,
                            _ => continue,
                        };
                        retry = 1;
                        if pending.flags.fetch_or(flags, Ordering::AcqRel) & flags != flags { wake(); }
                    }
                }
                if let Some(pending) = owner.upgrade() && scope.is_some() {
                    *pending.history.lock().unwrap() = None;
                    if pending.flags.fetch_or(THREADS, Ordering::AcqRel) & THREADS == 0 { wake(); }
                }
                if owner.strong_count() == 0 { break; }
                std::thread::sleep(Duration::from_secs(retry));
                retry = (retry * 2).min(30);
            }
        }).ok()?;
        Some(Self(pending))
    }

    pub(crate) fn take(&self, flag: u8) -> bool {
        self.0.flags.fetch_and(!flag, Ordering::AcqRel) & flag != 0
    }
    pub(crate) fn history(&self) -> Option<HistoryPage> { self.0.history.lock().unwrap().take() }
    pub(crate) fn pending(&self) -> bool {
        self.0.flags.load(Ordering::Acquire) != 0
    }
}
