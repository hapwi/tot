// Tiny invalidations from the authenticated host. History and catalog reads still own
// message contents and permissions. A missed event is repaired by normal reconciliation.
use super::Host;
use std::{
    io::{BufRead, BufReader},
    sync::{Arc, atomic::{AtomicU8, Ordering}},
    time::Duration,
};

pub(crate) const MAIN: u8 = 1;
pub(crate) const PROJECTS: u8 = 2;
pub(crate) const THREADS: u8 = 4;
pub(crate) const ACTIVITY: u8 = 8;

pub(crate) struct ChatUpdates(Arc<AtomicU8>);

impl ChatUpdates {
    pub(crate) fn start(host: Host, wake: rune::Waker) -> Option<Self> {
        Self::connect(host, wake, None)
    }

    pub(crate) fn for_thread(host: Host, wake: rune::Waker, thread: String, environment: Option<String>) -> Option<Self> {
        Self::connect(host, wake, Some((thread, environment)))
    }

    fn connect(host: Host, wake: rune::Waker, scope: Option<(String, Option<String>)>) -> Option<Self> {
        let pending = Arc::new(AtomicU8::new(0));
        let owner = Arc::downgrade(&pending);
        std::thread::Builder::new().name("tot-chat-updates".into()).spawn(move || {
            let mut retry = 1;
            while owner.strong_count() > 0 {
                let mut request = if let Some((thread, environment)) = &scope {
                    let request = host.client.get(host.origin.join("/api/agent").unwrap())
                        .query(&[("threadId", thread.as_str()), ("updates", "1")]);
                    if let Some(environment) = environment {
                        request.query(&[("environmentId", environment)])
                    } else { request }
                } else {
                    host.client.get(host.origin.join("/api/events?chatUpdates=1").unwrap())
                };
                request = request.header("accept", "text/event-stream")
                    .timeout(Duration::from_secs(600));
                if let Ok(response) = host.response(request)
                    && response.headers().get("content-type").is_some_and(|value| value == "text/event-stream") {
                    let mut reader = BufReader::new(response);
                    let mut line = String::new();
                    loop {
                        line.clear();
                        use std::io::Read;
                        if !matches!(reader.by_ref().take(128).read_line(&mut line), Ok(1..=127)) { break; }
                        let Some(pending) = owner.upgrade() else { return };
                        let flags = match line.trim_end() {
                            "data: main" => MAIN,
                            "data: threads" => THREADS,
                            "data: projects" => PROJECTS | THREADS,
                            "data: activity" => ACTIVITY,
                            "data: ready" => MAIN | PROJECTS | THREADS | ACTIVITY,
                            "data: both" => MAIN | PROJECTS | THREADS,
                            _ => continue,
                        };
                        retry = 1;
                        if pending.fetch_or(flags, Ordering::AcqRel) & flags != flags { wake(); }
                    }
                }
                if owner.strong_count() == 0 { break; }
                std::thread::sleep(Duration::from_secs(retry));
                retry = (retry * 2).min(30);
            }
        }).ok()?;
        Some(Self(pending))
    }

    pub(crate) fn take(&self, flag: u8) -> bool {
        self.0.fetch_and(!flag, Ordering::AcqRel) & flag != 0
    }
    pub(crate) fn pending(&self) -> bool {
        self.0.load(Ordering::Acquire) != 0
    }
}
