//! Per-thread optimistic message outbox with immediate display, FIFO dispatch,
//! idempotent retries, and delayed-history-safe reconciliation.

use crate::{
    host::Host,
    transcript::{Attachment, Message},
};
use rune::Waker;
use std::{
    collections::{HashMap, HashSet},
    hash::Hash,
    sync::mpsc::{Receiver, TryRecvError, channel},
};

/// Where an outgoing message is routed on the Tot host.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DeliveryTarget {
    Main,
    Addressed(crate::workspace_view::composer_commands::Recipient),
    Project(String),
    ProjectThread { id: String, thread: String },
    Persona { id: String, thread: Option<String> },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EntryStatus {
    /// Waiting behind an earlier in-flight message on the same thread.
    Queued,
    /// Sent while the conversation was replying: held here, below the reply, until the reply
    /// finishes or the user steers with it.
    // Explicit holds are only constructed by queue tests since new sends steer immediately.
    #[cfg_attr(not(test), expect(dead_code))]
    Held,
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
    /// Files uploaded with the draft, sent by their host ids under this message's id.
    pub attachments: Vec<Attachment>,
    pub reply: Option<crate::workspace_view::message_actions::Reply>,
    pub anchor: Option<TranscriptAnchor>,
    /// Matching user messages already in history plus earlier pending entries with the same text.
    pub baseline: usize,
    pub status: EntryStatus,
}

#[derive(Clone, Debug)]
pub struct TranscriptAnchor {
    pub confirmed: Option<String>,
    pub pending: Option<String>,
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

    pub fn is_held(&self) -> bool {
        matches!(self.status, EntryStatus::Held)
    }

    pub fn is_failed(&self) -> bool {
        matches!(self.status, EntryStatus::Failed(_))
    }

    #[cfg(test)]
    pub fn is_confirmed(&self) -> bool {
        matches!(self.status, EntryStatus::Confirmed)
    }
}

/// One message being delivered on its own thread, outside Rune's shared `Latest` workers, so
/// background reads (catalog, history, icons) can never queue the user's send behind them.
/// On capable hosts, consecutive text messages share an ordered chain of intake receipts.
struct InFlight {
    ordered_target: Option<DeliveryTarget>,
    id: String,
    result: Receiver<Result<(), String>>,
}

impl InFlight {
    /// The delivery's outcome once it has one. A delivery thread that ended without answering
    /// reports that honestly rather than leaving the message Sending.
    fn take(&self) -> Option<Result<(), String>> {
        match self.result.try_recv() {
            Ok(result) => Some(result),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => {
                Some(Err("Delivery was interrupted. Retry this message.".into()))
            }
        }
    }
}

#[derive(Default)]
struct PageOutbox {
    entries: Vec<OutboxEntry>,
    in_flight: Vec<InFlight>,
}


#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeliveryCompleted<P> {
    pub page: P,
    pub id: String,
    pub ok: bool,
}

/// Manages optimistic outgoing messages independently per conversation page.
pub struct Outbox<P: Eq + Hash + Clone> {
    pub ordered_delivery: bool,
    pub ordered_persona_delivery: bool,
    pages: HashMap<P, PageOutbox>,
}

