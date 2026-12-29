//! Tot's replies in main chat as they stream, straight from the host's live thread frames.
//!
//! The host passes each reply's growth as it happens: a `reply` frame with its text so far, then
//! `append` frames carrying only the new text. Applying them here means a streamed reply needs
//! no history refetch per change. History stays the authority: live text only extends a reply
//! that history already shows, and only while it extends that reply's text, so a reply the host
//! keeps out of main chat never appears and a corrected text is never overwritten.

use crate::transcript::Message;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Keep only this many replies; the host only streams the current turn's.
const CAP: usize = 64;
// The host limits live snapshots to 900 KB. A broken peer cannot grow an
// unbounded reply by sending many individually small appends.
const MAX_TEXT_BYTES: usize = 900_000;
/// Live text counts as flowing while a frame arrived this recently.
const FLOWING: Duration = Duration::from_secs(3);

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Frame {
    Snapshot {
        #[serde(default)]
        replies: Vec<Reply>,
    },
    Reply {
        reply: Reply,
    },
    Append {
        id: String,
        /// Where the new text starts, in UTF-16 units as the host counts them.
        base: usize,
        text: String,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct Reply {
    id: String,
    text: String,
    streaming: bool,
}

struct Live {
    text: String,
    units: usize,
    streaming: bool,
}

#[derive(Default)]
struct Latest {
    replies: HashMap<String, Live>,
    bytes: usize,
    last_frame: Option<Instant>,
}

impl Latest {
    fn insert(&mut self, reply: Reply) -> Result<(), ()> {
        if let Some(old) = self.replies.remove(&reply.id) {
            self.bytes -= reply.id.len() + old.text.len();
        }
        self.bytes += reply.id.len() + reply.text.len();
        if self.replies.len() >= CAP || self.bytes > MAX_TEXT_BYTES { return Err(()); }
        let units = reply.text.encode_utf16().count();
        self.replies.insert(reply.id, Live { text: reply.text, units, streaming: reply.streaming });
        Ok(())
    }
}

/// Each subscription owns its base. Fold updates on the feed thread even if
/// the window is busy, and let the next draw consume just the newest text.
#[derive(Default)]
pub(crate) struct LiveReplies(Mutex<Latest>);

impl LiveReplies {
    pub(crate) fn reset(&self) { *self.0.lock().unwrap() = Latest::default(); }

    /// A missing base requires a new subscription. Never splice a suffix onto
    /// different text or let the next update conceal the gap.
    pub(crate) fn receive(&self, data: &str) -> Result<bool, ()> {
        match serde_json::from_str::<Frame>(data).map_err(|_| ())? {
            Frame::Snapshot { replies } => {
                let mut latest = Latest::default();
                for reply in replies.into_iter().rev().take(CAP) { latest.insert(reply)?; }
                latest.last_frame = Some(Instant::now());
                *self.0.lock().unwrap() = latest;
            }
            Frame::Reply { reply } => {
                let mut latest = self.0.lock().unwrap();
                latest.insert(reply)?;
                latest.last_frame = Some(Instant::now());
            }
            Frame::Append { id, base, text } => {
                let units = text.encode_utf16().count();
                let mut latest = self.0.lock().unwrap();
                if latest.bytes + text.len() > MAX_TEXT_BYTES { return Err(()); }
                let live = latest.replies.get_mut(&id).ok_or(())?;
                if !live.streaming || live.units != base { return Err(()); }
                live.units += units;
                live.text.push_str(&text);
                latest.bytes += text.len();
                latest.last_frame = Some(Instant::now());
            }
            Frame::Other => return Ok(false),
        }
        Ok(true)
    }

    pub(crate) fn flowing(&self) -> bool {
        let latest = self.0.lock().unwrap();
        latest.last_frame.is_some_and(|at| at.elapsed() < FLOWING)
            && latest.replies.values().any(|live| live.streaming)
    }

    /// History decides visibility and completion. An older stream may have
    /// more text than the final answer after a correction or interruption.
    pub(crate) fn overlay(&self, messages: &mut [Message]) -> bool {
        let latest = self.0.lock().unwrap();
        let mut changed = false;
        for message in messages.iter_mut().rev().take(12) {
            if !message.streaming || message.role != "assistant" { continue; }
            let Some(id) = message.id.as_deref() else { continue };
            let Some(live) = latest.replies.get(id) else { continue };
            if let Some(extra) = live.text.strip_prefix(&message.text)
                && (!extra.is_empty() || !live.streaming)
            {
                message.text.push_str(extra);
                message.streaming = live.streaming;
                changed = true;
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(text: &str, streaming: bool) -> Message {
        serde_json::from_value(serde_json::json!({"role":"assistant","id":"r","text":text,"streaming":streaming})).unwrap()
    }

    #[test]
    fn appends_extend_a_shown_reply_without_a_refetch() {
        let live = LiveReplies::default();
        live.receive(r#"{"type":"reply","reply":{"id":"r","runId":"x","workId":null,"text":"Héllo","streaming":true,"createdAt":""}}"#).unwrap();
        live.receive(r#"{"type":"append","id":"r","base":5,"text":" there"}"#).unwrap();
        let mut messages = vec![message("Hé", true)];
        assert!(live.overlay(&mut messages));
        assert_eq!(messages[0].text, "Héllo there");
        assert!(live.flowing());
    }

    #[test]
    fn a_misaligned_append_waits_for_history() {
        let live = LiveReplies::default();
        live.receive(r#"{"type":"reply","reply":{"id":"r","text":"Hello","streaming":true}}"#).unwrap();
        assert!(live.receive(r#"{"type":"append","id":"r","base":9,"text":" lost"}"#).is_err());
        live.reset();
        let mut messages = vec![message("Hello", true)];
        assert!(!live.overlay(&mut messages));
        assert!(!live.flowing());
    }

    #[test]
    fn live_text_never_adds_or_rewrites_replies() {
        let live = LiveReplies::default();
        live.receive(r#"{"type":"reply","reply":{"id":"r","text":"Different","streaming":true}}"#).unwrap();
        let mut messages = vec![message("Corrected text", false)];
        assert!(!live.overlay(&mut messages));
        assert_eq!(messages[0].text, "Corrected text");
        let mut none: Vec<Message> = Vec::new();
        assert!(!live.overlay(&mut none));
    }

    #[test]
    fn an_older_stream_cannot_reopen_a_shorter_final_answer() {
        let live = LiveReplies::default();
        live.receive(r#"{"type":"reply","reply":{"id":"r","text":"Done. Discarded.","streaming":true}}"#).unwrap();
        let mut messages = vec![message("Done.", false)];
        assert!(!live.overlay(&mut messages));
        assert!(!messages[0].streaming);
        assert_eq!(messages[0].text, "Done.");
    }

    #[test]
    fn a_finished_reply_settles_the_matching_stream_once() {
        let live = LiveReplies::default();
        live.receive(r#"{"type":"reply","reply":{"id":"r","text":"Done.","streaming":false}}"#).unwrap();
        let mut messages = vec![message("Done.", true)];
        assert!(live.overlay(&mut messages));
        assert!(!messages[0].streaming);
        assert!(!live.overlay(&mut messages));
        assert!(!live.flowing());
    }
}
