//! Live Voice for the main Tot chat: a microphone in the empty composer starts a call, and a
//! strip above the composer shows the call and its controls on every page until it ends.
use super::{Colors, LABEL, META, glyph, label};
use crate::{Page, State, icons, voice::{METER_BARS, Phase, VoiceCall}};
use rune::{Cursor, Drag, El, Key, col, el, row};

pub(crate) type Call = (VoiceCall, crate::voice::Snapshot);

#[derive(Default)]
pub(crate) struct OverlayPosition {
    position: Option<[f32; 2]>,
    drag_origin: [f32; 2],
}

#[derive(Clone, Copy)]
struct OverlayBounds {
    min: [f32; 2],
    max: [f32; 2],
}

impl OverlayBounds {
    fn clamp(self, [x, y]: [f32; 2]) -> [f32; 2] {
        [x.clamp(self.min[0], self.max[0]), y.clamp(self.min[1], self.max[1])]
    }
}

impl OverlayPosition {
    fn shown(&self, bounds: OverlayBounds) -> [f32; 2] {
        bounds.clamp(self.position.unwrap_or([bounds.max[0], bounds.min[1]]))
    }

    fn drag(&mut self, bounds: OverlayBounds, drag: &Drag) {
        match drag.phase {
            rune::Phase::Down => self.drag_origin = self.shown(bounds),
            _ if drag.cancelled() => self.position = Some(self.drag_origin),
            _ => {
                let [x, y] = self.drag_origin;
                self.position = Some(bounds.clamp([x + drag.dx, y + drag.dy]));
            }
        }
    }

    fn nudge(&mut self, bounds: OverlayBounds, dx: f32, dy: f32) {
        let [x, y] = self.shown(bounds);
        self.position = Some(bounds.clamp([x + dx, y + dy]));
    }
}

/// Voice talks to the main Tot chat, so it starts from there when the draft is empty.
pub(super) fn can_start(s: &State) -> bool {
    s.page == Page::Main
        && s.can_chat
        && s.voice.is_none()
        && s.steer_target().is_none()
        && super::composer_commands::recipient(s).is_none()
}

pub(super) fn start(s: &mut State) {
    if s.voice.is_some() {
        return;
    }
    s.voice_notice = None;
    let call = VoiceCall::start(s.host.clone(), s.wake.clone());
    let snapshot = call.snapshot();
    s.voice = Some((call, snapshot));
}

pub(crate) fn poll(s: &mut State) -> bool {
    let Some((call, shown)) = &mut s.voice else { return false };
    let now = call.snapshot();
    if let Some(reason) = now.ended {
        s.voice = None;
        s.voice_notice = reason;
        return true;
    }
    if now == *shown {
        return false;
    }
    *shown = now;
    true
}

pub(super) fn start_button(c: &Colors) -> El {
    el().size(44., 44.)
        .key("send-button")
        .center()
        .role("button")
        .label("Start voice")
        .help("Start voice")
        .focusable(true)
        .cursor(Cursor::Pointer)
        .child(el().size(30., 30.).center().radius(15.).fill(c.pill).child(glyph(&icons::MIC, 15., c.text)))
        .on_press(start)
}

fn control(c: &Colors, key: &str, name: &str, press: fn(&mut State)) -> El {
    let end = key == "voice-end";
    el().key(key)
        .h(36.)
        .px(10.)
        .center()
        .radius(9.)
        .fill(if end { c.error.alpha(0.15) } else { c.pill })
        .hover_fill(if end { c.error.alpha(0.25) } else { c.hover })
        .role("button")
        .label(name)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .child(label(name, META, if end { c.error } else { c.text }).single_line())
        .on_press(press)
}

fn toggle_mute(s: &mut State) {
    if let Some((call, shown)) = &mut s.voice {
        shown.muted = !shown.muted;
        if shown.muted {
            shown.mic.fill(0);
        }
        call.set_muted(shown.muted);
    }
}

fn interrupt(s: &mut State) {
    if let Some((call, _)) = &s.voice {
        call.interrupt();
    }
}

fn end(s: &mut State) {
    if let Some((call, shown)) = &mut s.voice {
        shown.phase = Phase::Closing;
        call.end();
    }
}

fn strip(c: &Colors) -> El {
    col().key("voice-strip")
        .role("region")
        .label("Live Voice")
        .w_full()
        .px(9.)
        .py(8.)
        .gap(6.)
        .radius(12.)
        .continuous_corners()
        .fill(c.card)
        .border(1., c.edge)
}

