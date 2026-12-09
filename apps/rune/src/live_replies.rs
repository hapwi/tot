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
use std::time::{Duration, Instant};

/// Keep only this many replies; the host only streams the current turn's.
const CAP: usize = 64;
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
pub(crate) struct LiveReplies {
    replies: HashMap<String, Live>,
    last_frame: Option<Instant>,
}

impl LiveReplies {
    /// Applies frames in order. An append that doesn't follow the text it was built on is
    /// dropped with its reply; the next `reply` frame or history read restores it.
    pub(crate) fn apply(&mut self, frames: Vec<String>) {
        for frame in frames {
            let Ok(frame) = serde_json::from_str::<Frame>(&frame) else { continue };
            self.last_frame = Some(Instant::now());
            match frame {
                Frame::Snapshot { replies } => {
                    self.replies.clear();
                    for reply in replies { self.insert(reply); }
                }
                Frame::Reply { reply } => self.insert(reply),
                Frame::Append { id, base, text } => {
                    let Some(live) = self.replies.get_mut(&id) else { continue };
                    if live.units != base {
                        self.replies.remove(&id);
                        continue;
                    }
                    live.units += text.encode_utf16().count();
                    live.text.push_str(&text);
                }
                Frame::Other => {}
            }
        }
        if self.replies.len() > CAP {
            let stale: Vec<_> = self.replies.iter().filter(|(_, live)| !live.streaming)
                .map(|(id, _)| id.clone()).collect();
            for id in stale { self.replies.remove(&id); }
        }
    }

    fn insert(&mut self, reply: Reply) {
        let units = reply.text.encode_utf16().count();
        self.replies.insert(reply.id, Live { text: reply.text, units, streaming: reply.streaming });
    }

    /// A reply is streaming and frames are arriving, so history refetches can slow down.
    pub(crate) fn flowing(&self) -> bool {
        self.last_frame.is_some_and(|at| at.elapsed() < FLOWING) && self.replies.values().any(|live| live.streaming)
    }

    pub(crate) fn is_empty(&self) -> bool { self.replies.is_empty() }

    /// Extends shown replies with live text that continues them. Returns whether any changed.
    pub(crate) fn overlay(&mut self, messages: &mut [Message]) -> bool {
        let mut changed = false;
        for message in messages.iter_mut().rev().take(12) {
            let Some(id) = message.id.as_deref() else { continue };
            let Some(live) = self.replies.get(id) else { continue };
            if live.text.len() > message.text.len() && live.text.starts_with(&message.text) {
                message.text.clone_from(&live.text);
                message.streaming = live.streaming;
                changed = true;
            } else if live.text == message.text {
                if message.streaming && !live.streaming {
                    message.streaming = false;
                    changed = true;
                }
                if !message.streaming {
                    // History caught up with the finished reply.
                    self.replies.remove(id);
                }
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
        let mut live = LiveReplies::default();
        live.apply(vec![
            r#"{"type":"reply","reply":{"id":"r","runId":"x","workId":null,"text":"Héllo","streaming":true,"createdAt":""}}"#.into(),
            r#"{"type":"append","id":"r","base":5,"text":" there"}"#.into(),
        ]);
        let mut messages = vec![message("Hé", true)];
        assert!(live.overlay(&mut messages));
        assert_eq!(messages[0].text, "Héllo there");
        assert!(live.flowing());
    }

    #[test]
    fn a_misaligned_append_waits_for_history() {
        let mut live = LiveReplies::default();
        live.apply(vec![
            r#"{"type":"reply","reply":{"id":"r","text":"Hello","streaming":true}}"#.into(),
            r#"{"type":"append","id":"r","base":9,"text":" lost"}"#.into(),
        ]);
        let mut messages = vec![message("Hello", true)];
        assert!(!live.overlay(&mut messages));
        assert!(live.is_empty());
    }

    #[test]
    fn live_text_never_adds_or_rewrites_replies() {
        let mut live = LiveReplies::default();
        live.apply(vec![r#"{"type":"reply","reply":{"id":"r","text":"Different","streaming":true}}"#.into()]);
        let mut messages = vec![message("Corrected text", false)];
        assert!(!live.overlay(&mut messages));
        assert_eq!(messages[0].text, "Corrected text");
        let mut none: Vec<Message> = Vec::new();
        assert!(!live.overlay(&mut none));
    }

    #[test]
    fn a_finished_reply_is_released_once_history_matches() {
        let mut live = LiveReplies::default();
        live.apply(vec![r#"{"type":"reply","reply":{"id":"r","text":"Done.","streaming":false}}"#.into()]);
        let mut messages = vec![message("Done.", true)];
        assert!(live.overlay(&mut messages));
        assert!(!messages[0].streaming);
        assert!(live.is_empty());
    }
}
