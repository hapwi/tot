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

#[derive(Default)]
pub(crate) struct WorkerLog {
    pub open: bool,
    pub page: Option<crate::host::HistoryPage>,
    pub error: Option<String>,
    pub previous: bool,
    read: ForegroundRead<Result<crate::host::HistoryPage, crate::host::HistoryError>>,
}

impl WorkerLog {
    pub fn close(&mut self) {
        self.read.cancel();
        self.open = false;
        self.page = None;
        self.error = None;
        self.previous = false;
    }

    pub fn pending(&self) -> bool { self.read.is_pending() }

    pub fn refresh(&mut self, host: &crate::host::Host, thread: &str, wake: Option<Waker>) {
        if self.open && !self.previous && !self.pending() {
            self.load(host, thread, None, wake);
        }
    }

    pub fn load(&mut self, host: &crate::host::Host, thread: &str, before: Option<crate::host::HistoryCursor>, wake: Option<Waker>) {
        self.open = true;
        self.previous = before.is_some();
        self.error = None;
        let (host, thread) = (host.clone(), thread.to_owned());
        self.read.request_async(async move {
            host.read_thread(&thread, false, before.as_ref(), None, None, false).await
        }, wake);
    }

    pub fn poll(&mut self) -> Option<Result<(), crate::host::HistoryError>> {
        use crate::host::HistoryError;
        let result = self.read.take(|| Err(HistoryError::Other("Could not start the activity read.".into())))?;
        Some(match result {
            Ok(page) => { self.page = Some(page); Ok(()) }
            Err(error @ HistoryError::ThreadAccessLost) => Err(error),
            Err(error) => { self.error = Some(error.message()); Ok(()) }
        })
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
