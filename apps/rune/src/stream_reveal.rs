//! Paces streamed reply text so it flows at a steady speed instead of landing in fetch-sized
//! chunks.
//!
//! Text reaches the app in uneven batches: a pushed thread page every few hundred
//! milliseconds, or a refetched history after a change ping. Each reply that is still
//! streaming keeps a reveal cursor. Every frame, the cursor moves toward the text that has
//! arrived at the speed text is arriving, keeping a small buffer of about two thirds of a batch
//! interval so it stays just behind the newest text without stopping between batches. The cursor never passes text that has arrived. It stops on word
//! boundaries and holds back a bare list, heading, quote or fence marker, or an unfinished
//! table row, so a new block never mounts half-formed. When a reply finishes, whatever is
//! still held back flows in over a few frames, so the reply settles as soon as it arrives.
//!
//! Adapted from OpenCode Rune's Adaptive Drip (`crates/session-view/src/line_reveal.rs`,
//! MIT, Copyright (c) 2026 Anomaly). Tot's version keys reveals by message, tolerates the
//! slower refetch cadence and scales its drain to the backlog.

use std::collections::{HashMap, HashSet, VecDeque};
use std::time::Duration;

/// One display frame at 60 Hz: how often a moving reveal asks for the next frame.
const FRAME: f64 = 1.0 / 60.0;
/// The reveal keeps this share of one batch interval in hand, within these bounds (seconds), so
/// it stays just behind the newest text without catching up and pausing between batches.
const BUFFER_SHARE: f64 = 0.65;
const BUFFER_MIN: f64 = 0.025;
const BUFFER_MAX: f64 = 0.14;
/// The slowest a reveal moves while it is behind, in bytes per second.
const RATE_FLOOR: f64 = 18.0;
/// A message posted whole flows in over about this long at most, as if it streamed.
const WHOLE_LAG_MAX: f64 = 0.6;
/// How quickly the reveal speeds up and slows down toward its target speed (seconds).
const SPEED_UP: f64 = 0.065;
const SLOW_DOWN: f64 = 0.14;
/// How long a finished reply's held-back text takes to flow in: a few frames, never a wait.
const DRAIN: f64 = 0.09;
/// After a frame gap this long (a blocked main thread, a hidden window), held text shows at once
/// instead of racing to catch up.
const STALL: f64 = 0.25;
/// A live reply first seen with at most this much text reveals from its start; a longer one
/// already has a screenful waiting and shows at once.
const FIRST_SIGHT: usize = 256;
/// Replies remembered as already shown, so revisiting a page never replays them.
const SEEN_CAP: usize = 1024;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Phase {
    Streaming,
    Draining { start: f64, from: usize, length: f64 },
}

#[derive(Clone, Debug)]
struct Reveal {
    phase: Phase,
    cursor: f64,
    rate: f64,
    /// Smoothed speed text arrives at, in bytes per second.
    arrival_rate: f64,
    arrived: usize,
    last_arrival: f64,
    gap: f64,
    last_tick: f64,
    shown: usize,
    /// Arrived whole (a posted message): it flows in at reading speed as if it streamed.
    whole: bool,
}

impl Reveal {
    fn new(text: &str, fresh: bool, whole: bool, now: f64) -> Self {
        let start = match (fresh, whole) {
            // A posted message reads in from near its end, as if it streamed.
            (_, true) => text.len().saturating_sub(320),
            (true, false) if text.len() <= FIRST_SIGHT => 0,
            _ => text.len(),
        };
        let start = snap(text, start);
        Self {
            phase: Phase::Streaming,
            cursor: start as f64,
            rate: 120.0,
            arrival_rate: 120.0,
            arrived: text.len(),
            last_arrival: now,
            gap: 0.25,
            last_tick: now,
            shown: start,
            whole: false,
        }
    }

    fn behind(&self) -> bool { self.shown < self.arrived }

