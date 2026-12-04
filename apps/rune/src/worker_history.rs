use crate::host::{HistoryError, HistoryPage};
use rune::Waker;
use std::sync::mpsc::{self, Receiver, TryRecvError};

type ResultPage = Result<HistoryPage, HistoryError>;
type Work = Box<dyn FnOnce() -> ResultPage + Send>;
type Request = (u64, Work, Option<Waker>);

/// Keep foreground worker reads out of Rune's four-slot Latest pool. Two
/// concurrent reads let one slow old page finish without holding the next page.
#[derive(Default)]
pub(crate) struct WorkerHistory {
    next: u64,
    wanted: Option<u64>,
    queued: Option<Request>,
    running: Vec<(u64, Receiver<ResultPage>)>,
}

impl WorkerHistory {
    pub fn request(
        &mut self,
        work: impl FnOnce() -> ResultPage + Send + 'static,
        wake: Option<Waker>,
    ) {
        self.next += 1;
        self.wanted = Some(self.next);
        self.queued = Some((self.next, Box::new(work), wake));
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
        let finished = wake.clone();
        if rune::task::spawn("tot-worker-history", move || {
            let _ = send.send(work());
            if let Some(wake) = finished {
                wake();
            }
        })
        .is_err()
            && let Some(wake) = wake
        {
            wake();
        }
        self.running.push((id, recv));
    }

    pub fn cancel(&mut self) {
        self.wanted = None;
        self.queued = None;
    }

    pub fn is_pending(&self) -> bool {
        self.wanted.is_some()
    }

    pub fn take(&mut self) -> Option<ResultPage> {
        let mut result = None;
        self.running.retain(|(id, recv)| {
            let answer = match recv.try_recv() {
                Ok(answer) => answer,
                Err(TryRecvError::Empty) => return true,
                Err(TryRecvError::Disconnected) => Err(HistoryError::Other(
                    "Couldn’t start the worker history read.".into(),
                )),
            };
            if self.wanted == Some(*id) {
                self.wanted = None;
                result = Some(answer);
            }
            false
        });
        self.start();
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
            tracked_send: None,
            messages: vec![message],
            older: None,
        })
    }

    fn receive(job: &mut WorkerHistory) -> String {
        let start = Instant::now();
        loop {
            if let Some(result) = job.take() {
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
        let mut job = WorkerHistory::default();
        job.request(|| page("worker transcript"), None);
        assert_eq!(receive(&mut job), "worker transcript");
        drop(blockers);
        old_start.recv_timeout(Duration::from_secs(3)).unwrap();
    }

    #[test]
    fn worker_history_skips_intermediate_navigation_and_discards_late_results() {
        let (release_a, a) = mpsc::channel::<()>();
        let (release_b, b) = mpsc::channel::<()>();
        let mut job = WorkerHistory::default();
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
        assert!(job.take().is_none());
        drop(release_b);
        assert_eq!(receive(&mut job), "selected page D");
        drop(release_a);
        assert!(job.take().is_none());
        assert!(!job.is_pending());
        assert!(calls.recv_timeout(Duration::from_millis(30)).is_err());
    }
}
