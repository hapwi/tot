use rune::Waker;
use std::{
    future::{Future, poll_fn},
    sync::{OnceLock, mpsc::{self, Receiver, TryRecvError}},
    task::Poll,
};
use tokio::{runtime::Runtime, sync::oneshot};

type Work<T> = Box<dyn FnOnce(oneshot::Receiver<()>) -> Option<T> + Send>;
type Request<T> = (u64, Work<T>, Option<Waker>);

struct Running<T> {
    id: u64,
    result: Receiver<T>,
    cancel: Option<oneshot::Sender<()>>,
}

pub(crate) fn history_runtime() -> Option<&'static Runtime> {
    static RUNTIME: OnceLock<Option<Runtime>> = OnceLock::new();
    RUNTIME.get_or_init(|| tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1).enable_all().thread_name("tot-history-http").build().ok()).as_ref()
}

/// Keep two physical slots and only the newest queued request. Dropping an
/// obsolete HTTP future gives its slot back without waiting for the server.
pub(crate) struct ForegroundRead<T> {
    next: u64,
    wanted: Option<u64>,
    queued: Option<Request<T>>,
    running: Vec<Running<T>>,
}

impl<T> Default for ForegroundRead<T> {
    fn default() -> Self {
        Self { next: 0, wanted: None, queued: None, running: Vec::new() }
    }
}

impl<T: Send + 'static> ForegroundRead<T> {
    pub fn request(
        &mut self,
        work: impl FnOnce() -> T + Send + 'static,
        wake: Option<Waker>,
    ) {
        self.enqueue(Box::new(move |_| Some(work())), wake);
    }

    pub fn request_async(
        &mut self, work: impl Future<Output = T> + Send + 'static, wake: Option<Waker>,
    ) {
        self.enqueue(Box::new(move |mut cancel| {
            history_runtime()?.block_on(async {
                let mut work = std::pin::pin!(work);
                poll_fn(|cx| {
                    if std::pin::Pin::new(&mut cancel).poll(cx).is_ready() {
                        Poll::Ready(None)
                    } else {
                        work.as_mut().poll(cx).map(Some)
                    }
                }).await
            })
        }), wake);
    }

    fn enqueue(&mut self, work: Work<T>, wake: Option<Waker>) {
        self.cancel();
        self.next += 1;
        self.wanted = Some(self.next);
        self.queued = Some((self.next, work, wake));
        self.start();
    }

    fn start(&mut self) {
        if self.running.len() >= 2 {
            return;
        }
        let Some((id, work, wake)) = self.queued.take() else {
            return;
        };
        let (send, recv) = mpsc::channel();
        let (cancel, cancelled) = oneshot::channel();
        let finished = wake.clone();
        if rune::task::spawn("tot-thread-history", move || {
            if let Some(result) = work(cancelled) {
                let _ = send.send(result);
            }
            drop(send);
            if let Some(wake) = finished {
                wake();
            }
        })
        .is_err()
            && let Some(wake) = wake
        {
            wake();
        }
        self.running.push(Running { id, result: recv, cancel: Some(cancel) });
    }

    pub fn cancel(&mut self) {
        self.wanted = None;
        self.queued = None;
        for read in &mut self.running {
            if let Some(cancel) = read.cancel.take() { let _ = cancel.send(()); }
        }
    }

    pub fn is_pending(&self) -> bool {
        self.wanted.is_some()
    }

    pub fn take(&mut self, disconnected: impl Fn() -> T) -> Option<T> {
        let mut result = None;
        self.running.retain(|read| {
            let answer = match read.result.try_recv() {
                Ok(answer) => Some(answer),
                Err(TryRecvError::Empty) => return true,
                Err(TryRecvError::Disconnected) => None,
            };
            if self.wanted == Some(read.id) {
                self.wanted = None;
                result = Some(answer.unwrap_or_else(&disconnected));
            }
            false
        });
        self.start();
        result
    }
}

use crate::{
    host::{HistoryCursor, HistoryError, HistoryPage, Host},
    transcript::{Message, WorkerDetail},
};

pub(crate) struct ActivitySegment {
    pub rows: Vec<Message>,
    pub older: Option<HistoryCursor>,
}

const ACTIVITY_PAGE_SIZE: usize = 50;

#[derive(Default)]
pub(crate) struct WorkerLog {
    pub segments: Vec<ActivitySegment>,
    pub error: Option<String>,
    // None is a tail read, Some is a gap immediately before a loaded segment.
    pub before: Option<HistoryCursor>,
    pub initialized: bool,
    pub running: bool,
    pub next_refresh: f64,
    pub details: Vec<ActivityDetail>,
    detail_read_target: Option<String>,
    detail_read: ForegroundRead<Result<WorkerDetail, HistoryError>>,
    retained_rows: usize,
    read: ForegroundRead<Result<HistoryPage, HistoryError>>,
}

