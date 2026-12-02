//! Per-thread optimistic message outbox with immediate display, FIFO dispatch,
//! idempotent retries, and delayed-history-safe reconciliation.

use crate::{host::Host, transcript::Message};
use rune::{Latest, Waker};
use std::{
    collections::{HashMap, HashSet},
    hash::Hash,
};

/// Where an outgoing message is routed on the Tot host.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DeliveryTarget {
    Main,
    Project(String),
    Worker { thread: String, run: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EntryStatus {
    /// Waiting behind an earlier in-flight or failed message on the same thread.
    Queued,
    /// HTTP request is currently in flight to the host.
    Sending,
    /// Host accepted the message; kept visible in place until history includes it.
    Confirmed,
    /// Host rejected or could not be reached; keeps the same id for idempotent retry.
    Failed(String),
}

#[derive(Clone, Debug)]
pub struct OutboxEntry {
    pub id: String,
    pub text: String,
    pub target: DeliveryTarget,
    /// Matching user messages already in history plus earlier pending entries with the same text.
    pub baseline: usize,
    pub status: EntryStatus,
}

impl OutboxEntry {
    pub fn error(&self) -> Option<&str> {
        match &self.status {
            EntryStatus::Failed(err) => Some(err.as_str()),
            _ => None,
        }
    }

    pub fn is_sending(&self) -> bool {
        matches!(self.status, EntryStatus::Sending)
    }

    pub fn is_queued(&self) -> bool {
        matches!(self.status, EntryStatus::Queued)
    }

    pub fn is_failed(&self) -> bool {
        matches!(self.status, EntryStatus::Failed(_))
    }
}

struct InFlight {
    id: String,
    job: Latest<Result<(), String>>,
}

struct PageOutbox {
    entries: Vec<OutboxEntry>,
    in_flight: Option<InFlight>,
}

impl Default for PageOutbox {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
            in_flight: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeliveryCompleted<P> {
    pub page: P,
    pub id: String,
    pub ok: bool,
}

/// Manages optimistic outgoing messages independently per conversation page.
pub struct Outbox<P: Eq + Hash + Clone> {
    pages: HashMap<P, PageOutbox>,
}

impl<P: Eq + Hash + Clone> Default for Outbox<P> {
    fn default() -> Self {
        Self {
            pages: HashMap::new(),
        }
    }
}

impl<P: Eq + Hash + Clone> Outbox<P> {
    pub fn entries(&self, page: &P) -> &[OutboxEntry] {
        self.pages
            .get(page)
            .map(|p| p.entries.as_slice())
            .unwrap_or(&[])
    }

    pub fn is_empty(&self) -> bool {
        self.pages.values().all(|p| p.entries.is_empty())
    }

    pub fn has_entries(&self, page: &P) -> bool {
        self.pages.get(page).is_some_and(|p| !p.entries.is_empty())
    }

    pub fn is_sending(&self, page: &P) -> bool {
        self.pages.get(page).is_some_and(|p| p.in_flight.is_some())
    }

    pub fn any_in_flight(&self) -> bool {
        self.pages.values().any(|p| p.in_flight.is_some())
    }

    pub fn first_error(&self, page: &P) -> Option<&str> {
        self.entries(page).iter().find_map(OutboxEntry::error)
    }

    /// Appends a new message for `page` and dispatches immediately if this thread has no
    /// earlier message still in flight or waiting on retry. Returns the stable message id.
    pub fn enqueue(
        &mut self,
        page: P,
        target: DeliveryTarget,
        text: String,
        history_matching: usize,
        host: &Host,
        wake: Option<&Waker>,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let queue = self.pages.entry(page.clone()).or_default();
        let earlier_same = queue.entries.iter().filter(|e| e.text == text).count();
        queue.entries.push(OutboxEntry {
            id: id.clone(),
            text,
            target,
            baseline: history_matching + earlier_same,
            status: EntryStatus::Queued,
        });
        self.dispatch_next(&page, host, wake);
        id
    }

    /// Retries a failed message under its exact original id and target.
    pub fn retry(
        &mut self,
        page: &P,
        id: Option<&str>,
        host: &Host,
        wake: Option<&Waker>,
    ) -> bool {
        let Some(queue) = self.pages.get_mut(page) else {
            return false;
        };
        let Some(entry) = queue.entries.iter_mut().find(|e| {
            e.is_failed() && id.is_none_or(|wanted| e.id == wanted)
        }) else {
            return false;
        };
        entry.status = EntryStatus::Queued;
        self.dispatch_next(page, host, wake);
        true
    }

    /// Removes a failed message so its text can return to the composer, and unblocks any
    /// later queued messages on the same thread.
    pub fn discard_failed(
        &mut self,
        page: &P,
        id: Option<&str>,
        host: &Host,
        wake: Option<&Waker>,
    ) -> Option<String> {
        let queue = self.pages.get_mut(page)?;
        let index = queue.entries.iter().position(|e| {
            e.is_failed() && id.is_none_or(|wanted| e.id == wanted)
        })?;
        let removed = queue.entries.remove(index);
        for later in &mut queue.entries[index..] {
            if later.text == removed.text {
                later.baseline = later.baseline.saturating_sub(1);
            }
        }
        if queue.entries.is_empty() && queue.in_flight.is_none() {
            self.pages.remove(page);
        } else {
            self.dispatch_next(page, host, wake);
        }
        Some(removed.text)
    }

    /// Polls all in-flight deliveries across every thread, advancing each thread's FIFO queue.
    pub fn poll(&mut self, host: &Host, wake: Option<&Waker>) -> Vec<DeliveryCompleted<P>> {
        let finished: Vec<(P, String, Result<(), String>)> = self
            .pages
            .iter()
            .filter_map(|(page, queue)| {
                let in_flight = queue.in_flight.as_ref()?;
                in_flight
                    .job
                    .take()
                    .map(|result| (page.clone(), in_flight.id.clone(), result))
            })
            .collect();

        let mut outcomes = Vec::with_capacity(finished.len());
        for (page, id, result) in finished {
            let ok = self.apply_result(&page, &id, result, host, wake);
            outcomes.push(DeliveryCompleted { page, id, ok });
        }
        outcomes
    }

    /// Applies one delivery result (used by `poll` and direct unit tests).
    pub fn apply_result(
        &mut self,
        page: &P,
        id: &str,
        result: Result<(), String>,
        host: &Host,
        wake: Option<&Waker>,
    ) -> bool {
        let ok = result.is_ok();
        if let Some(queue) = self.pages.get_mut(page) {
            if queue.in_flight.as_ref().is_some_and(|f| f.id == id) {
                queue.in_flight = None;
            }
            if let Some(entry) = queue.entries.iter_mut().find(|e| e.id == id) {
                entry.status = match result {
                    Ok(()) => EntryStatus::Confirmed,
                    Err(error) => EntryStatus::Failed(error),
                };
            }
        }
        if ok {
            self.dispatch_next(page, host, wake);
        }
        ok
    }

    /// Reconciles `page`'s outbox against the loaded history. Entries are removed ONLY once
    /// the host's history actually contains them (by exact id, or by text count exceeding
    /// baseline for sent/confirmed entries), so delayed history or ack never drops a bubble.
    pub fn reconcile<'a>(
        &mut self,
        page: &P,
        messages: impl IntoIterator<Item = &'a Message>,
    ) {
        let Some(queue) = self.pages.get_mut(page) else {
            return;
        };
        if queue.entries.is_empty() {
            return;
        }
        let mut seen_ids = HashSet::new();
        let mut user_counts: HashMap<&str, usize> = HashMap::new();
        for msg in messages {
            if let Some(id) = msg.id.as_deref() {
                seen_ids.insert(id);
            }
            if msg.role == "user" {
                *user_counts.entry(msg.text.trim()).or_insert(0) += 1;
            }
        }
        queue.entries.retain(|entry| {
            if seen_ids.contains(entry.id.as_str()) {
                return false;
            }
            let sent_or_confirmed = matches!(
                entry.status,
                EntryStatus::Sending | EntryStatus::Confirmed
            );
            if sent_or_confirmed
                && user_counts.get(entry.text.as_str()).copied().unwrap_or(0) > entry.baseline
            {
                return false;
            }
            true
        });
        if queue.entries.is_empty() && queue.in_flight.is_none() {
            self.pages.remove(page);
        }
    }

    fn dispatch_next(&mut self, page: &P, host: &Host, wake: Option<&Waker>) {
        let Some(queue) = self.pages.get_mut(page) else {
            return;
        };
        if queue.in_flight.is_some() {
            return;
        }
        // Strict FIFO per thread: do not skip past an earlier failed message.
        let mut next_index = None;
        for (i, entry) in queue.entries.iter().enumerate() {
            match entry.status {
                EntryStatus::Confirmed => continue,
                EntryStatus::Queued => {
                    next_index = Some(i);
                    break;
                }
                EntryStatus::Sending | EntryStatus::Failed(_) => break,
            }
        }
        let Some(index) = next_index else {
            return;
        };
        let entry = &mut queue.entries[index];
        entry.status = EntryStatus::Sending;
        let id = entry.id.clone();
        let text = entry.text.clone();
        let target = entry.target.clone();
        let host = host.clone();
        let job = Latest::default();
        if let Some(w) = wake {
            job.set_waker(w.clone());
        }
        let req_id = id.clone();
        job.request((), move |_| match target {
            DeliveryTarget::Main => host.send(None, &text, &req_id),
            DeliveryTarget::Project(channel) => host.send(Some(&channel), &text, &req_id),
            DeliveryTarget::Worker { thread, run } => host.steer(&thread, &run, &text, &req_id),
        });
        queue.in_flight = Some(InFlight { id, job });
    }

    #[cfg(test)]
    pub(crate) fn clear_in_flight(&mut self, page: &P) {
        if let Some(queue) = self.pages.get_mut(page) {
            queue.in_flight = None;
        }
    }

    #[cfg(test)]
    pub(crate) fn wait_in_flight(&self, page: &P) -> Option<Result<(), String>> {
        let in_flight = self.pages.get(page)?.in_flight.as_ref()?;
        let start = std::time::Instant::now();
        loop {
            if let Some(res) = in_flight.job.take() {
                return Some(res);
            }
            assert!(start.elapsed() < std::time::Duration::from_secs(5));
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::Connection;
    use serde_json::json;

    fn dummy_host() -> Host {
        Host::new(
            Connection {
                endpoint: "http://127.0.0.1:1".into(),
                instance_id: String::new(),
                access_token: String::new(),
            },
            None,
        )
        .unwrap()
    }

    fn user_msg(text: &str, id: Option<&str>) -> Message {
        serde_json::from_value(json!({ "role": "user", "text": text, "id": id })).unwrap()
    }

    #[test]
    fn rapid_sends_preserve_fifo_order_and_never_drop_on_delayed_history() {
        let host = dummy_host();
        let mut outbox = Outbox::<&'static str>::default();
        let id1 = outbox.enqueue("main", DeliveryTarget::Main, "first".into(), 0, &host, None);
        let id2 = outbox.enqueue("main", DeliveryTarget::Main, "second".into(), 0, &host, None);
        assert_eq!(outbox.entries(&"main").len(), 2);
        assert_eq!(outbox.entries(&"main")[0].id, id1);
        assert!(outbox.entries(&"main")[0].is_sending());
        assert_eq!(outbox.entries(&"main")[1].id, id2);
        assert!(outbox.entries(&"main")[1].is_queued());

        // First message acks; second immediately dispatches; first stays visible until history has it.
        outbox.clear_in_flight(&"main");
        assert!(outbox.apply_result(&"main", &id1, Ok(()), &host, None));
        assert_eq!(outbox.entries(&"main")[0].status, EntryStatus::Confirmed);
        assert!(outbox.entries(&"main")[1].is_sending());

        // Stale/empty history arrives after ack: NEITHER bubble may be dropped!
        outbox.reconcile(&"main", std::iter::empty::<&Message>());
        assert_eq!(outbox.entries(&"main").len(), 2);

        // History arrives with first message only: first yields, second remains.
        let m1 = user_msg("first", Some(&id1));
        outbox.reconcile(&"main", [&m1]);
        assert_eq!(outbox.entries(&"main").len(), 1);
        assert_eq!(outbox.entries(&"main")[0].id, id2);
    }

    #[test]
    fn duplicate_rapid_texts_reconcile_one_for_one_and_discard_adjusts_baseline() {
        let host = dummy_host();
        let mut outbox = Outbox::<&'static str>::default();
        let id1 = outbox.enqueue("p", DeliveryTarget::Project("p".into()), "ping".into(), 0, &host, None);
        let id2 = outbox.enqueue("p", DeliveryTarget::Project("p".into()), "ping".into(), 0, &host, None);
        assert_eq!(outbox.entries(&"p")[0].baseline, 0);
        assert_eq!(outbox.entries(&"p")[1].baseline, 1);

        // Simulate first confirmed and second sending, with host returning history without ids.
        outbox.clear_in_flight(&"p");
        outbox.apply_result(&"p", &id1, Ok(()), &host, None);
        let h1 = user_msg("ping", None);
        outbox.reconcile(&"p", [&h1]);
        assert_eq!(outbox.entries(&"p").len(), 1);
        assert_eq!(outbox.entries(&"p")[0].id, id2);

        let h2 = user_msg("ping", None);
        outbox.reconcile(&"p", [&h1, &h2]);
        assert!(outbox.entries(&"p").is_empty());
    }

    #[test]
    fn failed_head_blocks_queue_until_idempotent_retry_or_discard() {
        let host = dummy_host();
        let mut outbox = Outbox::<&'static str>::default();
        let id1 = outbox.enqueue("main", DeliveryTarget::Main, "one".into(), 0, &host, None);
        let id2 = outbox.enqueue("main", DeliveryTarget::Main, "two".into(), 0, &host, None);
        outbox.clear_in_flight(&"main");
        outbox.apply_result(&"main", &id1, Err("offline".into()), &host, None);
        assert!(outbox.entries(&"main")[0].is_failed());
        assert!(outbox.entries(&"main")[1].is_queued());
        assert!(!outbox.is_sending(&"main"));

        // Retry keeps the exact same id.
        assert!(outbox.retry(&"main", Some(&id1), &host, None));
        assert_eq!(outbox.entries(&"main")[0].id, id1);
        assert!(outbox.entries(&"main")[0].is_sending());

        // If it fails again and user discards it, second message dispatches immediately.
        outbox.clear_in_flight(&"main");
        outbox.apply_result(&"main", &id1, Err("offline".into()), &host, None);
        assert_eq!(outbox.discard_failed(&"main", Some(&id1), &host, None).as_deref(), Some("one"));
        assert_eq!(outbox.entries(&"main").len(), 1);
        assert_eq!(outbox.entries(&"main")[0].id, id2);
        assert!(outbox.entries(&"main")[0].is_sending());
    }
}
