//! A separate voice call starts from the sidebar phone. The call panel stays docked
//! in the sidebar or floats as a movable overlay when the sidebar is hidden.
use super::{Colors, LABEL, META, glyph, label};
use crate::{Page, State, icons, voice::{METER_BARS, Phase, Snapshot, VoiceCall}};
use rune::{Color, Cursor, Drag, El, Icon, Key, LoopSpec, ScrollSpec, Shadow, TextStyle, col, el, row};

const TIMER: TextStyle = TextStyle::new(12., 500.).lh(16.).mono();
const CONTROL: TextStyle = TextStyle::new(12.5, 500.).lh(16.);
const CONTROL_H: f32 = 34.;
const NOTICE_RETRY_H: f32 = 26.;

pub(crate) type Call = (VoiceCall, Snapshot);
pub(crate) enum Overview {
    Finishing(VoiceCall),
    Pending,
    Failed(String),
}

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
    /// A flat neutral button.
    Plain,
    /// A toggle that is on (Mute held): pressed into the panel.
    Held,
    /// Ends the call.
    Danger,
}

/// The call's own colours: a cyan-to-violet marble that no other Tot surface uses, so a call
/// reads as a call wherever it floats.
const ORB_CYAN: &str = "#22D3EE";
const ORB_VIOLET: &str = "#8B5CF6";
const ORB_DEEP: &str = "#121A4A";
const ORB_SIZE: f32 = 20.;

fn orb_color(hex: &str) -> Color {
    rune::color::hex(hex).unwrap_or(Color::WHITE)
}

/// What the call is doing, for assistive technology and the orb's tooltip.
fn call_state(shown: &Snapshot) -> &'static str {
    if shown.summarizing {
        return "Summarizing…";
    }
    if shown.phase == Phase::Snoozed && shown.ready {
        return "Snoozed · Result ready";
    }
    shown.phase.label(shown.muted)
}

/// Tot's voice-only orb. It turns and breathes while the call is live and swells with the
/// latest audio from either side; while connecting, ending or after a failure it rests dimmed.
/// Reduce Motion holds both loops at their calm pose.
fn orb(level: Option<u8>, state: &str) -> El {
    let (cyan, violet, deep) = (orb_color(ORB_CYAN), orb_color(ORB_VIOLET), orb_color(ORB_DEEP));
    let live = level.is_some();
    let swell = 1. + f32::from(level.unwrap_or(0)) / 100. * 0.22;
    let halo = el()
        .key("voice-orb-halo")
        .size(ORB_SIZE, ORB_SIZE)
        .absolute(0., 0.)
        .radius(ORB_SIZE / 2.)
        .radial_gradient([0.5, 0.5], ORB_SIZE / 2., [
            (0.55, cyan.alpha(0.42)),
            (1.0, violet.alpha(0.0)),
        ])
        .scale(if live { swell + 0.18 } else { 1. })
        .scale_motion(rune::Spring::new(0.25, 0.0));
    let halo = if live { halo.looping(LoopSpec::scale(2.6, 0., 0.94, 1.12)) } else { halo.opacity(0.) };
    let core = el()
        .key("voice-orb-core")
        .size(ORB_SIZE - 6., ORB_SIZE - 6.)
        .absolute(3., 3.)
        .radius((ORB_SIZE - 6.) / 2.)
        .fill(deep)
        .linear_gradient(0.9, [(0.0, cyan), (0.55, violet), (1.0, deep)])
        .scale(swell)
        .scale_motion(rune::Spring::new(0.25, 0.0));
    let core = if live { core.looping(LoopSpec::rotation(7.0)) } else { core.opacity(0.55) };
    // A soft highlight that stays put while the colours turn beneath it.
    let gloss = el()
        .key("voice-orb-gloss")
        .size(ORB_SIZE - 6., ORB_SIZE - 6.)
        .absolute(3., 3.)
        .radius((ORB_SIZE - 6.) / 2.)
        .radial_gradient([0.34, 0.3], (ORB_SIZE - 6.) * 0.45, [
            (0.0, Color::WHITE.alpha(if live { 0.55 } else { 0.3 })),
            (1.0, Color::WHITE.alpha(0.0)),
        ])
        .scale(swell)
        .scale_motion(rune::Spring::new(0.25, 0.0));
    el().key("voice-orb")
        .size(ORB_SIZE, ORB_SIZE)
        .role("status")
        .label(state)
        .help(state)
        .child(halo)
        .child(core)
        .child(gloss)
}