impl<P: Eq + Hash + Clone> Default for Outbox<P> {
    fn default() -> Self {
        Self {
            pages: HashMap::new(),
            ordered_delivery: false,
            ordered_persona_delivery: false,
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

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.pages.values().all(|p| p.entries.is_empty())
    }

    pub fn has_entries(&self, page: &P) -> bool {
        self.pages.get(page).is_some_and(|p| !p.entries.is_empty())
    }

    pub fn is_sending(&self, page: &P) -> bool {
        self.pages.get(page).is_some_and(|p| !p.in_flight.is_empty())
    }

    pub fn sending_message(&self, page: &P, id: &str) -> bool {
        self.pages.get(page).is_some_and(|queue| queue.in_flight.iter().any(|flight| flight.id == id))
    }

    pub fn any_in_flight(&self) -> bool {
        self.pages.values().any(|p| !p.in_flight.is_empty())
    }

    #[cfg(test)]
    pub fn first_error(&self, page: &P) -> Option<&str> {
        self.entries(page).iter().find_map(OutboxEntry::error)
    }

    /// Appends a new message for `page` and dispatches immediately if this thread has no
    /// earlier message still in flight. Returns the stable message id.
    #[cfg(test)]
    pub fn enqueue(
        &mut self,
        page: P,
        target: DeliveryTarget,
        text: String,
        history_matching: usize,
        host: &Host,
        wake: Option<&Waker>,
    ) -> String {
        self.enqueue_with(page, target, text, Vec::new(), None, None, history_matching, host, wake)
    }

    /// [`Outbox::enqueue`] for a message with attachments already uploaded to the host.
    #[allow(clippy::too_many_arguments)]
    pub fn enqueue_with(
        &mut self,
        page: P,
        target: DeliveryTarget,
        text: String,
        attachments: Vec<Attachment>,
        reply: Option<crate::workspace_view::message_actions::Reply>,
        anchor: Option<TranscriptAnchor>,
        history_matching: usize,
        host: &Host,
        wake: Option<&Waker>,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let queue = self.pages.entry(page.clone()).or_default();
        let earlier_same = queue.entries.iter().filter(|e| e.text == text && !matches!(e.target, DeliveryTarget::Addressed(_))).count();
        queue.entries.push(OutboxEntry {
            id: id.clone(),
            text,
            target,
            attachments,
            reply,
            anchor,
            baseline: history_matching + earlier_same,
            status: EntryStatus::Queued,
        });
        self.dispatch_next(&page, host, wake);
        id
    }

    /// Adds a message that waits for the conversation's current reply to finish before it is
    /// sent. [`Outbox::release`] sends it.
    #[allow(clippy::too_many_arguments)]
    #[cfg(test)]
    pub fn hold(
        &mut self,
        page: P,
        target: DeliveryTarget,
        text: String,
        attachments: Vec<Attachment>,
        reply: Option<crate::workspace_view::message_actions::Reply>,
        anchor: Option<TranscriptAnchor>,
        history_matching: usize,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let queue = self.pages.entry(page).or_default();
        let earlier_same = queue.entries.iter().filter(|e| e.text == text && !matches!(e.target, DeliveryTarget::Addressed(_))).count();
        queue.entries.push(OutboxEntry {
            id: id.clone(), text, target, attachments, reply, anchor,
            baseline: history_matching + earlier_same,
            status: EntryStatus::Held,
        });
        id
    }

    /// Pages with messages held for a reply to finish.
    pub fn held_pages(&self) -> Vec<P> {
        self.pages.iter().filter(|(_, queue)| queue.entries.iter().any(OutboxEntry::is_held))
            .map(|(page, _)| page.clone()).collect()
    }

    /// Sends held messages on `page`: the one with `id`, or all of them in order. Returns the
    /// ids released.
    pub fn release(&mut self, page: &P, id: Option<&str>, host: &Host, wake: Option<&Waker>) -> Vec<String> {
        let Some(queue) = self.pages.get_mut(page) else { return Vec::new() };
        let mut released = Vec::new();
        for entry in queue.entries.iter_mut().filter(|e| e.is_held() && id.is_none_or(|wanted| e.id == wanted)) {
            entry.status = EntryStatus::Queued;
            released.push(entry.id.clone());
        }
        if !released.is_empty() { self.dispatch_next(page, host, wake); }
        released
    }

    /// Drops a held message so its text can return to the composer.
    pub fn take_held(&mut self, page: &P, id: &str) -> Option<OutboxEntry> {
        let queue = self.pages.get_mut(page)?;
        let index = queue.entries.iter().position(|e| e.is_held() && e.id == id)?;
        let entry = queue.entries.remove(index);
        if queue.entries.is_empty() && queue.in_flight.is_empty() { self.pages.remove(page); }
        Some(entry)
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
    #[cfg(test)]
    pub fn discard_failed(
        &mut self,
        page: &P,
        id: Option<&str>,
        host: &Host,
        wake: Option<&Waker>,
    ) -> Option<String> {
        self.discard_failed_entry(page, id, host, wake).map(|entry| entry.text)
    }

    /// [`Outbox::discard_failed`], returning the whole message so its attachments can go back
    /// to the draft with its text.
    pub fn discard_failed_entry(
        &mut self,
        page: &P,
        id: Option<&str>,
        host: &Host,
        wake: Option<&Waker>,
    ) -> Option<OutboxEntry> {
        let queue = self.pages.get_mut(page)?;
        let index = queue.entries.iter().position(|e| {
            e.is_failed() && id.is_none_or(|wanted| e.id == wanted)
        })?;
        let removed = queue.entries.remove(index);
        for later in &mut queue.entries[index..] {
            if !matches!(removed.target, DeliveryTarget::Addressed(_)) && later.text == removed.text {
                later.baseline = later.baseline.saturating_sub(1);
            }
        }
        if queue.entries.is_empty() && queue.in_flight.is_empty() {
            self.pages.remove(page);
        } else {
            self.dispatch_next(page, host, wake);
        }
        Some(removed)
    }

    /// Polls all in-flight deliveries across every thread, advancing each thread's FIFO queue.
    pub fn poll(&mut self, host: &Host, wake: Option<&Waker>) -> Vec<DeliveryCompleted<P>> {
        let finished: Vec<(P, String, Result<(), String>)> = self
            .pages
            .iter()
            .flat_map(|(page, queue)| {
                queue.in_flight.iter().filter_map(move |flight| {
                    flight.take().map(|result| (page.clone(), flight.id.clone(), result))
                })
            })
            .collect();

        let mut outcomes = Vec::with_capacity(finished.len());
        for (page, id, result) in finished {
            let ok = self.apply_result(&page, &id, result, host, wake);
            outcomes.push(DeliveryCompleted { page, id, ok });
        }
        // History can confirm a timed-out attachment before an explicit retry.
        let waiting: Vec<_> = self.pages.iter().filter(|(_, queue)| {
            queue.in_flight.is_empty() && queue.entries.iter().any(OutboxEntry::is_queued)
        }).map(|(page, _)| page.clone()).collect();
        for page in waiting { self.dispatch_next(&page, host, wake); }
        outcomes
    }

    pub fn confirm_receipt(&mut self, page: &P, id: &str) -> bool {
        let Some(entry) = self.pages.get_mut(page).and_then(|queue| {
            queue.entries.iter_mut().find(|entry| {
                entry.id == id && matches!(entry.target, DeliveryTarget::Main | DeliveryTarget::Project(_) | DeliveryTarget::ProjectThread { .. })
            })
        }) else { return false; };
        if entry.status == EntryStatus::Confirmed { return false; }
        entry.status = EntryStatus::Confirmed;
        true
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
            queue.in_flight.retain(|flight| flight.id != id);
            if let Some(entry) = queue.entries.iter_mut().find(|e| e.id == id) {
                match result {
                    Ok(()) => entry.status = EntryStatus::Confirmed,
                    Err(_) if entry.status == EntryStatus::Confirmed
                        && matches!(entry.target, DeliveryTarget::Main | DeliveryTarget::Project(_) | DeliveryTarget::ProjectThread { .. }) => {}
                    Err(error) => entry.status = EntryStatus::Failed(error),
                }
            }
        }
        self.dispatch_next(page, host, wake);
        ok
    }

    /// Reconciles `page`'s outbox against the loaded history. Entries are removed ONLY once
    /// the host's history actually contains them. File messages require an exact id, since
    /// another file-only message (or the same caption) is not a receipt.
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
        let mut identified_text = HashSet::new();
        for msg in messages {
            if msg.is_own_message() {
                seen_ids.extend(msg.id.as_deref());
                seen_ids.extend(msg.delivery_id.as_deref());
                if msg.id.is_some() || msg.delivery_id.is_some() {
                    identified_text.insert(msg.text.trim());
                }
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
                && entry.attachments.is_empty()
                && !matches!(entry.target, DeliveryTarget::Addressed(_))
                && !(matches!(entry.target, DeliveryTarget::Project(_) | DeliveryTarget::ProjectThread { .. })
                    && identified_text.contains(entry.text.as_str()))
                && user_counts.get(entry.text.as_str()).copied().unwrap_or(0) > entry.baseline
            {
                return false;
            }
            true
        });
        if queue.entries.is_empty() && queue.in_flight.is_empty() {
            self.pages.remove(page);
        }
    }