    /// Moves the reveal toward `text`. Returns whether the shown length changed.
    fn step(&mut self, text: &str, live: bool, now: f64) -> bool {
        let len = text.len();
        let before = self.shown;
        let live = live || self.whole && self.behind();
        let was_behind = self.behind() || self.cursor < self.arrived as f64;
        let stalled = was_behind && now - self.last_tick > STALL;
        if len < self.arrived || stalled || !text.is_char_boundary(self.shown.min(len)) {
            self.cursor = len as f64;
            self.shown = len;
            self.arrived = len;
            self.last_arrival = now;
            self.last_tick = now;
            return self.shown != before;
        }
        if len > self.arrived {
            let gap = (now - self.last_arrival).clamp(0.016, 0.35);
            let burst = ((len - self.arrived) as f64 / gap).clamp(24.0, 2400.0);
            self.arrival_rate += (burst - self.arrival_rate) * (1.0 - (-gap / 0.28).exp());
            self.gap = self.gap * 0.65 + gap * 0.35;
            self.last_arrival = now;
            self.arrived = len;
        }
        self.phase = match (self.phase, live) {
            (_, true) => Phase::Streaming,
            (Phase::Streaming, false) => {
                let backlog = len.saturating_sub(self.shown);
                // The last batch often carries a paragraph or a whole table: it flows in over
                // a few frames rather than jumping, without holding arrived text back.
                Phase::Draining { start: now, from: self.shown, length: if backlog > 0 { DRAIN } else { FRAME } }
            }
            (draining, false) => draining,
        };
        // A caught-up reveal sleeps between batches; it resumes one frame's step, not the pause.
        let dt = if was_behind { (now - self.last_tick).clamp(0.0, 0.1) } else { FRAME };
        self.last_tick = now;
        let target = match self.phase {
            Phase::Streaming => {
                let backlog = (len as f64 - self.cursor).max(0.0);
                if backlog > 0.0 {
                    // A late batch means the stream slowed: let the expected speed fall with it.
                    if now - self.last_arrival > self.gap * 1.25 {
                        self.arrival_rate = (self.arrival_rate * (-dt / 0.45).exp()).max(24.0);
                    }
                    // Flow at the arrival speed, faster while more than the buffer is waiting,
                    // slower as the buffer empties.
                    let settle = (self.gap * 1.45).clamp(0.075, 0.26);
                    let buffer = self.arrival_rate * (self.gap * BUFFER_SHARE).clamp(BUFFER_MIN, BUFFER_MAX);
                    let wanted = if self.whole {
                        (backlog / (self.gap * 1.15).clamp(0.055, WHOLE_LAG_MAX)).max(60.0)
                    } else if backlog >= buffer {
                        self.arrival_rate + (backlog - buffer) / settle
                    } else {
                        (self.arrival_rate * backlog / buffer.max(8.0)).max(backlog / settle).max(RATE_FLOOR)
                    };
                    let ease = if wanted > self.rate { SPEED_UP } else { SLOW_DOWN };
                    self.rate += (wanted - self.rate) * (1.0 - (-dt / ease).exp());
                    self.cursor = (self.cursor + self.rate * dt).min(len as f64);
                }
                self.cursor.floor() as usize
            }
            Phase::Draining { start, from, length } => {
                let done = ((now - start) / length).clamp(0.0, 1.0);
                let at = from as f64 + len.saturating_sub(from) as f64 * done;
                self.cursor = at.max(self.cursor).min(len as f64);
                if done >= 1.0 { len } else { self.cursor.floor() as usize }
            }
        };
        let finishing = matches!(self.phase, Phase::Draining { .. }) && target >= len;
        self.shown = if finishing { len } else { snap(text, target).max(self.shown.min(len)) };
        self.shown != before
    }

    fn done(&self, live: bool) -> bool { (!live || self.whole) && !self.behind() }
}

/// The reveal state for the conversation on screen.
#[derive(Default)]
pub(crate) struct StreamReveal {
    scope: Option<String>,
    reveals: HashMap<String, Reveal>,
    seen: HashSet<String>,
    seen_order: VecDeque<String>,
    arriving: HashSet<String>,
}

/// One reply the pacer looks at: its row key, its text so far, and whether more is coming.
pub(crate) struct Part<'a> {
    pub key: &'a str,
    pub text: &'a str,
    pub live: bool,
}