/// The conversation-specific retry is available in the main Tot chat.
pub(super) fn can_start(s: &State) -> bool {
    s.page == Page::Main
        && can_call_main(s)
        && super::composer_commands::recipient(s).is_none()
}

pub(super) fn start(s: &mut State) {
    if can_start(s) {
        call_main(s);
    }
}

/// The sidebar's Tot chat row calls the main chat from any page, without opening it.
pub(super) fn can_call_main(s: &State) -> bool {
    s.can_chat && s.voice.is_none() && s.dictation.phase().is_none()
        && !matches!(s.voice_overview, Some(Overview::Finishing(_)))
}

fn call_main(s: &mut State) {
    if !can_call_main(s) {
        return;
    }
    s.voice_notice = None;
    s.voice_overview = None;
    // Tests never open the microphone or the host's voice socket.
    #[cfg(not(test))]
    let call = {
        let project_id = match &s.page {
            Page::Project(id) | Page::Worker { project: id, .. } => s.catalog.project_bots.iter()
                .find(|channel| &channel.id == id)
                .and_then(|channel| channel.project_id.clone()),
            _ => None,
        };
        VoiceCall::start(s.host.clone(), s.wake.clone(), project_id)
    };
    #[cfg(test)]
    let call = VoiceCall::connecting_fixture();
    let snapshot = call.snapshot();
    s.voice = Some((call, snapshot));
}

/// A phone in the Tot chat row.
pub(super) fn sidebar_call_button(s: &State, c: &Colors) -> Option<El> {
    can_call_main(s).then(|| {
        el().key("main-call")
            .size(24., 24.)
            .center()
            .radius(6.)
            .role("button")
            .label("Start Live Voice with Tot")
            .help("Start Live Voice")
            .focusable(true)
            .cursor(Cursor::Pointer)
            .hover_fill(c.well_hover)
            .child(glyph(&icons::PHONE, 13., c.secondary))
            .on_press(call_main)
    })
}