    fn dispatch_next(&mut self, page: &P, host: &Host, wake: Option<&Waker>) {
        let ordered_delivery = self.ordered_delivery;
        let ordered_persona_delivery = self.ordered_persona_delivery;
        let supports_ordering = |target: &DeliveryTarget| match target {
            DeliveryTarget::Main | DeliveryTarget::Project(_) | DeliveryTarget::ProjectThread { .. } => ordered_delivery,
            DeliveryTarget::Persona { .. } => ordered_persona_delivery,
            _ => false,
        };
        let Some(queue) = self.pages.get_mut(page) else {
            return;
        };
        if queue.in_flight.len() >= 4 {
            return;
        }
        let Some(index) = queue.entries.iter().position(|entry| {
            entry.is_queued() || (entry.is_failed() && supports_ordering(&entry.target))
        }) else {
            return;
        };
        let entry = &mut queue.entries[index];
        if entry.is_failed() { return; }
        let ordered = entry.attachments.is_empty() && supports_ordering(&entry.target);
        let after = if let Some(last) = queue.in_flight.last() {
            if !ordered || last.ordered_target.as_ref() != Some(&entry.target) { return; }
            Some(last.id.clone())
        } else { None };
        let ordered_target = ordered.then(|| entry.target.clone());
        entry.status = EntryStatus::Sending;
        let id = entry.id.clone();
        let text = entry.text.clone();
        let target = entry.target.clone();
        let photos: Vec<String> = entry.attachments.iter().map(|a| a.id.clone()).collect();
        let host = host.clone();
        let wake = wake.cloned();
        let req_id = id.clone();
        let reply = entry.reply.clone();
        let (answer, result) = channel();
        let spawned = std::thread::Builder::new()
            .name("tot-send".into())
            .spawn(move || {
                let reply_id = reply.as_ref().map(|r| r.id.as_str());
                let outcome = match target {
                    DeliveryTarget::Main => host.send_ordered(None, &text, &req_id, &photos, crate::host::DeliveryOptions { reply: reply_id, ordered, after: after.as_deref() }),
                    DeliveryTarget::Addressed(to) => {
                        let reply = reply.as_ref().filter(|r| r.recipient.as_deref() == Some(&to.id));
                        host.send_addressed(&to.id, &text, &req_id, &photos, reply.map(|r| r.id.as_str()))
                    }
                    DeliveryTarget::Persona { id, thread } => {
                        host.send_persona(&id, thread.as_deref(), &text, &req_id, &photos, crate::host::DeliveryOptions { reply: reply_id, ordered, after: after.as_deref() })
                    }
                    DeliveryTarget::ProjectThread { id, thread } => host.send_to_thread(
                        Some(&id), Some(&thread), &text, &req_id, &photos,
                        crate::host::DeliveryOptions { reply: reply_id, ordered, after: after.as_deref() },
                    ),
                    DeliveryTarget::Project(channel) => {
                        host.send_ordered(Some(&channel), &text, &req_id, &photos, crate::host::DeliveryOptions { reply: reply_id, ordered, after: after.as_deref() })
                    }
                };
                let _ = answer.send(outcome);
                if let Some(wake) = wake {
                    wake();
                }
            });
        if spawned.is_err() {
            entry.status = EntryStatus::Failed("Couldn’t start sending. Retry this message.".into());
            return;
        }
        queue.in_flight.push(InFlight { id, result, ordered_target });
    }