impl StreamReveal {
    /// How many bytes of the reply keyed `key` show now, while it is being paced.
    pub(crate) fn shown(&self, key: &str) -> Option<usize> {
        self.reveals.get(key).map(|reveal| reveal.shown)
    }

    /// True while any reply is still flowing in.
    #[cfg(test)]
    pub(crate) fn active(&self) -> bool { !self.reveals.is_empty() }

    /// Advances every pacing reply in `scope`. `parts` are the conversation's replies, newest
    /// last; only the trailing ones that are live or already pacing matter. With `motion` off
    /// or a new scope, text shows at once. Returns whether anything visible changed and when
    /// the next frame is needed.
    pub(crate) fn poll<'a>(
        &mut self,
        scope: Option<&str>,
        parts: impl IntoIterator<Item = Part<'a>>,
        motion: bool,
        now: f64,
    ) -> (bool, Option<Duration>) {
        if self.scope.as_deref() != scope || !motion || scope.is_none() {
            let changed = !self.reveals.is_empty();
            for key in std::mem::take(&mut self.reveals).into_keys() { self.mark_seen(key); }
            self.arriving.clear();
            self.scope = scope.map(str::to_owned);
            // Everything on screen when a conversation opens, or with motion off, is shown.
            for part in parts { self.mark_seen(part.key); }
            return (changed, None);
        }
        let mut changed = false;
        let mut live = HashMap::new();
        for part in parts {
            if let Some(reveal) = self.reveals.get_mut(part.key) {
                live.insert(part.key, part.live);
                changed |= reveal.step(part.text, part.live, now);
                continue;
            }
            if part.text.trim().is_empty() { continue; }
            let whole = self.arriving.remove(part.key);
            if !part.live && !whole {
                self.mark_seen(part.key);
                continue;
            }
            // A reply already on screen keeps what it shows and paces only what comes next.
            let mut reveal = Reveal::new(part.text, !self.seen.contains(part.key), whole, now);
            if whole {
                reveal.whole = true;
                reveal.gap = (part.text.len() as f64 / 900.0).clamp(0.2, WHOLE_LAG_MAX / 1.15);
            }
            reveal.step(part.text, part.live, now);
            changed = true;
            live.insert(part.key, part.live);
            self.reveals.insert(part.key.to_owned(), reveal);
        }
        let finished: Vec<String> = self.reveals.iter()
            .filter(|(key, reveal)| live.get(key.as_str()).is_none_or(|live| reveal.done(*live)))
            .map(|(key, _)| key.clone()).collect();
        for key in finished {
            self.reveals.remove(&key);
            self.mark_seen(key);
            changed = true;
        }
        let wake = self.reveals.values().any(|reveal| reveal.behind() || matches!(reveal.phase, Phase::Draining { .. }))
            .then(|| Duration::from_secs_f64(FRAME));
        (changed, wake)
    }

    /// A message that arrives whole (a group chat post) flows in at reading speed, as if it
    /// streamed, the next time the conversation is polled.
    pub(crate) fn arrive_whole(&mut self, key: &str) {
        if !self.seen.contains(key) && !self.reveals.contains_key(key) { self.arriving.insert(key.to_owned()); }
    }

    fn mark_seen(&mut self, key: impl AsRef<str> + Into<String>) {
        if self.seen.contains(key.as_ref()) { return; }
        let key = key.into();
        self.seen.insert(key.clone());
        self.seen_order.push_back(key);
        if self.seen_order.len() > SEEN_CAP && let Some(oldest) = self.seen_order.pop_front() {
            self.seen.remove(&oldest);
        }
    }
}