pub(crate) struct ActivityDetail {
    pub id: String,
    pub content: Option<WorkerDetail>,
    pub failed: bool,
    observed_active: bool,
    next_read: f64,
}

impl WorkerLog {
    pub fn close(&mut self) {
        self.read.cancel();
        self.close_detail();
        self.next_refresh = 0.;
        self.segments.clear();
        self.initialized = false;
        self.running = false;
        self.retained_rows = 0;
        self.error = None;
        self.before = None;
    }

    pub fn pending(&self) -> bool { self.read.is_pending() }

    pub fn load(&mut self, host: &Host, thread: &str, before: Option<HistoryCursor>, wake: Option<Waker>) {
        if self.pending() { return; }
        self.before = before.clone();
        self.error = None;
        let (host, thread) = (host.clone(), thread.to_owned());
        self.read.request_async(async move {
            // An explicit upper bound selects the same tail without asking the host
            // to scan back for the old activity-only window's conversation excerpt.
            let bound = before.unwrap_or(HistoryCursor::Thread((1 << 53) - 1));
            host.read_thread(&thread, false, Some(&bound), None, None, false).await
        }, wake);
    }

    pub fn poll(&mut self, pinned: impl Fn(&Message) -> bool) -> Option<Result<(), HistoryError>> {
        let result = self.read.take(|| Err(HistoryError::Other("Could not start the activity read.".into())))?;
        self.initialized = true;
        Some(match result {
            Ok(page) => { self.insert(page, pinned); Ok(()) }
            Err(error @ HistoryError::ThreadAccessLost) => Err(error),
            Err(error) => { self.error = Some(error.message()); Ok(()) }
        })
    }

    pub fn detail(&self, id: &str) -> Option<&ActivityDetail> {
        self.details.iter().find(|detail| detail.id == id)
    }

    #[cfg(test)]
    pub fn detail_mut(&mut self, id: &str) -> Option<&mut ActivityDetail> {
        self.details.iter_mut().find(|detail| detail.id == id)
    }

    pub fn has_open_detail_in(&self, ids: &[String]) -> bool {
        self.details.iter().any(|detail| ids.contains(&detail.id))
    }

    pub fn toggle_detail(&mut self, id: &str) {
        if let Some(index) = self.details.iter().position(|detail| detail.id == id) {
            self.details.remove(index);
            if self.detail_read_target.as_deref() == Some(id) {
                self.detail_read.cancel();
                self.detail_read_target = None;
            }
            return;
        }
        self.details.push(ActivityDetail {
            id: id.to_owned(), content: None, failed: false, observed_active: false, next_read: 0.,
        });
    }

    pub fn close_details_in(&mut self, ids: &[String]) {
        self.details.retain(|detail| !ids.contains(&detail.id));
        if self.detail_read_target.as_ref().is_some_and(|id| ids.contains(id)) {
            self.detail_read.cancel();
            self.detail_read_target = None;
        }
    }

    pub fn close_detail(&mut self) {
        self.detail_read.cancel();
        self.detail_read_target = None;
        self.details.clear();
    }

    fn step_is_active(&self, id: &str, messages: &[Message], earlier: &[Message]) -> Option<bool> {
        self.segments.iter().rev().flat_map(|segment| segment.rows.iter().rev())
            .chain(messages.iter().rev()).chain(earlier.iter().rev())
            .filter_map(|row| row.worker_activity.as_ref())
            .find(|step| step.id == id).map(|step| step.active)
    }

    pub fn update_details(
        &mut self,
        host: &Host,
        thread: &str,
        messages: &[Message],
        earlier: &[Message],
        now: f64,
        wake: Option<Waker>,
    ) -> bool {
        let states: Vec<Option<bool>> = self.details.iter()
            .map(|detail| self.step_is_active(&detail.id, messages, earlier))
            .collect();
        let any_active = states.iter().any(|state| *state == Some(true));
        if self.detail_read.is_pending() { return any_active; }
        let mut pick: Option<(usize, u8, bool)> = None;
        for (index, (detail, active)) in self.details.iter().zip(states).enumerate() {
            let Some(active) = active else { continue };
            let settled = detail.observed_active && !active;
            if !settled && (now < detail.next_read || !active && !detail.failed && detail.content.is_some()) {
                continue;
            }
            let priority = if detail.content.is_none() { 0 } else if settled { 1 } else { 2 };
            if pick.is_none_or(|(_, best, _)| priority < best) {
                pick = Some((index, priority, active));
            }
        }
        if let Some((index, _, active)) = pick {
            let detail = &mut self.details[index];
            detail.observed_active = active;
            detail.next_read = now + if detail.failed { 5. } else { 1. };
            let (host, thread, id) = (host.clone(), thread.to_owned(), detail.id.clone());
            self.detail_read_target = Some(id.clone());
            self.detail_read.request_async(async move { host.read_worker_detail(&thread, &id).await }, wake);
        }
        any_active
    }