    #[cfg(test)]
    pub(crate) fn clear_in_flight(&mut self, page: &P) {
        if let Some(queue) = self.pages.get_mut(page) {
            queue.in_flight.clear();
        }
    }

    #[cfg(test)]
    pub(crate) fn wait_in_flight(&self, page: &P) -> Option<Result<(), String>> {
        let in_flight = self.pages.get(page)?.in_flight.first()?;
        let start = std::time::Instant::now();
        loop {
            if let Some(res) = in_flight.take() {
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
    fn project_echo_retires_only_the_exact_submission() {
        let host = dummy_host();
        let mut outbox = Outbox::default();
        let page = "project";
        let id = outbox.enqueue(page, DeliveryTarget::Project("bot".into()), "Same text".into(),
            0, &host, None);
        let other = user_msg("Same text", Some("another-device"));
        outbox.reconcile(&page, [&other]);
        assert_eq!(outbox.entries(&page)[0].id, id);
        let echo: Message = serde_json::from_value(serde_json::json!({
            "role": "user", "text": "Same text", "id": "native-item",
            "deliveryId": id, "queueStatus": "queued"
        })).unwrap();
        outbox.reconcile(&page, [&other, &echo]);
        assert!(outbox.entries(&page).is_empty());
        assert_eq!(echo.queue_status.unwrap().label(), "Queued");
    }

    #[test]
    fn a_follow_up_waits_for_the_reply_and_can_steer_or_return_to_the_composer() {
        let host = dummy_host();
        let mut outbox = Outbox::<&'static str>::default();
        let first = outbox.hold("main", DeliveryTarget::Main, "also check tests".into(), Vec::new(), None, None, 0);
        let second = outbox.hold("main", DeliveryTarget::Main, "and the docs".into(), Vec::new(), None, None, 0);
        let third = outbox.hold("main", DeliveryTarget::Main, "never mind".into(), Vec::new(), None, None, 0);
        assert!(outbox.entries(&"main").iter().all(OutboxEntry::is_held), "nothing sends while Tot replies");
        assert!(!outbox.is_sending(&"main"));
        outbox.reconcile(&"main", std::iter::empty::<&Message>());
        assert_eq!(outbox.entries(&"main").len(), 3, "history never drops a held message");
        assert_eq!(outbox.held_pages(), vec!["main"]);

        // Steer sends just that message now; the others keep waiting.
        assert_eq!(outbox.release(&"main", Some(&second), &host, None), vec![second.clone()]);
        assert!(outbox.entries(&"main")[1].is_sending());
        assert!(outbox.entries(&"main")[0].is_held() && outbox.entries(&"main")[2].is_held());

        // Edit takes one back; the reply finishing sends the rest in order.
        assert_eq!(outbox.take_held(&"main", &third).unwrap().text, "never mind");
        outbox.clear_in_flight(&"main");
        assert_eq!(outbox.release(&"main", None, &host, None), vec![first.clone()]);
        assert_eq!(outbox.entries(&"main").iter().map(|e| e.id.clone()).collect::<Vec<_>>(), vec![first, second]);
        assert!(outbox.held_pages().is_empty());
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

        let agent: Message = serde_json::from_value(json!({
            "role": "user", "createdBy": "agent", "text": "ping"
        })).unwrap();
        outbox.reconcile(&"p", [&h1, &agent]);
        assert_eq!(outbox.entries(&"p")[0].id, id2);

        let h2 = user_msg("ping", None);
        outbox.reconcile(&"p", [&h1, &h2]);
        assert!(outbox.entries(&"p").is_empty());
    }

    #[test]
    fn failed_head_allows_later_messages_and_retains_id_for_explicit_retry() {
        let host = dummy_host();
        let mut outbox = Outbox::<&'static str>::default();
        let id1 = outbox.enqueue("main", DeliveryTarget::Main, "one".into(), 0, &host, None);
        let id2 = outbox.enqueue("main", DeliveryTarget::Main, "two".into(), 0, &host, None);
        outbox.clear_in_flight(&"main");
        outbox.apply_result(&"main", &id1, Err("offline".into()), &host, None);
        assert!(outbox.entries(&"main")[0].is_failed());
        assert!(outbox.entries(&"main")[1].is_sending());
        outbox.apply_result(&"main", &id2, Ok(()), &host, None);

        // Retry keeps the exact same id.
        assert!(outbox.retry(&"main", Some(&id1), &host, None));
        assert_eq!(outbox.entries(&"main")[0].id, id1);
        assert!(outbox.entries(&"main")[0].is_sending());

        // Discarding the retry leaves the accepted second message intact.
        outbox.clear_in_flight(&"main");
        outbox.apply_result(&"main", &id1, Err("offline".into()), &host, None);
        assert_eq!(outbox.discard_failed(&"main", Some(&id1), &host, None).as_deref(), Some("one"));
        assert_eq!(outbox.entries(&"main").len(), 1);
        assert_eq!(outbox.entries(&"main")[0].id, id2);
        assert!(outbox.entries(&"main")[0].is_confirmed());
    }

    #[test]
    fn addressed_main_entry_only_reconciles_by_its_original_message_id() {
        let host = dummy_host();
        let mut outbox = Outbox::<&'static str>::default();
        let target = DeliveryTarget::Addressed(crate::workspace_view::composer_commands::Recipient {
            id: "editor".into(), name: "Editor".into(), project: false,
        });
        let id = outbox.enqueue("main", target.clone(), "same words".into(), 0, &host, None);
        outbox.clear_in_flight(&"main");
        outbox.apply_result(&"main", &id, Ok(()), &host, None);
        outbox.reconcile(&"main", [&user_msg("same words", Some("other-recipient"))]);
        assert_eq!(outbox.entries(&"main")[0].target, target);
        let recorded = "same words\n\n<tot-act-as>{\"invoke\":\"editor\",\"name\":\"Editor\"}</tot-act-as>";
        outbox.reconcile(&"main", [&user_msg(recorded, Some(&id))]);
        assert!(outbox.entries(&"main").is_empty());
    }
}