/// Moves `n` back to a clean stop: a character boundary, then the end of the last word when it
/// is close, and never just after a bare block marker or inside an unfinished table row.
fn snap(text: &str, mut n: usize) -> usize {
    if n >= text.len() { return text.len(); }
    while n > 0 && !text.is_char_boundary(n) { n -= 1; }
    let bytes = text.as_bytes();
    let mut word = n;
    while word > 0 && n - word < 16 {
        if b" \n\t.,!?;:)]".contains(&bytes[word - 1]) { break; }
        word -= 1;
    }
    if word > 0 && n - word < 16 && text.is_char_boundary(word) { n = word; }
    loop {
        let trimmed = text[..n].trim_end_matches([' ', '\t']);
        let start = trimmed.rfind('\n').map_or(0, |i| i + 1);
        let line = trimmed[start..].trim();
        // Rows reveal one at a time: only the row being cut is held back, and a header row
        // waits for its separator and first row so it never shows as a line of pipes.
        let complete = text[trimmed.len()..].trim_start_matches([' ', '\t']).starts_with('\n');
        let row = line.starts_with('|') && line.len() < 280;
        let above = text[..start.saturating_sub(1)].rsplit('\n').next().unwrap_or("").trim();
        let held_row = row && (!complete || !above.starts_with('|'));
        if start > 0 && (bare_block_marker(line) || held_row) {
            n = start - 1;
            continue;
        }
        if start == 0 && (bare_block_marker(line) && !line.is_empty() || row) { return 0; }
        break;
    }
    n
}