    pub fn poll_detail(&mut self) -> Option<Result<bool, HistoryError>> {
        let result = self.detail_read.take(|| Err(HistoryError::BackendUnavailable))?;
        let target = self.detail_read_target.take()?;
        let detail = self.details.iter_mut().find(|detail| detail.id == target)?;
        Some(match result {
            Ok(content) => {
                let changed = detail.failed || detail.content.as_ref() != Some(&content);
                detail.content = Some(content);
                detail.failed = false;
                Ok(changed)
            }
            Err(error @ HistoryError::ThreadAccessLost) => Err(error),
            Err(_) => Ok(!std::mem::replace(&mut detail.failed, true)),
        })
    }

    #[cfg(test)]
    pub fn detail_is_active(&self, id: &str, messages: &[Message], earlier: &[Message]) -> Option<bool> {
        self.detail(id)?;
        self.step_is_active(id, messages, earlier)
    }

    fn insert(&mut self, page: HistoryPage, pinned: impl Fn(&Message) -> bool) {
        if page.messages.iter().any(|message| message.worker_order().is_none()) {
            // These hosts do not provide a common ordering key for the two views.
            self.error = Some("This Tot host can’t place activity in the transcript.".into());
            return;
        }
        let mut segment = ActivitySegment { rows: page.messages, older: page.older };
        let insertion = if let Some(cursor) = &self.before {
            let Some(index) = self.segments.iter().position(|seg| seg.older.as_ref() == Some(cursor)) else { return };
            // The response is directly adjacent to the loaded segment. Keep its
            // mounted rows and move the gap to the new cursor.
            let previous = self.segments.remove(index);
            self.retained_rows += segment.rows.len();
            segment.rows.extend(previous.rows);
            index
        } else {
            self.segments.len()
        };
        let Some(first) = segment.rows.first().and_then(Message::worker_order) else {
            if self.before.is_none() { self.segments.clear(); }
            return;
        };
        // A refreshed tail can overlap one or several pages. Keep their prefix,
        // and keep a real gap visible if a burst moved past the previous tail.
        let mut at = insertion;
        let mut prefix = Vec::new();
        while at > 0 {
            let prior = &self.segments[at - 1];
            let overlaps = segment.older.is_none()
                || prior.rows.last().and_then(Message::worker_order).is_some_and(|last| last >= first);
            if !overlaps { break; }
            at -= 1;
            let prior = self.segments.remove(at);
            if segment.older.is_some() {
                let mut before = prior.rows;
                before.retain(|row| row.worker_order().is_some_and(|order| order < first));
                if !before.is_empty() {
                    prefix = before;
                    segment.older = prior.older;
                    break;
                }
            }
        }
        prefix.append(&mut segment.rows);
        segment.rows = prefix;
        self.segments.insert(at, segment);
        if self.before.is_none() {
            self.trim_tail(pinned);
        }
    }