fn timer(seconds: u64) -> String {
    if seconds >= 3600 {
        format!("{}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60)
    } else {
        format!("{:02}:{:02}", seconds / 60, seconds % 60)
    }
}

fn waveform(name: &str, levels: &[u8; METER_BARS], color: rune::Color, c: &Colors) -> El {
    let mut bars = row().h(24.).gap(2.).items_center();
    for &level in levels {
        bars = bars.child(el().w(4.).h(3. + f32::from(level) * 0.21).radius(2.)
            .fill(if level == 0 { c.muted.alpha(0.55) } else { color }));
    }
    row().gap(6.).items_center()
        .child(label(name, META, c.secondary).single_line())
        .child(bars)
}

pub(super) fn docked(s: &State, c: &Colors) -> Option<El> {
    panel(s, c, None).map(|panel| col().key("voice-docked").w_full().py(4.).child(panel))
}

pub(super) fn overlay(
    s: &State, c: &Colors, (win_width, win_height): (f32, f32), [top, right, bottom, left]: [f32; 4],
) -> Option<El> {
    let width = 232_f32.min((win_width - left - right - 16.).max(0.));
    let height = match &s.voice {
        Some((_, shown)) => {
            let connected = shown.elapsed_seconds.is_some() && shown.phase != Phase::Closing;
            (if connected { 120. } else { 92. })
                + if shown.caption.is_some() { 38. } else { 0. }
                + if shown.notice.is_some() { 56. } else { 0. }
        }
        None => 128.,
    };
    let min = [left + 8., top + 8.];
    let max = [(win_width - right - width - 8.).max(min[0]), (win_height - bottom - height - 8.).max(min[1])];
    let bounds = OverlayBounds { min, max };
    let [x, y] = s.voice_overlay.shown(bounds);
    panel(s, c, Some(bounds)).map(|panel| {
        col().key("voice-overlay").w(width).absolute(x, y).child(panel)
            .on_layout(|s: &mut State, rect| s.browser.voice_overlay(Some(rect)))
            .on_background_press(|_: &mut State| {})
    })
}

fn title(c: &Colors, status: El, elapsed: Option<u64>, bounds: Option<OverlayBounds>) -> El {
    let mut header = row().key("voice-header").w_full().min_h(20.).gap(6.).items_center()
        .child(status)
        .child(label("Live Voice", LABEL, c.text).grow(1.).min_w(0.).single_line());
    if let Some(seconds) = elapsed {
        header = header.child(label(&timer(seconds), LABEL, c.text).single_line());
    }
    if let Some(bounds) = bounds {
        header = header
            .role("button")
            .label(if let Some(seconds) = elapsed { format!("Move Live Voice, {}", timer(seconds)) } else { "Move Live Voice".into() })
            .help("Drag to move, or use the arrow keys")
            .focusable(true)
            .cursor(Cursor::Grab)
            .on_drag(move |s: &mut State, drag, _| s.voice_overlay.drag(bounds, drag))
            .on_key(move |s: &mut State, ev, _| {
                let step = if ev.mods.shift { 64. } else { 16. };
                let (dx, dy) = match ev.key {
                    Key::Left => (-step, 0.),
                    Key::Right => (step, 0.),
                    Key::Up => (0., -step),
                    Key::Down => (0., step),
                    _ => return false,
                };
                s.voice_overlay.nudge(bounds, dx, dy);
                true
            })
            .child(label("⠿", META, c.muted).single_line());
    }
    header
}

fn panel(s: &State, c: &Colors, bounds: Option<OverlayBounds>) -> Option<El> {
    let Some((_, shown)) = &s.voice else {
        let notice = s.voice_notice.as_deref()?;
        return Some(strip(c)
            .child(title(c, el().size(8., 8.).radius(4.).fill(c.error), None, bounds))
            .child(label(notice, META, c.error).role("alert").w_full().wrap_anywhere().max_lines(4))
            .child(row().gap(6.)
                .child(control(c, "voice-retry", "Try again", start))
                .child(control(c, "voice-dismiss", "Dismiss", |s| s.voice_notice = None))));
    };
    let dot = match shown.phase {
        Phase::Speaking => c.accent,
        Phase::Hearing => c.working,
        Phase::NeedsInput => c.waiting,
        Phase::Connecting | Phase::Closing => c.muted,
        Phase::Listening if shown.muted => c.muted,
        Phase::Listening | Phase::Thinking => c.text,
    };
    let header = title(c, el().size(8., 8.).radius(4.).fill(dot), shown.elapsed_seconds, bounds);
    let status = label(shown.phase.label(shown.muted), META, c.secondary)
        .role("status").w_full().min_w(0.).wrap_anywhere().max_lines(2);
    let closing = shown.phase == Phase::Closing;
    let mut controls = row().gap(6.).items_center();
    if shown.phase == Phase::Speaking {
        controls = controls.child(control(c, "voice-interrupt", "Interrupt", interrupt));
    }
    if !closing && shown.elapsed_seconds.is_some() {
        controls = controls.child(control(c, "voice-mute", if shown.muted { "Unmute" } else { "Mute" }, toggle_mute));
    }
    if !closing {
        controls = controls.child(control(c, "voice-end", "End call", end));
    }
    let mut body = strip(c).child(header).child(status);
    if shown.elapsed_seconds.is_some() && !closing {
        body = body.child(row().w_full().gap(12.).items_center()
            .child(waveform("You", &shown.mic, c.text, c))
            .child(waveform("Tot", &shown.speaker, c.accent, c)));
    }
    if let Some((tot, words)) = &shown.caption {
        let tail: String = words.chars().rev().take(160).collect::<Vec<_>>().into_iter().rev().collect();
        body = body.child(label(&format!("{} {tail}", if *tot { "Tot:" } else { "You:" }), META, c.secondary)
            .w_full().wrap_anywhere().max_lines(2));
    }
    if let Some(notice) = &shown.notice {
        body = body.child(label(notice, META, c.waiting).role("alert").w_full().wrap_anywhere().max_lines(3));
    }
    Some(body.child(controls))
}

#[cfg(test)]
mod tests {
    use super::timer;

    #[test]
    fn connected_clock_displays_minutes_and_hours() {
        assert_eq!(timer(0), "00:00");
        assert_eq!(timer(65), "01:05");
        assert_eq!(timer(3665), "1:01:05");
    }
}