fn bare_block_marker(line: &str) -> bool {
    if line.is_empty() || line.bytes().all(|b| b == b'#') { return true; }
    if matches!(line, "-" | "*" | "+" | ">" | "|" | "---" | "***" | "___") { return true; }
    let number = line.strip_suffix('.').or_else(|| line.strip_suffix(')')).unwrap_or(line);
    if !number.is_empty() && number.len() <= 4 && number.bytes().all(|b| b.is_ascii_digit()) { return true; }
    if line.starts_with('|') && line.bytes().all(|b| matches!(b, b'|' | b'-' | b':' | b' ')) { return true; }
    (line.starts_with("```") || line.starts_with("~~~")) && !line.contains(' ')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(reveal: &mut StreamReveal, text: &str, live: bool, now: f64) -> Option<usize> {
        reveal.poll(Some("chat"), [Part { key: "a", text, live }], true, now);
        reveal.shown("a")
    }

    #[test]
    fn a_reply_flows_in_over_frames_and_never_passes_arrived_text() {
        let mut reveal = StreamReveal::default();
        reveal.poll(Some("chat"), [], true, 0.0);
        let text = "Hello there, this is a reply that streams in over a few frames.";
        let first = step(&mut reveal, text, true, 0.0).unwrap();
        assert!(first < text.len());
        let mut last = first;
        let mut now = 0.0;
        while let Some(shown) = step(&mut reveal, text, true, now) {
            assert!(shown >= last && shown <= text.len());
            last = shown;
            now += FRAME;
            if now > 2.0 { break; }
        }
        assert_eq!(last, text.len());
    }

    #[test]
    fn a_steady_stream_stays_close_behind_without_pausing() {
        let mut reveal = StreamReveal::default();
        reveal.poll(Some("chat"), [], true, 0.0);
        let word = "flowing ";
        let (mut text, mut now, mut worst, mut pauses, mut last) = (String::new(), 0.0, 0usize, 0, 0usize);
        // 120 bytes every 150 ms, like a pushed thread page during a fast reply.
        for frame in 0..300 {
            if frame % 9 == 0 { for _ in 0..15 { text.push_str(word); } }
            let shown = step(&mut reveal, &text, true, now).unwrap_or(text.len());
            if frame > 60 {
                worst = worst.max(text.len() - shown);
                if shown == last && shown < text.len() { pauses += 1; }
            }
            last = shown;
            now += FRAME;
        }
        // The batch that just landed plus a small buffer; the old fixed lag trailed by ~185 bytes.
        assert!(worst <= 150, "the reveal trails by up to {worst} bytes");
        assert!(pauses < 20, "the reveal stalled on {pauses} frames while text was waiting");
    }

    #[test]
    fn a_finished_reply_drains_and_is_never_replayed() {
        let mut reveal = StreamReveal::default();
        reveal.poll(Some("chat"), [], true, 0.0);
        let text = "Short reply.";
        step(&mut reveal, text, true, 0.0);
        let mut now = 0.0;
        while reveal.active() && now < 1.0 {
            now += FRAME;
            step(&mut reveal, text, false, now);
        }
        assert!(!reveal.active());
        // Seen again while live, it keeps showing in full rather than replaying.
        assert_eq!(step(&mut reveal, text, true, now + 1.0), Some(text.len()));
    }

    #[test]
    fn a_large_final_batch_flows_in_over_a_few_frames() {
        let mut reveal = StreamReveal::default();
        reveal.poll(Some("chat"), [], true, 0.0);
        let full = "word ".repeat(300);
        let streamed = &full[..250];
        let mut now = 0.0;
        while now < 1.0 {
            step(&mut reveal, streamed, true, now);
            now += FRAME;
        }
        let start = step(&mut reveal, &full, false, now).unwrap();
        let at = |reveal: &mut StreamReveal, t: f64| step(reveal, &full, false, t);
        let middle = at(&mut reveal, now + DRAIN / 2.0).unwrap();
        assert!(middle > start && middle < full.len(), "the last batch flows rather than jumps: {middle}");
        let mut t = now + DRAIN / 2.0;
        while at(&mut reveal, t).is_some() && t < now + 2.0 { t += FRAME; }
        assert!(t <= now + DRAIN + 2.0 * FRAME, "arrived text is never held back: {t}");
        assert!(!reveal.active());
    }

    #[test]
    fn a_long_first_chunk_shows_at_once() {
        let mut reveal = StreamReveal::default();
        reveal.poll(Some("chat"), [], true, 0.0);
        let text = "word ".repeat(120);
        assert_eq!(step(&mut reveal, &text, true, 0.0), Some(text.len()), "a screenful already waiting is not replayed");
        let more = format!("{text}and the next words");
        assert!(step(&mut reveal, &more, true, 0.05).unwrap() >= text.len());
    }

    #[test]
    fn opening_a_conversation_shows_its_text_at_once() {
        let mut reveal = StreamReveal::default();
        let (_, wake) = reveal.poll(Some("chat"), [Part { key: "a", text: "Already here", live: true }], true, 0.0);
        assert_eq!(wake, None);
        assert_eq!(reveal.shown("a"), None);
        assert_eq!(step(&mut reveal, "Already here", true, 0.1), Some("Already here".len()));
    }

    #[test]
    fn no_motion_shows_text_at_once() {
        let mut reveal = StreamReveal::default();
        reveal.poll(Some("chat"), [], true, 0.0);
        reveal.poll(Some("chat"), [Part { key: "a", text: "Hi there", live: true }], false, 0.0);
        assert_eq!(reveal.shown("a"), None);
    }

    #[test]
    fn a_whole_message_flows_in_then_settles() {
        let mut reveal = StreamReveal::default();
        reveal.poll(Some("chat"), [], true, 0.0);
        let text = "A posted message that arrives all at once.";
        reveal.arrive_whole("a");
        let first = step(&mut reveal, text, false, 0.0).unwrap();
        assert!(first < text.len());
        let mut now = 0.0;
        while reveal.active() && now < 5.0 {
            now += FRAME;
            step(&mut reveal, text, false, now);
        }
        assert!(!reveal.active());
    }

    #[test]
    fn stops_hold_back_bare_markers_and_open_table_rows() {
        assert_eq!(snap("Intro\n- item", 8), 5);
        assert_eq!(snap("Intro\n| a | b |\n", 12), 5);
        let table = "Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\nDone";
        let cut = |at: &str| snap(table, table.find(at).unwrap());
        assert_eq!(&table[..cut("|---")], "Intro", "a header waits for its separator and first row");
        assert_eq!(&table[..cut("| 3")], "Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |", "finished rows stay shown");
        assert_eq!(&table[..cut(" 4 |")], "Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |", "the row being cut is held");
        assert_eq!(snap("Intro\n1. one", 8), 5);
        assert_eq!(&"Hello wonderful world"[..snap("Hello wonderful world", 12)], "Hello ");
    }
}