    fn trim_tail(&mut self, pinned: impl Fn(&Message) -> bool) {
        let count = self.segments.iter().map(|segment| segment.rows.len()).sum::<usize>();
        let mut excess = count.saturating_sub(ACTIVITY_PAGE_SIZE + self.retained_rows);
        if excess == 0 { return; }
        let detail_ids: Vec<String> = self.details.iter().map(|detail| detail.id.clone()).collect();
        for segment in std::mem::take(&mut self.segments) {
            let trim = excess.min(segment.rows.len());
            excess -= trim;
            if trim == 0 || segment.rows.iter().any(|row| row.worker_position().is_none()) {
                self.segments.push(segment);
                continue;
            }

            // Keep at most one extra page around each reading or disclosure anchor.
            let mut keep = vec![false; trim];
            let half = ACTIVITY_PAGE_SIZE / 2;
            for (index, row) in segment.rows.iter().take(trim + half).enumerate() {
                if pinned(row) || row.id.as_ref().is_some_and(|id| detail_ids.contains(id)) {
                    keep[index.saturating_sub(half)..(index + half).min(trim)].fill(true);
                }
            }
            if keep.iter().all(|keep| *keep) {
                self.segments.push(segment);
                continue;
            }

            let mut shown = ActivitySegment { rows: Vec::new(), older: segment.older };
            let mut gap = false;
            for (index, row) in segment.rows.into_iter().enumerate() {
                if !keep.get(index).copied().unwrap_or(true) {
                    gap = true;
                    continue;
                }
                if gap {
                    if !shown.rows.is_empty() { self.segments.push(shown); }
                    shown = ActivitySegment {
                        rows: Vec::new(),
                        older: row.worker_position().map(HistoryCursor::Thread),
                    };
                    gap = false;
                }
                shown.rows.push(row);
            }
            if !shown.rows.is_empty() { self.segments.push(shown); }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::{HistoryError, HistoryPage};
    type ResultPage = Result<HistoryPage, HistoryError>;
    use std::{
        thread,
        time::{Duration, Instant},
    };

    fn page(text: &str) -> ResultPage {
        let message = serde_json::from_value(serde_json::json!({
            "id": text, "role": "assistant", "text": text,
        }))
        .unwrap();
        Ok(HistoryPage {
            earlier_conversation: None,
            tracked_send: None,
            messages: vec![message],
            older: None,
        })
    }

    fn receive(job: &mut ForegroundRead<ResultPage>) -> String {
        let start = Instant::now();
        loop {
            if let Some(result) = job.take(|| panic!("request disconnected")) {
                return result.unwrap().messages.pop().unwrap().text;
            }
            assert!(
                start.elapsed() < Duration::from_secs(3),
                "history did not arrive"
            );
            thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn worker_history_bypasses_background_pool_saturation() {
        let (started, starts) = mpsc::channel();
        let blockers: Vec<_> = (0..4)
            .map(|_| {
                let job = rune::Latest::default();
                let (unblock, blocked) = mpsc::channel::<()>();
                let started = started.clone();
                job.request((), move |_| {
                    let _ = started.send(());
                    let _ = blocked.recv();
                });
                (job, unblock)
            })
            .collect();
        for _ in 0..4 {
            starts.recv_timeout(Duration::from_secs(5)).unwrap();
        }

        let (old_started, old_start) = mpsc::channel();
        let previous_path = rune::Latest::default();
        previous_path.request((), move |_| {
            let _ = old_started.send(());
        });
        assert_eq!(
            old_start.recv_timeout(Duration::from_millis(75)),
            Err(mpsc::RecvTimeoutError::Timeout)
        );
        let mut job = ForegroundRead::<ResultPage>::default();
        job.request(|| page("worker transcript"), None);
        assert_eq!(receive(&mut job), "worker transcript");
        drop(blockers);
        old_start.recv_timeout(Duration::from_secs(3)).unwrap();
    }

    #[test]
    fn worker_history_skips_intermediate_navigation_and_discards_late_results() {
        let (release_a, a) = mpsc::channel::<()>();
        let (release_b, b) = mpsc::channel::<()>();
        let mut job = ForegroundRead::<ResultPage>::default();
        job.request(
            move || {
                let _ = a.recv();
                page("old page A")
            },
            None,
        );
        job.cancel();
        job.request(
            move || {
                let _ = b.recv();
                page("old page B")
            },
            None,
        );
        job.cancel();
        let (called, calls) = mpsc::channel();
        job.request(
            move || {
                let _ = called.send(());
                page("skipped page C")
            },
            None,
        );
        job.cancel();
        job.request(|| page("selected page D"), None);
        assert!(job.take(|| panic!("request disconnected")).is_none());
        drop(release_b);
        assert_eq!(receive(&mut job), "selected page D");
        drop(release_a);
        assert!(job.take(|| panic!("request disconnected")).is_none());
        assert!(!job.is_pending());
        assert!(calls.recv_timeout(Duration::from_millis(30)).is_err());
    }

    #[test]
    fn async_history_releases_both_obsolete_slots_before_the_server_answers() {
        let (started, starts) = mpsc::channel();
        let mut job = ForegroundRead::<ResultPage>::default();
        for old in ["old A", "old B"] {
            let started = started.clone();
            job.request_async(async move {
                started.send(old).unwrap();
                std::future::pending::<ResultPage>().await
            }, None);
            assert_eq!(starts.recv_timeout(Duration::from_secs(2)).unwrap(), old);
        }
        job.request_async(async { page("latest C") }, None);
        assert_eq!(receive(&mut job), "latest C");
        assert!(!job.is_pending());
    }
}
