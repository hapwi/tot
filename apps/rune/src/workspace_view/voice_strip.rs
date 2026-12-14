//! Live calls dock in the sidebar and float over the workspace when it closes.
use super::{Colors, LABEL, META, glyph, label};
use crate::{State, icons, voice::{METER_BARS, Phase, Snapshot, VoiceCall}};
use rune::{Color, Cursor, Drag, El, Icon, Key, LoopSpec, ScrollSpec, Shadow, TextStyle, col, el, row};

const TIMER: TextStyle = TextStyle::new(12., 500.).lh(16.).mono();
const CONTROL: TextStyle = TextStyle::new(12.5, 500.).lh(16.);
const CONTROL_H: f32 = 40.;
const NOTICE_RETRY_H: f32 = 26.;

pub(crate) type Call = (VoiceCall, Snapshot);
pub(crate) enum Overview {
    Finishing(VoiceCall),
    Pending,
    Failed(String),
}

#[derive(Default)]
pub(crate) struct OverlayPosition {
    captions_open: bool,
    compact: bool,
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
        bounds.clamp(self.position.unwrap_or([bounds.max[0], bounds.min[1] + 42.]))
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
            crate::Page::Project(id) | crate::Page::Worker { project: id, .. } => s.catalog.project_bots.iter()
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
        .px(if floating { 12. } else { 8. })
        .py(if floating { 10. } else { 8. })
        .gap(8.)
        .radius(15.)
        .continuous_corners()
        .fill(c.panel)
        .border(1., c.edge_top);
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

fn smooth_edge(distance: f32, start: f32) -> f32 {
    let u = ((1. - distance) / (1. - start)).clamp(0., 1.);
    u * u * (3. - 2. * u)
}

/// The crest follows a smoothed window of real microphone and playback samples.
/// Draw the dotted falloff in one texture instead of mounting thousands of views.
fn waveform(shown: &Snapshot, c: &Colors, motion: bool) -> El {
    let silent = shown.summarizing || shown.phase == Phase::Closing;
    let zero = [0; METER_BARS];
    let mic = if silent || shown.muted || shown.phase.snoozed() { zero } else { shown.mic };
    let speaker = if silent { zero } else { shown.speaker };
    let wave = rune::memo::memo("voice-ribbon", (mic, speaker, c.dark, motion), || {
        const W: usize = 548;
        const H: usize = 140;
        let mut rgba = vec![0u8; W * H * 4];
        for x in 0..W {
            let t = x as f32 / (W - 1) as f32;
            // A syllable starts in the center and travels outward. Never make
            // the user wait for half a buffer of audio before the crest reacts.
            let distance = (2. * t - 1.).abs();
            let playhead = (METER_BARS - 1) as f32 - distance.powf(1.45) * 10.;
            let edge = smooth_edge(distance, 0.69);
            let (mut input, mut output, mut sum) = (0., 0., 0.);
            for i in 0..METER_BARS {
                let weight = (-0.78 * (playhead - i as f32).powi(2)).exp();
                input += f32::from(mic[i]) * weight;
                output += f32::from(speaker[i]) * weight;
                sum += weight;
            }
            let latest = mic[METER_BARS - 1].max(speaker[METER_BARS - 1]) as f32 / 100.;
            let energy = input.max(output) / (100. * sum);
            let level = (0.67 * energy + 0.33 * latest).min(1.).powf(0.72);
            let taper = 1. - distance * distance;
            let crest = 88. - taper * (7. + 57. * level);
            let rgb = match (c.dark, output > input, level > 0.) {
                (true, true, _) => [(98. + 95. * t) as u8, (230. - 111. * t) as u8, 255],
                (false, true, _) => [83, 72, 210],
                (true, _, true) => [82, 233, 196],
                (false, _, true) => [16, 115, 125],
                (true, _, _) => [167, 164, 180],
                _ => [94, 96, 114],
            };
            let envelope = if motion { level.sqrt() * taper } else { 0. };
            // Fold two translucent ridges through the primary wave as the audio changes.
            let back = crest + envelope * (14. + 23. * (t * 10. + level * 3.).sin());
            let front = crest + envelope * (24. + 22. * (t * 14. - level * 4.).cos());
            for y in 0..H {
                let dy = y as f32 - crest;
                let fade = (1. - dy.abs() / 80.).max(0.);
                let ridge = |line: f32| (1. - (y as f32 - line).abs() / 2.).max(0.);
                let mut alpha = ridge(crest) + 0.32 * fade.powi(4)
                    + envelope * (0.5 * ridge(back) + 0.8 * ridge(front));
                if dy > 0. {
                    let depth = (dy / 6.).floor();
                    let drift = (depth * 0.4 + t * 8.).sin() * depth;
                    if (x as f32 + drift).rem_euclid(6.) < 2. && dy % 6. < 2. {
                        alpha += fade * 0.72;
                    }
                }
                let idx = 4 * (y * W + x);
                rgba[idx..idx + 3].copy_from_slice(&rgb);
                let vertical = (2. * y as f32 / (H - 1) as f32 - 1.).abs();
                let opacity = (alpha * (0.24 + 0.76 * level.sqrt())).min(1.);
                rgba[idx + 3] = (255. * opacity * edge * smooth_edge(vertical, 0.55)) as u8;
            }
        }
        el().w_full().h(70.).pixels_fit(&rune::Pixels::from_rgba(W as u32, H as u32, rgba), rune::SurfaceFit::Fit)
    });
    el().key("voice-waveform").w_full().h(70.).role("image").label(call_state(shown)).child(wave)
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
    let mini = s.voice.as_ref().is_some_and(|(_, shown)| s.voice_overlay.compact && can_compact(shown));
    let width = (if mini { 244_f32 } else { 300. }).min((win_width - left - right - 40.).max(0.));
    let height = match &s.voice {
        Some(_) if mini => 64.,
        Some((_, shown)) => {
            let base = 194. + if s.voice_overlay.captions_open { 104. } else { 0. };
            base
                + if shown.phase == Phase::NeedsInput || shown.phase.snoozed() { 40. } else { 0. }
                + if shown.notice.is_some() { 54. } else { 0. }
                + if shown.notice.is_some() && shown.retry_reply && shown.phase != Phase::Closing { NOTICE_RETRY_H } else { 0. }
        }
        None => 170.,
    };
    let min = [left + 20., top + 12.];
    let max = [(win_width - right - width - 20.).max(min[0]), (win_height - bottom - height - 8.).max(min[1])];
    let bounds = OverlayBounds { min, max };
    let [x, y] = s.voice_overlay.shown(bounds);
    panel(s, c, Some(bounds)).map(|panel| {
        col().key("voice-overlay").w(width).absolute(x, y)
            .transition(rune::Transition::offset(0., 6.).combined(rune::Transition::opacity())).child(panel)
            .on_layout(|s: &mut State, rect| s.browser.voice_overlay(Some(rect)))
            .on_background_press(|_: &mut State| {})
    })
}

fn header(c: &Colors, orb: El, state: &str, elapsed: Option<u64>, connecting: bool, mini: bool, bounds: Option<OverlayBounds>) -> El {
    let clock = elapsed.filter(|_| mini).map(timer);
    let mut bar = row()
        .key("voice-header")
        .w_full()
        .min_h(22.)
        .gap(5.)
        .items_center()
        .child(orb)
        .child(col().grow(1.).min_w(0.)
            .child(label(clock.as_deref().unwrap_or_else(|| crate::main_chat_name()), LABEL, c.text).single_line())
            .child(label(state, META, c.secondary).key("voice-phase").single_line()));
    if !mini && (connecting || elapsed.is_some()) {
        let content = if let Some(seconds) = elapsed {
            label(&timer(seconds), TIMER, c.text).single_line()
        } else {
            glyph(&icons::IN_FLIGHT, 14., c.secondary).key("voice-connecting-spinner")
                .looping(LoopSpec::rotation(0.9))
        };
        bar = bar.child(el().key("voice-timer").radius(11.).fill(c.pill).size(56., 22.).center().child(content));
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

// Always expose an approval, recovery action or microphone/billing change.
fn can_compact(shown: &Snapshot) -> bool {
    shown.notice.is_none() && !shown.phase.snoozed()
        && shown.phase != Phase::NeedsInput && !shown.summarizing
}

fn panel(s: &State, c: &Colors, bounds: Option<OverlayBounds>) -> Option<El> {
    let floating = bounds.is_some();
    let Some((_, shown)) = &s.voice else {
        let notice = s.voice_notice.as_deref()?;
        return Some(
            shell(c, floating)
                .child(header(c, orb(None, "Live Voice stopped"), "Call stopped", None, false, false, bounds))
                .child(label(notice, META, c.error).role("alert").w_full().wrap_anywhere().max_lines(4))
                .child(
                    row()
                        .w_full()
                        .gap(6.)
                        .children(can_call_main(s).then(|| {
                            control(c, "voice-retry", Some("Try again"), "Try again", None, ControlTone::Plain, call_main).grow(1.)
                        }))
                        .child(control(c, "voice-dismiss", Some("Dismiss"), "Dismiss", None, ControlTone::Plain, |s| s.voice_notice = None).grow(1.)),
                ),
        );
    };

    let closing = shown.phase == Phase::Closing;
    let connected = shown.elapsed_seconds.is_some() && !closing;
    let level = connected.then(|| shown.speaker[METER_BARS - 1].max(if shown.muted { 0 } else { shown.mic[METER_BARS - 1] }));
    let phase = match shown.phase {
        _ if shown.summarizing => "Summarizing…",
        Phase::Speaking => "Speaking",
        Phase::Thinking => "Working",
        Phase::Waiting => "Waiting",
        Phase::NeedsInput => "Check chat",
        Phase::Announcing => "Announcing",
        Phase::Snoozed if shown.ready => "Result ready",
        _ => call_state(shown),
    };
    let mini = floating && s.voice_overlay.compact && can_compact(shown);
    let size_button = control(c, "voice-size", None,
        if mini { "Expand call" } else { "Compact call" },
        Some(if mini { &crate::hugeicons::MAXIMIZE } else { &crate::hugeicons::MINIMIZE }),
        ControlTone::Plain, |s| s.voice_overlay.compact = !s.voice_overlay.compact)
        .size(30., 30.).radius(15.).expanded(!mini);
    let mute = if shown.phase.snoozed() {
        control(c, "voice-wake", Some("Wake"), "Wake voice call", Some(&icons::MIC), ControlTone::Plain, wake)
    } else if shown.muted {
        control(c, "voice-mute", None, "Unmute microphone", Some(&icons::MIC_OFF), ControlTone::Held, toggle_mute)
    } else {
        control(c, "voice-mute", None, "Mute microphone", Some(&icons::MIC), ControlTone::Plain, toggle_mute)
    }.disabled(closing).radius(20.);
    let hangup = control(c, "voice-end", None, if closing { "Ending call" } else { "End call" },
        Some(&icons::PHONE_OFF), ControlTone::Danger, end).disabled(closing).radius(20.);
    let bar = header(c, orb(level, call_state(shown)), phase, shown.elapsed_seconds, !connected, mini, bounds);
    if mini {
        return Some(shell(c, floating).child(row().w_full().items_center().gap(5.)
            .child(bar.w(0.).grow(1.).min_w(0.))
            .child(size_button).child(mute.size(32., 32.)).child(hangup.size(32., 32.))));
    }
    let mut body = shell(c, floating)
        .child(row().w_full().items_center().gap(6.).child(bar.w(0.).grow(1.).min_w(0.))
            .children((floating && can_compact(shown)).then_some(size_button)))
        .child(waveform(shown, c, s.activity.motion_allowed(s.surfaces.motion_enabled())))
        .children(s.voice_overlay.captions_open.then(|| transcript(shown, c)));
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
        let captions = s.voice_overlay.captions_open;
        let actions = row().w_full().gap(14.).center()
            .child(control(c, "voice-captions", None, if captions { "Hide captions" } else { "Show captions" },
                Some(&crate::hugeicons::MESSAGE_SQUARE_TEXT), ControlTone::Plain,
                |s| s.voice_overlay.captions_open = !s.voice_overlay.captions_open)
                .expanded(captions).radius(20.))
            .child(mute).child(hangup);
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