pub(crate) fn poll(s: &mut State, tx: &mut rune::Tx) -> bool {
    if let Some(Overview::Finishing(call)) = &s.voice_overview {
        let snapshot = call.snapshot();
        if let Some(reason) = snapshot.ended {
            s.voice_overview = reason.map(Overview::Failed)
                .or_else(|| snapshot.overview_pending.then_some(Overview::Pending));
            return true;
        }
    }
    let Some((call, shown)) = &mut s.voice else { return false };
    let now = call.snapshot();
    if let Some(reason) = now.ended {
        if reason.is_none() && s.surfaces.motion_enabled() { tx.animated(); }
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

/// A recessed surface: one hairline rim and a soft inner shade, no gradient or bevel.
fn inset(node: El, c: &Colors, radius: f32) -> El {
    node.fill(c.well)
        .radius(radius)
        .continuous_corners()
        .border(1., c.well_rim)
        .box_shadow(Shadow { x: 0., y: 1., blur: 2.5, spread: 0., color: c.well_shade, inset: true })
}

fn control(
    c: &Colors,
    key: &str,
    visible: Option<&str>,
    accessible: &str,
    icon: Option<&'static Icon>,
    tone: ControlTone,
    press: fn(&mut State),
) -> El {
    let fg = match tone {
        ControlTone::Plain => c.text,
        ControlTone::Held => c.error,
        ControlTone::Danger => c.on_action,
    };
    let mut node = row()
        .key(key)
        .h(CONTROL_H)
        .gap(6.)
        .items_center()
        .justify_center()
        .role("button")
        .label(accessible)
        .help(accessible)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .on_press(press)
        .children(icon.map(|shape| glyph(shape, 14., fg)));
    node = match visible {
        Some(text) => node.px(10.).child(label(text, CONTROL, fg).single_line()),
        None => node.w(CONTROL_H),
    };
    match tone {
        ControlTone::Plain => node.radius(9.).continuous_corners().fill(c.pill).hover_fill(c.hover),
        ControlTone::Held => inset(node, c, 9.).hover_fill(c.well_hover),
        ControlTone::Danger => node.radius(9.).continuous_corners().fill(c.error).hover_brightness(1.08),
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

fn wake(s: &mut State) {
    if let Some((call, shown)) = &mut s.voice {
        shown.phase = Phase::Connecting;
        call.wake();
    }
}

fn end(s: &mut State) {
    if let Some((call, _)) = s.voice.take() {
        call.end();
        s.voice_overview = Some(Overview::Finishing(call));
    }
}

pub(super) fn overview_status(s: &State, c: &Colors) -> Option<El> {
    let (text, failed, working) = match s.voice_overview.as_ref()? {
        Overview::Finishing(_) => ("Preparing the call overview for Tot chat…", false, true),
        Overview::Pending => ("Tot is still preparing the overview. Check Tot chat for the result.", false, false),
        Overview::Failed(reason) => (reason.as_str(), true, false),
    };
    let icon = if working { &icons::IN_FLIGHT } else { &icons::PHONE };
    let (mut mark, color) = (glyph(icon, 14., c.secondary).a11y_hidden(), if failed { c.error } else { c.secondary });
    if working { mark = mark.looping(LoopSpec::rotation(0.9)); }
    Some(row().key("voice-overview-status").w_full().gap(8.).items_center().py(6.)
        .role(if failed { "alert" } else { "status" }).label(text)
        .child(mark)
        .child(label(text, META, color).wrap_anywhere().grow(1.).min_w(0.))
        .children((!working).then(|| el().key("voice-overview-dismiss").center().size(28., 28.)
            .role("button").label("Dismiss call overview notice").focusable(true).cursor(Cursor::Pointer)
            .child(label("×", LABEL, c.secondary))
            .on_press(|s: &mut State| s.voice_overview = None))))
}

fn shell(c: &Colors, floating: bool) -> El {
    let node = col()
        .key("voice-strip")
        .role("region")
        .label("Live Voice")
        .w_full()
        .px(12.)
        .pt(10.)
        .pb(12.)
        .gap(10.)
        .radius(12.)
        .continuous_corners()
        .fill(c.panel)
        .border(1., c.edge);
    // Floating over the conversation, a soft shadow separates it; docked, it sits flat.
    if floating { node.shadow(4., 18., c.shadow.alpha(0.6)) } else { node }
}

fn timer(seconds: u64) -> String {
    if seconds >= 3600 {
        format!("{}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60)
    } else {
        format!("{:02}:{:02}", seconds / 60, seconds % 60)
    }
}

/// The inset waveform starts at rest and responds to audio once connected.
/// Tot's voice draws in the accent colour. Muting rests only the caller's bars.
fn waveform(shown: &Snapshot, c: &Colors) -> El {
    if shown.summarizing {
        return inset(el().key("voice-waveform"), c, 10.).w_full().h(40.).center()
            .child(label(call_state(shown), META, c.text).single_line());
    }
    let idle_fill = c.muted.alpha(if shown.muted { 0.22 } else { 0.38 });
    let mut bars = inset(row().key("voice-waveform"), c, 10.)
        .role("image")
        .label(match shown.phase {
            Phase::Connecting => "Connecting audio",
            Phase::Closing => "Ending call",
            Phase::Speaking | Phase::Announcing => "Tot’s voice",
            Phase::Snoozed => "Microphone off",
            _ => "Your voice",
        })
        .w_full()
        .h(40.)
        .px(12.)
        .items_center()
        .clip_rounded(10.);
    for i in 0..METER_BARS {
        if i > 0 {
            bars = bars.child(el().grow(1.).min_w(2.));
        }
        let (mic, speaker) = if shown.phase == Phase::Closing { (0, 0) } else { (shown.mic[i], shown.speaker[i]) };
        let (height, fill) = if speaker > mic && speaker > 0 {
            (3. + f32::from(speaker) * 0.24, c.accent)
        } else if mic > 0 {
            (3. + f32::from(mic) * 0.24, c.working)
        } else {
            (3., idle_fill)
        };
        bars = bars.child(el().w(3.).h(height).radius(1.5).fill(fill));
    }
    bars
}

fn transcript(shown: &Snapshot, c: &Colors) -> El {
    let line = |name: &str, text: &str| col().gap(2.).w_full()
        .child(label(name, META, c.muted))
        .child(label(text, META, c.text).w_full().wrap_anywhere());
    let mut log = col().key("voice-transcript").label("Call transcript")
        .w_full().h(96.).gap(8.).px(4.).scroll(ScrollSpec { stick_bottom: true });
    let empty = || label("Main gets a summary when the call ends.", META, c.muted).w_full().wrap_anywhere();
    if let Some(lines) = &shown.transcript_lines {
        for entry in lines {
            let name = if entry.speaker == crate::voice::Speaker::Tot { "Tot" } else { "You" };
            log = log.child(line(name, &entry.text).key(&entry.id));
        }
        return if lines.is_empty() && !shown.summarizing { log.child(empty()) } else { log };
    }
    for turn in &shown.transcript {
        let mut exchange = col().key(&turn.id).w_full().gap(6.).child(line("You", &turn.caller));
        if let Some(text) = &turn.tot { exchange = exchange.child(line("Tot", text)); }
        log = log.child(exchange);
    }
    if let Some(captions) = &shown.captions {
        for (from_tot, words) in captions {
            log = log.child(line(if *from_tot { "Tot" } else { "You" }, words));
        }
    } else if let Some((from_tot, words)) = &shown.caption {
        let last = shown.transcript.last().and_then(|turn| {
            if *from_tot { turn.tot.as_deref() } else { Some(turn.caller.as_str()) }
        });
        if last != Some(words.as_str()) {
            log = log.child(line(if *from_tot { "Tot" } else { "You" }, words));
        }
    }
    if shown.transcript.is_empty() && shown.caption.is_none() && !shown.summarizing {
        log = log.child(empty());
    }
    log
}

pub(super) fn docked(s: &State, c: &Colors) -> Option<El> {
    panel(s, c, None).map(|panel| col().key("voice-docked").w_full().pt(8.)
        .transition(rune::Transition::opacity()).child(panel))
}

pub(super) fn overlay(
    s: &State, c: &Colors, (win_width, win_height): (f32, f32), [top, right, bottom, left]: [f32; 4],
) -> Option<El> {
    let width = 256_f32.min((win_width - left - right - 16.).max(0.));
    let height = match &s.voice {
        Some((_, shown)) => {
            let base = 248.;
            base
                + if shown.phase == Phase::NeedsInput || shown.phase.snoozed() { 30. } else { 0. }
                + if shown.notice.is_some() { 54. } else { 0. }
                + if shown.notice.is_some() && shown.retry_reply && shown.phase != Phase::Closing { NOTICE_RETRY_H } else { 0. }
        }
        None => 130.,
    };
    let min = [left + 8., top + 8.];
    let max = [(win_width - right - width - 8.).max(min[0]), (win_height - bottom - height - 8.).max(min[1])];
    let bounds = OverlayBounds { min, max };
    let [x, y] = s.voice_overlay.shown(bounds);
    panel(s, c, Some(bounds)).map(|panel| {
        col().key("voice-overlay").w(width).absolute(x, y)
            .transition(rune::Transition::offset(0., 6.).combined(rune::Transition::opacity())).child(panel)
            .on_layout(|s: &mut State, rect| s.browser.voice_overlay(Some(rect)))
            .on_background_press(|_: &mut State| {})
    })
}

fn header(c: &Colors, orb: El, elapsed: Option<u64>, connecting: bool, bounds: Option<OverlayBounds>) -> El {
    let mut bar = row()
        .key("voice-header")
        .w_full()
        .min_h(22.)
        .gap(8.)
        .items_center()
        .child(orb)
        .child(label("Live call", LABEL, c.text).grow(1.).min_w(0.).single_line());
    if connecting || elapsed.is_some() {
        let content = if let Some(seconds) = elapsed {
            label(&timer(seconds), TIMER, c.text).single_line()
        } else {
            glyph(&icons::IN_FLIGHT, 14., c.secondary).key("voice-connecting-spinner")
                .looping(LoopSpec::rotation(0.9))
        };
        bar = bar.child(inset(el().key("voice-timer"), c, 6.).size(64., 22.).center().child(content));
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
        return Some(
            shell(c, floating)
                .child(header(c, orb(None, "Live Voice stopped"), None, false, bounds))
                .child(label(notice, META, c.error).role("alert").w_full().wrap_anywhere().max_lines(4))
                .child(
                    row()
                        .w_full()
                        .gap(6.)
                        .children(can_start(s).then(|| {
                            control(c, "voice-retry", Some("Try again"), "Try again", None, ControlTone::Plain, start).grow(1.)
                        }))
                        .child(control(c, "voice-dismiss", Some("Dismiss"), "Dismiss", None, ControlTone::Plain, |s| s.voice_notice = None).grow(1.)),
                ),
        );
    };

    let closing = shown.phase == Phase::Closing;
    let connected = shown.elapsed_seconds.is_some() && !closing;
    let level = connected.then(|| shown.speaker[METER_BARS - 1].max(if shown.muted { 0 } else { shown.mic[METER_BARS - 1] }));
    let mut body = shell(c, floating).child(header(
        c, orb(level, call_state(shown)), shown.elapsed_seconds, !connected, bounds,
    )).child(waveform(shown, c)).child(transcript(shown, c));
    // Tot waits on an approval or answer in the chat; the call can't go on without it.
    if shown.phase == Phase::NeedsInput {
        body = body.child(
            label(call_state(shown), META, c.waiting).key("voice-needs-input").w_full().wrap_anywhere().max_lines(2),
        );
    }
    // Snoozed calls hold no OpenAI session; an announcement is a short billed one.
    if shown.phase.snoozed() {
        let detail = if shown.phase == Phase::Announcing {
            "Brief paid connection to speak a result. Your mic stays off."
        } else {
            "Not connected to OpenAI, so no voice charges. Wake reconnects."
        };
        body = body.child(label(detail, META, c.muted).key("voice-snoozed").w_full().wrap_anywhere().max_lines(2));
    }
    if let Some(notice) = &shown.notice {
        let mut message = col().w_full().child(
            label(notice, META, c.waiting)
                .role("alert")
                .w_full()
                .wrap_anywhere()
                .max_lines(3),
        );
        if shown.retry_reply && !closing {
            message = message.child(row().key("voice-readback-retry").h(NOTICE_RETRY_H)
                .items_center().role("button").label("Retry voice reply audio")
                .focusable(true).cursor(Cursor::Pointer)
                .child(label("Retry audio", CONTROL, c.accent))
                .on_press(|s: &mut State| {
                    if let Some((call, _)) = &s.voice { call.retry_reply(); }
                }));
        }
        body = body.child(message);
    }
    {
        // Keep the controls in place throughout the call. Snoozed, Wake takes Mute's place.
        let (mute_label, accessible, mute_icon, mute_tone) = if shown.muted {
            ("Unmute", "Unmute microphone", &icons::MIC_OFF, ControlTone::Held)
        } else {
            ("Mute", "Mute microphone", &icons::MIC, ControlTone::Plain)
        };
        let first = if shown.phase.snoozed() {
            control(c, "voice-wake", Some("Wake"), "Wake voice call", Some(&icons::MIC), ControlTone::Plain, wake)
        } else {
            control(c, "voice-mute", Some(mute_label), accessible, Some(mute_icon), mute_tone, toggle_mute)
        };
        let actions = row().w_full().gap(8.).items_center()
            .child(first.disabled(closing).grow(1.).min_w(0.).w(0.))
            .child(control(c, "voice-end", Some(if closing { "Call ended" } else { "End" }),
                if closing { "Ending call" } else { "End call" }, Some(&icons::PHONE_OFF), ControlTone::Danger, end)
                .disabled(closing).grow(1.).min_w(0.).w(0.));
        body = body.child(actions);
    }
    Some(body)
}

#[cfg(test)]
mod tests {
    use super::{timer, transcript};
    use crate::voice::{CallTurn, Speaker, SpokenLine, VoiceCall};
    use rune::{Env, Runtime};

    #[test]
    fn connected_clock_displays_minutes_and_hours() {
        assert_eq!(timer(0), "00:00");
        assert_eq!(timer(65), "01:05");
        assert_eq!(timer(3665), "1:01:05");
    }

    #[test]
    fn voice_transcript_uses_spoken_rows_instead_of_saved_text_or_live_previews() {
        let mut shown = VoiceCall::connecting_fixture().snapshot();
        shown.transcript = vec![CallTurn {
            id: "saved".into(), caller: "Did it pass?".into(), tot: Some("It passed.".into()),
        }];
        shown.caption = Some((true, "It pass".into()));
        let captions = |shown| {
            let colors = crate::tests::state("http://127.0.0.1:1", false).surfaces.colors(true);
            let mut rt = Runtime::new((shown, colors), |(shown, colors), _| transcript(shown, colors),
                (256., 180.), Env::new(true, 1.));
            rt.frame(0.);
            rt.elements().into_iter().filter_map(|entry| entry.text).collect::<Vec<_>>()
        };
        shown.transcript_lines = Some(vec![]);
        assert_eq!(captions(shown.clone()), ["Main gets a summary when the call ends."]);
        shown.transcript_lines = Some([
            ("1", Speaker::You, "Did it pass?"),
            ("2", Speaker::Tot, "It passed."),
            ("3", Speaker::You, "Did it pass?"),
            ("4", Speaker::Tot, "It passed."),
        ].into_iter().map(|(id, speaker, text)| SpokenLine { id: id.into(), speaker, text: text.into() }).collect());
        assert_eq!(captions(shown), ["You", "Did it pass?", "Tot", "It passed.", "You", "Did it pass?", "Tot", "It passed."]);
    }
}
