//! Live Voice for the main Tot chat: a microphone in the empty composer starts a call, and a
//! strip above the composer shows the call and its controls on every page until it ends.
use super::{Colors, LABEL, META, glyph, label};
use crate::{Page, State, icons, voice::{Phase, VoiceCall}};
use rune::{Cursor, El, col, el, row};

pub(crate) type Call = (VoiceCall, crate::voice::Snapshot);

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
    el().key(key)
        .h(28.)
        .px(12.)
        .center()
        .radius(14.)
        .fill(c.pill)
        .hover_fill(c.hover)
        .role("button")
        .label(name)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .child(label(name, META, c.text).single_line())
        .on_press(press)
}

fn toggle_mute(s: &mut State) {
    if let Some((call, shown)) = &mut s.voice {
        shown.muted = !shown.muted;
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

fn strip(c: &Colors, width: f32) -> El {
    row().key("voice-strip")
        .role("region")
        .label("Voice")
        .w(width)
        .px(12.)
        .py(8.)
        .gap(10.)
        .items_center()
        .radius(12.)
        .continuous_corners()
        .fill(c.card)
        .border(1., c.edge)
}

pub(super) fn view(s: &State, c: &Colors, width: f32) -> Option<El> {
    let Some((_, shown)) = &s.voice else {
        let notice = s.voice_notice.as_deref()?;
        return Some(strip(c, width)
            .child(label(notice, META, c.secondary).grow(1.).min_w(0.).wrap_anywhere().max_lines(3))
            .child(control(c, "voice-retry", "Try again", start))
            .child(control(c, "voice-dismiss", "Dismiss", |s| s.voice_notice = None)));
    };
    let dot = match shown.phase {
        Phase::Speaking => c.accent,
        Phase::Hearing => c.working,
        Phase::NeedsInput => c.waiting,
        Phase::Connecting | Phase::Closing => c.muted,
        Phase::Listening if shown.muted => c.muted,
        Phase::Listening | Phase::Thinking => c.text,
    };
    let mut detail = col().grow(1.).min_w(0.).gap(2.)
        .child(label(shown.phase.label(shown.muted), LABEL, c.text).single_line().role("status"));
    if let Some((tot, words)) = &shown.caption {
        let tail: String = words.chars().rev().take(160).collect::<Vec<_>>().into_iter().rev().collect();
        detail = detail.child(label(&format!("{} {tail}", if *tot { "Tot:" } else { "You:" }), META, c.secondary)
            .w_full().wrap_anywhere().max_lines(2));
    }
    if let Some(notice) = &shown.notice {
        detail = detail.child(label(notice, META, c.waiting).w_full().wrap_anywhere().max_lines(2));
    }
    let closing = shown.phase == Phase::Closing;
    let mut strip = strip(c, width)
        .child(el().size(8., 8.).radius(4.).fill(dot))
        .child(detail);
    if shown.phase == Phase::Speaking {
        strip = strip.child(control(c, "voice-interrupt", "Interrupt", interrupt));
    }
    if !closing && shown.phase != Phase::Connecting {
        strip = strip.child(control(c, "voice-mute", if shown.muted { "Unmute" } else { "Mute" }, toggle_mute));
    }
    if !closing {
        strip = strip.child(control(c, "voice-end", "End", end));
    }
    Some(strip)
}
