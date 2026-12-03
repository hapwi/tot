//! Live Voice for the main Tot chat: a microphone in the empty composer starts a call, and an
//! inset call panel stays docked in the sidebar (or floats as a movable overlay when hidden).
use super::{Colors, LABEL, META, glyph, label, well};
use crate::{Page, State, icons, voice::{METER_BARS, Phase, Snapshot, VoiceCall}};
use rune::{Color, Cursor, Drag, El, Icon, Key, TextStyle, col, el, row};

const TIMER: TextStyle = TextStyle::new(11.5, 500.).lh(16.).mono();

pub(crate) type Call = (VoiceCall, Snapshot);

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

#[derive(Clone, Copy)]
enum ControlTone {
    Well,
    Muted,
    Danger,
}

struct HeaderSpec {
    icon: &'static Icon,
    icon_color: Color,
    title: &'static str,
    title_color: Color,
    tooltip: Option<&'static str>,
}

fn call_header_spec(shown: &Snapshot, c: &Colors) -> HeaderSpec {
    let label = shown.phase.label(shown.muted);
    match shown.phase {
        Phase::Connecting | Phase::Closing => HeaderSpec {
            icon: &icons::VOICE_SIGNAL,
            icon_color: c.muted,
            title: label,
            title_color: c.secondary,
            tooltip: None,
        },
        Phase::Listening if shown.muted => HeaderSpec {
            icon: &icons::MIC_OFF,
            icon_color: c.muted,
            title: label,
            title_color: c.secondary,
            tooltip: None,
        },
        Phase::Listening | Phase::Hearing => HeaderSpec {
            icon: &icons::VOICE_SIGNAL,
            icon_color: c.working,
            title: label,
            title_color: c.working,
            tooltip: None,
        },
        Phase::Thinking => HeaderSpec {
            icon: &icons::VOICE_SIGNAL,
            icon_color: c.working,
            title: label,
            title_color: c.text,
            tooltip: None,
        },
        Phase::Speaking => HeaderSpec {
            icon: &icons::VOICE_SIGNAL,
            icon_color: c.accent,
            title: label,
            title_color: c.accent,
            tooltip: None,
        },
        Phase::NeedsInput => HeaderSpec {
            icon: &icons::STATUS_WAITING,
            icon_color: c.waiting,
            title: "Needs input",
            title_color: c.waiting,
            tooltip: Some(label),
        },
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
    if can_start(s) {
        call_main(s);
    }
}

/// The sidebar's Tot chat row calls the main chat from any page, without opening it.
pub(super) fn can_call_main(s: &State) -> bool {
    s.can_chat && s.voice.is_none()
}

fn call_main(s: &mut State) {
    if !can_call_main(s) {
        return;
    }
    s.voice_notice = None;
    // Tests never open the microphone or the host's voice socket.
    #[cfg(not(test))]
    let call = VoiceCall::start(s.host.clone(), s.wake.clone());
    #[cfg(test)]
    let call = VoiceCall::connecting_fixture();
    let snapshot = call.snapshot();
    s.voice = Some((call, snapshot));
}

/// A phone in the Tot chat row, shown while the row is hovered or focused.
pub(super) fn sidebar_call_button(s: &State, c: &Colors) -> Option<El> {
    can_call_main(s).then(|| {
        el().key("main-call")
            .size(24., 24.)
            .center()
            .radius(6.)
            .role("button")
            .label("Start voice call with Tot")
            .help("Start voice call")
            .focusable(true)
            .cursor(Cursor::Pointer)
            .hover_alone()
            .hover_fill(c.well_hover)
            .group_opacity(0., 1.)
            .child(glyph(&icons::PHONE, 13., c.secondary))
            .on_press(call_main)
    })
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

fn control(
    c: &Colors,
    key: &str,
    visible: &str,
    accessible: &str,
    icon: Option<&'static Icon>,
    tone: ControlTone,
    height: f32,
    press: fn(&mut State),
) -> El {
    let fg = match tone {
        ControlTone::Well => c.text,
        ControlTone::Muted | ControlTone::Danger => c.error,
    };
    let mut inner = row()
        .key(key)
        .h(height)
        .px(9.)
        .gap(5.)
        .items_center()
        .justify_center()
        .role("button")
        .label(accessible)
        .help(accessible)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .on_press(press);
    if let Some(shape) = icon {
        inner = inner.child(glyph(shape, 13., fg));
    }
    inner = inner.child(label(visible, META, fg).single_line());
    match tone {
        ControlTone::Well => well(inner, c, 8.).hover_fill(c.well_hover),
        ControlTone::Muted => inner
            .radius(8.)
            .continuous_corners()
            .fill(c.waiting_bg)
            .border(1., c.error.alpha(if c.dark { 0.38 } else { 0.28 }))
            .hover_fill(c.waiting_bg.mix(c.hover, 0.35)),
        ControlTone::Danger => inner
            .radius(8.)
            .continuous_corners()
            .fill(c.error.alpha(if c.dark { 0.16 } else { 0.10 }))
            .border(1., c.error.alpha(if c.dark { 0.32 } else { 0.24 }))
            .hover_fill(c.error.alpha(if c.dark { 0.26 } else { 0.18 })),
    }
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

fn shell(c: &Colors, floating: bool) -> El {
    let radius = if floating { 12. } else { 11. };
    let node = col()
        .key("voice-strip")
        .role("region")
        .label("Live Voice")
        .w_full()
        .px(10.)
        .py(9.)
        .gap(8.)
        .radius(radius)
        .continuous_corners()
        .fill(c.panel)
        .border_gradient(1., c.edge_top, c.edge);
    if floating {
        node.shadow(6., 20., c.shadow)
    } else {
        node.shadow(1., 3., c.shadow.alpha(if c.dark { 0.48 } else { 0.12 }))
    }
}

fn timer(seconds: u64) -> String {
    if seconds >= 3600 {
        format!("{}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60)
    } else {
        format!("{:02}:{:02}", seconds / 60, seconds % 60)
    }
}

/// One recessed audio-responsive waveform shown only while connected.
/// Speaker playback takes priority per sample so muting zeroes the mic without hiding Tot.
fn waveform(shown: &Snapshot, c: &Colors) -> El {
    let idle_fill = c.muted.alpha(if shown.muted { 0.22 } else { 0.34 });
    let idle_height = if shown.muted { 2. } else { 2.5 };
    let mut bars = well(row().key("voice-waveform"), c, 8.)
        .w_full()
        .h(32.)
        .px(10.)
        .items_center()
        .clip_rounded(8.);
    for i in 0..METER_BARS {
        if i > 0 {
            bars = bars.child(el().grow(1.).min_w(2.));
        }
        let mic = shown.mic[i];
        let speaker = shown.speaker[i];
        let (height, fill) = if speaker > mic && speaker > 0 {
            (3. + f32::from(speaker) * 0.19, c.accent)
        } else if mic > 0 {
            (3. + f32::from(mic) * 0.19, c.working)
        } else {
            (idle_height, idle_fill)
        };
        bars = bars.child(el().w(3.).h(height).radius(1.5).fill(fill));
    }
    bars
}

pub(super) fn docked(s: &State, c: &Colors) -> Option<El> {
    panel(s, c, None).map(|panel| col().key("voice-docked").w_full().pt(8.).child(panel))
}

pub(super) fn overlay(
    s: &State, c: &Colors, (win_width, win_height): (f32, f32), [top, right, bottom, left]: [f32; 4],
) -> Option<El> {
    let width = 240_f32.min((win_width - left - right - 16.).max(0.));
    let height = match &s.voice {
        Some((_, shown)) => {
            let connected = shown.elapsed_seconds.is_some() && shown.phase != Phase::Closing;
            let base = if shown.phase == Phase::Closing {
                40.
            } else if connected {
                120.
            } else {
                80.
            };
            base
                + if shown.phase == Phase::Speaking { 38. } else { 0. }
                + if shown.caption.is_some() { 38. } else { 0. }
                + if shown.notice.is_some() { 54. } else { 0. }
        }
        None => 126.,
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

fn header(c: &Colors, spec: HeaderSpec, elapsed: Option<u64>, bounds: Option<OverlayBounds>) -> El {
    let mut title_el = label(spec.title, LABEL, spec.title_color)
        .grow(1.)
        .min_w(0.)
        .single_line()
        .role("status");
    if let Some(tip) = spec.tooltip {
        title_el = title_el.help(tip);
    }
    let mut bar = row()
        .key("voice-header")
        .w_full()
        .min_h(20.)
        .gap(6.)
        .items_center()
        .child(glyph(spec.icon, 14., spec.icon_color))
        .child(title_el);
    if let Some(seconds) = elapsed {
        bar = bar.child(label(&timer(seconds), TIMER, c.secondary).single_line());
    }
    if let Some(bounds) = bounds {
        bar = bar
            .role("button")
            .label(if let Some(seconds) = elapsed {
                format!("Move Live Voice, {}", timer(seconds))
            } else {
                "Move Live Voice".into()
            })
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
            .child(glyph(&icons::GRIP, 12., c.muted.alpha(0.7)));
    }
    bar
}

fn panel(s: &State, c: &Colors, bounds: Option<OverlayBounds>) -> Option<El> {
    let floating = bounds.is_some();
    let Some((_, shown)) = &s.voice else {
        let notice = s.voice_notice.as_deref()?;
        let spec = HeaderSpec {
            icon: &icons::STATUS_FAILED,
            icon_color: c.error,
            title: "Live Voice",
            title_color: c.text,
            tooltip: None,
        };
        return Some(
            shell(c, floating)
                .child(header(c, spec, None, bounds))
                .child(label(notice, META, c.error).role("alert").w_full().wrap_anywhere().max_lines(4))
                .child(
                    row()
                        .w_full()
                        .gap(6.)
                        .children(can_start(s).then(|| {
                            control(c, "voice-retry", "Try again", "Try again", None, ControlTone::Well, 32., start).grow(1.)
                        }))
                        .child(control(c, "voice-dismiss", "Dismiss", "Dismiss", None, ControlTone::Well, 32., |s| s.voice_notice = None).grow(1.)),
                ),
        );
    };

    let closing = shown.phase == Phase::Closing;
    let connected = shown.elapsed_seconds.is_some() && !closing;
    let mut body = shell(c, floating).child(header(c, call_header_spec(shown, c), shown.elapsed_seconds, bounds));

    if connected {
        body = body.child(waveform(shown, c));
    }
    if let Some((tot, words)) = &shown.caption {
        let tail: String = words.chars().rev().take(160).collect::<Vec<_>>().into_iter().rev().collect();
        body = body.child(
            label(&format!("{} {tail}", if *tot { "Tot:" } else { "You:" }), META, c.secondary)
                .w_full()
                .wrap_anywhere()
                .max_lines(2),
        );
    }
    if let Some(notice) = &shown.notice {
        body = body.child(
            label(notice, META, c.waiting)
                .role("alert")
                .w_full()
                .wrap_anywhere()
                .max_lines(3),
        );
    }
    if shown.phase == Phase::Speaking {
        body = body.child(
            control(
                c,
                "voice-interrupt",
                "Interrupt",
                "Interrupt",
                Some(&icons::STATUS_STOPPED),
                ControlTone::Well,
                30.,
                interrupt,
            )
            .w_full(),
        );
    }
    if !closing {
        let mut actions = row().w_full().gap(6.).items_center();
        if connected {
            let (mute_label, mute_icon, mute_tone) = if shown.muted {
                ("Unmute", &icons::MIC_OFF, ControlTone::Muted)
            } else {
                ("Mute", &icons::MIC, ControlTone::Well)
            };
            actions = actions.child(
                control(c, "voice-mute", mute_label, mute_label, Some(mute_icon), mute_tone, 32., toggle_mute)
                    .grow(1.),
            );
            actions = actions.child(
                control(c, "voice-end", "End", "End call", Some(&icons::PHONE_OFF), ControlTone::Danger, 32., end)
                    .grow(1.),
            );
        } else {
            actions = actions.child(
                control(c, "voice-end", "End call", "End call", Some(&icons::PHONE_OFF), ControlTone::Danger, 32., end)
                    .grow(1.),
            );
        }
        body = body.child(actions);
    }
    Some(body)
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
