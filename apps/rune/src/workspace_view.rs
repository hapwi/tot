pub(crate) mod add_project;
pub(crate) mod project_palette;
pub(crate) mod project_context;
pub(crate) mod group_chat;
pub(crate) mod review;
mod settled_workers;
pub(crate) mod insights;
mod attention;
pub(crate) mod changes_menu;
pub(crate) mod terminals_menu;
use super::{Page, State};
use crate::{
    activity,
    decisions::{self, DecisionTarget, DrawerScope},
    desktop_surfaces::{self, DesktopSurface},
    host::{Channel, Persona, PersonaThread, Worker},
    icons, outbox, project_pin, provider_icons,
    work_area_view::{self, CHROME_BUTTON_H, CHROME_BUTTON_W, CHROME_TAB_H, ChromeButton, ICON_CHANGES, chrome_button},
};
use rune::{Color, Cursor, Cx, El, Key, ScrollSpec, Shadow, TextStyle, col, el, icon, row, text, text_input};

#[cfg(not(target_os = "ios"))]
pub(crate) mod composer_dictation;
mod composer_files;
mod composer_chrome;
pub(crate) mod document_preview;
pub(crate) mod composer_commands;
mod composer_suggestion;
pub(crate) mod chat_media;
mod chat_media_cache;
mod composer_model;
pub(crate) use composer_model::project_model_poll;
mod result_cards;
mod merge_events;
mod deployment_activity;
pub(crate) mod pull_request_links;
mod worker_activity;
pub(crate) mod chat_find;
#[cfg(test)]
mod worker_activity_fixture;
mod worker_header;
mod persona_icons;
pub(crate) mod composer_stash;
pub(crate) mod message_actions;
pub(crate) mod turn_control;
#[cfg(not(target_os = "ios"))]
pub(crate) mod voice_strip;
/// The iPhone app runs Live Voice natively in SwiftUI.
#[cfg(target_os = "ios")]
pub(crate) mod voice_strip {
    use super::{Colors, State};
    pub(crate) type Call = std::convert::Infallible;
    pub(crate) type Overview = std::convert::Infallible;
    #[derive(Default)]
    pub(crate) struct OverlayPosition;
    pub(super) fn sidebar_call_button(_: &State, _: &Colors) -> Option<rune::El> { None }
    pub(crate) fn poll(_: &mut State, _: &mut rune::Tx) -> bool { false }
    pub(super) fn docked(_: &State, _: &Colors) -> Option<rune::El> { None }
    pub(super) fn overview_status(_: &State, _: &Colors) -> Option<rune::El> { None }
    pub(super) fn overlay(_: &State, _: &Colors, _: (f32, f32), _: [f32; 4]) -> Option<rune::El> { None }
}

const TITLE: TextStyle = TextStyle::new(14., 600.).lh(19.);
const BODY: TextStyle = TextStyle::new(14., 400.).lh(22.5);
const BUBBLE_BODY: TextStyle = TextStyle::new(14., 400.).lh(21.);
const NAV: TextStyle = TextStyle::new(13., 500.).lh(18.);
const NAV_ITEM: TextStyle = TextStyle::new(13., 400.).lh(18.);
const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
const SECTION: TextStyle = TextStyle::new(12., 500.).lh(16.);
const META: TextStyle = TextStyle::new(12., 400.).lh(16.);
const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);
const CODE_META: TextStyle = TextStyle::new(11., 400.).lh(15.).mono();

/// Outer gap between the window chrome and the inset panels.
const INSET: f32 = 8.;
const PHONE_INSET: f32 = 6.;
const PANEL_RADIUS: f32 = 12.;
/// Space under the last message, on top of the transcript's 18pt row gap.
const TRANSCRIPT_TRAILING: f32 = 18.;
const TRANSCRIPT_BOTTOM_FADE: f32 = 32.;
const ACTIVITY_CARD_HEIGHT: f32 = 28.;
const ACTIVITY_CARD_INSET: f32 = 4.;
const ACTIVITY_CARD_SLOT: f32 = ACTIVITY_CARD_HEIGHT + 2. * ACTIVITY_CARD_INSET;

/// The 52pt desktop top bar gives the native traffic lights and toolbar the same centreline.
/// Keep the native button inset in sync with the T3 desktop reference (16pt from the left,
/// 14pt buttons centred in the 52pt band).
const CHROME_BAND_H: f32 = 52.;
pub(crate) const SETTINGS_CHROME_BAND_H: f32 = 44.;
const CHROME_LIGHT_DIAMETER: f32 = 14.;
const CHROME_LIGHTS_X: f32 = 16.;
const CHROME_LIGHTS_MID_Y: f32 = CHROME_BAND_H / 2.;
const CHROME_LIGHTS_GAP: f32 = 10.;
const SIDEBAR_TOGGLE_W: f32 = 32.;
const SIDEBAR_TOGGLE_H: f32 = 28.;
const WORKER_BACK_H: f32 = SIDEBAR_TOGGLE_H;
const CHAT_COLUMN_MAX: f32 = 720.;
const PROJECT_CHAT_HEADER_MARGIN: f32 = 16.;
const TOUCH_PROJECT_PULLS_SIZE: f32 = 44.;
const DESKTOP_CHAT_HEADER_TOP: f32 = 9.;
const NARROW_CHAT_HEADER_TOP: f32 = 8.;
const SIDEBAR_GLYPH: f32 = 17.;
const SIDEBAR_HOME_H: f32 = 32.;
const DESKTOP_RAIL_TOP: f32 = 8.;
const DESKTOP_FOOTER_ROW: f32 = 32.;
const DESKTOP_FOOTER_INSET: f32 = 4.;
/// One zero-bounce spring carries the rail's slide and the panels' reflow together, so the
/// rail's trailing edge and the content's leading edge travel as one seam and a reversal
/// mid-flight retargets from where both are.
const RAIL_SLIDE: rune::Curve = rune::Curve::tween(0.3, rune::Easing::EASE_IN_OUT);
const RAIL_MOTION: rune::Spring = rune::Spring::smooth(0.3, 0.);

pub(super) const fn desktop_titlebar() -> rune::Titlebar {
    rune::Titlebar::new(CHROME_BAND_H)
        .traffic_lights(CHROME_LIGHTS_X, CHROME_LIGHTS_MID_Y - CHROME_LIGHT_DIAMETER / 2.)
}

/// Theme tokens from the user's Tot appearance (bundled themes, light and dark).
type Colors = crate::appearance::ThemeColors;

fn label(t: &str, font: TextStyle, color: Color) -> El {
    text(t.to_owned()).font(font).color(color)
}

fn activity_row(key: String, column: f32, embedded: bool, tone: Color, icon: &'static rune::Icon,
    prefix: impl IntoIterator<Item = El>, detail: &str, open: bool, c: &Colors) -> El {
    row().key(key).max_w(column).min_w(0.)
        .min_h(if embedded { 44. } else { 28. }).px(7.).gap(7.).items_center().radius(5.)
        .fill(tone.alpha(0.08)).hover_fill(tone.alpha(0.15)).focus_ring(2., 1.5, tone)
        .cursor(Cursor::Pointer).focusable(true).press_on_return()
        .child(glyph(icon, 14., tone).a11y_hidden())
        .children(prefix)
        .child(label(detail, META, c.secondary).max_lines(1).min_w(0.).shrink())
        .child(glyph(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 12., c.secondary).a11y_hidden())
}

fn glyph(i: &'static rune::Icon, size: f32, color: Color) -> El {
    icons::steady(i, size, color)
}

/// A state as an icon alone. Its name stays available as the tooltip; rows that contain it
/// also carry the state in their accessible label.
fn status_glyph(status: &str, size: f32, c: &Colors) -> El {
    let shape = match status {
        "Working" => &icons::STATUS_WORKING,
        "Paused" => &icons::STATUS_PAUSED,
        "Needs your response" | "Approval needed" | "Waiting" => &icons::STATUS_WAITING,
        "Queued" | "Starting" => &icons::STATUS_QUEUED,
        "Finished" => &icons::STATUS_DONE,
        "Stopped" => &icons::STATUS_STOPPED,
        "Failed" => &icons::STATUS_FAILED,
        _ => &icons::STATUS_IDLE,
    };
    glyph(shape, size, c.status(status)).help(status.to_owned())
}

/// The shared panel colour and beveled edge, independent of its height above the workspace.
fn panel_face(node: El, c: &Colors, radius: f32, continuous: bool) -> El {
    let face = node.fill(c.panel)
        .radius(radius)
        .clip_rounded(radius)
        .border_gradient(1., c.edge_top, c.edge);
    if continuous { face.continuous_corners() } else { face }
}

fn surface(node: El, c: &Colors, radius: f32) -> El {
    panel_face(node, c, radius, true).shadow(1., 3., c.shadow)
}

/// A broader cast shadow and a close contact shadow lift an overlay without a lighter fill.
fn floating_surface(node: El, c: &Colors, radius: f32) -> El {
    floating_surface_with_curve(node, c, radius, true)
}

fn floating_surface_with_curve(node: El, c: &Colors, radius: f32, continuous: bool) -> El {
    let (ambient, contact) = if c.dark { (0.52, 0.56) } else { (0.18, 0.14) };
    panel_face(node, c, radius, continuous)
        .shadow(10., 30., Color::BLACK.alpha(ambient))
        .shadow(2., 8., Color::BLACK.alpha(contact))
}

/// A soft, theme-tinted state pill. Attention uses the same quiet tint as other states, so
/// one decision never stacks into several bright badges.
fn status_pill(s: &State, status: &str, c: &Colors) -> El {
    let (bg, fg) = (c.status_bg(status), c.status(status));
    let lead = if status == "Working" {
        activity::working_glyph(&s.activity, 11., 12., status)
    } else {
        el().size(5., 5.).radius(3.).fill(fg)
    };
    row()
        .h(20.)
        .px(7.)
        .gap(5.)
        .items_center()
        .radius(6.)
        .continuous_corners()
        .fill(bg)
        .child(lead)
        .child(label(status, BADGE, fg))
}

fn role_pill(text_value: &str, c: &Colors) -> El {
    row()
        .h(18.)
        .px(6.)
        .items_center()
        .radius(5.)
        .continuous_corners()
        .fill(c.pill)
        .child(label(text_value, BADGE, c.secondary))
}

fn mark(s: &State, c: Option<&Channel>, size: f32, colors: &Colors) -> El {
    // Every project, Tot's own included, shows its own icon or initials; the orb is Tot chat.
    let Some(channel) = c else {
        s.orb.observe_display_pt(size);
        return el().size(size, size).pixels_fit(s.orb.pixels(), rune::SurfaceFit::Fit);
    };
    let image = channel.project_id.as_ref().and_then(|id| s.marks.get(id)).and_then(Option::as_ref);
    identity_mark(&channel.name, image, None, size, colors)
}

/// A project's icon by its project id (or bot id, or name), as the sidebar shows it.
pub(crate) fn project_mark(s: &State, project_id: &str, name: &str, size: f32, colors: &Colors) -> El {
    let bots = &s.catalog.project_bots;
    let channel = bots.iter().find(|p| p.project_id.as_deref() == Some(project_id) || p.id == project_id)
        .or_else(|| bots.iter().find(|p| p.name.eq_ignore_ascii_case(name)));
    if let Some(channel) = channel { return mark(s, Some(channel), size, colors); }
    identity_mark(name, s.marks.get(project_id).and_then(Option::as_ref), None, size, colors)
}

/// The system's "Add period with double-space" text setting. On by default on macOS; tests
/// exercise it everywhere, and other platforms have no such setting.
fn double_space_period_enabled() -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{NSString, NSUserDefaults};
        let prefs = NSUserDefaults::standardUserDefaults();
        let key = NSString::from_str("NSAutomaticPeriodSubstitutionEnabled");
        prefs.objectForKey(&key).is_none() || prefs.boolForKey(&key)
    }
    #[cfg(not(target_os = "macos"))]
    { cfg!(test) }
}

/// Two quick spaces after a word become ". ", as macOS text fields do. Runs after the text
/// changes, so it works whether the space came as a key or from the input method. `previous`
/// remembers when a single space after a word was typed and where the caret was.
pub(super) fn automatic_period(edit: &mut rune::TextEdit, previous: &mut Option<(std::time::Instant, usize)>) {
    let last = previous.take();
    if edit.anchor != edit.focus { return; }
    let caret = edit.focus;
    let Some(before) = edit.text.get(..caret) else { return };
    let word = |s: &str| s.chars().last().is_some_and(|c| c.is_alphanumeric() || matches!(c, ')' | ']' | '”' | '’' | '"'));
    if let Some(stem) = before.strip_suffix("  ")
        && word(stem)
        && last.is_some_and(|(at, pos)| pos + 1 == caret && at.elapsed().as_millis() <= 650)
        && double_space_period_enabled()
    {
        edit.anchor = caret - 2;
        edit.insert(". ");
        return;
    }
    if before.strip_suffix(' ').is_some_and(word) {
        *previous = Some((std::time::Instant::now(), caret));
    }
}

fn recipient_mark(s: &State, to: &composer_commands::Recipient, size: f32, c: &Colors) -> El {
    if to.project && let Some(project) = s.catalog.project_bots.iter().find(|p| p.id == to.id) {
        return mark(s, Some(project), size, c);
    }
    let persona = s.catalog.personas.iter().find(|p| p.id == to.id);
    let image = persona.and_then(|p| {
        if !p.icon.as_deref().is_some_and(|icon| icon.starts_with("file:")) { return None; }
        s.persona_marks.get(&to.id).filter(|(version, _)| version == &p.updated_at).and_then(|(_, image)| image.as_ref())
    });
    let icon = persona.and_then(|p| p.icon.as_deref()?.strip_prefix("hi:")).and_then(persona_icons::by_key);
    identity_mark(&to.name, image, icon, size, c)
}

fn persona_mark(s: &State, p: &Persona, size: f32, c: &Colors) -> El {
    recipient_mark(s, &composer_commands::Recipient {
        id: p.id.clone(), name: p.name.clone(), project: false,
    }, size, c)
}

fn handoff_toggle(s: &State, key: String, button: El, c: &Colors) -> El {
    let open = s.expanded_messages.contains(&key);
    button.key(key.clone()).role("button").expanded(open).focusable(true).press_on_return()
        .items_center().gap(6.).min_h(30.).px(7.).radius(7.).hover_fill(c.hover).cursor(Cursor::Pointer)
        .child(glyph(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 12., c.muted))
        .on_press_tx(move |s: &mut State, tx| {
            tx.keep_on_screen(key.clone());
            if !s.expanded_messages.remove(&key) { s.expanded_messages.insert(key.clone()); }
        })
}

fn tot_activity(s: &State, key: String, direction: &str, name: &str, c: &Colors) -> El {
    handoff_toggle(s, key, row().label(format!("{direction} {name}"))
        .child(label(direction, META, c.secondary))
        .child(mark(s, None, 17., c))
        .child(label(name, SECTION, c.secondary).shrink().min_w(0.).max_lines(1)), c)
}

fn project_exchanges(s: &State, message: &crate::transcript::Message, id: &str, c: &Colors) -> El {
    let exchanges = &message.project_handoffs;
    let avatar = |bot: &crate::transcript::ProjectHandoff, size| {
        if bot.thread_id.starts_with("tot-persona:") && let Some(p) = s.catalog.personas.iter().find(|p| p.id == bot.id) {
            return persona_mark(s, p, size, c);
        }
        project_mark(s, &bot.id, &bot.name, size, c)
    };
    let incoming = message.role == "assistant";
    let direction = if incoming { "Message from" } else { "Messaged" };
    let key = format!("{}/{id}", if incoming { "received" } else { "messaged" });
    let mut summary = row().child(label(direction, META, c.secondary));
    for bot in exchanges.iter().take(3) {
        summary = summary.child(avatar(bot, 17.).help(bot.name.clone()));
    }
    let title = if exchanges.len() == 1 { exchanges[0].name.clone() }
        else if exchanges.iter().any(|bot| bot.thread_id.starts_with("tot-persona:")) { format!("{} bots", exchanges.len()) }
        else { format!("{} projects", exchanges.len()) };
    let mut body = col().key(format!("exchanges/{id}")).w_full().items_center().gap(4.)
        .child(handoff_toggle(s, key.clone(), summary.label(format!("{direction} {title}"))
            .child(label(&title, SECTION, c.secondary).shrink().min_w(0.).max_lines(1)), c));
    if !s.expanded_messages.contains(&key) { return body; }
    let mut list = col().w_full().max_w(490.).padding(5.).gap(2.);
    for bot in exchanges {
        let detail = format!("{key}/{}", bot.id);
        let single = exchanges.len() == 1;
        let open = single || s.expanded_messages.contains(&detail);
        let state = if bot.reply.is_some() { "Reported back to Tot" } else { "Sent" };
        let heading = row().w_full().label(format!("{} · {state}", bot.name))
            .child(avatar(bot, 18.))
            .child(label(&bot.name, LABEL, c.text).min_w(0.).grow(1.).max_lines(1))
            .child(if open || bot.reply.is_none() { label(state, META, c.secondary) }
                else { glyph(&icons::CHECK, 14., c.working).help(state) });
        list = list.child(if single { heading.items_center().gap(6.).px(7.).min_h(30.) }
            else { handoff_toggle(s, detail.clone(), heading, c) });
        if !open { continue; }
        let mut conversation = col().w_full().px(10.).py(8.).gap(6.).radius(7.).fill(c.hover);
        if let Some(request) = &bot.request {
            conversation = conversation.child(row().items_center().gap(6.)
                .child(mark(s, None, 16., c)).child(label(crate::main_chat_name(), META, c.secondary)))
                .child(label(request, NAV, c.text).w_full().wrap_anywhere());
        }
        if let Some(reply) = &bot.reply {
            conversation = conversation.child(row().items_center().gap(6.)
                .child(avatar(bot, 16.)).child(label(&bot.name, META, c.secondary)))
                .child(label(reply, NAV, c.text).w_full().wrap_anywhere());
        }
        if let Some(project) = s.catalog.project_bots.iter().find(|p| p.id == bot.id &&
            p.thread_id.as_deref() == Some(&bot.thread_id)) {
            let project = project.id.clone();
            conversation = conversation.child(feed_action("Open project", &crate::hugeicons::MESSAGE_SQUARE_TEXT, c,
                move |s| s.open(Page::Project(project.clone()))));
        }
        if bot.thread_id.starts_with("tot-persona:") && s.catalog.personas.iter().any(|p|
            p.id == bot.id && p.thread_id.as_deref() == Some(&bot.thread_id)) {
            let id = bot.id.clone();
            conversation = conversation.child(feed_action("Open persona", &crate::hugeicons::MESSAGE_SQUARE_TEXT, c,
                move |s| s.open(Page::Persona { id: id.clone(), thread: None })));
        }
        list = list.child(conversation);
    }
    body = body.child(well(list, c, 11.));
    body
}

fn bot_page(s: &State, id: &str) -> Option<Page> {
    let bot = composer_commands::Recipient::lookup(&s.catalog, id)?;
    Some(if bot.project { Page::Project(bot.id) } else { Page::Persona { id: bot.id, thread: None } })
}

fn handoff_sender(s: &State, message: &crate::transcript::Message, name: &str, project: Option<&Channel>,
    entry: &str, width: f32, c: &Colors) -> El {
    use crate::transcript::SenderIdentity;
    let size = 17.;
    let (avatar, kind) = match message.sender_identity() {
        Some(SenderIdentity::Main { .. }) => (mark(s, None, size, c), Some("Main")),
        Some(SenderIdentity::ProjectBot { id, .. }) => (recipient_mark(s, &composer_commands::Recipient {
            id: id.clone(), name: name.into(), project: true,
        }, size, c), Some("Project")),
        Some(SenderIdentity::Persona { id, .. }) => (recipient_mark(s, &composer_commands::Recipient {
            id: id.clone(), name: name.into(), project: false,
        }, size, c), Some("Persona")),
        Some(SenderIdentity::Worker { .. }) => (
            project.map_or_else(|| identity_mark(name, None, None, size, c), |p| mark(s, Some(p), size, c)),
            None,
        ),
        _ if project.is_some_and(|p| message.legacy_project_sender(p).is_some()) =>
            (mark(s, project, size, c), Some("Project")),
        _ => (glyph(&icons::PERSONAS, 13., c.muted), None),
    };
    let mut heading = row().key(format!("{entry}/sender-heading")).max_w(width).gap(6.).items_center().role("group")
        .label(kind.map_or_else(|| format!("Message from {name}"), |kind| format!("Message from {name} · {kind}")))
        .child(label("Message from", META, c.muted))
        .child(avatar.key(format!("{entry}/sender-avatar")))
        .child(label(name, SECTION, c.secondary).min_w(0.).max_lines(1).key(format!("{entry}/sender")));
    let target = match message.sender_identity() {
        Some(SenderIdentity::Main { .. }) => Some(Page::Main),
        Some(SenderIdentity::ProjectBot { id, .. } | SenderIdentity::Persona { id, .. }) =>
            bot_page(s, id),
        _ => None,
    };
    if let Some(page) = target {
        heading = heading.role("button").cursor(Cursor::Pointer).focusable(true).press_on_return()
            .on_press(move |s: &mut State| s.open(page.clone()));
    }
    heading
}

fn persona_row(
    s: &State, p: &Persona, c: &Colors, height: f32, in_flight: bool, run: Option<&PersonaThread>,
) -> El {
    let side = run.filter(|t| Some(t.thread_id.as_str()) != p.thread_id.as_deref());
    let page = Page::Persona { id: p.id.clone(), thread: side.map(|t| t.thread_id.clone()) };
    let title = if let Some(thread) = side {
        thread.title.as_deref().filter(|title| *title != p.name && !title.starts_with("Act As · "))
            .unwrap_or("Past conversation")
    } else {
        &p.name
    };
    let identity = col().grow(1.).min_w(0.).child(label(title, NAV, c.text).max_lines(1));
    let selected = conversation_shown(s) && s.page == page;
    let mut row = button(page, s, c, format!("Open {title}"))
        .key(format!("{}/{}", if in_flight { "flight-persona" } else { "persona" },
            side.map_or(p.id.as_str(), |t| t.thread_id.as_str())))
        .min_h(height).pl(RAIL_ROW_PAD).py(4.)
        .child(rail_mark(persona_mark(s, p, 22., c)))
        .child(identity);
    if let Some(status) = run.map_or_else(|| p.status(), PersonaThread::status) {
        row = row.child(if in_flight { status_pill(s, status, c) }
            else { activity::status_slot(&s.activity, status, 13., 16., c).label(status)
                .key(format!("persona-state/{}", side.map_or(p.id.as_str(), |t| &t.thread_id))) });
    } else {
        let primary = p.threads.iter().find(|t| Some(t.thread_id.as_str()) == p.thread_id.as_deref());
        let state = side.or(primary);
        if !state.is_some_and(|t| t.unread == Some(false)) {
            row = row.children(unread_dot(s, side.map_or(&p.id, |t| &t.thread_id),
                side.map_or(p.latest_reply_id.as_deref(), |t| t.latest_reply_id.as_deref()), c));
        }
    }
    if !in_flight {
        row = row.child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted));
    }
    if selected || in_flight { rail_selected(row, c) } else { row }
}

pub(crate) fn identity_mark(name: &str, image: Option<&rune::Image>, icon: Option<&'static rune::Icon>, size: f32, colors: &Colors) -> El {
    let radius = (size * 0.27).clamp(4.5, 8.5);
    let shadow_alpha = if colors.dark { 0.52 } else { 0.16 };
    let top_rim = if colors.dark {
        colors.edge_top.mix(rune::Color { r: 1., g: 1., b: 1., a: 1. }, 0.14)
    } else {
        rune::Color { r: 1., g: 1., b: 1., a: 0.72 }
    };
    let bottom_rim = colors.mark_edge;
    if let Some(image) = image {
        let inner = el()
            .w_full()
            .h_full()
            .radius((radius - 1.).max(2.))
            .continuous_corners()
            .clip_rounded((radius - 1.).max(2.))
            .pixels_fit(image.pixels(), rune::SurfaceFit::Fit);
        return el()
            .size(size, size)
            .radius(radius)
            .continuous_corners()
            .fill(if colors.dark { colors.pill } else { colors.card })
            .border_gradient(1., top_rim, bottom_rim)
            .shadow(1.5, 4., colors.shadow.alpha(shadow_alpha))
            .child(inner);
    }
    let initials: String = name
        .split(|ch: char| !ch.is_alphanumeric())
        .filter_map(|part| part.chars().next())
        .take(2)
        .flat_map(char::to_uppercase)
        .collect();
    // Keep projects recognizable when their host has no custom artwork.
    let palettes = if colors.dark {
        [
            ("#3D2F45", "#E8C6EE"),
            ("#283C40", "#BBE3DD"),
            ("#41352A", "#F0D2AE"),
            ("#2F354A", "#CDD8FF"),
        ]
    } else {
        [
            ("#EDE0F2", "#5A3366"),
            ("#DCEEEB", "#225459"),
            ("#F3E7D8", "#6B4721"),
            ("#E1E6F7", "#2E3B66"),
        ]
    };
    let index = name
        .bytes()
        .fold(0usize, |n, b| n.wrapping_mul(31).wrapping_add(b as usize));
    let (base, ink) = palettes[index % palettes.len()];
    let font = TextStyle::new((size * 0.42).clamp(8.5, 13.), 600.).lh(size);
    let base_color = rune::color::hex(base).unwrap_or(colors.pill);
    let ink = rune::color::hex(ink).unwrap_or(colors.text);
    let highlight = if colors.dark {
        base_color.mix(rune::Color { r: 1., g: 1., b: 1., a: 1. }, 0.14)
    } else {
        base_color.mix(rune::Color { r: 1., g: 1., b: 1., a: 1. }, 0.35)
    };
    let shade = if colors.dark {
        base_color.mix(rune::Color { r: 0., g: 0., b: 0., a: 1. }, 0.18)
    } else {
        base_color.mix(rune::Color { r: 0., g: 0., b: 0., a: 1. }, 0.08)
    };
    let rim_top = base_color.mix(rune::Color { r: 1., g: 1., b: 1., a: 1. }, if colors.dark { 0.28 } else { 0.55 });
    let rim_bottom = base_color.mix(rune::Color { r: 0., g: 0., b: 0., a: 1. }, if colors.dark { 0.35 } else { 0.16 });
    el().size(size, size)
        .center()
        .radius(radius)
        .continuous_corners()
        .gradient(highlight, shade)
        .border_gradient(1., rim_top, rim_bottom)
        .shadow(1.5, 4., colors.shadow.alpha(shadow_alpha))
        .child(if let Some(icon) = icon { glyph(icon, size * 0.68, ink) } else { label(&initials, font, ink) })
}

fn addressed_label(s: &State, to: &composer_commands::Recipient, key: String, c: &Colors) -> El {
    row().key(key).min_h(18.).gap(6.).items_center()
        .child(recipient_mark(s, to, 16., c))
        .child(label(&format!("To {}", to.name), META, c.secondary).shrink().min_w(0.).max_lines(1))
}

/// Lit selection used on the chrome rail and inside panels.
/// Selection on the window chrome: a quiet lifted row, lighter than an inset panel's edge.
pub(crate) fn rail_selected(node: El, c: &Colors) -> El {
    selected_fill(node, c)
}

fn selected_fill(node: El, c: &Colors) -> El {
    if c.dark {
        node.fill(c.active)
            .border_gradient(1., c.edge_top, c.edge)
            .shadow(1., 2., c.shadow.alpha(0.3))
    } else {
        node.fill(c.active)
            .border_gradient(1., c.edge_soft, c.edge)
            .shadow(1., 2., c.shadow.alpha(0.03))
    }
}

/// A compact return control sunk into its panel: a dark inner well with a deeper top and side
/// edge and a faint lit lower rim. The well is the hit target.
fn recessed(target: El, c: &Colors) -> El {
    well(target, c, 9.)
        .pl(7.)
        .pr(10.)
        .gap(5.)
        .items_center()
        .hover_fill(c.well_hover)
        .cursor(Cursor::Pointer)
}

fn back_control(key: &str, destination: &str, action: &str, height: f32, c: &Colors) -> El {
    recessed(row().key(key)
        .h(height)
        .shrink().min_w(0.)
        .no_window_drag()
        .role("button").label(action).help(action)
        .focusable(true).press_on_return()
        .focus_ring(2., 1.5, c.secondary)
        .child(glyph(&icons::CHEVRON_LEFT, 12., c.secondary).icon_stroke_scale(1.15).a11y_hidden())
        .child(label(destination, META, c.secondary).shrink().min_w(0.).max_lines(1).a11y_hidden()), c)
}

/// The project list's recess, from the theme's well tokens: a shaded upper rim with a deeper
/// inner top shadow than [`well`] gives a short control, a faint lit lower rim, soft sides.
pub(crate) fn list_well(node: El, c: &Colors, radius: f32) -> El {
    node.fill(c.well)
        .radius(radius)
        .continuous_corners()
        .border_gradient(1., c.well_top, c.well_rim)
        .box_shadow(Shadow {
            x: 0.,
            y: 2.,
            blur: 4.,
            spread: 0.,
            color: c.well_shade,
            inset: true,
        })
        .box_shadow(Shadow {
            x: 0.,
            y: 0.,
            blur: 2.,
            spread: 0.,
            color: c.well_side,
            inset: true,
        })
}

/// The shared recessed surface: a darker inner well whose top and sides fall into shadow,
/// closed by a faint lit lower rim.
fn well(node: El, c: &Colors, radius: f32) -> El {
    node.fill(c.well)
        .radius(radius)
        .continuous_corners()
        .border_gradient(1., c.well_top, c.well_rim)
        .box_shadow(Shadow {
            x: 0.,
            y: 1.5,
            blur: 3.,
            spread: 0.,
            color: c.well_shade,
            inset: true,
        })
        .box_shadow(Shadow {
            x: 0.,
            y: 0.,
            blur: 2.,
            spread: 0.,
            color: c.well_side,
            inset: true,
        })
}

fn button(page: Page, s: &State, c: &Colors, name: String) -> El {
    let key = match &page {
        Page::Main => "main".to_owned(),
        Page::Project(id) => format!("project/{id}"),
        Page::Persona { id, .. } => format!("persona/{id}"),
        Page::Worker { thread, .. } | Page::WorkerReference { thread, .. } => format!("worker/{thread}"),
    };
    let selected = conversation_shown(s) && page == s.page;
    let button = row()
        .key(key)
        .w_full()
        .min_h(44.)
        .gap(10.)
        .px(8.)
        .py(6.)
        .items_center()
        .role("button")
        .label(name)
        .focusable(true)
        .radius(8.)
        .continuous_corners()
        .hover_fill(if selected { c.active } else { c.hover })
        .on_press(move |s: &mut State| {
            let mini = matches!(page, Page::Main | Page::Project(_))
                && s.work_area && !s.narrow.get() && s.work_area_state.bench.overlay();
            s.open_conversation(page.clone(), mini);
        });
    if selected {
        rail_selected(button, c)
    } else {
        button.border(1., rune::Color { r: 0., g: 0., b: 0., a: 0. })
    }
}

/// The T3 driver key for a recorded driver kind ("claude" is an older spelling).
fn driver_key(kind: &str) -> &str {
    match kind {
        "claude" | "Claude" => "claudeAgent",
        "Codex" => "codex",
        other => other,
    }
}

fn driver_label(kind: &str) -> &str {
    match driver_key(kind) {
        "codex" => "Codex",
        "claudeAgent" => "Claude",
        "grok" => "Grok",
        "cursor" => "Cursor",
        "opencode" => "OpenCode",
        "pi" => "Pi",
        "muse" => "Muse",
        "antigravity" => "Antigravity",
        other => other,
    }
}

/// The provider's official mark, or a neutral initial (or "?") when Tot has none for it.
fn provider_mark(s: &State, kind: Option<&str>, size: f32, c: &Colors) -> El {
    let key = kind.map(driver_key);
    if key == Some("antigravity") {
        return el()
            .size(size, size)
            .pixels_fit(&s.antigravity, rune::SurfaceFit::Fit);
    }
    if let Some((mark, tinted)) = key.and_then(provider_icons::mark) {
        let node = icon(mark, size);
        return if tinted { node.color(c.text) } else { node };
    }
    let initial = kind
        .and_then(|k| k.chars().find(|ch| ch.is_alphanumeric()))
        .map_or("?".to_string(), |ch| ch.to_uppercase().collect());
    el().size(size, size)
        .radius(size / 2.)
        .fill(c.pill)
        .border(1., c.edge)
        .center()
        .child(label(&initial, TextStyle::new((size * 0.58).round(), 600.).lh(size), c.secondary))
}

/// Compact identity shared by the team list, In flight, and the worker header: provider
/// mark and model.
fn agent_line(s: &State, worker: &Worker, c: &Colors) -> El {
    worker_model_line(s, worker.run.driver_kind.as_deref(), worker.run.model.as_deref(), c)
}

fn worker_model_line(s: &State, driver: Option<&str>, model: Option<&str>, c: &Colors) -> El {
    let mut line = row().shrink().min_w(0.).gap(6.).items_center()
        .child(provider_mark(s, driver.filter(|id| !id.is_empty()), 14., c));
    if let Some(model) = model.map(str::trim).filter(|name| !name.is_empty()) {
        line = line.child(label(&short_model_label(model), META, c.secondary)
            .help(model.to_owned()).min_w(0.).shrink().max_lines(1));
    }
    line
}

/// How long the worker has run (frozen once it stopped), by the host's clock.
fn elapsed_text(s: &State, worker: &Worker) -> Option<String> {
    if let Some(time) = worker.run.timing.as_ref().filter(|time| !time.is_live()) {
        return Some(time.elapsed(0));
    }
    if worker.run.paused || worker.run.status == "paused" { return Some("Paused".into()); }
    match worker.run.status.as_str() {
        "stopped" | "cancelled" | "canceled" | "interrupted" => return Some("Stopped".into()),
        "completed" | "finished" | "done" => return Some("Finished".into()),
        _ => {}
    }
    let timing = worker.run.timing.as_ref()?;
    let now = s.catalog.server_time_ms.saturating_add(s.catalog_received.elapsed().as_millis() as u64);
    Some(timing.elapsed(now))
}

/// Compact singular/plural metadata for active subagents working under a worker.
fn subagent_text(worker: &Worker) -> Option<String> {
    match worker.run.active_subagent_count() {
        0 => None,
        1 => Some("1 subagent".into()),
        n => Some(format!("{n} subagents")),
    }
}

fn subagent_indicator(text_value: &str, thread_id: &str, c: &Colors) -> El {
    row()
        .key(format!("subagents/{thread_id}"))
        .h(18.)
        .px(6.)
        .gap(4.)
        .items_center()
        .radius(5.)
        .continuous_corners()
        .fill(c.pill)
        .child(el().size(5., 5.).radius(3.).fill(c.working))
        .child(label(text_value, BADGE, c.secondary))
}

/// The footer keeps the title clear of the model and clock, even on a narrow card.
fn worker_footer(s: &State, worker: &Worker, status: &str, role: Option<&str>, c: &Colors) -> El {
    worker_footer_with_status(
        s, worker, role, Some(activity::status_slot(&s.activity, status, 13., 14., c)), elapsed_text(s, worker), c,
    )
}

fn team_worker_footer(s: &State, worker: &Worker, status: &str, active: bool, c: &Colors) -> El {
    if !active {
        return worker_footer(s, worker, status, None, c);
    }
    let lead = if matches!(status, "Starting" | "Working") {
        None
    } else if matches!(status, "Needs your response" | "Approval needed") {
        Some(activity::status_slot(&s.activity, status, 13., 14., c))
    } else {
        Some(row().gap(5.).items_center().shrink().min_w(0.)
            .children((status != "Paused").then(|| el().size(6., 6.).radius(3.).fill(c.status(status))))
            .child(label(status, BADGE, c.secondary).shrink().min_w(0.).max_lines(1)))
    };
    let elapsed = elapsed_text(s, worker).filter(|text| text != status);
    worker_footer_with_status(s, worker, None, lead, elapsed, c)
}

fn worker_footer_with_status(
    s: &State, worker: &Worker, role: Option<&str>, status: Option<El>, elapsed: Option<String>, c: &Colors,
) -> El {
    let mut footer = row().w_full().items_center().gap(6.)
        .children(status)
        .child(agent_line(s, worker, c));
    if let Some(role) = role { footer = footer.child(role_pill(role, c)); }
    if let Some(subagents) = subagent_text(worker) {
        footer = footer.child(subagent_indicator(&subagents, &worker.thread_id, c));
    }
    footer = footer.child(el().grow(1.));
    if let Some(time) = elapsed {
        footer = footer.child(label(&time, CODE_META, c.muted)
            .key(format!("elapsed/{}", worker.thread_id)));
    }
    footer
}

/// Remove the provider prefix from familiar Claude model IDs. Keep other models identifiable.
fn worker_model_label(worker: &Worker) -> String {
    let Some(model) = worker.run.model.as_deref().map(str::trim).filter(|m| !m.is_empty()) else {
        return String::new();
    };
    short_model_label(model)
}

fn short_model_label(model: &str) -> String {
    if let Some(name) = model.strip_prefix("GPT-") {
        return name.to_owned();
    }
    if let Some(name) = model.strip_prefix("gpt-") {
        let mut parts = name.split('-');
        let mut title = parts.next().unwrap_or_default().to_string();
        for part in parts {
            let mut letters = part.chars();
            if let Some(first) = letters.next() {
                title.push(' ');
                title.extend(first.to_uppercase());
                title.push_str(letters.as_str());
            }
        }
        return title;
    }
    if let Some(name) = model.strip_prefix("Claude ") {
        return name.to_owned();
    }
    if let Some(rest) = model.strip_prefix("claude-")
        && let Some((family, version)) = rest.split_once('-')
        && let Some(name) = match family {
            "opus" => Some("Opus"), "sonnet" => Some("Sonnet"), "haiku" => Some("Haiku"), _ => None,
        }
        && version.split('-').all(|part| !part.is_empty() && part.len() <= 2 && part.bytes().all(|b| b.is_ascii_digit()))
    {
        return format!("{name} {}", version.replace('-', "."));
    }
    model.to_owned()
}

fn worker_button(
    s: &State,
    project: &Channel,
    worker: &Worker,
    status: &str,
    c: &Colors,
    narrow: bool,
) -> El {
    let title = worker.task_title();
    let role = worker.role();
    let provider = worker
        .run
        .driver_kind
        .as_deref()
        .filter(|k| !k.is_empty())
        .map_or("Unknown provider", driver_label);
    let mut description = vec![title.clone(), status.to_string()];
    if let Some(role) = &role {
        description.push(role.clone());
    }
    description.push(provider.to_string());
    if let Some(model) = worker.run.model.as_deref().filter(|m| !m.is_empty()) {
        description.push(model.to_string());
    }
    if let Some(subagents) = subagent_text(worker) {
        description.push(subagents);
    }
    if let Some(time) = elapsed_text(s, worker) {
        description.push(time);
    }

    let page = Page::Worker {
        project: project.id.clone(),
        thread: worker.thread_id.clone(),
    };
    col()
        .key(format!("worker/{}", worker.thread_id))
        .w_full()
        .min_h(if narrow { 56. } else { 50. })
        .px(8.)
        .py(7.)
        .gap(6.)
        .radius(8.)
        .continuous_corners()
        .role("button")
        .label(description.join(" · "))
        .focusable(true)
        .hover_fill(c.well_hover)
        .cursor(Cursor::Pointer)
        .on_press(move |s: &mut State| s.open(page.clone()))
        .child(label(&title, LABEL, c.text).w_full().max_lines(2))
        .child(worker_footer(s, worker, status, role.as_deref().filter(|_| !narrow), c))
}

const RAIL_ROW_PAD: f32 = 10.;
/// The rail's content (search field, project card, footer) ends this far before its edge.
const RAIL_TRAILING_PAD: f32 = 8.;


fn rail_mark(icon: El) -> El {
    el().size(22., 22.).center().child(icon)
}

/// Whether a conversation (Tot chat, a project or a worker) is what the main pane shows, so
/// its row may read as selected. Full-panel tools cover the conversation.
fn conversation_shown_under_work_area(s: &State) -> bool {
    !s.show_personas && !s.show_groups && !s.show_review && !s.surfaces.is_open()
}

fn transcript_rows_key(page: &Page) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    format!("{page:?}").hash(&mut hasher);
    format!("transcript-rows:{:x}", hasher.finish())
}

pub(crate) fn conversation_shown(s: &State) -> bool {
    conversation_shown_under_work_area(s) && (!s.work_area || s.work_area_state.bench.split())
}

pub(crate) fn worker_transcript_shown(s: &State) -> bool {
    conversation_shown(s) || (conversation_shown_under_work_area(s) && s.work_area
        && work_area_view::mini_chat_shown(&s.work_area_state, s.narrow.get())
        && !s.work_area_state.mini_chat.minimized && !s.work_area_state.reveal.lingering())
}

/// The native desktop sidebar ends in Usage and Settings wherever the app owns its window: a
/// packaged or paired Mac, Linux or Windows client alike. The embedded iPhone view has its own.
fn shows_sidebar_footer(s: &State) -> bool {
    !s.embedded
}

fn unread_divider(c: &Colors) -> El {
    let line = || el().grow(1.).h(1.).fill(c.accent.alpha(0.32));
    row().key("unread-divider").min_h(18.)
        .items_center().gap(10.).role("separator").label("New messages")
        .child(line()).child(label("New messages", META, c.prose)).child(line())
}

fn unread_dot(s: &State, key: &str, reply: Option<&str>, c: &Colors) -> Option<El> {
    let reply = reply?;
    (s.reply_is_unread(key, reply) && !s.reading_latest(key)).then(||
        el().key(format!("sidebar-unread/{key}")).size(6., 6.).radius(3.)
            .fill(c.accent.alpha(0.85)).role("image").label("Unread reply").help("Unread reply"))
}

/// The phone sits before the unread dot so the dot keeps the row's trailing edge.
fn home_trailing(s: &State, c: &Colors) -> El {
    row().items_center().gap(4.)
        .children(voice_strip::sidebar_call_button(s, c))
        .children(unread_dot(s, "main", s.catalog.latest_reply_id.as_deref(), c))
}

fn feed_icon(s: &State, c: &Colors, status: &str) -> El {
    // A provider can wait on a tool between steps without asking the user anything.
    if matches!(status, "Waiting" | "Starting") {
        return activity::status_slot(&s.activity, "Working", 17., 22., c);
    }
    if Colors::needs_attention(status) || status == "Needs you" {
        return el().size(22., 22.).center().child(glyph(&icons::STATUS_WAITING, 16.,
            Color { r: 0.96, g: 0.73, b: 0.41, a: 1. }));
    }
    activity::status_slot(&s.activity, status, 17., 22., c)
}

fn feed_run_meta(s: &State, c: &Colors, driver: Option<&str>, model: Option<&str>,
    effort: Option<&str>, elapsed: Option<String>) -> El {
    let mut meta = row().w_full().items_center().gap(6.)
        .child(worker_model_line(s, driver, model, c));
    if let Some(effort) = effort {
        meta = meta.child(label(effort, META, c.muted).max_lines(1));
    }
    if let Some(time) = elapsed {
        meta = meta.child(el().grow(1.)).child(label(&time, META.mono(), c.secondary).max_lines(1));
    }
    meta
}

fn feed_row(s: &State, c: &Colors, item: El, title: &str, project: &str, project_icon: El, status: &str,
    preview: &str) -> El {
    let summary = if feed_rank(status) == 0 {
        Color { r: 0.96, g: 0.73, b: 0.41, a: 1. }
    } else { c.secondary };
    let title_line = label(title, NAV, c.text).w_full().max_lines(1).help(title.to_owned());
    let body = if feed_rank(status) <= 1 || matches!(status, "Paused" | "Checkout wait") {
        col().w_full().gap(2.).child(title_line)
            .child(row().w_full().items_center().gap(6.)
                .child(project_icon)
                .child(label(project, META, c.secondary).min_w(0.).grow(1.).truncate().help(project.to_owned()))
                .child(if feed_rank(status) == 0 {
                    let badge = if status == "Approval needed" { "Approval" } else { "Needs you" };
                    label(badge, BADGE, summary).px(6.).py(2.).radius(5.).fill(summary.alpha(0.12))
                } else if status == "Checkout wait" {
                    label("Waiting", BADGE, c.paused).px(6.).py(2.).radius(5.).fill(c.paused_bg)
                } else { feed_icon(s, c, status) }))
    } else {
        let mut copy = col().min_w(0.).grow(1.).gap(2.).child(title_line);
        if !preview.is_empty() {
            copy = copy.child(label(preview, META, summary).w_full().max_lines(1).help(preview.to_owned()));
        }
        row().w_full().items_center().gap(8.)
            .child(project_icon.help(project.to_owned())).child(copy)
            .child(feed_icon(s, c, status))
    };
    item.w_full().min_h(54.).py(8.).px(9.).items_center().radius(9.)
        .role("button").focusable(true).cursor(Cursor::Pointer)
        .label(format!("{project} · {title} · {status} · {preview}"))
        .child(body)
}

fn feed_toggle(s: &mut State, key: &str) {
    s.feed_menu = None;
    s.preview_event = (s.preview_event.as_deref() != Some(key)).then(|| key.to_owned());
}

fn feed_action(name: &'static str, icon: &'static rune::Icon, c: &Colors, run: impl Fn(&mut State) + 'static) -> El {
    row().min_h(30.).px(8.).gap(6.).items_center().radius(6.).hover_fill(c.hover)
        .role("button").label(name).cursor(Cursor::Pointer).focusable(true)
        .on_press(move |s: &mut State| { s.feed_menu = None; run(s); })
        .child(glyph(icon, 13., c.secondary)).child(label(name, META, c.text))
}

fn feed_entry(s: &State, key: &str, c: &Colors, head: El, detail: El, actions: Vec<El>) -> El {
    let expanded = s.preview_event.as_deref() == Some(key);
    let click = key.to_owned();
    let menu = click.clone();
    let target = format!("entry-{key}");
    let scope = "worker-scroll";
    let head = head.key(format!("feed-{key}")).expanded(expanded)
        .on_press_tx(move |s: &mut State, tx: &mut rune::Tx| {
            feed_toggle(s, &click);
            if s.preview_event.is_some() {
                s.feed_return.set(Some(s.feed_scroll.get()));
                tx.scroll_into_view_in(scope, target.clone());
            } else if let Some(y) = s.feed_return.take() {
                tx.scroll_to_with(scope, 0., y, RAIL_MOTION);
            }
        })
        .on_secondary_press(move |s: &mut State, point, _| s.feed_menu = Some((menu.clone(), point)));
    // As in Finished, move the clip edge and the following rows on one spring.
    // Keep the contents mounted so reversing direction never creates an exit ghost.
    let drawer = col().key(format!("details-{key}")).w_full().min_h(0.)
        .clip_rounded(0.).frame_motion(RAIL_MOTION)
        .child(col().w_full().pb(4.).child(detail)
            .child(row().w_full().px(4.).pt(4.).gap(3.)
                .border_sides([1., 0., 0., 0.], c.edge)
                .children(actions.into_iter().map(|action| action.grow(1.).justify_center()
                    .fill(c.text.alpha(0.055)).border(1., c.edge_soft)))));
    // Keep hover and selection on one surface through both directions of the drawer animation.
    let entry = col().key(format!("entry-{key}")).w_full().hover_fill(c.active).frame_motion(RAIL_MOTION)
        .radius(10.).continuous_corners().clip_rounded(10.);
    let entry = if expanded { rail_selected(entry, c) } else { entry };
    entry.child(head).child(if expanded { drawer } else { drawer.h(0.).inert().a11y_hidden() })
}

fn worker_actions(s: &State, c: &Colors, project: &Channel, worker: &Worker, status: &str) -> Vec<El> {
    let page = Page::Worker { project: project.id.clone(), thread: worker.thread_id.clone() };
    let open = match status {
        "Approval needed" => "Review request",
        "Needs your response" => "View question",
        _ => "Open thread",
    };
    let mut actions = vec![feed_action(open, &crate::hugeicons::MESSAGE_SQUARE_TEXT, c, move |s| s.open(page.clone()))];
    if s.can_operate
        && let Some(env) = s.catalog.environment_id.clone()
        && let Some(run) = worker.run.exact_run_id().map(str::to_owned)
    {
        let thread = worker.thread_id.clone();
        if s.waiting_for_checkout(&thread, &run) {
            let busy = s.worker_action.is_pending() && s.worker_target.as_ref().is_some_and(|(_, t, r)| t == &thread && r == &run);
            actions.push(feed_action("Cancel wait", &icons::CLEAR, c, move |s| {
                s.checkout_waits.retain(|(_, t, r)| t != &thread || r != &run);
            }).disabled(busy));
            return actions;
        }
        let (action, name, icon) = match status {
            "Paused" if worker.run.active_run_id.is_some() => {
                actions.push(feed_action("Pausing…", &icons::PAUSE, c, |_| {}).disabled(true));
                return actions;
            }
            "Paused" => ("resume", "Resume", &icons::PLAY),
            "Working" | "Starting" | "Waiting" => ("pause", "Pause", &icons::PAUSE),
            _ => return actions,
        };
        actions.push(feed_action(name, icon, c, move |s| {
            s.control_worker_thread(action, env.clone(), thread.clone(), run.clone());
        }).disabled(s.worker_action.is_pending()));
    }
    actions
}

fn feed_popup(s: &State, c: &Colors, size: (f32, f32)) -> Option<El> {
    let (key, point) = s.feed_menu.as_ref()?;
    let actions = s.catalog.project_bots.iter().find_map(|project| {
        TeamRoster::new(s, project).workers.into_iter().find_map(|(worker, state)| {
            let state = state?;
            (worker.thread_id == *key).then(|| worker_actions(s, c, project, worker, state))
        })
    })?;
    let title = if s.preview_event.as_ref() == Some(key) { "Collapse" } else { "Show details" };
    let key = key.clone();
    let menu = floating_surface(col().padding(5.).w(176.).gap(2.)
        .child(feed_action(title, &crate::hugeicons::VIEW, c, move |s| feed_toggle(s, &key)))
        .children(actions), c, 10.);
    Some(el().key("feed-menu").pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .child(el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .on_background_press(|s: &mut State| s.feed_menu = None)
            .on_secondary_press(|s: &mut State, _, _| s.feed_menu = None))
        .child(menu.absolute(point.x.min(size.0 - 184.), point.y.min(size.1 - 116.))))
}

fn feed_rank(state: &str) -> u8 {
    match state {
        "Needs you" | "Needs your response" | "Approval needed" => 0,
        "Working" | "Starting" | "Waiting" => 1,
        "Queued" => 2,
        "Finished" => 4,
        _ => 3,
    }
}

/// Keep each thread in its original slot through queue, tool waits, pause and resume.
/// A verified decision can move to the top when nobody is inspecting a row.
pub(super) fn update_activity_order(s: &mut State) {
    if s.catalog.activity_workers_current == Some(false) { return; }
    let mut workers: Vec<_> = s.catalog.project_bots.iter().flat_map(|p| &p.workers).collect();
    workers.sort_by_key(|w| (
        s.activity_order.get(&w.thread_id).copied().unwrap_or(usize::MAX),
        feed_rank(w.run.non_attention_activity().unwrap_or("")),
    ));
    if s.preview_event.is_none() && s.feed_menu.is_none() {
        workers.sort_by_key(|w| s.decisions.live_attention_for_thread(&w.thread_id).is_none());
    }
    s.activity_order = workers.into_iter().enumerate().map(|(i,w)| (w.thread_id.clone(), i)).collect();
}

fn feed_note(c: &Colors, text: &str, status: &str) -> El {
    let prompt = feed_rank(status) == 0;
    let block = col().w_full().px(10.).pb(3.);
    let note = label(text, META, c.text).key("latest-update").w_full().wrap_anywhere().help(text.to_owned());
    block.child(if prompt { note.max_lines(4) } else { note.h(32.).max_lines(2) })
}

fn live_update(s: &State, c: &Colors, key: &str, worker: &Worker, status: &str) -> Option<El> {
    if let Some(request) = s.decisions.pending_for_thread(&worker.thread_id) {
        let prompt = request.questions.first().map(|q| q.question.as_str())
            .or(request.summary.as_deref()).unwrap_or(&request.title);
        return Some(feed_note(c, prompt, status));
    }
    if status == "Checkout wait" {
        return Some(feed_note(c, "This thread will resume when the folder is free.", status));
    }
    let text = (s.feed_update.key == key && s.feed_update.run.as_deref() == worker.run.exact_run_id())
        .then_some(s.feed_update.text.as_deref()).flatten()
        .or(worker.preview.as_deref()).filter(|text| !text.trim().is_empty())
        .unwrap_or(if status == "Paused" { "Resume to continue from this point." } else { "Waiting for the first update…" });
    Some(feed_note(c, text, status))
}

fn sidebar_activity(s: &State, c: &Colors, projects: El) -> El {
    let mut live = Vec::new();
    for project in &s.catalog.project_bots {
        for (worker, status) in TeamRoster::new(s, project).workers {
            if let Some(state) = status.filter(|state| *state != "Snoozed") {
                let waiting = state == "Paused" && worker.run.exact_run_id()
                    .is_some_and(|run| s.waiting_for_checkout(&worker.thread_id, run));
                live.push((project, worker, if waiting { "Checkout wait" } else { state }));
            }
        }
    }
    live.sort_by_key(|(_, w, _)| s.activity_order.get(&w.thread_id).copied().unwrap_or(usize::MAX));
    let mut history: Vec<_> = s.catalog.project_bots.iter().flat_map(|project| {
        project.settled_workers().iter().filter(move |past|
            !project.workers.iter().any(|w| w.thread_id == past.thread_id)
        ).map(move |past| (project, past))
    }).collect();
    history.sort_by_key(|(_, worker)| {
        let finished = worker.finished_at_ms.or_else(|| worker.timing.as_ref()?.end_ms);
        (std::cmp::Reverse(finished), &worker.thread_id)
    });
    let finished = history.len();
    let count = live.len();
    let mut items = col().key("live-jobs").w_full();
    let body = col().w_full().grow(1.).min_h(0.);
    let mut past = col().key("finished-entries").w_full();
    let expanded_history = s.finished_open && finished > 0;
    let show_live = !s.insights.projects_open && !expanded_history;
    let mut empty_state = None;
    if count == 0 {
        let unavailable = s.catalog_error.is_some() || (s.catalog_loaded && !s.catalog.waiting_for_workers
            && s.catalog.activity_workers_current == Some(false));
        if unavailable {
            empty_state = Some(label("Activity unavailable", META, c.muted).px(10.));
        }
    }
    for (project, worker, status) in live {
        // A continuation changes the run, but keeps the same drawer and scroll anchor.
        let key = worker.thread_id.as_str();
        let expanded = s.preview_event.as_deref() == Some(key);
        let title = worker.task_title();
        let distinct = |text: &&str| !text.trim().is_empty() && text.trim() != title.trim();
        let update = worker.preview.as_deref().filter(distinct);
        let preview = if expanded { &project.name } else { update.unwrap_or(&project.name) };
        let detail = {
            let mut lines = col().w_full().pb(8.).gap(6.)
                .children(live_update(s, c, key, worker, status));
            let time = if let Some(timing) = &worker.run.timing {
                let now = s.catalog.server_time_ms.saturating_add(s.catalog_received.elapsed().as_millis() as u64);
                Some(timing.elapsed(now))
            } else { None };
            lines = lines.child(feed_run_meta(s, c, worker.run.driver_kind.as_deref(),
                worker.run.model.as_deref(), worker.run.reasoning_label.as_deref(), time).px(10.));
            lines
        };
        let size = if feed_rank(status) <= 1 || matches!(status, "Paused" | "Checkout wait") { 16. } else { 20. };
        let head = feed_row(s, c, row(), &title, &project.name, mark(s, Some(project), size, c),
            status, preview);
        let actions = worker_actions(s, c, project, worker, status);
        let entry = feed_entry(s, key, c, head, detail, actions);
        if status == "Finished" { past = past.child(entry); }
        else { items = items.child(entry); }
    }
    let mut well_body = col().w_full().grow(1.).min_h(0.).mt(10.).child(projects);
    if count == 0 {
        well_body = well_body.children(empty_state.filter(|_| show_live))
            .child(el().key("finished-space").h(0.).grow(if show_live { 1. } else { 0. }).frame_motion(RAIL_MOTION));
    } else {
        well_body = well_body.pt(6.).border_sides([1.,0.,0.,0.],c.edge_soft);
        let offset = s.feed_scroll.clone();
        let restore = s.feed_return.clone();
        let active = col().key("worker-scroll")
            .on_scroll_offset(move |pos| {
                offset.set(pos.offset[1]);
                if matches!(pos.source, rune::ScrollSource::Direct | rune::ScrollSource::Momentum) {
                    restore.set(None);
                }
            })
            .w_full().h(0.).grow(if show_live { 1. } else { 0. }).min_h(0.).frame_motion(RAIL_MOTION)
            .clip_rounded(0.).scroll(ScrollSpec { stick_bottom: false }).child(items);
        well_body = well_body.child(if show_live { active } else { active.inert().a11y_hidden() });
    }
    if finished > 0 {
        well_body = well_body.child(team_disclosure(s, c, "Finished", finished, expanded_history)
            .key("feed-finished").min_h(34.).frame_motion(RAIL_MOTION)
            .on_press(|s: &mut State| {
                s.pins.close_menu();
                s.insights.projects_open = false;
                s.finished_open = !s.finished_open;
                s.preview_event = None;
            }));
        for (project, worker) in history {
            let page = Page::Worker { project: project.id.clone(), thread: worker.thread_id.clone() };
            let status = worker.status_label();
            let item = row().key(format!("finished-{}", worker.thread_id)).hover_fill(c.hover)
                .on_press(move |s: &mut State| s.open(page.clone()));
            past = past.child(feed_row(s, c, item, &worker.task_title(), &project.name,
                mark(s, Some(project), 20., c), status, &project.name));
        }
        let drawer = col().key("finished-scroll").w_full().h(0.).min_h(0.)
            .grow(if expanded_history { 1. } else { 0. }).frame_motion(RAIL_MOTION)
            .clip_rounded(0.)
            .scroll(ScrollSpec { stick_bottom: false }).child(past);
        well_body = well_body.child(if expanded_history { drawer } else { drawer.inert().a11y_hidden() });
    }
    body.child(well_body)
}

fn navigation(s: &State, c: &Colors, width: f32, narrow: bool, height: f32) -> El {
    let row_h = if s.embedded { 44. } else { SIDEBAR_HOME_H };
    let pad = if narrow { 4. } else { 8. };
    let mut shell = col()
        .key("channels")
        .w(width)
        .h_full()
        .min_h(0.)
        .pl(pad)
        .pr(if narrow { pad } else { RAIL_TRAILING_PAD })
        .pt(if !narrow { DESKTOP_RAIL_TOP } else if s.embedded { 6. } else { 0. });

    let activity_rail = !s.embedded;
    let mut nav = col().w_full().grow(1.).min_h(0.);
    let mut primary = col().w_full().gap(1.);
    // One orb row is both Tot's identity and the way back to the main conversation.
    let home_selected = conversation_shown(s) && s.page == Page::Main;
    let home_name = if crate::development_directory().is_some() { crate::main_chat_name() } else { "Tot chat" };
    let home = button(Page::Main, s, c, home_name.into())
        .min_h(row_h)
        .pl(RAIL_ROW_PAD)
        .py(4.)
        .key("main")
        .child(rail_mark(mark(s, None, 22., c)))
        .child(label(
            home_name,
            if home_selected { NAV } else { NAV_ITEM },
            if home_selected { c.text } else { c.secondary },
        ).grow(1.))
        .child(home_trailing(s, c))
        .hover_group();
    if activity_rail {
        shell = shell.child(home);
        nav = nav.pt(1.);
    } else {
        primary = primary.child(if narrow && s.embedded { row().w_full().pr(112.).child(home) } else { home });
    }

    let personas_selected = s.show_personas || (conversation_shown(s) && matches!(s.page, Page::Persona { .. }));
    let foreground = if personas_selected { c.text } else { c.secondary };
    let mut personas = utility("open-personas", "Personas", c)
        .min_h(row_h).press_on_return()
        .on_press(State::open_personas)
        .child(rail_mark(glyph(&icons::PERSONAS, 17., foreground)))
        .child(label("Personas", if personas_selected { NAV } else { NAV_ITEM }, foreground).grow(1.));
    if s.catalog.personas.iter().any(|p| {
        let primary = p.threads.iter().find(|t| Some(t.thread_id.as_str()) == p.thread_id.as_deref());
        (!primary.is_some_and(|t| t.unread == Some(false)) &&
            unread_dot(s, &p.id, p.latest_reply_id.as_deref(), c).is_some()) ||
            p.threads.iter().any(|t| t.unread == Some(true) &&
                Some(t.thread_id.as_str()) != p.thread_id.as_deref() &&
                unread_dot(s, &t.thread_id, t.latest_reply_id.as_deref(), c).is_some())
    }) {
        personas = personas.child(el().key("sidebar-unread/personas").size(6., 6.).radius(3.)
            .fill(c.accent.alpha(0.85)).role("image").label("Unread persona replies"));
    }
    let personas = if personas_selected && (!activity_rail || s.insights.home()) {
        rail_selected(personas.current(rune::Current::Page), c)
    } else { personas };
    let foreground = if s.show_groups { c.text } else { c.secondary };
    let mut chats = utility("open-groups", "Chats", c)
        .min_h(row_h)
        .on_press(State::open_groups)
        .child(rail_mark(glyph(&crate::hugeicons::MESSAGE_SQUARE_TEXT, 16., foreground)))
        .child(label("Chats", if s.show_groups { NAV } else { NAV_ITEM }, foreground).grow(1.));
    if s.catalog.groups.iter().any(|g| !g.working.is_empty()) {
        chats = chats.child(activity::working_glyph(&s.activity, 10., 11., "Working"));
    }
    if s.catalog.groups.iter().any(|g| group_chat::unread(s, g)) {
        chats = chats.child(el().key("sidebar-unread/groups").size(6., 6.).radius(3.)
            .fill(c.accent.alpha(0.85)).role("image").label("Unread chat replies"));
    }
    let chats = if s.show_groups && (!activity_rail || s.insights.home()) { rail_selected(chats, c) } else { chats };
    if activity_rail && !s.insights.home() {
        nav = nav.child(insights::details(s, c, width));
    } else {
        let count = s.catalog.project_bots.len().to_string();
        let open = activity_rail && s.insights.projects_open;
        let header = if activity_rail {
            let hover = rune::Curve::tween(0.14, rune::Easing::EASE_OUT);
            let projects = utility("open-projects", "Projects", c).min_h(row_h).grow(1.)
                .frame_motion(RAIL_MOTION).hover_motion(hover, hover)
                .expanded(open).cursor(Cursor::Pointer).press_on_return()
                .on_press(|s: &mut State| {
                    s.pins.close_menu();
                    s.insights.projects_open = !s.insights.projects_open;
                    s.finished_open = false;
                    s.preview_event = None;
                })
                .child(rail_mark(glyph(&crate::hugeicons::FOLDER, 17., c.secondary)))
                .child(label("Projects", if open { NAV } else { NAV_ITEM }, if open { c.text } else { c.secondary }).grow(1.))
                .child(label(&count, META, c.muted))
                .child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted)
                    .rotate(if open { std::f32::consts::FRAC_PI_2 } else { 0. })
                    .rotate_motion(RAIL_MOTION));
            let projects = if open { projects.fill(c.hover) } else { projects };
            row().w_full().items_center().motion(RAIL_MOTION).child(projects)
        } else {
            row().w_full().pl(RAIL_ROW_PAD).pr(4.).pt(12.).pb(3.).gap(3.).items_center()
                .child(label("Projects", SECTION, c.muted)).child(label(&count, META, c.muted))
                .child(el().grow(1.))
        };
        let controls = row().key("project-controls").items_center()
            .child(project_palette::trigger(c, s.palette.open))
            .child(add_project::button(s, c).size(28., 28.));
        let header = header.child(if activity_rail {
            let controls = controls.w(if open { 56. } else { 0. }).clip_rounded(0.)
                .frame_motion(RAIL_MOTION).opacity(if open { 1. } else { 0. }).opacity_motion(RAIL_MOTION);
            if open { controls } else { controls.inert().a11y_hidden() }
        } else { controls });

        // Inset the rows without shifting their icon and status columns.
        let project_inset = if activity_rail { 0. } else { 5. };
        let mut projects = col().key("project-scroll")
            .w_full()
            .shrink()
            .min_h(0.)
            .gap(2.)
            .clip_rounded(8.)
            .scroll_margin(10.)
            .scroll_edge_fade(14.)
            .scroll(ScrollSpec {
                stick_bottom: false,
            });
        let visible = s.catalog.project_bots.len();
        let colors = *c;
        let project_row = move |s: &State, i: usize| {
            let c = &colors;
            let p = &s.catalog.project_bots[i];
            let selected = conversation_shown(s)
                && matches!(&s.page, Page::Project(id) | Page::Worker { project: id, .. } if id == &p.id);
            let menu_id = p.id.clone();
            let focus_pin = s.can_chat && !s.pins.is_pending(&p.id);
            let mut item = button(Page::Project(p.id.clone()), s, c, p.name.clone())
                .hover_fill(if selected { c.active } else { c.hover })
                .min_h(row_h)
                .pl(RAIL_ROW_PAD - project_inset).pr(RAIL_TRAILING_PAD - project_inset)
                .py(3.)
                .on_secondary_press(move |s: &mut State, press, tx| {
                    s.pins.open_menu(menu_id.clone(), press);
                    tx.focus_when_shown(if focus_pin { "project-menu-pin" } else { "project-menu-chat" }, true);
                })
                .child(rail_mark(mark(s, Some(p), 20., c)))
                .child(
                    label(
                        &p.name,
                        if selected { NAV } else { NAV_ITEM },
                        if selected { c.text } else { c.secondary },
                    )
                    .grow(1.)
                    .shrink()
                    .min_w(0.)
                    .max_lines(1),
                );
            if selected && !matches!(s.page, Page::Project(_)) {
                item = rail_selected(item, c);
            }
            let unread = unread_dot(s, &p.id, p.latest_reply_id.as_deref(), c);
            let slot_key = format!("sidebar-status/{}", p.id);
            let status = activity::channel_sidebar_status(p, &s.decisions);
            if let Some(id) = p.project_id.as_deref()
                && let Some((count, hint)) = s.review.project_summary(id)
            {
                let page = Page::Project(p.id.clone());
                let title = p.name.clone();
                let project_id = id.to_owned();
                let badge = row().key(format!("sidebar-review/{}", p.id))
                    .h(18.).px(5.).gap(3.).center().radius(6.).fill(c.pill)
                    .role("button").label(&hint).help(&hint).hover_fill(c.hover)
                    .cursor(Cursor::Pointer).focusable(true).press_on_return()
                    .on_press_tx(move |s: &mut State, tx| {
                        if s.page != page || !conversation_shown(s) { s.open(page.clone()); }
                        review::open_project_pulls(s, &project_id, &title, tx);
                    })
                    .child(glyph(&crate::hugeicons::GIT_PULL_REQUEST, 12., c.secondary))
                    .child(label(&count.to_string(), BADGE, c.secondary));
                if !p.pinned && unread.is_none() && matches!(status, None | Some("Working")) {
                    let t = s.review.spinner_space(id, status.is_some());
                    let mut indicators = row().items_center().child(badge);
                    if t > 0. {
                        indicators = indicators.child(row().w(22. * t).h(16.).justify_end()
                            .clip_rounded(0.).opacity(t)
                            .child(activity::working_glyph(&s.activity, 12., 16., "Working").key(slot_key)));
                    }
                    return item.child(indicators);
                }
                item = item.child(badge);
            }
            if status.is_some() || p.pinned {
                item = item.children(unread);
                if let Some(state) = status {
                    item = item.child(activity::status_slot(&s.activity, state, 12., 16., c).key(slot_key.clone()));
                }
                // On the phone a running project is still visibly pinned, even while showing activity.
                if p.pinned && (s.embedded || status.is_none()) {
                    let pin = el().key(format!("sidebar-pin/{}", p.id))
                        .size(16., 16.)
                        .center()
                        .help("Pinned")
                        .label("Pinned")
                        .child(glyph(&icons::PIN, 11., c.muted.alpha(0.75)));
                    item = item.child(if status.is_none() {
                        el().key(slot_key).size(16., 16.).center().child(pin)
                    } else { pin });
                }
            } else {
                item = item.child(el().key(slot_key).size(16., 16.).center().children(unread));
            }
            item
        };
        if visible > 24 {
            projects = projects.child(col().w_full().gap(2.).growth(rune::GrowthSpec::default())
                .virtual_rows(visible, row_h,
                    |s: &State, i| format!("project/{}", s.catalog.project_bots[i].id).into(),
                    project_row).virtual_overscan(0.5, 0.5));
        } else {
            projects = projects.children((0..visible).map(|i| project_row(s, i)));
        }
        if let Some(err) = &s.catalog_error {
            projects = projects.child(label(err, META, c.waiting).w_full().wrap().padding(10.));
        } else if visible == 0 {
            let msg = if s.refresh.is_pending() {
                "Loading…"
            } else {
                "No projects"
            };
            projects = projects.child(label(msg, META, c.muted).padding(10.));
        }
        let group = col().key("project-group").w_full().min_h(0.).shrink();
        let group = if activity_rail {
            let drawer = group.h(0.).grow(if open { 1. } else { 0. }).frame_motion(RAIL_MOTION)
                .clip_rounded(0.).child(projects.h_full());
            if open { drawer } else { drawer.inert().a11y_hidden() }
        } else {
            list_well(group, c, 8. + project_inset).padding(project_inset)
                .mb(if shows_sidebar_footer(s) { 0. } else { 4. })
                .child(projects)
        };
        nav = if activity_rail {
            nav.child(chats).child(personas).child(header)
                .child(sidebar_activity(s, c, group).key("rail-activity").frame_motion(RAIL_MOTION))

        } else {
            nav.child(primary.child(personas).child(chats)).child(header).child(group)
        };
        if let Some(err) = &s.pins.error {
            nav = nav.child(project_pin::error_banner(
                err,
                c,
                narrow,
                |s: &mut State| {
                    s.retry_project_pin();
                },
                |s: &mut State| s.pins.dismiss_error(),
            ));
        }
        if !activity_rail { nav = nav.child(el().grow(1.)); }
    }


    // Keep both moving panels clipped between the fixed home row and footer.
    if activity_rail {
        let home = s.insights.home();
        let (key, edge) = if home {
            ("rail-home", rune::Edge::Top)
        } else {
            ("rail-usage", rune::Edge::Bottom)
        };
        let page = col().w_full().grow(1.).min_h(0.).key(key)
            .transition(rune::Transition::move_edge(edge).fade_last(0.01))
            .transition_motion(RAIL_SLIDE, RAIL_SLIDE).child(nav.instant_entrances());
        let rail = col().w_full().h(0.).grow(1.).min_h(0.).clip_rounded(0.);
        let chart = (height >= 480. || !home).then(|| insights::token_summary(s, c));
        nav = if home {
            rail.child(page).children(chart)
        } else {
            rail.children(chart).child(page)
        };
    }
    let mut nav = shell.child(nav);
    if narrow || !s.rail_hidden {
        nav = nav.children(voice_strip::docked(s, c));
    }
    if s.phone_host.is_some() {
        nav = nav.child(phone_sidebar_footer(c));
    } else if shows_sidebar_footer(s) {
        nav = nav.child(sidebar_footer(s, c));
    }
    nav
}

/// Keep the same footer destinations as desktop, but present the phone's native sheets.
fn phone_sidebar_footer(c: &Colors) -> El {
    use crate::PhoneDestination;
    let open = |destination| move |s: &mut State| {
        if let Some(phone) = &s.phone_host { (phone.open)(destination); }
    };
    row().key("phone-sidebar-footer").w_full().items_center().gap(6.).mt(8.).mb(4.)
        .child(utility("phone-usage", "Usage", c)
            .min_h(44.).grow(1.)
            .on_press(open(PhoneDestination::Usage))
            .child(rail_mark(glyph(&icons::USAGE, 16., c.secondary)))
            .child(label("Usage", NAV_ITEM, c.secondary)))
        .child(well(utility("phone-settings", "Settings", c)
            .size(44., 44.).px(0.).justify_center()
            .on_press(open(PhoneDestination::Settings))
            .child(glyph(&icons::SETTINGS, 17., c.secondary)), c, 9.))
}

fn sidebar_footer(s: &State, c: &Colors) -> El {
    use crate::desktop_surfaces::fleet::SidebarUpdateVisual;

    let hit = if s.embedded { 44. } else { DESKTOP_FOOTER_ROW };
    let active = s.surfaces.active();
    let usage = active == Some(DesktopSurface::Usage);
    let settings = active == Some(DesktopSurface::Settings);
    let desktop = !s.embedded;
    let mut usage_row = utility("usage", "Usage", c)
        .on_press(move |s: &mut State| {
            if desktop {
                s.pins.close_menu();
                s.insights.open_usage(&mut s.surfaces);
            } else { s.open_surface(DesktopSurface::Usage); }
        })
        .grow(1.)
        .min_h(hit)
        .child(rail_mark(glyph(&icons::USAGE, 16., if usage { c.text } else { c.secondary })))
        .child(label("Usage", if usage { NAV } else { NAV_ITEM }, if usage { c.text } else { c.secondary }));
    if desktop { usage_row = usage_row.grow(0.).pr(11.).cursor(Cursor::Pointer); }
    if usage || (desktop && s.insights.panel == insights::Panel::Stats) {
        usage_row = rail_selected(usage_row, c);
    }
    let popover_open = s.surfaces.sidebar_update_open();
    let visual = s.surfaces.sidebar_update_visual();
    let preview_trigger = |button: El, help: String| {
        if s.surfaces.can_preview_update() {
            button.on_hover_change(|s: &mut State, inside, _| s.surfaces.hover_update_trigger(inside))
                .hover_delays(std::time::Duration::from_millis(180), std::time::Duration::from_millis(180))
        } else {
            button.help(help)
        }
    };
    let update = s.surfaces.sidebar_update_visible().then(|| {
        let tooltip = s.surfaces.sidebar_ready_version()
            .map(|version| format!("Update to Tot {version}"))
            .unwrap_or_else(|| s.surfaces.sidebar_update_tooltip());
        let glyph_node = match visual {
            SidebarUpdateVisual::Progress(pct) => {
                crate::activity::update_ring_glyph(&s.activity, c, pct, 18.)
            }
            SidebarUpdateVisual::Working => {
                crate::activity::working_glyph(&s.activity, 18., 18., &tooltip)
            }
            SidebarUpdateVisual::Warning => glyph(&icons::UPDATE, 16., c.waiting),
            SidebarUpdateVisual::Error => glyph(&icons::UPDATE, 16., c.error),
            SidebarUpdateVisual::Complete => glyph(&icons::STATUS_DONE, 16., c.working),
            SidebarUpdateVisual::Available => glyph(&icons::UPDATE, 17., c.text),
        };
        let btn = preview_trigger(utility("sidebar-update", &tooltip, c), tooltip)
            .size(hit, hit)
            .px(0.)
            .justify_center()
            .cursor(Cursor::Pointer)
            .on_press(|s: &mut State| {
                s.surfaces.toggle_sidebar_update_popover();
            })
            .child(glyph_node);
        if popover_open {
            rail_selected(btn.radius(9.), c)
        } else {
            match visual {
                SidebarUpdateVisual::Error => btn
                    .radius(9.)
                    .continuous_corners()
                    .fill(c.waiting_bg)
                    .border(1., c.error.alpha(0.45))
                    .hover_fill(c.waiting_bg.mix(c.hover, 0.35)),
                SidebarUpdateVisual::Warning => btn
                    .radius(9.)
                    .continuous_corners()
                    .fill(c.waiting_bg)
                    .border(1., c.waiting.alpha(0.45))
                    .hover_fill(c.waiting_bg.mix(c.hover, 0.35)),
                SidebarUpdateVisual::Complete => btn
                    .radius(9.)
                    .continuous_corners()
                    .fill(c.working_bg)
                    .border(1., c.working.alpha(0.4))
                    .hover_fill(c.working_bg.mix(c.hover, 0.35)),
                SidebarUpdateVisual::Available
                | SidebarUpdateVisual::Progress(_)
                | SidebarUpdateVisual::Working => well(btn, c, 9.).hover_fill(c.well_hover),
            }
        }
    });
    let gear = utility("settings", "Settings", c)
        .on_press_tx(|s: &mut State, tx| {
            s.open_surface(DesktopSurface::Settings);
            tx.focus_when_shown("settings-search", tx.by_keys());
        });
    let gear = if settings { rail_selected(gear.radius(9.), c) } else { gear.radius(9.).hover_fill(c.hover) };
    let footer_bar = row()
        .w_full()
        .items_center()
        .gap(6.)
        .child(usage_row)
        .children(desktop.then(|| el().grow(1.)))
        .children(update)
        .child(
            gear.size(hit, hit)
                .px(0.)
                .justify_center()
                .help(if cfg!(target_os = "macos") { "Settings (⌘,)" } else { "Settings (Ctrl+,)" })
                .child(glyph(&icons::SETTINGS, 16., if settings { c.text } else { c.secondary })),
        );
    col()
        .key("sidebar-footer")
        .w_full()
        .gap(6.)
        .mt(8.)
        .mb(DESKTOP_FOOTER_INSET)
        .child(footer_bar)
}

fn sidebar_update_overlay(s: &State, c: &Colors, size: (f32, f32)) -> El {
    let card = crate::desktop_surfaces::fleet::sidebar_update_card(
        &s.surfaces,
        |state: &mut State| &mut state.surfaces,
        c,
        size,
    );
    let card = surface(card, c, 6.)
        .anchored_fit("sidebar-update", rune::Side::Top, rune::Align::Center, 6.)
        .on_key_preview(|s: &mut State, ev: &rune::KeyEvent, tx: &mut rune::Tx| {
            if ev.key == Key::Escape && !ev.mods.cmd && !ev.mods.shift && !ev.mods.alt && !ev.mods.ctrl {
                s.surfaces.close_sidebar_update_popover();
                tx.focus_when_shown("sidebar-update", true);
                return true;
            }
            false
        });
    if !s.surfaces.sidebar_update_open() {
        return card.on_hover_change(|s: &mut State, inside, _| s.surfaces.hover_update_preview(inside))
            .hover_delays(std::time::Duration::ZERO, std::time::Duration::from_millis(180));
    }
    el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .child(
            el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .on_background_press(|s: &mut State| {
                    s.surfaces.close_sidebar_update_popover();
                }),
        )
        .child(card)
}

fn utility(route_name: &'static str, name: &str, c: &Colors) -> El {
    row()
        .key(route_name)
        .min_h(32.)
        .px(8.)
        .pl(RAIL_ROW_PAD)
        .gap(10.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .role("button")
        .label(name)
        .focusable(true)
        .hover_fill(c.hover)
}

fn thread_font(s: &State, style: TextStyle) -> TextStyle {
    if s.embedded { return style; }
    let (family, _) = crate::desktop_families(s.surfaces.appearance.thread_uses_inter());
    style.family(rune::Family::Named(family))
}

// Rune shares one block face across the document, including diff rows. Keep
// its standard styling for mixed diffs, explicit plain text and very long lines.
fn render_reply(markdown: rune_kit::Markdown, body: &str, style: &rune_kit::MarkdownStyle, dark: bool) -> El {
    if !(body.contains("```") || body.contains("~~~")) || body.lines().any(|line| line.len() > 1024) {
        return markdown.render(style);
    }
    use pulldown_cmark::{CodeBlockKind, Event, Parser, Tag};
    for event in Parser::new(body) {
        if let Event::Start(Tag::CodeBlock(CodeBlockKind::Fenced(info))) = event {
            let lang = info.split(|c: char| c.is_whitespace() || c == ',').next().unwrap_or("");
            if matches!(lang.to_ascii_lowercase().as_str(), "diff" | "patch" | "text" | "plaintext" | "txt" | "log" | "console") {
                return markdown.render(style);
            }
        }
    }
    let font = TextStyle::new(14., 400.).lh(21.).family(crate::work_area_project::code::geist(dark));
    markdown.render(&style.clone().code_block_font(font).syntax_highlight(false))
}

/// The Markdown style replies are drawn in, at `body` size.
pub(crate) fn prose_style(c: &Colors, body: TextStyle) -> rune_kit::MarkdownStyle {
    rune_kit::MarkdownStyle::neutral(c.dark)
        .text(c.prose)
        .muted(c.muted)
        .body_font(body)
        .heading_font(1, TextStyle::new(20., 600.).lh(28.).family(body.family))
        .heading_font(2, TextStyle::new(17., 600.).lh(25.).family(body.family))
        .heading_font(3, TextStyle::new(15., 600.).lh(22.).family(body.family))
        .heading_font(4, TextStyle::new(14., 600.).lh(21.).family(body.family))
        .code_block_font(TextStyle::new(13., 400.).lh(20.).mono())
        .inline_code_font(0.94, 500.)
        .link(c.action)
        .link_underline(c.action.alpha(0.35))
        .inline_code_bg(c.raised)
        .code_block(c.card, c.edge)
        .code_block_radius(8.)
        .quote(c.edge_top, 2., 12., c.secondary)
        .paragraph_margin(0., 10.)
}

/// How long a newly arrived word takes to fade in while a reply streams.
pub(crate) const WORD_FADE: f32 = 0.11;

/// The part of `body` (a slice of the message's `text`) that the stream pacer shows: its first
/// `paced` bytes of `text`, or all of it when nothing paces it.
pub(crate) fn paced_slice<'a>(text: &str, body: &'a str, paced: Option<usize>) -> &'a str {
    let Some(paced) = paced else { return body };
    let offset = (body.as_ptr() as usize).wrapping_sub(text.as_ptr() as usize);
    if offset > text.len() { return body; }
    let mut end = paced.saturating_sub(offset).min(body.len());
    while !body.is_char_boundary(end) { end -= 1; }
    &body[..end]
}

pub(crate) fn message_row_id(message: &crate::transcript::Message) -> Option<&str> {
    if message.is_own_message() {
        message.delivery_id.as_deref().or(message.id.as_deref())
    } else {
        message.id.as_deref()
    }
}

fn voice_overview_message<'a>(message: &crate::transcript::Message, body: &'a str) -> Option<(&'a str, bool, &'a str)> {
    let overview = |id: &str| id.starts_with("voice-call-overview:") ||
        id.strip_prefix("tot-chat-message:").and_then(|id| id.split_once(':'))
            .is_some_and(|(_, source)| source.starts_with("voice-call-overview:"));
    if !message.delivery_id.as_deref().is_some_and(overview) && !message.id.as_deref().is_some_and(overview) { return None; }
    let (heading, summary) = body.split_once("\n\n")?;
    let heading = heading.strip_prefix("**Voice call overview** · ")?;
    let (duration, interrupted) = match heading.strip_prefix("Call interrupted · ") {
        Some(duration) => (duration, true),
        None => (heading.strip_prefix("Call ended · ").unwrap_or(heading), false),
    };
    Some((duration, interrupted, summary))
}

/// A worker's saved result, shown as a compact card: outcome, subject and first lines.
struct WorkerResult<'a> {
    failed: bool,
    subject: &'a str,
    summary: String,
    details: String,
}

fn worker_result_message<'a>(message: &crate::transcript::Message, body: &'a str) -> Option<WorkerResult<'a>> {
    let fact = |id: &str| id.contains("tot-fact:");
    if message.role != "assistant" || !message.id.as_deref().is_some_and(fact) && !message.delivery_id.as_deref().is_some_and(fact) {
        return None;
    }
    let (heading, rest) = body.split_once("\n\n")?;
    let (_, heading) = heading.strip_prefix("**")?.split_once("** · ")?;
    let (outcome, subject) = heading.split_once(" · ").unwrap_or((heading, ""));
    let failed = match outcome { "Run completed" => false, "Run failed" => true, _ => return None };
    let mut report = Vec::new();
    let mut lines = rest.lines().peekable();
    while let Some(line) = lines.peek().filter(|line| line.starts_with('>')) {
        report.push(line.strip_prefix("> ").unwrap_or(line.trim_start_matches('>')));
        lines.next();
    }
    let after: Vec<&str> = lines.collect();
    let report = if report.is_empty() { rest.trim().to_owned() } else { report.join("\n") };
    let first = report.split("\n\n").find(|part| !part.trim().is_empty()).unwrap_or_default();
    let summary = first.replace(['`', '*'], "").split_whitespace().collect::<Vec<_>>().join(" ");
    let mut details = report;
    let tail = after.join("\n");
    if !tail.trim().is_empty() { details = format!("{details}\n\n{}", tail.trim()); }
    Some(WorkerResult { failed, subject, summary, details })
}

/// A local send and its history row share the client delivery ID even if the host item ID differs.
pub(crate) fn entry_key(message: &crate::transcript::Message, index: usize) -> String {
    message_row_id(message).map_or_else(|| format!("entry/{index}"), |id| format!("entry/{id}"))
}

pub(crate) const WORKER_ACTIVITY_DISCLOSURE_PREFIX: &str = "worker-details/";

/// Keep a single keyed control across sidebar transitions so it moves with the rail and
/// retains focus as it moves between the rail and the active pane.
fn sidebar_toggle(s: &State, c: &Colors, narrow: bool) -> El {
    let open = if narrow { s.sidebar } else { !s.rail_hidden };
    let action = if open { "Hide sidebar" } else { "Show sidebar" };
    let shortcut = if cfg!(target_os = "macos") { "⌘B" } else { "Ctrl+B" };
    let button = el().key("sidebar-toggle")
        .size(SIDEBAR_TOGGLE_W, SIDEBAR_TOGGLE_H)
        .center()
        .radius(9.)
        .continuous_corners()
        .role("button")
        .label(action)
        .expanded(open)
        .help(format!("{action} ({shortcut})"))
        .focusable(true)
        .no_window_drag()
        .focus_fill(c.hover)
        .focus_ring(2., 1.5, c.secondary)
        .cursor(Cursor::Pointer)
        .on_press(State::toggle_sidebar)
        .child(glyph(&icons::SIDEBAR, SIDEBAR_GLYPH, c.secondary));
    button.hover_fill(c.hover)
}

const CHROME_ACTION_GAP: f32 = 2.;
const CHROME_ACTION_W: f32 = 2. * CHROME_BUTTON_W + CHROME_ACTION_GAP;

fn chrome_actions(s: &State, c: &Colors) -> El {
    let running = s.terminals_menu.count();
    let terminal_label = if running == 0 {
        "Agent terminals".to_owned()
    } else {
        format!("Agent terminals, {running} running")
    };
    let mut terminals = chrome_button(ChromeButton {
        key: "chrome-agent-terminals",
        label: &terminal_label,
        help: terminal_label.clone(),
        glyph: &terminals_menu::ICON_TERMINAL,
        active: s.terminals_menu.open,
        menu: true,
    }, c, State::toggle_agent_terminals);
    if running > 0 {
        // Match the line box to the badge so the baseline lands on a whole pixel.
        let digits = TextStyle::new(9., 600.).mono().lh(12.);
        terminals = terminals.child(
            el().key("terminal-count").pin(None, Some(0.), Some(1.), None)
                .min_w(12.).h(12.).px(2.).center().radius(6.).fill(c.action)
                .child(label(&running.to_string(), digits, c.on_action)),
        );
    }
    row().key("chrome-actions").gap(CHROME_ACTION_GAP).items_center()
        .child(terminals)
        .child(chrome_button(ChromeButton {
            key: "chrome-project-changes",
            label: "Project changes",
            help: "Project changes".into(),
            glyph: &crate::hugeicons::DIFF,
            active: s.changes_menu.open,
            menu: true,
        }, c, State::open_project_changes))

}

fn work_area_toggle(s: &State, c: &Colors) -> El {
    let open = s.work_area;
    let shortcut = if cfg!(target_os = "macos") { "⌘E" } else { "Ctrl+E" };
    let verb = if open { "Close" } else { "Open" };
    chrome_button(ChromeButton {
        key: "work-area",
        label: "Work area",
        help: format!("{verb} work area ({shortcut})"),
        glyph: &icons::WORK_AREA,
        active: open,
        menu: false,
    }, c, State::toggle_work_area).expanded(open).press_on_return()
}

const PIN_H: f32 = 30.;
const PIN_W: f32 = 60.;

fn pinned_usage(s: &State, c: &Colors, x: f32, top: f32, size: (f32, f32)) -> Option<(El, f32, Option<El>)> {
    let mut meters = s.surfaces.pinned_usage_meters();
    meters.retain(|meter| meter.2.is_some());
    if meters.is_empty() { return None; }
    let mut popup = None;
    const TRACK: f32 = 44.;
    let count = meters.len() as f32;
    let width = count * PIN_W + (count - 1.) + 6.;
    let mut group = well(row().key("chrome-usage-pins").size(width, PIN_H).justify_center()
        .items_center().instant_changes().instant_entrances(), c, 10.);
    for (index, (id, provider, left, label, reset)) in meters.into_iter().enumerate() {
        if index > 0 {
            group = group.child(el().w(1.).h(14.).fill(c.edge_soft).a11y_hidden());
        }
        let help = reset.map_or_else(|| label.clone(), |time| format!("{label} · {time}"));
        let percent = left.map_or_else(|| "—".to_owned(), |value| format!("{value:.0}%"));
        let left = left.unwrap_or_default();
        let tone = crate::desktop_surfaces::ui::usage_tone(left, c);
        let meter = el().size(TRACK, 3.).radius(1.5).fill(c.text.alpha(0.14)).a11y_hidden()
            .children((left > 0.).then(|| el().size((TRACK * left / 100.).max(2.), 3.).radius(1.5).fill(tone)));
        let value = row().h(16.).gap(5.).center().a11y_hidden()
            .children(crate::desktop_surfaces::ui::provider_brand_mark(provider, 14., c))
            .child(text(percent).font(TextStyle::new(12., 600.).lh(16.))
                .color(c.text).max_lines(1));
        let selected = s.surfaces.usage_popup.as_deref() == Some(id);
        if selected {
            let w = 304_f32.min(size.0 - 16.);
            let left = (x + index as f32 * (PIN_W + 1.)).min(size.0 - w - 8.);
            popup = Some(floating_surface(col().key("usage-popup").role("dialog").label(&label)
                .absolute(left, top).w(w).max_h((size.1 - top - 8.).max(1.))
                .child(col().w_full().min_h(0.).shrink().scroll(ScrollSpec::default())
                    .child(s.surfaces.usage_popup_body(id, provider, &label, c))), c, 12.));
        }
        let id = id.to_owned();
        group = group.child(col().key(format!("chrome-usage-pin-{id}"))
            .size(PIN_W, PIN_H - 6.).gap(1.).center().radius(7.).continuous_corners()
            .role("button").label(&label).help(if selected { "" } else { &help }).focusable(true).no_window_drag()
            .hover_fill(c.well_hover).focus_ring(2., 1.5, c.secondary).cursor(Cursor::Pointer)
            .checked(selected).press_on_return()
            .on_press(move |s: &mut State| {
                s.surfaces.usage_popup = (!selected).then(|| id.clone());
            })
            .child(value).child(meter));
    }
    Some((group, width, popup))
}

fn jump_button(key: &'static str, touch: bool, mini: bool, fresh: bool, c: &Colors) -> El {
    let jump = if fresh { "New messages" } else { "Jump to latest" };
    row().key(key).h(if touch { 44. } else { 30. }).px(if mini { 9. } else { 12. })
        .help(jump).gap(6.).items_center().radius(15.).continuous_corners()
        .fill(c.composer).hover_fill(c.hover).border_gradient(1., c.edge_top, c.edge)
        .shadow(2., 8., c.shadow).cursor(Cursor::Pointer).role("button")
        .label(jump).focusable(true).press_on_return()
        .child(glyph(&icons::ARROW_DOWN, 12., if fresh { c.accent } else { c.secondary }))
        .children((!mini).then(|| label(jump, LABEL, if fresh { c.accent } else { c.text })))
}

fn panel_frame(panel: El, c: &Colors) -> El {
    surface(panel, c, PANEL_RADIUS)
}

/// A compact panel header: one 48pt band with a hairline under it.
fn panel_header(c: &Colors) -> El {
    row()
        .w_full()
        .min_h(48.)
        .px(16.)
        .gap(8.)
        .items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
}

/// An icon and a short title; empty states carry no explanatory second line.
fn empty_state(c: &Colors, icon: &'static rune::Icon, title: &str) -> El {
    col().w_full().items_center().justify_center().px(14.).py(16.).gap(8.)
        .child(well(el().size(32., 32.).center().child(glyph(icon, 16., c.secondary)), c, 10.))
        .child(label(title, LABEL, c.secondary))
}

/// A roster row: avatar, name and last reply time, then what it is doing or its job.
fn persona_roster_row(s: &State, p: &Persona, c: &Colors, now: i64) -> El {
    let page = Page::Persona { id: p.id.clone(), thread: None };
    let primary = p.threads.iter().find(|t| Some(t.thread_id.as_str()) == p.thread_id.as_deref());
    let unread = primary.is_some_and(|t| t.unread == Some(true));
    let status = p.thread_status(None);
    let when = p.latest_reply_at.as_deref()
        .map(|at| crate::work_area_project::models::relative_time(at, now));
    let line = match status {
        Some(status) => row().gap(5.).items_center().min_w(0.)
            .child(if status == "Working" { activity::working_glyph(&s.activity, 11., 12., status) }
                else { el().size(6., 6.).radius(3.).fill(c.status(status)) })
            .child(label(if status == "Working" { "Working…" } else { status }, META, c.status(status)).min_w(0.).max_lines(1)),
        None => row().w_full().min_w(0.).child(label(
            p.description.as_deref().filter(|d| !d.trim().is_empty()).unwrap_or(&format!("/{}", p.id)),
            META, c.muted).grow(1.).min_w(0.).max_lines(1)),
    };
    let mut heading = row().w_full().gap(8.).items_center()
        .child(label(&p.name, LABEL, c.text).grow(1.).min_w(0.).max_lines(1));
    if let Some(when) = when {
        heading = heading.child(label(&when, META, c.muted).max_lines(1));
    }
    let mut mark = el().size(34., 34.).center().child(persona_mark(s, p, 32., c));
    if unread {
        mark = mark.child(el().key(format!("persona-unread/{}", p.id)).size(9., 9.).radius(5.)
            .fill(c.working).border(2., c.card).absolute(25., 0.).a11y_hidden());
    }
    button(page, s, c, format!("Open {}{}", p.name, if unread { " (unread)" } else { "" }))
        .key(format!("persona/{}", p.id))
        .min_h(56.).px(10.).py(8.).gap(12.).press_on_return()
        .child(mark)
        .child(col().grow(1.).shrink().min_w(0.).gap(2.).child(heading).child(line))
}

fn persona_back_button(id: &str, embedded: bool, c: &Colors) -> El {
    let key = format!("persona/{id}");
    back_control("persona-back", "Personas", "Back to personas", if embedded { 44. } else { WORKER_BACK_H }, c)
        .on_press_tx(move |s: &mut State, tx: &mut rune::Tx| {
            s.open_personas();
            tx.focus_when_shown(key.clone(), tx.by_keys());
        })
}

fn directory_welcome(icon: El, c: &Colors, title: &str, lines: [&str; 2], action: El) -> El {
    let body = col().w_full().max_w(320.).items_center().gap(16.)
        .child(icon.a11y_hidden())
        .child(col().w_full().items_center().gap(5.)
            .child(label(title, TITLE, c.text))
            .children(lines.map(|line| label(line, NAV_ITEM, c.secondary))))
        .child(action);
    col().w_full().grow(1.).min_h(0.).px(24.).py(24.).center()
        .scroll(ScrollSpec { stick_bottom: false }).child(body)
}

fn directory_action(key: &'static str, name: &'static str, c: &Colors) -> El {
    rail_selected(row().key(key).h(33.).px(13.).gap(7.).items_center()
        .radius(8.).continuous_corners().role("button").label(name)
        .cursor(Cursor::Pointer).focusable(true).press_on_return().hover_fill(c.hover)
        .child(glyph(&crate::hugeicons::PLUS, 14., c.secondary))
        .child(label(name, LABEL, c.text)), c)
}

fn persona_directory(s: &State, c: &Colors, narrow: bool) -> El {
    let side = if narrow { 12. } else { 24. };
    let mut panel = col().key("persona-directory").grow(1.).shrink().min_w(0.).h_full().min_h(0.);
    if s.embedded {
        panel = panel.child(row().w_full().px(12.).pt(4.).child(open_channels(c)));
    }
    let header = group_chat::header(c).child(label("Personas", LABEL, c.text));
    let create = directory_action("persona-new", "New persona", c).no_window_drag()
        .on_press(composer_commands::open_creator);
    if s.catalog.personas.is_empty() {
        return panel_frame(panel.child(header).child(directory_welcome(glyph(&icons::PERSONAS, 36., c.secondary), c, "No personas yet",
            ["Give a persona a role and instructions,", "then chat with it or ask Tot to bring it in."], create)), c);
    }
    let header = header.child(label(&s.catalog.personas.len().to_string(), META, c.muted))
        .child(el().grow(1.)).child(create);
    let now = crate::work_area_project::models::now_secs();
    let mut personas = s.catalog.personas.iter().collect::<Vec<_>>();
    // Busy and unread first, then the most recent conversation.
    personas.sort_by(|a, b| {
        let rank = |p: &Persona| (p.status().is_none(),
            !p.threads.iter().any(|t| Some(t.thread_id.as_str()) == p.thread_id.as_deref() && t.unread == Some(true)));
        rank(a).cmp(&rank(b)).then_with(|| b.latest_reply_at.cmp(&a.latest_reply_at))
    });
    let body = list_well(col(), c, 12.).w_full().max_w(640.).padding(4.).gap(2.)
        .children(personas.iter().map(|p| persona_roster_row(s, p, c, now)));
    panel_frame(panel
        .child(header)
        .child(col().key("persona-directory-scroll").w_full().grow(1.).shrink().min_h(0.)
            .items_center().px(side).pt(12.).pb(24.)
            .scroll(ScrollSpec { stick_bottom: false })
            .child(col().w_full().max_w(640.).gap(18.).items_center().child(body))), c)
}

fn flight_content(s: &State, c: &Colors, narrow: bool) -> El {
    let unfinished = s.attention.items(&s.catalog);
    let mut needs_you = 0usize;
    let mut paused = 0usize;
    let mut queued = 0usize;
    for p in &s.catalog.project_bots {
        for w in &p.workers {
            match s.decisions.reconcile_run_activity(&w.thread_id, &w.run) {
                Some(st) if Colors::needs_attention(st) => needs_you += 1,
                Some("Working") => {},
                Some("Paused") => paused += 1,
                Some("Snoozed") => {},
                Some(_) => queued += 1,
                None => {}
            }
        }
    }
    for status in s.catalog.personas.iter().filter_map(Persona::status) {
        if Colors::needs_attention(status) { needs_you += 1; }
    }

    // Quiet summary text; the single attention marker lives on the worker that needs you.
    let mut summary = row().gap(8.).items_center();
    if needs_you > 0 {
        let words = format!("{needs_you} need{} your response", if needs_you == 1 { "s" } else { "" });
        summary = summary.child(
            row()
                .key("flight-needs-you")
                .gap(4.)
                .items_center()
                .label(words.clone())
                .help(words)
                .child(glyph(&icons::STATUS_WAITING, 13., c.waiting))
                .child(label(&needs_you.to_string(), META, c.waiting)),
        );
    }
    let mut quiet_parts = Vec::new();
    if paused > 0 {
        quiet_parts.push(format!("{paused} paused"));
    }
    if queued > 0 {
        quiet_parts.push(format!("{queued} queued"));
    }
    if !quiet_parts.is_empty() && !narrow {
        summary = summary.child(label(&quiet_parts.join(" · "), META, c.muted));
    }

    let side = if narrow { 12. } else { 18. };
    let header = row().key("flight-heading").w_full().min_h(56.)
        .px(side + 12.).gap(8.).items_center()
        .border_sides([0., 0., 1., 0.], c.edge_soft)
        .child(label("In flight", TITLE, c.text))
        .child(el().grow(1.))
        .child(summary)
        .child(
            well(row().key("close-flight-inspector").h(if narrow { 44. } else { 32. })
                .px(10.).items_center(), c, 8.)
                .hover_fill(c.well_hover)
                .cursor(Cursor::Pointer)
                .role("button")
                .label("Done, back to Tot chat")
                .help("Close · Esc")
                .focusable(true)
                .press_on_return()
                .on_press_tx(close_flight_inspector)
                .child(label("Done", LABEL, c.text)),
        );

    let mut list = col().key("flight-list").grow(1.).shrink().min_h(0.).w_full()
        .px(side).pt(side).gap(12.).items_center()
        .clip_fade_linear(0., 6., 0., 0.)
        .scroll(ScrollSpec { stick_bottom: false });

    let main_working = activity::main_bot_is_working(s);
    if main_working {
        list = list.child(well(row().key("flight-main-bot").w_full().max_w(720.)
            .min_h(44.).px(12.).gap(9.).items_center(), c, 12.)
            .role("status").label("Tot is working")
            .child(mark(s, None, 20., c).a11y_hidden())
            .child(label("Tot", LABEL, c.text).a11y_hidden())
            .child(el().grow(1.))
            .child(activity::working_glyph(&s.activity, 15., 16., "Working").a11y_hidden())
            .child(label("Working", META, c.secondary).a11y_hidden()));
    }
    let decisions = decisions::decision_section_themed(
        &s.decisions,
        &s.catalog,
        c,
        narrow,
        |s: &mut State| &mut s.decisions,
        Some(|s: &mut State, target: &DecisionTarget| s.open_decision(target)),
    );
    let has_decisions = decisions.is_some();
    if let Some(section) = decisions {
        list = list.child(section);
    }
    let mut groups = usize::from(main_working);
    if let Some(work) = unfinished.filter(|items| !items.is_empty()) {
        list = list.child(attention::section(s, work, c));
        groups += 1;
    }
    if let Some(error) = &s.attention.read_error {
        let message = format!("Couldn’t refresh attention. {error}");
        list = list.child(label(&message, META, c.waiting).key("attention-error")
            .role("status").w_full().max_w(720.).px(12.).wrap());
    } else if unfinished.is_none() {
        list = list.child(label("Checking attention…", META, c.secondary).key("attention-loading")
            .role("status").w_full().max_w(720.).px(12.));
    }
    if let Some((id, error)) = &s.attention.action_error
        && !unfinished.is_some_and(|items| items.iter().any(|item| &item.id == id))
    {
        list = list.child(label(error, META, c.waiting).role("status")
            .w_full().max_w(720.).px(12.).wrap());
    }
    for p in s.catalog.personas.iter().filter(|p| p.status().is_some()) {
        let mut rows = p.threads.iter().filter(|t| t.status().is_some()).peekable();
        let targets = if rows.peek().is_none() { Vec::from([None]) } else { rows.map(Some).collect() };
        for thread in targets {
            list = list.child(well(col(), c, 12.).w_full().max_w(720.).padding(4.)
                .child(persona_row(s, p, c, if s.embedded { 44. } else { 36. }, true, thread)));
            groups += 1;
        }
    }
    let mut snoozed = Vec::new();
    for p in &s.catalog.project_bots {
        let bot_status = activity::project_bot_status(s, p);
        let active: Vec<_> = TeamRoster::new(s, p).workers.into_iter()
            .filter_map(|(worker, status)| Some((worker, status?)))
            .filter(|(worker, status)| {
                if *status == "Snoozed" {
                    snoozed.push((p, *worker));
                    false
                } else { true }
            })
            .collect();
        if active.is_empty() && bot_status.is_none() {
            continue;
        }
        let mut lead = row()
            .key(format!("flight-project/{}", p.id))
            .w_full()
            .min_h(if s.embedded { 44. } else { 36. })
            .px(8.)
            .gap(9.)
            .items_center()
            .radius(8.)
            .continuous_corners()
            .hover_fill(c.hover)
            .cursor(Cursor::Pointer)
            .role("button")
            .label(match bot_status {
                Some(status) => format!("{}, {status}. Open project chat", p.name),
                None => format!("Open {}", p.name),
            })
            .focusable(true)
            .on_press({
                let page = Page::Project(p.id.clone());
                move |s: &mut State| s.open(page.clone())
            })
            .child(mark(s, Some(p), 20., c))
            .child(
                label(&p.name, LABEL, c.text)
                    .shrink()
                    .min_w(0.)
                    .max_lines(1),
            );
        if !active.is_empty() {
            lead = lead.child(label(&active.len().to_string(), META, c.muted));
        }
        lead = lead.child(el().grow(1.));
        if let Some(state) = bot_status {
            lead = lead.child(activity::status_slot(&s.activity, state, 15., 16., c).a11y_hidden())
                .child(label(state, META, c.secondary).a11y_hidden());
        }
        lead = lead.child(glyph(&icons::CHEVRON_RIGHT, 12., c.muted));

        let mut group = well(col().key(format!("flight-group/{}", p.id)), c, 12.)
            .w_full()
            .max_w(720.)
            .gap(2.)
            .padding(4.)
            .child(selected_fill(lead, c));
        for (worker, status) in active {
            let item = worker_button(s, p, worker, status, c, narrow);
            group = group.child(if status == "Paused" {
                item.child(label("Waiting to resume.", META, c.secondary))
            } else { item });
        }
        list = list.child(group);
        groups += 1;
    }
    if !snoozed.is_empty() {
        let mut section = well(col().key("flight-snoozed"), c, 12.)
            .w_full().max_w(720.).padding(4.).gap(2.)
            .child(row().w_full().px(8.).pt(8.).pb(4.).child(label("Snoozed", SECTION, c.secondary)));
        for (project, worker) in snoozed {
            section = section.child(worker_button(s, project, worker, "Snoozed", c, narrow)
                .child(snooze_detail(s, worker, Some(&project.name), c)));
        }
        list = list.child(section);
        groups += 1;
    }

    if s.catalog_error.is_none() && s.catalog.activity_workers_current != Some(false)
        && let Some(workers) = &s.catalog.activity_workers {
        let listed: std::collections::HashSet<_> = s.catalog.project_bots.iter()
            .flat_map(|p| p.workers.iter().map(|w| w.thread_id.as_str())).collect();
        let mut extra = well(col(), c, 12.).w_full().max_w(720.).padding(4.);
        let mut count = 0;
        for worker in workers.iter().filter(|w| !listed.contains(w.thread_id.as_str())
            && s.decisions.live_attention_for_thread(&w.thread_id).is_none()) {
            count += 1;
            extra = extra.child(row().key(format!("flight-worker/{}", worker.thread_id)).px(8.).gap(8.)
                .min_h(36.).items_center()
                .child(activity::working_glyph(&s.activity, 16., 18., "Working"))
                .child(label(&worker.title, LABEL, c.text).min_w(0.).max_lines(2)));
        }
        if count > 0 {
            list = list.child(extra);
            groups += 1;
        }
    }

    if let Some(err) = &s.catalog_error {
        list = list.child(
            row()
                .w_full()
                .max_w(720.)
                .px(12.)
                .py(9.)
                .radius(8.)
                .fill(c.waiting_bg)
                .border(1., c.waiting.alpha(0.3))
                .child(label(err, META, c.waiting).w_full().wrap()),
        );
    } else if groups == 0 && !has_decisions && unfinished.is_some()
        && s.attention.read_error.is_none() && s.attention.action_error.is_none()
    {
        let title = if !s.catalog_loaded { "Checking activity…" } else { "No work in flight" };
        list = col().grow(1.).w_full().center().child(empty_state(c, &icons::IN_FLIGHT, title));
    }

    col().grow(1.).shrink().min_w(0.).h_full()
        .child(header)
        .child(col().grow(1.).shrink().min_h(0.).w_full().pb(side).child(list))
}

fn settings_uses_dialog(s: &State, size: (f32, f32), safe: [f32; 4]) -> bool {
    let [top, right, bottom, left] = safe;
    !s.embedded && size.0 - left - right >= 1120. && size.1 - top - bottom >= 650.
}

fn settings_page(
    s: &State, c: &Colors, size: (f32, f32), safe: [f32; 4], reduced_motion: bool,
) -> El {
    let [top, right, bottom, left] = safe;
    let width = (size.0 - left - right).max(0.);
    let height = (size.1 - top - bottom).max(0.);
    let dialog = settings_uses_dialog(s, size, safe);
    let (settings_width, settings_height) = if dialog {
        ((width - 64.).min(1120.), (height - 48.).min(820.))
    } else {
        (width, height)
    };
    let narrow = settings_width < desktop_surfaces::SETTINGS_SIDEBAR_MIN_WIDTH;
    let settings = desktop_surfaces::settings_view(&s.surfaces, |s: &mut State| &mut s.surfaces,
        c, narrow, &s.marks, 0., dialog);
    let page = col().key("settings-workspace").label("Settings").no_window_drag()
        .child(settings)
        .children(composer_model::overlays(s, c, (settings_width, settings_height)));
    let titlebar = el().key("settings-titlebar").pin(Some(0.), Some(0.), Some(0.), None)
        .h(top).window_drag()
        .children((!dialog && !narrow && !s.embedded).then(|| el().key("settings-titlebar-divider")
            .absolute(left + desktop_surfaces::SETTINGS_NAV_WIDTH - 1., 0.)
            .size(1., top).fill(c.edge_soft).a11y_hidden()));
    let layer = el().key("settings-window").pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .transition(rune::Transition::none());
    let layer = if dialog {
        let dialog = floating_surface(page.role("dialog").size(settings_width, settings_height)
            .modal_tx(false, |s: &mut State, tx| {
                if !s.surfaces.cancel_settings_confirmation() {
                    s.surfaces.dismiss_settings();
                    tx.focus_when_shown("settings", tx.by_keys());
                }
                tx.instant();
            }), c, 16.);
        layer.child(el().key("settings-backdrop").pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .fill(Color::BLACK.alpha(if c.dark { 0.42 } else { 0.24 })).a11y_hidden())
            .child(titlebar)
            .child(el().pin(Some(left), Some(top), Some(right), Some(bottom)).center().child(dialog))
    } else {
        layer.fill(c.chrome).child(titlebar).child(page.role("region")
            .pin(Some(left), Some(top), Some(right), Some(bottom)).fill(c.chrome))
    };
    layer.children(s.surfaces.appearance_toast(c, top + 8., reduced_motion))
}

fn close_flight_inspector(s: &mut State, tx: &mut rune::Tx) {
    s.show_flight_inspector = false;
    let target = if activity::composer_activity(s).has_workers() || main_flight_wait_label(s).is_some() {
        "composer-activity"
    } else { "message" };
    tx.focus_when_shown(target, tx.by_keys());
}

fn flight_inspector(s: &State, c: &Colors, size: (f32, f32), safe: [f32; 4], narrow: bool) -> El {
    let [top, right, bottom, left] = safe;
    let margin = if narrow { 12. } else { 24. };
    let w = (size.0 - left - right - margin * 2.).clamp(0., 640.);
    let h = (size.1 - top - bottom - margin * 2.).clamp(0., 560.);
    let dialog = floating_surface(
        col().key("flight-inspector").role("dialog").label("In flight")
            .size(w, h).modal_tx(true, close_flight_inspector)
            .child(flight_content(s, c, narrow || w < 520.)),
        c, 14.,
    );
    el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .fill(Color::BLACK.alpha(if c.dark { 0.40 } else { 0.23 }))
        .child(el().pin(Some(left), Some(top), Some(right), Some(bottom)).center().child(dialog))
}

fn open_channels(c: &Colors) -> El {
    recessed(
        row()
            .key("open-channels")
            .h(44.)
            .role("button")
            .label("Open channels")
            .focusable(true)
            .on_press(|s: &mut State| s.sidebar = true)
            .child(glyph(&icons::SIDEBAR, 17., c.secondary))
            .child(label("Channels", NAV, c.secondary)),
        c,
    )
}

#[cfg(test)]
#[path = "workspace_view/team_tests.rs"]
mod team_tests;

struct TeamRoster<'a> {
    workers: Vec<(&'a Worker, Option<&'static str>)>,
    running: usize,
    current: bool,
}

fn snooze_detail(s: &State, worker: &Worker, project: Option<&str>, c: &Colors) -> El {
    let detail = worker.run.snooze.as_ref().map_or_else(String::new, |snooze| {
        let parse = crate::work_area_project::models::parse_timestamp;
        let format_date = |seconds| time::OffsetDateTime::from_unix_timestamp(seconds).ok()
            .map(|date| format!("{} {} at {:02}:{:02} UTC", date.month(), date.day(), date.hour(), date.minute()));
        let until = snooze.until.as_deref().and_then(parse);
        if snooze.kind == "checkout" {
            return "Waiting for checkout".into();
        }
        if snooze.kind == "qa" {
            return "Waiting for QA simulator and build cache".into();
        }
        if snooze.kind == "manual" {
            return until.and_then(format_date).map_or_else(|| "Snoozed".into(), |date| format!("Until {date}"));
        }
        let Some(reset) = snooze.reset_at.as_deref().and_then(parse) else {
            return "Provider limit · reset unknown".into();
        };
        if snooze.auto_resume {
            let retry = until.map_or(reset, |until| until.max(reset));
            let host_seconds = s.catalog.server_time_ms
                .saturating_add(s.catalog_received.elapsed().as_millis() as u64) / 1000;
            return if u64::try_from(retry).unwrap_or(0) <= host_seconds { "Provider limit · retry pending".into() }
                else { format_date(retry).map_or_else(|| "Provider limit · retry pending".into(),
                    |date| format!("Provider limit · retry scheduled for {date}")) };
        }
        format_date(reset).map_or_else(|| "Provider limit · no automatic retry".into(),
            |date| format!("Provider limit · reset {date}, no automatic retry"))
    });
    let text_value = project.map_or_else(|| detail.clone(), |name| format!("{name} · {detail}"));
    label(&text_value, META, c.muted).key(format!("snooze-detail/{}", worker.thread_id))
        .w_full().wrap()
}

impl<'a> TeamRoster<'a> {
    fn new(s: &State, project: &'a Channel) -> Self {
        let current = s.catalog_error.is_none() && s.catalog.activity_workers_current != Some(false);
        let workers: Vec<_> = project.workers.iter().map(|worker| {
            let mut state = s.decisions.reconcile_run_activity(&worker.thread_id, &worker.run);
            if state == Some("Working") && (!current || s.catalog.activity_workers.as_ref()
                .is_some_and(|active| !active.iter().any(|w| w.thread_id == worker.thread_id)))
            {
                state = Some("Status unavailable");
            }
            (worker, state)
        }).collect();
        let running = workers.iter().filter(|(_, state)| *state == Some("Working")).count();
        Self { workers, running, current }
    }

    fn running_label(&self) -> String {
        format!("{} running", self.running)
    }
}

fn open_team_button(s: &State, roster: &TeamRoster<'_>, c: &Colors, titled: bool) -> El {
    let accessible = if roster.running > 0 {
        format!("Show project work, {}", roster.running_label())
    } else {
        "Show project work".to_owned()
    };
    let mut contents = row().px(8.).gap(5.).items_center()
        .child(glyph(&icons::PROJECT_TEAM, 16., if roster.running > 0 { c.working } else { c.secondary }).a11y_hidden());
    if titled {
        contents = contents.child(label("Work", LABEL, c.text).a11y_hidden());
    }
    if roster.running > 0 {
        contents = contents.child(label(&roster.running.to_string(), META, c.working)
            .key("team-trigger-count").a11y_hidden());
    }
    let open = row().key("open-team").h(if s.embedded { 44. } else { 28. }).items_center()
        .radius(8.).continuous_corners().hover_fill(c.hover).cursor(Cursor::Pointer).no_window_drag()
        .help(if roster.running > 0 { format!("Project work · {}", roster.running_label()) } else { "Project work".to_owned() });
    let open = if s.show_team { selected_fill(open, c) }
        else if titled { well(open, c, 8.) } else { open };
    open.role("button").label(accessible).expanded(s.show_team)
        .has_popup(rune::HasPopup::Dialog).controls("project-team")
        .focusable(true).press_on_return()
        .on_press_tx(open_team)
        .child(contents.transition(rune::Transition::none()))
}

fn open_team(s: &mut State, tx: &mut rune::Tx) {
    s.project_context.close();
    s.show_team = true;
    tx.instant();
    tx.focus_when_shown("close-team", tx.by_keys());
}

fn close_team(s: &mut State, tx: &mut rune::Tx) {
    s.show_team = false;
    tx.instant();
    tx.focus_when_shown("open-team", tx.by_keys());
}

fn team_fade(pane: El, motion: bool) -> El {
    if motion {
        pane.transition(rune::Transition::opacity())
            .transition_motion(rune::Curve::tween(0.12, rune::Easing::EASE_OUT), rune::Anim::INSTANT)
            .enter_in_instant()
    } else {
        pane.transition(rune::Transition::none())
    }
}

fn team_disclosure(s: &State, c: &Colors, title: &str, count: usize, expanded: bool) -> El {
    let header = row().w_full().min_h(if s.embedded { 44. } else { 28. })
        .px(8.).gap(6.).items_center().radius(7.)
        .hover_fill(c.hover).cursor(Cursor::Pointer)
        .role("button").label(format!("{title}, {count}")).expanded(expanded)
        .focusable(true).press_on_return()
        .child(label(title, SECTION, c.muted));
    let count = label(&count.to_string(), META, c.muted);
    let spacer = el().grow(1.);
    let header = if title == "Finished" {
        header.child(spacer).child(count)
    } else {
        header.child(count).child(spacer)
    };
    header
        .child(glyph(if expanded { &icons::CHEVRON_UP } else { &icons::CHEVRON_DOWN }, 13., c.secondary))
}

struct TeamLayout {
    popover: bool,
    motion: bool,
}

/// The same roster opens over wide project chats or takes the place of compact chats.
fn project_team(
    s: &State, p: &Channel, roster: &TeamRoster<'_>, c: &Colors, width: f32,
    TeamLayout { popover, motion }: TeamLayout,
) -> El {
    let pane = col().key("project-team").w(width).min_h(0.)
        .role(if popover { "dialog" } else { "region" }).label("Project work");
    let pane = if popover {
        floating_surface(pane.max_h(440.), c, PANEL_RADIUS)
            .anchored_fit("open-team", rune::Side::Bottom, rune::Align::End, 8.)
            .anchored_in("conversation-pane")
            .modal_tx(true, close_team)
    } else {
        pane.h_full().on_escape(close_team)
    };
    let body = col().key("team-body").w_full().min_h(0.).shrink().clip_rounded(PANEL_RADIUS);
    let mut body = if popover { body } else { body.h_full() };
    if s.embedded {
        body = body.child(row().w_full().px(4.).child(open_channels(c)));
    }
    let size = if s.embedded { 44. } else { 28. };
    let header = panel_header(c)
        .pl(16.)
        .child(label("Project work", TITLE, c.text).min_w(0.).shrink().max_lines(1))
        .child(el().grow(1.))
        .child(well(el().key("close-team").size(size, size).center(), c, 8.)
            .hover_fill(c.well_hover)
            .cursor(Cursor::Pointer)
            .role("button")
            .label("Close project work")
            .help("Close · Esc")
            .focusable(true)
            .press_on_return()
            .on_press_tx(close_team)
            .child(glyph(&icons::CLEAR, 12., c.secondary)));
    body = body.child(header);
    let row_h = if s.embedded { 52. } else { 44. };
    let project = Page::Project(p.id.clone());
    let mut bot = row()
        .key("team-chat")
        .w_full()
        .min_h(row_h)
        .px(8.)
        .gap(10.)
        .items_center()
        .radius(8.)
        .continuous_corners()
        .hover_fill(c.hover)
        .role("button")
        .label("Open project chat")
        .focusable(true)
        .child(mark(s, Some(p), 24., c))
        .child(
            col()
                .grow(1.)
                .shrink()
                .min_w(0.)
                .gap(1.)
                .child(label(&p.name, LABEL, c.text).max_lines(1)),
        )
        .on_press(move |s: &mut State| s.open(project.clone()));
    let bot_status = activity::project_bot_status(s, p);
    if let Some(state) = bot_status {
        bot = bot.label(format!("{}, {state}. Open project chat", p.name))
            .child(activity::status_slot(&s.activity, state, 13., 16., c).a11y_hidden())
            .child(label(state, META, c.secondary).a11y_hidden());
    }
    if s.page == Page::Project(p.id.clone()) {
        bot = selected_fill(bot, c);
    }
    let list = col()
        .w_full().min_h(0.).shrink()
        .px(8.).pt(8.).pb(12.).gap(1.)
        .clip_fade_linear(0., 6., 0., 12.)
        .scroll(ScrollSpec::default());
    let mut list = if popover { list } else { list.grow(1.) };
    if !popover || s.page.is_worker() || bot_status.is_some() {
        list = list.child(bot);
    }
    let section = |name: &str| {
        row().w_full().px(8.).pt(14.).pb(5.)
            .child(label(name, SECTION, c.secondary))
    };
    if !roster.current {
        list = list.child(section("Worker status unavailable"));
    }
    let worker_busy = s.worker_action.is_pending();
    type ProjectJobRow<'a> = (&'a crate::host::ProjectJob, Vec<(&'a Worker, Option<&'a str>)>);
    let mut jobs: Vec<ProjectJobRow<'_>> = Vec::new();
    for (worker, state) in roster.workers.iter().copied() {
        let Some(job) = &worker.job else { continue };
        if let Some((_, members)) = jobs.iter_mut().find(|(saved, _)| saved.id == job.id) {
            members.push((worker, state));
        } else {
            jobs.push((job, vec![(worker, state)]));
        }
    }
    let mut groups: Vec<_> = jobs.into_iter().map(|(job, workers)| (Some(job), "", workers)).collect();
    for section_name in ["Working", "Paused", "Snoozed"] {
        let workers: Vec<_> = roster.workers.iter().copied().filter(|(worker, state)| worker.job.is_none() && match *state {
            Some("Paused") => section_name == "Paused",
            Some("Snoozed") => section_name == "Snoozed",
            _ => section_name == "Working",
        }).collect();
        if !workers.is_empty() { groups.push((None, section_name, workers)); }
    }

    for (job, section_name, workers) in groups {
        if section_name == "Snoozed" {
            let expanded = s.expanded_snoozed.contains(&p.id);
            let id = p.id.clone();
            let heading = team_disclosure(s, c, "Snoozed", workers.len(), expanded)
                .key("team-snoozed-toggle")
                .on_press(move |s: &mut State| {
                    if !s.expanded_snoozed.remove(&id) { s.expanded_snoozed.insert(id.clone()); }
                });
            list = list.child(col().key("team-snoozed-heading").w_full().pt(15.).pb(5.).child(heading));
            if !expanded { continue; }
        } else if job.is_none() {
            list = list.child(section(section_name));
        }
        let mut group = list_well(col(), c, 11.).w_full().gap(3.).padding(4.);
        for (worker, active_state) in workers {
            let page = Page::Worker {
                project: p.id.clone(),
                thread: worker.thread_id.clone(),
            };
            let active = active_state.is_some();
            let state = active_state.unwrap_or_else(|| worker.run.status_label());
            let title = worker.task_title();
            let model = worker_model_label(worker);
            let provider = worker.run.driver_kind.as_deref().map_or("Unknown provider", driver_label);
            let subagents = subagent_text(worker)
                .map(|text| format!(" · {text}"))
                .unwrap_or_default();
            let time = elapsed_text(s, worker).map(|t| format!(" · {t}")).unwrap_or_default();
            let selected = s.page == page;
            let confirming_delete = s.confirm_delete_worker.as_deref() == Some(worker.thread_id.as_str());
            let mut heading = row().w_full().items_center().gap(4.)
                .child(label(&title, LABEL, if active { c.text } else { c.secondary })
                    .key(format!("team-title/{}", worker.thread_id))
                    .grow(1.).min_w(0.).max_lines(2));
            if state == "Working" {
                heading = heading.child(activity::working_glyph(&s.activity, 16., 24., state)
                    .key(format!("team-working/{}", worker.thread_id))
                    .a11y_hidden());
            }
            if s.can_operate {
                if confirming_delete {
                    let project_id = p.id.clone();
                    let tid = worker.thread_id.clone();
                    heading = heading
                        .child(
                            row()
                                .key(format!("team-delete-confirm/{}", worker.thread_id))
                                .h(24.)
                                .px(8.)
                                .items_center()
                                .justify_center()
                                .radius(6.)
                                .continuous_corners()
                                .fill(c.error)
                                .cursor(if worker_busy { Cursor::Default } else { Cursor::Pointer })
                                .role("button")
                                .label(format!("Confirm delete {title}"))
                                .focusable(true)
                                .disabled(worker_busy)
                                .on_press(move |s: &mut State| {
                                    s.dismiss_worker_thread(project_id.clone(), tid.clone());
                                })
                                .child(label("Delete", BADGE, c.on_action)),
                        )
                        .child(
                            el().key(format!("team-delete-cancel/{}", worker.thread_id))
                                .size(24., 24.)
                                .center()
                                .radius(6.)
                                .continuous_corners()
                                .hover_fill(c.hover)
                                .cursor(Cursor::Pointer)
                                .role("button")
                                .label("Cancel delete")
                                .help("Cancel")
                                .focusable(true)
                                .on_press(|s: &mut State| s.confirm_delete_worker = None)
                                .child(glyph(&icons::CLEAR, 11., c.secondary)),
                        );
                } else {
                    let paused = state == "Paused" && worker.run.active_run_id.is_none();
                    if let Some(environment) = s.catalog.environment_id.as_ref()
                        && let Some(run_id) = worker.run.exact_run_id()
                        && (paused || matches!(state, "Working" | "Starting" | "Waiting"))
                    {
                        let actions = if paused { &["resume", "settle"][..] } else { &["pause"][..] };
                        for &action in actions {
                            let (label_text, icon) = match action {
                                "resume" => ("Resume", &icons::PLAY),
                                "settle" => ("Settle", &icons::CHECK),
                                _ => ("Pause", &icons::PAUSE),
                            };
                            let (environment, thread_id, run_id) =
                                (environment.clone(), worker.thread_id.clone(), run_id.to_owned());
                            heading = heading.child(
                                el().key(format!("team-{action}/{}", worker.thread_id))
                                    .size(24., 24.).center().radius(6.).continuous_corners()
                                    .hover_fill(c.hover)
                                    .cursor(if worker_busy { Cursor::Default } else { Cursor::Pointer })
                                    .role("button").label(format!("{label_text} {title}"))
                                    .help(format!("{label_text} worker"))
                                    .focusable(true).disabled(worker_busy)
                                    .on_press(move |s: &mut State| {
                                        s.control_worker_thread(action, environment.clone(), thread_id.clone(), run_id.clone());
                                    })
                                    .child(glyph(icon, 16., c.secondary)),
                            );
                        }
                    }
                    if state != "Working" {
                        let tid_del = worker.thread_id.clone();
                        heading = heading.child(
                            el().key(format!("team-delete/{}", worker.thread_id))
                                .size(24., 24.)
                                .center()
                                .radius(6.)
                                .continuous_corners()
                                .hover_fill(c.hover)
                                .cursor(if worker_busy { Cursor::Default } else { Cursor::Pointer })
                                .role("button")
                                .label(format!("Delete {title}"))
                                .help("Delete worker & clean up")
                                .focusable(true)
                                .disabled(worker_busy)
                                .on_press(move |s: &mut State| {
                                    s.confirm_delete_worker = Some(tid_del.clone());
                                })
                                .child(glyph(&icons::CLEAR, 11., c.muted)),
                        );
                    }
                }
            }
            let mut item = col()
                .key(format!("team/{}", worker.thread_id))
                .w_full().min_h(row_h).px(10.).py(8.).gap(7.)
                .radius(8.).continuous_corners()
                .hover_fill(if selected { c.active } else { c.hover })
                .role("button")
                .label(format!("{title} · {state} · {provider} · {model}{subagents}{time}"))
                .focusable(true).press_on_return().cursor(Cursor::Pointer)
                .on_press(move |s: &mut State| {
                    s.confirm_delete_worker = None;
                    s.open(page.clone());
                })
                .child(heading).child(team_worker_footer(s, worker, state, active, c));
            if state == "Snoozed" {
                item = item.child(snooze_detail(s, worker, None, c));
            }
            if selected {
                item = selected_fill(item, c);
            } else if state == "Working" {
                item = item.fill(c.panel).border(1., c.edge_soft);
            } else {
                item = item.border(1., rune::Color { r: 0., g: 0., b: 0., a: 0. });
            }
            group = group.child(item);
        }
        list = list.child(if let Some(job) = job {
            col().key(format!("project-job/{}", job.id)).w_full().pt(8.).child(group)
        } else {
            group
        });
    }
    list = list.children(settled_workers::section(s, p, c));
    if roster.current && roster.workers.is_empty() && p.settled_workers().is_empty() {
        list = list.child(row().key("team-empty").w_full().px(8.).py(10.)
            .child(label("No workers running", LABEL, c.secondary)));
    }
    let face = (!popover).then(|| panel_frame(
        el().key("team-inset-pane").pin(Some(0.), Some(0.), Some(0.), Some(0.)), c,
    ).a11y_hidden());
    team_fade(pane, motion).children(face)
        .child(body.child(list).transition(rune::Transition::none()))
}

pub(super) fn view(s: &State, cx: &mut Cx<State>) -> El {
    crate::performance::view();
    s.window_actions.frame.set(s.window_actions.frame.get().wrapping_add(1));
    s.orb.begin_view(cx.system_reduced_motion());
    s.activity
        .begin_view(cx.is_reduced_motion() || cx.system_reduced_motion());
    s.last_system_dark.set(cx.system_dark());
    let c = s.surfaces.colors(cx.system_dark());
    let width = cx.window_size().0;
    let narrow = s.embedded || width < 720.;
    s.narrow.set(narrow);
    let [top, right, bottom, left] = cx.safe_area();
    // Rune's real window chrome: the macOS traffic lights over the content's leading edge,
    // and the menu bar a full-screen window reveals at the top.
    let lights = cx.titlebar_inset().max(cx.chrome_insets().leading);
    let chrome_top = cx.chrome_insets().top;
    let chrome_right = right.max(cx.chrome_insets().trailing);
    let keyboard = cx.keyboard_inset();
    let rail_width = if !s.embedded {
        (width * 0.26).clamp(264., 304.)
    } else { (width * 0.205).clamp(232., 256.) };
    let inset = if narrow { PHONE_INSET } else { INSET };
    let rail = !narrow && !s.rail_hidden;
    let nav_only = narrow && s.sidebar;
    let mut root = row()
        .w_full()
        .grow(1.)
        .min_h(0.)
        .gap(inset)
        .pl(left + if rail { 0. } else { inset })
        .pr(right + inset);
    #[cfg(target_os = "linux")]
    if s.work_area_state.is_browser_visible() {
        root = root.on_any_press(|s: &mut State, button, _, _| {
            if button == rune::PointerButton::Primary {
                s.browser.return_embedded_keyboard();
            }
        });
    }
    // The full width an inset panel may take after the rail and outer gaps.
    let content_width = width
        - left
        - right
        - 2. * inset
        - if rail { rail_width } else { 0. };
    let bench = &s.work_area_state.bench;
    let bench_row = content_width - inset;
    bench.wide.set(!narrow && width >= crate::work_area::Bench::SPLIT_MIN_WINDOW && bench_row >= 720.);
    let bench_split = s.work_area && bench.split();
    let bench_width = bench.shown_width(bench_row);
    let pane_width = if bench.split() { bench_width } else { content_width };
    let reduced_motion = cx.is_reduced_motion() || cx.system_reduced_motion();
    let work_lingering = !reduced_motion && s.work_area_state.reveal.lingering();
    let mini_eligible = s.work_area && !narrow && bench.overlay();
    // The conversation stays put under the panel while it slides, then moves into the mini chat.
    let mini = mini_eligible && s.work_area_state.mini_chat.open && conversation_shown_under_work_area(s)
        && !work_lingering;
    if !mini {
        s.browser.occlude(None);
    }
    // The native traffic lights and work tools retain the same band when the
    // sidebar opens or closes, so panels' top edge never moves.
    // iOS keeps its safe area.
    let window_band = !s.embedded;
    let show_work_tabs = window_band && s.work_area && !nav_only;
    let window_size = cx.window_size();
    // The Work area slides in from the right edge while the
    // conversation resizes beside it (or stays under an overlay until the slide ends).
    let work_tabs_in_band = window_band;
    let rail_motion: rune::Anim = if reduced_motion { rune::Anim::INSTANT } else { RAIL_MOTION.into() };
    // Move whole surfaces on the same clock. The parked origin is the far edge
    // of the window, so the chat, resize grip, tabs and page travel equal distances.
    let direct = bench.dragging || (s.work_area_state.is_browser_visible() && !work_lingering && !s.rail_reveal.lingering());
    // A wide split travels much farther than the rail. Give it more time, capped
    // to keep the slide responsive even at full window width.
    let pane_spring = if work_lingering {
        rune::Spring::smooth((0.3 + (pane_width - rail_width) * 0.0003).clamp(0.3, 0.44), 0.)
    } else { RAIL_MOTION };
    let pane_motion = if reduced_motion || bench.dragging { rune::Anim::INSTANT } else { pane_spring.into() };
    let work_motion = if direct { rune::Anim::INSTANT } else { pane_motion };
    let work_shift = if s.work_area && !nav_only { 0. } else { pane_width + 2. * inset + right };
    let chrome_y = top + chrome_top;
    let content_y = chrome_y + if window_band { CHROME_BAND_H } else { inset };
    // In split view, terminal and changes belong to the conversation. Only the
    // Work toggle stays at the window edge. Menus share the button anchors.
    let toggle_x = width - chrome_right - inset - CHROME_BUTTON_W;
    let action_y = chrome_y + (CHROME_BAND_H - CHROME_BUTTON_H) / 2.;
    let sidebar_x = left + if lights > 0. { lights + CHROME_LIGHTS_GAP } else { INSET };
    const GROUP_GAP: f32 = 8.;
    // Keep a single stationary target after the native window controls. Tabs and
    // usage indicators share the remaining lane even when the rail is hidden.
    let chrome_start = sidebar_x + SIDEBAR_TOGGLE_W + GROUP_GAP;
    let tabs_x = (width - right - inset - pane_width).max(chrome_start);
    let actions_end = if bench_split { tabs_x - inset } else { toggle_x - CHROME_ACTION_GAP };
    let actions_x = actions_end - CHROME_ACTION_W;
    // Keep the strip at its open width even while parked. The actions move back
    // into this space on close, but the outgoing tabs must not reflow under them.
    let tabs_end = if bench.split() { toggle_x } else { actions_x } - GROUP_GAP;
    let frame = |root: El| {
        let mut window = col()
            .w_full()
            .h_full()
            .fill(c.chrome)
            .pt(content_y)
            .pb(bottom.max(keyboard) + inset);
        window = window.child(root);
        let settings_open = s.surfaces.active() == Some(DesktopSurface::Settings);
        let settings_top = if window_band { chrome_y + SETTINGS_CHROME_BAND_H } else { content_y };
        let settings_safe = [settings_top, right, bottom.max(keyboard), left];
        let settings_dialog = settings_open && settings_uses_dialog(s, window_size, settings_safe);
        if settings_open {
            s.browser.voice_overlay(None);
            s.browser.occlude(Some([0., 0., window_size.0, window_size.1]));
        } else {
            let voice_overlay = if !(rail || narrow && s.sidebar) {
                voice_strip::overlay(s, &c, window_size, [content_y, right, bottom.max(keyboard), left])
            } else {
                None
            };
            if voice_overlay.is_none() {
                s.browser.voice_overlay(None);
            }
            window = window.children(voice_overlay);
            if s.surfaces.sidebar_update_open() || s.surfaces.previewing_update() {
                window = window.child(sidebar_update_overlay(s, &c, window_size));
            }
            let available = (width, window_size.1 - keyboard - top - bottom);
            window = window.children(composer_model::overlays(s, &c, available));
        }
        if window_band && (!settings_open || settings_dialog) {
            let sidebar_y = chrome_y + (CHROME_BAND_H - SIDEBAR_TOGGLE_H) / 2.;
            window = window.child(el().key("chrome-band")
                .pin(Some(0.), Some(0.), Some(0.), None).h(content_y).window_drag())
                .child(sidebar_toggle(s, &c, narrow).absolute(sidebar_x, sidebar_y));
            // Keep the strip mounted at the same offscreen origin as the pane. Clip
            // its path before the fixed window actions, including on rapid reversals.
            let lane = el().key("work-area-chrome-lane").paint_contained_self()
                .size((tabs_end - tabs_x).max(0.), CHROME_TAB_H)
                .absolute(tabs_x, chrome_y + (CHROME_BAND_H - CHROME_TAB_H) / 2.)
                .offset(work_shift, 0.).offset_motion(work_motion)
                .instant_entrances().frame_motion(work_motion)
                .children((show_work_tabs || work_lingering).then(|| work_area_view::chrome_tab_bar(
                    s, &s.marks, &c, narrow, work_area_view::TabAccess {
                            get: |s| &s.work_area_state,
                            get_mut: |s| &mut s.work_area_state,
                            get_browser: |s| &s.browser,
                            get_browser_mut: |s| &mut s.browser,
                        },
                )));
            window = window.child(el().key("work-area-chrome-viewport").absolute(0., 0.)
                .size(tabs_end.max(0.), content_y).clip_rounded(0.)
                .child(if show_work_tabs { lane } else { lane.inert() }));
            window = window.child(chrome_actions(s, &c).absolute(actions_x, action_y).frame_motion(work_motion))
                .child(work_area_toggle(s, &c).absolute(toggle_x, action_y));
            // Usage belongs to the conversation. A full-width Work pane covers it.
            let thread_x = (width - right - inset - content_width).max(chrome_start);
            let mut thread_end = actions_x - GROUP_GAP;
            if !narrow && (!s.work_area || bench_split)
                && thread_end - thread_x >= 68.
                && let Some(meter) = composer_model::context_button(s, &c, true, true)
            {
                window = window.child(meter.absolute(thread_end - 68., chrome_y + (CHROME_BAND_H - 26.) / 2.)
                    .frame_motion(work_motion));
                thread_end -= 68. + GROUP_GAP;
            }
            if !narrow && (!s.work_area || bench_split)
                && let Some((pins, pins_w, popup)) = pinned_usage(s, &c, thread_x, content_y, (actions_x, window_size.1))
                && thread_x + pins_w <= thread_end
            {
                if let Some(card) = popup {
                    window = window.child(el().key("usage-popup-layer").pin(Some(0.), Some(0.), Some(0.), Some(0.))
                        .child(el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
                            .on_background_press(|s: &mut State| s.surfaces.usage_popup = None))
                        .child(card));
                }
                // Keep value changes instant inside the strip. Move the parent with
                // the rail so the meters and their hit targets travel together.
                window = window.child(el().key("usage-motion").size(pins_w, PIN_H)
                    .absolute(chrome_start, chrome_y + (CHROME_BAND_H - PIN_H) / 2.)
                    .offset(thread_x - chrome_start, 0.).offset_motion(rail_motion)
                    .instant_entrances().child(pins));
            }
        }
        if settings_open {
            return col().w_full().h_full()
                .child(window.inert().a11y_hidden().opacity(if settings_dialog { 1. } else { 0. }).opacity_motion(rune::Anim::INSTANT))
                .child(settings_page(s, &c, window_size, settings_safe, reduced_motion))
                .children(composer_files::viewer(s, &c, window_size, cx.env().scale));
        }
        // Above the chrome band and sidebar toggle, so neither shows through or takes a press.
        if s.changes_menu.open {
            window = window.child(changes_menu::overlay(s, &c, window_size.0, window_size.1, content_y, actions_x + CHROME_ACTION_W));
        }
        if s.terminals_menu.open {
            window = window.child(terminals_menu::overlay(s, &c, window_size, content_y, actions_x + CHROME_BUTTON_W));
        }
        if rail { window = window.children(feed_popup(s, &c, window_size)); }
        if let Some(notice) = &s.worker_notice {
            let width = (window_size.0 - 32.).min(354.);
            let mut toast = row().key("worker-notice").w(width).padding(8.).gap(8.).items_center()
                .child(el().size(6., 6.).radius(3.).fill(if notice.request.is_some() { c.waiting } else { c.error }))
                .child(label(&notice.text, META, c.text).min_w(0.).grow(1.).wrap().max_lines(2));
            if let Some((id, page)) = notice.request.clone() {
                toast = toast.child(utility("view-request", "View", &c).child(label("View", META, c.text))
                    .on_press(move |s: &mut State| {
                        s.worker_notice = None;
                        s.open(page.clone());
                        s.decisions.focus_decision(&id);
                    }));
            }
            toast = toast.child(utility("dismiss-worker-notice", "Dismiss", &c)
                .child(glyph(&icons::CLEAR, 12., c.secondary))
                .on_press(|s: &mut State| s.worker_notice = None));
            window = window.child(floating_surface(toast, &c, 11.)
                .absolute(window_size.0 - width - 16., content_y + 10.)
                .transition(rune::Transition::opacity()));
        }
        if let Some(menu) = &s.pins.menu
            && let Some(project) = s
                .catalog
                .project_bots
                .iter()
                .find(|ch| ch.id == menu.project_id)
        {
            window = window.child(project_pin::context_menu_overlay(
                s, menu, project, &c, window_size, narrow,
            ));
        }
        if s.show_flight_inspector {
            window = window.child(flight_inspector(
                s, &c, window_size, [content_y, right, bottom.max(keyboard), left], narrow,
            ));
        }
        if s.palette.open || s.add_project.open {
            window = window.child(project_palette::overlay(
                s, &c, window_size, [top, right, bottom.max(keyboard), left], narrow,
            ));
        }
        col().w_full().h_full()
            .child(window.children(composer_files::viewer(s, &c, window_size, cx.env().scale)))
    };
    // Panels beside the rail move and resize on the rail's spring when the toggle or ⌘B shows or hides it.
    let slot = |pane: El| pane.frame_motion(pane_motion);
    // The conversation that a sliding Work area uncovers is already in place, not fading in.
    let chat_slot = |pane: El| if work_lingering {
        // The header and transcript reflow with the panel, including on reversal.
        slot(pane).motion(pane_spring).instant_entrances()
    } else { slot(pane) };
    if !narrow {
        // Keep the real rail alive and translate it rather than animating presence. Its
        // width is reserved separately so pane reflow, the rail and its toggle share one
        // spring, including mid-flight reversals, with no opacity animation.
        let nav = el().key("rail-slide").w(rail_width).h_full().pl(inset)
            .child(navigation(s, &c, rail_width - inset, false, window_size.1))
            .absolute(0., 0.).offset(if rail { 0. } else { -rail_width }, 0.)
            .paint_contained_self().offset_motion(rail_motion);
        root = root.child(el().key("rail-clip")
            .pin(Some(left), Some(0.), None, Some(0.)).w(rail_width).clip_rounded(0.)
            .child(if rail { nav } else { nav.inert() }));
        if rail {
            root = root.child(el().key("rail-space").w(rail_width));
        }
    } else if nav_only {
        root = root.child(navigation(s, &c, content_width, true, window_size.1));
    }
    // The mini chat floats this conversation over the Work area: the same transcript, drafts
    // and composer built below, in a movable frame inside the Work area panel.
    // Wide windows show the Work area beside this conversation until it's expanded (web
    // Workbench, Tot 0.79); narrower ones show one view at a time.
    let work_shown = s.work_area && !nav_only;
    let work_area_size = [
        content_width,
        (window_size.1 - content_y - (bottom.max(keyboard) + inset)).max(0.),
    ];
    // One Work area panel for every layout, pinned to the content's right edge and slid past
    // the window's edge when closed. It stays mounted, so a reversal mid-slide retargets from
    // where it is; its content leaves only once the slide out has ended.
    let work_layer = |float: Option<El>| -> Option<El> {
        if s.embedded { return None; }
        let pane = if s.work_area || work_lingering {
            crate::work_area::view(
                s,
                &c,
                narrow,
                work_tabs_in_band,
                &s.marks,
                |s| &s.work_area_state,
                |s| &mut s.work_area_state,
                |s| &s.browser,
                |s| &mut s.browser,
            )
        } else {
            el()
        };
        let page = col().key("work-area-page").paint_contained_self().min_w(0.).w_full().h_full()
            .child(col().key("work-area-content").w_full().grow(1.).min_h(0.)
                .child(pane.shrink()).children(float));
        let edge = right + inset;
        let layer = if cfg!(target_os = "linux") && s.work_area_state.is_browser_visible()
            && !crate::browser_engine::chromium_requested()
        {
            panel_face(page, &c, PANEL_RADIUS, false).shadow(1., 3., c.shadow)
        } else {
            panel_frame(page, &c)
        }
            .pin(None, Some(0.), Some(edge), Some(0.)).w(pane_width)
            .offset(work_shift, 0.).offset_motion(work_motion)
            .instant_entrances().frame_motion(work_motion);
        Some(if work_shown { layer } else { layer.inert() })
    };
    let split_handle = || {
        let visible = s.work_area && bench.split();
        let edge = if bench.split() { right + inset + bench_width } else { -inset };
        let handle = el().key("work-area-resize")
            .pin(None, Some((cx.window_size().1 - 36.) / 2.), Some(edge), None)
            .h(36.).w(inset).center().instant_entrances().frame_motion(work_motion)
            .offset(work_shift, 0.).offset_motion(work_motion)
            .role("separator").label("Resize work area. Double-click to center")
            .hover_group()
            .on_double_press(|s: &mut State| s.work_area_state.bench.center())
            .cursor(Cursor::ResizeColumn).focusable(true)
            .on_drag(move |s: &mut State, d, _| s.work_area_state.bench.resize(bench_row, d.phase, d.dx, d.cancelled()))
            .on_key(move |s: &mut State, ev, _| {
                let by = if ev.mods.shift { 64. } else { 16. };
                match ev.key {
                    Key::Left => s.work_area_state.bench.nudge_width(bench_row, by),
                    Key::Right => s.work_area_state.bench.nudge_width(bench_row, -by),
                    _ => return false,
                }
                true
            })
            .child(
                el().key("work-area-resize-grip").size(4., 28.).radius(2.).fill(c.edge)
                    .child(el().size(4., 28.).radius(2.).fill(c.muted)
                        .border_gradient(1., c.secondary, c.edge_top).group_opacity(0., 1.)),
            );
        if visible { handle } else { handle.inert() }
    };
    let finish = |root: El, float: Option<El>| {
        let root = root.children(work_layer(float));
        let root = if !narrow { root.child(split_handle()) } else { root };
        frame(root)
    };
    // Reserves the split Work area's width so the conversation resizes on the same spring.
    let work_space = || el().key("work-area-space").w(bench_width).h_full();
    if nav_only {
        return finish(root, None);
    }
    // An expanded or narrow Work area covers the conversation, which stays under it only
    // while the panel slides.
    if s.work_area && !bench_split && !mini && !work_lingering {
        return finish(root, None);
    }
    let work_beside = s.work_area && (bench_split || mini);
    let usage = s.surfaces.active() == Some(DesktopSurface::Usage) || s.surfaces.settings_over_usage;
    if usage || s.show_personas || s.show_groups || s.show_review {
        let left_width = if bench_split { bench_row - bench_width } else { content_width };
        let left_pane = if usage {
            let compact = narrow || left_width < 680.;
            let pane = desktop_surfaces::usage_view(&s.surfaces, |s: &mut State| &mut s.surfaces, &c, compact, 0.);
            panel_frame(pane.key("desktop-surface"), &c)
        } else if s.show_groups { group_chat::page(s, &c, left_width, pane_motion) }
        else if s.show_review { review::page(s, &c, left_width) }
        else { persona_directory(s, &c, narrow) };
        let mut panels = root.child(slot(left_pane));
        if bench_split {
            panels = panels.child(work_space());
        }
        return finish(panels, None);
    }

    let (persona, persona_thread, persona_id) = if let Page::Persona { id, thread } = &s.page {
        (s.persona(id), thread.as_deref(), Some(id.as_str()))
    } else { (None, None, None) };
    let project = match &s.page {
        Page::Main | Page::Persona { .. } | Page::WorkerReference { .. } => None,
        Page::Project(id) | Page::Worker { project: id, .. } => {
            s.catalog.project_bots.iter().find(|ch| &ch.id == id)
        }
    };
    let project_layout = !narrow && width >= 1000. && project.is_some();
    let wide_project = !work_beside && project_layout;
    let roster = project.map(|p| TeamRoster::new(s, p));
    let team_motion = !reduced_motion && s.surfaces.motion_enabled();
    let context_open = matches!(s.page, Page::Project(_)) && s.project_context.is_open()
        && project.and_then(|p| p.project_id.as_ref()) == s.project_context.project.as_ref();
    if context_open && !wide_project {
        let pane_width = if work_beside { bench_row - bench_width } else { content_width };
        let panel = panel_frame(project_context::view(s, &c), &c).w(pane_width);
        root = root.child(slot(panel).instant_entrances());
        if bench_split { root = root.child(work_space()); }
        return finish(root, None);
    }
    let inspector_width = (content_width * 0.28).clamp(260., 310.);
    let team_open = s.show_team && !context_open;
    if team_open && !wide_project && let Some((p, roster)) = project.zip(roster.as_ref()) {
        let width = if work_beside { bench_row - bench_width } else { content_width };
        let team = project_team(s, p, roster, &c, width, TeamLayout { popover: false, motion: team_motion });
        root = root.child(slot(team));
        if bench_split { root = root.child(work_space()); }
        return finish(root, None);
    }
    let in_worker = s.page.is_worker();
    let worker = match &s.page {
        Page::Worker { thread, .. } => {
            project.and_then(|p| p.workers.iter().find(|w| &w.thread_id == thread))
        }
        _ => None,
    };
    let finished_worker = match &s.page {
        Page::Worker { thread, .. } if worker.is_none() =>
            project.and_then(|p| p.settled_workers().iter().find(|w| &w.thread_id == thread)),
        _ => None,
    };
    let worker_status_slot = 24.;
    let worker_status = || matches!(s.page, Page::Worker { .. }).then(|| {
        let status = worker.map_or(if finished_worker.is_some() { "Settled" } else { "Idle" }, |w| s.decisions.reconcile_run_activity(&w.thread_id, &w.run)
            .unwrap_or_else(|| w.run.status_label()));
        activity::status_slot(&s.activity, status, 16., worker_status_slot, &c)
            .key("worker-header-status").role("status").label(status)
    });
    let worker_title = worker.map(Worker::task_title);
    let title = match &s.page {
        Page::Main => crate::main_chat_name(),
        Page::Persona { .. } => persona.map_or("Persona", |p| p.name.as_str()),
        Page::Project(_) => project.map(|p| p.name.as_str()).unwrap_or("Project"),
        Page::Worker { .. } | Page::WorkerReference { .. } => worker_title.as_deref().unwrap_or(&s.worker_title),
    };

    let pip = mini.then(|| s.work_area_state.mini_chat.frame(work_area_size));
    let compact = mini && s.work_area_state.mini_chat.minimized;
    let margin = if mini { 12. } else if narrow { 14. } else { 28. };
    let panel_width = match pip {
        Some([_, _, w, _]) => w,
        None if bench_split => content_width - bench_width - inset,
        None if context_open => content_width - inspector_width,
        None => content_width,
    };
    let column = (panel_width - 2. * margin - 2.).clamp(1., CHAT_COLUMN_MAX);
    let header_column = if !narrow && !mini && matches!(s.page, Page::Project(_)) {
        (panel_width - 2. * PROJECT_CHAT_HEADER_MARGIN - 2.).clamp(1., CHAT_COLUMN_MAX)
    } else {
        column
    };
    let header_width = header_column;

    if !mini
        && matches!(s.page, Page::Project(_))
        && let Some((id, project_tab)) = s.work_area_state.inset_pull_project()
        && project.and_then(|p| p.project_id.as_deref()) == Some(project_tab.project_id.as_str())
    {
        let supported = s.work_area_state.capabilities.as_ref().is_none_or(|caps| caps.pull_requests);
        let back = back_control("project-pulls-back", "Chat", "Back to messages",
            if narrow { 44. } else { WORKER_BACK_H }, &c)
            .on_press_tx(|s: &mut State, tx: &mut rune::Tx| {
                s.close_project_pulls();
                tx.focus_when_shown("project-pulls-open", tx.by_keys());
            });
        let bar = row().key("project-pulls-heading").w_full().min_h(if narrow { 46. } else { 30. })
            .gap(10.).items_center().child(back)
            .child(label("Pull requests", TITLE, c.text).shrink().min_w(0.).max_lines(1));
        let header = col().w_full().pl(10.).pr(10.)
            .pt(if narrow { 2. } else { DESKTOP_CHAT_HEADER_TOP })
            .pb(if narrow { 4. } else { 9. }).border_sides([0., 0., 1., 0.], c.edge_soft);
        let panel = col().key("project-pulls-pane").grow(1.).shrink().min_w(0.).h_full()
            .child(header.child(bar))
            .child(col().w_full().grow(1.).min_h(0.).child(
                crate::work_area_project::view::pull_requests_view(
                    id, project_tab, supported, &c, narrow || panel_width < 560.,
                    |s: &mut State| &mut s.work_area_state,
                ),
            ));
        let root = root.child(chat_slot(panel_frame(panel, &c)));
        let root = if bench_split { root.child(work_space()) } else { root };
        return finish(root, None);
    }

    let project_pulls = project.filter(|_| matches!(s.page, Page::Project(_)))
        .and_then(|p| p.project_id.as_ref().map(|id| (p, id)));
    let mut header_col = col()
        .w(header_width)
        .pt(if s.embedded { 2. } else if narrow { NARROW_CHAT_HEADER_TOP } else if in_worker && project.is_some() {
            10.
        } else { DESKTOP_CHAT_HEADER_TOP })
        .pb(if s.embedded { 10. } else if narrow { 8. } else { 9. })
        .gap(if narrow { 2. } else { 4. })
        .items_start();
    if s.embedded {
        let channels = open_channels(&c);
        header_col = header_col.child(if let Some(id) = persona_id {
            row().w_full().gap(8.).items_center().child(channels).child(persona_back_button(id, true, &c))
        } else { channels });
    }
    // Split panes can be only 360 pt wide. Let the project name yield space first.
    let actions_min_width = if s.embedded || s.confirm_delete_worker.is_some() { 425. } else { 296. };
    let compact_actions = header_width < actions_min_width;
    let inline_worker = in_worker && !s.embedded && !mini && !narrow && header_width >= 520.
        && s.confirm_delete_worker.is_none();
    let mut worker_back = None;
    let mut worker_tools = None;
    let mut worker_actions = in_worker
        .then(|| worker_header::actions(s, project, worker, &c))
        .flatten();
    if in_worker {
        let (target, name) = project.map_or((Page::Main, crate::main_chat_name()), |p| (Page::Project(p.id.clone()), p.name.as_str()));
        let back = recessed(
            row()
                .key("open-project")
                .h(if s.embedded { 44. } else { WORKER_BACK_H })
                .shrink()
                .min_w(0.)
                .role("button")
                .label(project.map_or_else(|| "Back to Tot".into(), |p| format!("Open project {}", p.name)))
                .focusable(true).press_on_return()
                .on_press(move |s: &mut State| s.open(target.clone()))
                .child(glyph(&icons::CHEVRON_LEFT, 12., c.secondary).icon_stroke_scale(1.15))
                .child(mark(s, project, 16., &c))
                .child(
                    label(name, META, c.secondary)
                        .shrink()
                        .min_w(0.)
                        .max_lines(1),
                ),
            &c,
        );
        let tools = row().gap(6.).items_center()
            .children(inline_worker.then(|| chat_find::trigger(&c)))
            .children(roster.as_ref().map(|roster| open_team_button(s, roster, &c, wide_project)))
            .children(if compact_actions { None } else { worker_actions.take() });
        if inline_worker {
            worker_back = Some(back.max_w(148.));
            worker_tools = Some(tools);
        } else {
            header_col = header_col.child(row().key("worker-navigation").w_full().gap(8.)
                .items_center().child(back).child(el().grow(1.)).child(tools));
        }
    }

    // Worker task titles may span several lines. Project identity stays on one line.
    let constrained = narrow || header_width < 560.;
    let heading_gap = if narrow { 6. } else { 10. };
    let mut heading = row()
        .key("conversation-heading")
        .w_full()
        .min_h(30.)
        .gap(heading_gap);
    heading = if in_worker && !s.embedded { heading.items_start() } else { heading.items_center() };
    if !s.embedded && !mini && let Some(id) = persona_id {
        heading = heading.child(persona_back_button(id, false, &c));
    }
    if let Some(back) = worker_back {
        heading = heading.child(back);
    } else if let Some(status) = worker_status() {
        heading = heading.child(status);
    } else if let Some(p) = persona {
        heading = heading.child(persona_mark(s, p, 24., &c).key("conversation-persona-mark"));
    } else {
        heading = heading.child(mark(s, project, 24., &c));
    }

    let worker_role = worker.and_then(Worker::role);
    let role_tag = if in_worker && constrained {
        None
    } else if in_worker {
        worker_role.as_deref()
    } else if project.is_some() {
        Some("Project")
    } else if persona.is_some() {
        Some(if persona_thread.is_some() { "Earlier thread" } else { "Persona" })
    } else {
        None
    };
    let live_status = if in_worker {
        worker.and_then(|w| s.decisions.reconcile_run_activity(&w.thread_id, &w.run))
    } else {
        persona.and_then(|p| p.thread_status(persona_thread)).or_else(|| project.and_then(|p| s.decisions.reconcile_channel_activity(p)))
    };
    let paused_workers = if !in_worker {
        project
            .map(|p| {
                p.workers
                    .iter()
                    .filter(|w| s.decisions.reconcile_run_activity(&w.thread_id, &w.run) == Some("Paused"))
                    .count()
            })
            .unwrap_or(0)
    } else {
        0
    };

    let mut meta = row().key("conversation-meta").gap(6.).items_center();
    let mut has_meta = false;
    if let Some(role) = role_tag {
        meta = meta.child(role_pill(role, &c));
        has_meta = true;
    }
    if in_worker {
        if let Some(w) = worker {
            meta = meta.child(agent_line(s, w, &c).key("worker-model"));
            if let Some(reasoning) = &w.run.reasoning_label {
                meta = meta.child(label(reasoning, META, c.secondary)
                    .key("worker-reasoning").min_w(0.).shrink().max_lines(1));
            }
            if let Some(time) = elapsed_text(s, w) {
                meta = meta.child(label(&time, CODE_META, c.muted));
            }
            has_meta = true;
        } else if let Some(w) = finished_worker {
            if w.model.is_some() || w.driver_kind.is_some() {
                meta = meta.child(worker_model_line(s, w.driver_kind.as_deref(), w.model.as_deref(), &c)
                    .key("worker-model"));
            }
            if let Some(reasoning) = &w.reasoning_label {
                meta = meta.child(label(reasoning, META, c.secondary)
                    .key("worker-reasoning").min_w(0.).shrink().max_lines(1));
            }
            meta = meta.child(label(w.status_label(), META, c.muted));
            if let Some(time) = w.timing.as_ref().filter(|time| !time.is_live()) {
                meta = meta.child(label(&time.elapsed(0), CODE_META, c.secondary).key("worker-duration"));
            }
            has_meta = true;
        }
    } else if let Some(st) = live_status.filter(|status| {
        *status != "Working" && !(project.is_some() && *status == "Queued")
    }) {
        // Needing a response is an icon here; the drawer below holds the actual prompt.
        meta = meta.child(if Colors::needs_attention(st) {
            status_glyph(st, 15., &c).label(st.to_owned())
        } else {
            status_pill(s, st, &c)
        });
        has_meta = true;
    } else if paused_workers > 0 {
        let text_val = if paused_workers == 1 {
            "1 paused".into()
        } else {
            format!("{paused_workers} paused")
        };
        meta = meta.child(label(&text_val, META, c.paused));
        has_meta = true;
    }

    let name = label(title, TITLE, c.text).key("conversation-title");
    if in_worker {
        let mut headings = col()
            .min_w(0.)
            .grow(1.)
            .shrink()
            .gap(3.)
            .pt(if inline_worker { 5. } else { 3. })
            .items_start()
            .child(name.w_full().wrap().max_lines(if inline_worker { 1 } else { 3 }).help(title.to_owned()));
        if inline_worker {
            let status = live_status.or_else(|| worker.map(|w| w.run.status_label()))
                .or_else(|| finished_worker.map(|w| w.status_label())).unwrap_or("Idle");
            meta = meta.key("worker-header-status").role("status").label(status);
            if worker.is_some() {
                meta = meta.child(label(status, META, c.secondary).max_lines(1));
            }
        }
        if has_meta {
            headings = headings.child(meta);
        }
        heading = heading.child(headings).children(worker_tools);
    } else {
        heading = heading.child(name.shrink().min_w(0.).max_lines(1));
        if has_meta {
            heading = heading.child(meta);
        }
        heading = heading.child(el().grow(1.));
    }
    let mut tools = row().items_center().gap(1.);
    let mut has_tools = false;
    if !in_worker && let Some(roster) = roster.as_ref() {
        has_tools = true;
        tools = tools.child(open_team_button(s, roster, &c, wide_project));
    }
    if matches!(s.page, Page::Project(_))
        && let Some(button) = project.and_then(|project| project_context::button(s, project, &c))
    {
        has_tools = true;
        tools = tools.child(button);
    }
    if let Some((project, project_id)) = project_pulls {
        let (project_id, title) = (project_id.clone(), project.name.clone());
        let mut face = row().min_w(30.).h(28.).px(6.).gap(4.).center().radius(7.)
            .child(glyph(&crate::hugeicons::GIT_PULL_REQUEST, 16., c.secondary));
        let hint = if let Some((count, hint)) = s.review.project_summary(&project_id) {
            face = face.fill(c.pill).child(label(&count.to_string(), BADGE, c.secondary));
            hint
        } else {
            "Pull requests".to_owned()
        };
        has_tools = true;
        tools = tools.child(el().key("project-pulls-open")
            .min_w(if s.embedded { TOUCH_PROJECT_PULLS_SIZE } else { 30. })
            .h(if s.embedded { TOUCH_PROJECT_PULLS_SIZE } else { 28. })
            .center().cursor(Cursor::Pointer)
            .no_window_drag().role("button").label(&hint).help(&hint)
            .focusable(true).press_on_return()
            .on_press_tx(move |s: &mut State, tx: &mut rune::Tx| {
                review::open_project_pulls(s, &project_id, &title, tx);
            })
            .child(face.hover_fill(c.hover)));
    }
    if !inline_worker && !s.embedded && !constrained && !mini {
        has_tools = true;
        tools = tools.child(chat_find::trigger(&c));
    }
    if has_tools {
        heading = heading.child(tools.padding(2.));
    }
    let header = col()
        .key("conversation-header")
        .w_full()
        .border_sides([0., 0., 1., 0.], c.edge_soft);
    let header = header.items_center();
    let header_col = header_col.child(heading).children(
        worker_actions.map(|actions| row().w_full()
            .pl(worker_status_slot + heading_gap).child(actions)),
    );
    let header = header.child(header_col);

    let activity = if compact || in_worker { None } else { composer_activity_cards(s, title, &c, column) };
    let reserve_worker_slot = !compact && matches!(s.page, Page::Main | Page::Project(_));
    let (activity, mini_status) = if mini { (None, activity) } else { (activity, None) };
    let activity_clearance = if !mini && reserve_worker_slot || activity.is_some() { ACTIVITY_CARD_SLOT } else { 0. };
    // Text scrolling under the activity line fades out behind it instead of showing through.
    let bottom_fade = if s.away_from_latest { TRANSCRIPT_BOTTOM_FADE } else { 0. };
    // Scroll anchoring keeps a reader's place while polling refreshes the history.
    let transcript_scroll = s.transcript_scroll.clone();
    let transcript_row = s.transcript_row.clone();
    // Wrap only once per split change. When uncovering chat, keep the narrower
    // layout until the drawn viewport can contain the full lines.
    let sliding_split = work_lingering && bench.split() && !bench.dragging;
    let resting_column = column;
    let wide_column = (content_width - 2. * margin - 2.).clamp(1., CHAT_COLUMN_MAX);
    let split_column = (bench_row - bench_width - 2. * margin - 2.).clamp(1., wide_column);
    // Leave room for the next frame of inward motion. On the way out,
    // restore full lines only after their trailing margin fits.
    let wrap_at = if bench_split {
        ((content_width + wide_column) / 2.).min(wide_column + 3. * margin)
    } else { wide_column + margin };
    let wait = sliding_split && split_column < wide_column && s.wait_for_wrap(wrap_at);
    s.pending_wrap.set(wait.then_some(wrap_at));
    let column = if wait {
        if bench_split { wide_column } else { split_column }
    } else { column };
    let bubble_width = (column * if narrow { 0.86 } else { 0.76 }).max(80.);
    let mut transcript = col()
        .key("transcript")
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .pt(20.)
        .px(margin)
        .gap(18.)
        .items_center()
        .clip_fade_linear(0., 8., 0., bottom_fade)
        .scroll(ScrollSpec { stick_bottom: true })
        .on_scroll_offset_with_anchor("transcript-rows", "entry/", move |pos, row| {
            let end = pos.max[1];
            let offset = pos.offset[1];
            let by_hand = matches!(pos.source, rune::ScrollSource::Direct | rune::ScrollSource::Momentum);
            let previous = transcript_scroll.get();
            let reached_end_by_hand = offset + 1. >= end
                && (by_hand || previous.is_some_and(|previous|
                        previous.reached_end_by_hand && (previous.end - end).abs() < 1.));
            let moved_by_hand = by_hand || previous.is_some_and(|scroll| scroll.moved_by_hand);
            transcript_scroll.set(Some(crate::TranscriptScroll { offset, end, moved_by_hand, reached_end_by_hand }));
            // An intermediate layout can clamp a restored position before Mini Chat mounts.
            if row.is_some() || by_hand {
                transcript_row.replace(row);
            }
        })
        .scroll_anchor()
        .on_at_bottom_if(|s: &mut State, at| {
            let changed = s.away_from_latest == at;
            s.away_from_latest = !at;
            changed
        });
    // A temporary pane can unmount the transcript without switching conversations.
    // Capture before Rune reports the new viewport's initial bottom-pinned offset.
    if s.transcript_opening.is_none() && let Some(position) = s.saved_transcript_position() {
        transcript = transcript.on_mount(move |s: &mut State, tx| s.restore_transcript(Some(&position), tx));
    }

    let assistant = if in_worker {
        worker.map(|w| w.name()).unwrap_or("Worker")
    } else {
        title
    };
    let (_, palette) = s.surfaces.appearance.resolve_palette(cx.system_dark());
    let thread_body = thread_font(s, BODY);
    let prose = prose_style(&c, thread_body);

    let mut previous_speaker = None;
    let mut previous_project_reply = None;
    let mut merge_run = None;
    let mut latest_user_run = None;
    let mut user_runs = std::collections::HashSet::new();
    let mut rendered_entries = 0usize;
    let opening = s.transcript_opening.as_ref().is_some_and(|opening| !opening.previewed);
    let reconnecting = matches!(s.history_error, Some(super::HistoryNotice::Reconnecting));
    // The text pacer and Markdown fade own the reveal. Lay out complete lines immediately
    // so a second vertical mask never wipes over words that are already visible.
    // Each conversation gets its own stack (the anchor still finds it as "transcript-rows"), so
    // opening one lands its rows at full height at once instead of growing them in.
    let mut rows = col().key(transcript_rows_key(&s.page)).w_full().gap(18.).items_center()
        .growth(rune::GrowthSpec::default());
    // Move the column as one unit. Its children can rewrap independently
    // while the growth stack eases the following messages into position.
    if bench.split() && !mini {
        rows = rows.w(resting_column).drawn_rect_into(&s.message_bounds)
            .frame_motion(pane_motion);
    }
    if sliding_split {
        // A rewrap moves existing text, so keep the last line fully opaque
        // while the following messages settle. Streaming keeps its usual edge outside the slide.
        rows = rows.items_start().growth(rune::GrowthSpec {
            spring: rune::Spring::smooth(0.26, 0.),
            edge: rune::edge::NO_MASK,
        });
    }
    if (in_worker && !sliding_split) || s.transcript_opening.is_some() {
        // A removed transcript row must not fade out over a different worker's history.
        transcript = transcript.instant_changes();
        rows = rows.instant_changes();
    }
    let scroll = transcript;
    let mut transcript = if s.transcript_windowed == Some(true) {
        rows.virtualize(104.).virtual_overscan(0.5, 0.5)
    } else {
        rows
    };
    let mut unread_before = match &s.unread_visit {
        Some(crate::UnreadVisit::Placed { before, .. }) => Some(before.as_str()),
        _ => None,
    };
    if !opening && in_worker && s.older.is_some()
        && let Some((speaker, body)) = s.worker_earlier_conversation.as_ref()
            .and_then(|message| message.presentation(&s.catalog, assistant, project))
    {
        transcript = transcript.child(col().key("worker-history-context").w(column).gap(5.)
            .child(label(&format!("Earlier message from {speaker}"), META, c.secondary))
            .child(label(body, thread_body, c.prose).wrap().max_lines(3)));
    }
    if !opening && s.older.is_some() {
        let loading = s.earlier.is_pending();
        transcript = transcript.child(
            row()
                .key("load-earlier")
                .h(if s.embedded { 44. } else { 28. })
                .px(12.)
                .gap(6.)
                .items_center()
                .radius(14.)
                .continuous_corners()
                .fill(c.card)
                .hover_fill(c.hover)
                .border_gradient(1., c.edge_top, c.edge)
                .cursor(Cursor::Pointer)
                .role("button")
                .label(if loading { "Loading earlier messages" } else { "Load earlier messages" })
                .focusable(true)
                .disabled(loading)
                .on_press(|s: &mut State| s.load_earlier())
                .child(label(if loading { "Loading…" } else { "Load earlier" }, LABEL, c.secondary)),
        );
    }
    if opening && reconnecting {
        transcript = transcript.child(label("Reconnecting to Tot’s conversation backend…", META, c.secondary)
            .key("history-reconnecting").role("status").w(column).py(6.).transition(rune::Transition::none()));
    } else if s.history_error.is_none() {
        let notice = if opening || (in_worker && !s.history_loaded && s.history_pending()) {
            Some((if in_worker { "worker-history-loading" } else { "transcript-opening" }, "Loading conversation…"))
        } else if in_worker && s.history_loaded && s.messages.is_empty() && s.older_messages.is_empty()
            && (!matches!(s.page, Page::Worker { .. }) || (!s.worker_log.pending()
                && s.worker_log.segments.is_empty() && s.worker_log.error.is_none()))
        {
            if s.older.is_some() {
                Some(("worker-history-filtered", "No visible messages in this page. Load earlier to keep looking."))
            } else {
                Some(("worker-history-empty", "No visible messages yet."))
            }
        } else { None };
        if let Some((key, text)) = notice {
            // It leaves at once when history lands rather than folding out above the rows.
            let brief_open = opening && s.transcript_opening.as_ref().is_some_and(|o| o.loading_after.is_some());
            transcript = transcript.child(label(text, META, c.secondary).key(key)
                .role("status").w(column).py(6.).opacity(if brief_open { 0. } else { 1. })
                .transition(rune::Transition::none()));
        }
    }
    let project_chat = matches!(s.page, Page::Project(_));
    let (worker_rows, activity_gaps) = if in_worker && !opening {
        worker_activity::transcript(s)
    } else {
        (Vec::new(), Vec::new())
    };
    let mut activity_gaps = activity_gaps.into_iter().peekable();
    let worker_view = in_worker && !opening;
    let mut entries = s.older_messages.iter().chain(&s.messages).take(if opening || worker_view { 0 } else { usize::MAX })
        .chain(worker_rows.iter().copied()).enumerate().peekable();
    let mut shown_requests = std::collections::HashSet::new();
    let mut revealing_runs = std::collections::HashSet::new();
    let mut merged_pr_runs = std::collections::HashMap::<_, Vec<_>>::new();
    for (_, message) in entries.clone() {
        let Some(run) = message.thread_run() else { continue };
        if message.role == "notification" {
            for url in pull_request_links::verified_urls(message) {
                merged_pr_runs.entry(run).or_default().push(url);
            }
        } else if message.role == "assistant" && !message.text.trim().is_empty()
            && (message.streaming || message.id.as_deref().is_some_and(|id| s.stream_reveal.shown(id).is_some()))
        {
            revealing_runs.insert(run);
        }
    }
    let outgoing = s.outbox.entries(&s.page);
    let outgoing_slots = if outgoing.is_empty() { Vec::new() } else {
        let rows: std::collections::HashMap<_, _> = s.older_messages.iter().chain(&s.messages).enumerate()
            .filter_map(|(index, message)| Some((message_row_id(message)?, index + 1))).collect();
        let end = s.older_messages.len() + s.messages.len();
        let mut previous = 0;
        outgoing.iter().map(|entry| {
            let slot = entry.anchor.as_ref().filter(|_| !entry.is_held()).map_or(end, |anchor| {
                let confirmed = anchor.confirmed.as_deref()
                    .map_or(s.older_messages.len(), |id| rows.get(id).copied().unwrap_or(s.older_messages.len()));
                confirmed.max(anchor.pending.as_deref().and_then(|id| rows.get(id).copied()).unwrap_or(0))
            });
            previous = previous.max(slot);
            (previous, entry)
        }).collect::<Vec<_>>()
    };
    let mut outgoing_slots = outgoing_slots.into_iter().peekable();
    let mut first_failed_used = false;
    let mut render_outgoing = |transcript: El, entry: &outbox::OutboxEntry| {
        let primary_failed = entry.is_failed() && !first_failed_used;
        first_failed_used |= primary_failed;
        transcript.child(sent_row(s, outgoing_bubble(s, entry, primary_failed, &c, column, bubble_width)))
    };
    let mut matches = chat_find::Matches::new(s);
    let mut latest_has_live_work = false;
    let mut participants = Vec::new();
    let mut pr_events = if opening || compact { Vec::new() } else { review::chat_events(s, project) };
    // A verified merge can arrive before the next project refresh. Surface
    // the card at the receipt and keep standalone notices for unloaded PRs.
    let mut merged_events = std::collections::HashSet::new();
    if !pr_events.is_empty() {
        for (_, message) in entries.clone() {
            for url in pull_request_links::verified_urls(message) {
                if let Some((time, _)) = pr_events.iter_mut().find(|(_, item)| item.url == url)
                    && merged_events.insert(url)
                    && let Some(at) = message.chronology().and_then(|(at, _)| crate::work_area_project::models::parse_timestamp(at))
                {
                    *time = (*time).max(at);
                }
            }
        }
        if !merged_events.is_empty() { pr_events.sort_by_key(|(at, _)| *at); }
    }
    // Single-line badges follow the moving column center even while prose waits to rewrap.
    let draft_rows = pr_events.iter()
        .filter(|(_, item)| item.state == "draft" && !merged_events.contains(item.url.as_str()))
        .map(|(_, item)| item.url.as_str()).collect::<Vec<_>>();
    let chat_live_prs = pull_request_links::LiveRefs::for_chat(s, &draft_rows);
    let pr_row = |item: &review::PullEvent| review::chat_event(
        item, merged_events.contains(item.url.as_str()), resting_column, s.embedded, &c,
    ).self_center();
    let mut pr_events = pr_events.into_iter().peekable();
    while let Some((index, message)) = entries.next() {
        if pr_events.peek().is_some()
            && let Some(at) = message.chronology().and_then(|(at, _)| crate::work_area_project::models::parse_timestamp(at))
        {
            while let Some((_, item)) = pr_events.next_if(|(opened, _)| *opened <= at) {
                transcript = transcript.child(pr_row(item));
                previous_speaker = None;
                previous_project_reply = None;
                rendered_entries += 1;
            }
        }
        while outgoing_slots.peek().is_some_and(|(slot, _)| *slot <= index) {
            transcript = render_outgoing(transcript, outgoing_slots.next().unwrap().1);
            previous_speaker = None;
            previous_project_reply = None;
            merge_run = None;
            rendered_entries += 1;
        }
        if activity_gaps.peek().is_some_and(|(first, _)| first.worker_order() <= message.worker_order()) {
            let (_, cursor) = activity_gaps.next().unwrap();
            transcript = transcript.children(worker_activity::history_row(s, Some(cursor), column, &c));
            previous_speaker = None;
            rendered_entries += 1;
        }
        let entry = entry_key(message, index);
        if in_worker && let Some(first) = &message.worker_activity {
            let run = message.thread_run();
            let mut activity = vec![first];
            while run.is_some() && entries.peek().is_some_and(|(_, next)| {
                next.thread_run() == run && next.worker_activity.is_some()
                    && !activity_gaps.peek().is_some_and(|(first, _)| first.worker_order() <= next.worker_order())
                    && !next.id.as_ref().is_some_and(|id| s.worker_page_seams.contains(id))
            }) {
                activity.push(entries.next().unwrap().1.worker_activity.as_ref().unwrap());
            }
            latest_has_live_work = activity.iter().any(|step| step.active);
            transcript = transcript.child(worker_activity::group(s, &entry, &activity, column, &c));
            previous_speaker = None;
            rendered_entries += 1;
            continue;
        }
        if !message.merged_pull_requests.is_empty() {
            let remaining = message.merged_pull_requests.iter()
                .filter(|pr| !merged_events.contains(pr.url.as_str()));
            if remaining.clone().next().is_none() { continue; }
            transcript = transcript.child(merge_events::row(remaining, &entry, column, &c, s.embedded));
            merge_run = message.thread_run().filter(|_| message.merge_starts_run);
            previous_speaker = None;
            previous_project_reply = None;
            rendered_entries += 1;
            continue;
        }
        if let Some(job) = &message.scheduled_routine {
            transcript = transcript.child(scheduled_row(s, &entry, job, column, &c));
            previous_speaker = None;
            previous_project_reply = None;
            rendered_entries += 1;
            continue;
        }
        let Some((speaker, body)) = message.presentation(&s.catalog, assistant, project) else {
            continue;
        };
        let paced = message.id.as_deref().and_then(|id| s.stream_reveal.shown(id));
        let streaming = message.streaming || paced.is_some();
        let attachment_only = message.role == "assistant" && message.text.trim().is_empty();
        let waiting_for_reply = attachment_only && (message.attachment_run_pending
            || message.thread_run().is_some_and(|run| revealing_runs.contains(&run)));
        let show_files = !message.photos.is_empty()
            && (message.role != "assistant" || !(streaming || waiting_for_reply));
        if attachment_only && !message.photos.is_empty() && !show_files { continue; }
        if unread_before.is_some_and(|id| message.matches_reply(id)) {
            transcript = transcript.child(unread_divider(&c).w(column));
            unread_before = None;
            previous_speaker = None;
            previous_project_reply = None;
            merge_run = None;
        }
        latest_has_live_work = message.streaming;
        let paced_body = paced_slice(&message.text, body, paced);
        let handoff = message.is_handoff();
        let mine = message.is_own_message();
        let trailing = mine || in_worker && handoff;
        let sender_id = message.assistant_sender();
        let main = s.page == Page::Main;
        let main_assistant = main && message.role == "assistant";
        if mine || !message.project_handoffs.is_empty() || handoff {
            participants.clear();
            participants.extend(message.project_handoffs.iter().map(|bot| (bot.name.clone(), bot.id.clone())));
            if let Some((id, _)) = message.addressed_recipient()
                && let Some(bot) = composer_commands::Recipient::lookup(&s.catalog, &id) {
                participants.push((bot.name, bot.id));
            }
            if let Some(crate::transcript::SenderIdentity::ProjectBot { id, name }
                | crate::transcript::SenderIdentity::Persona { id, name }) = message.sender_identity() {
                participants.push((name.clone(), id.clone()));
            }
        }
        if main_assistant && !message.project_handoffs.is_empty() && let Some(id) = &message.id {
            transcript = transcript.child(project_exchanges(s, message, id, &c).w(column)
                .fold_glide(RAIL_MOTION).fold_feather(0.));
        }
        if mine {
            latest_user_run = message.run_id.as_deref();
            user_runs.extend(latest_user_run);
        }
        let reply_run = if message.role == "assistant" { message.run_id.as_deref() } else { None };
        let speaker_group = (sender_id, speaker, reply_run);
        let same_speaker_group = previous_speaker == Some(speaker_group);
        let earlier_request = sender_id.is_none() && !same_speaker_group
            && reply_run.is_some_and(|run| {
                latest_user_run.is_some_and(|latest| latest != run) && user_runs.contains(run)
            });
        let from_main = project_chat && handoff && matches!(message.sender_identity(),
            Some(crate::transcript::SenderIdentity::Main { .. }));
        let request = message.project_request.as_deref().filter(|_| project_chat && message.role == "assistant");
        if (from_main || request.is_some()) && message.photos.is_empty() && message.queue_status.is_none() {
            let mut activity = col().key(entry.clone()).w(column).items_center().gap(4.);
            let name = crate::main_chat_name();
            let found = s.chat_find.current.as_deref() == Some(&entry);
            let first = request.filter(|_| message.thread_run().is_none_or(|run| shown_requests.insert(run)));
            if let Some(text) = first {
                matches.record(&entry, &format!("{text}\n{paced_body}"));
            } else {
                matches.record(&entry, paced_body);
            }
            if let Some(text) = first.or(from_main.then_some(paced_body)) {
                let key = format!("received/{entry}");
                activity = activity.child(tot_activity(s, key.clone(), "Message from", name, &c));
                if found || s.expanded_messages.contains(&key) {
                    activity = activity.child(well(col().w_full().max_w(490.).padding(10.)
                        .child(label(text, NAV, c.text).w_full().wrap_anywhere()), &c, 11.));
                }
            }
            if let Some(text) = request {
                let key = format!("messaged/{entry}");
                activity = activity.child(tot_activity(s, key.clone(), "Messaged", name, &c));
                if found || s.expanded_messages.contains(&key) {
                    activity = activity.child(well(col().w_full().max_w(490.).padding(10.).gap(6.)
                        .child(label(name, META, c.secondary))
                        .child(label(text, NAV, c.text).w_full().wrap_anywhere())
                        .child(label(speaker, META, c.secondary))
                        .child(label(paced_body, NAV, c.text).w_full().wrap_anywhere())
                        .child(feed_action("Open main chat", &crate::hugeicons::MESSAGE_SQUARE_TEXT, &c,
                            |s| s.open(Page::Main))), &c, 11.));
                }
            }
            transcript = transcript.child(activity.fold_glide(RAIL_MOTION).fold_feather(0.));
            previous_speaker = None;
            previous_project_reply = None;
            merge_run = None;
            rendered_entries += 1;
            continue;
        }
        let project_reply = if project_chat && message.role == "assistant" {
            message.thread_run().map(|run| (run, sender_id))
        } else {
            None
        };
        let continues_project_reply = project_reply.is_some() && project_reply == previous_project_reply;
        let follows_merge = project_reply.is_some_and(|(run, sender)| merge_run == Some(run) && sender.is_none());
        // Search jumps must address the outer virtual row even when its contents are offscreen.
        let continuation = (follows_merge || continues_project_reply).then(|| format!("continuation/{entry}"));
        let row_key = continuation.as_deref().unwrap_or(&entry);
        matches.record(row_key, paced_body);
        let found = s.chat_find.current.as_deref() == Some(row_key);
        if !follows_merge { merge_run = None; }
        let verified_merges = if message.role == "assistant" {
            message.thread_run().and_then(|run| merged_pr_runs.get(&run)).map(Vec::as_slice).unwrap_or_default()
        } else { &[] };
        let live_prs = if message.role == "assistant" && !streaming && pull_request_links::contains_github(body) {
            chat_live_prs
        } else { Default::default() };
        if let Some(deployment) = &message.deployment {
            let key = format!("{entry}/deployment");
            let open = found || s.expanded_messages.contains(&key);
            let mut activity = col().key(entry.clone()).w(column).items_center().gap(8.)
                .child(deployment_activity::button(s, deployment, key, open, column, &c));
            if open {
                activity = activity.child(result_cards::markdown(paced_body, &prose, &c, s, result_cards::ReplyKeys {
                    entry: &entry, palette: &palette.id, verified_merges, live_prs, participants: &participants,
                }, message, streaming).w_full());
            }
            transcript = transcript.child(activity);
            previous_speaker = None;
            previous_project_reply = None;
            rendered_entries += 1;
            continue;
        }
        let delivery_unconfirmed = message.delivery.as_ref()
            .is_some_and(|receipt| receipt.phase == crate::host::SendPhase::Unconfirmed);
        let build_entry = || {
            let mut item = col()
                .key(entry.clone())
                .w(column)
                .gap(6.)
                .items_start();
            if found { item = item.radius(7.).fill(c.action.alpha(0.13)); }
            if follows_merge {
                item = item.mt(-9.).pl(11.).border_sides([0., 0., 0., 1.], c.edge_top);
            } else if continues_project_reply {
                item = item.mt(-8.);
            }
            if trailing {
                item = item.items_end();
            }
            if handoff {
                let width = if trailing { bubble_width } else { column };
                item = item.child(handoff_sender(s, message, speaker, project, &entry, width, &c));
            }
            if trailing {
                if mine && s.page == Page::Main && let Some((id, historical_name)) = message.addressed_recipient() {
                    let to = composer_commands::Recipient::lookup(&s.catalog, &id).unwrap_or_else(|| composer_commands::Recipient {
                        project: id.starts_with("project-bot-"), name: historical_name.unwrap_or_else(|| id.clone()), id,
                    });
                    item = item.child(addressed_label(s, &to, format!("{entry}/recipient"), &c));
                }
                if !body.is_empty() {
                    let ident = message_row_id(message).unwrap_or(body);
                    let bubble = user_text_bubble(s, body, BubbleKeys { ident, entry: &entry }, handoff, bubble_width, &c,
                        message.question_answers.as_deref().filter(|answers| !answers.is_empty()));
                    // On expansion the longer lines are ready before the bubble reaches
                    // its final width. Reveal them inside the moving trailing padding.
                    item = item.child(if sliding_split {
                        bubble.ride_trailing().clip_fade(0., 0., 14., 0.)
                    } else { bubble });
                }
                if show_files {
                    item = item.child(composer_files::sent_files(s, &entry, &message.photos, bubble_width, true, &c));
                }
                if let Some(status) = message.queue_status {
                    item = item.child(if matches!(s.page, Page::Project(_)) {
                        let icon = match status {
                            crate::transcript::QueueStatus::Queued => &icons::STATUS_WAITING,
                            crate::transcript::QueueStatus::Held => &icons::STATUS_PAUSED,
                        };
                        outgoing_status(&entry, status.label(), icon, &c)
                    } else {
                        label(status.label(), META, c.muted).role("status")
                    });
                } else if delivery_unconfirmed {
                    item = item.child(label("Delivery unconfirmed", META, c.muted).role("status")
                        .help("Message saved. Tot did not resend it."));
                }
            } else {
                let overview = voice_overview_message(message, body);
                let result = overview.is_none().then(|| worker_result_message(message, body)).flatten();
                let inset = handoff && overview.is_none() && result.is_none();
                let shown = overview.map_or(paced_body, |(_, _, body)| body);
                let shown = result.as_ref().map_or(shown, |result| result.details.as_str());
                let content = result_cards::markdown(shown, &prose, &c, s, result_cards::ReplyKeys {
                    entry: &entry, palette: &palette.id, verified_merges, live_prs, participants: &participants,
                }, message, streaming);
                if overview.is_none() && main_assistant && !same_speaker_group {
                    let mut heading = row().key(format!("{entry}/sender")).min_h(22.).items_center().gap(7.);
                    if let Some(id) = sender_id {
                        let to = composer_commands::Recipient::lookup(&s.catalog, id).unwrap_or_else(|| composer_commands::Recipient {
                            id: id.to_owned(), name: speaker.to_owned(), project: id.starts_with("project-bot-"),
                        });
                        let role = if to.project { "Project" } else { "Persona" };
                        heading = heading.role("group").label(format!("Message from {} · {role}", to.name))
                            .child(label("Message from", META, c.muted))
                            .child(recipient_mark(s, &to, 17., &c).key(format!("{entry}/avatar")))
                            .child(label(speaker, SECTION, c.secondary).shrink().min_w(0.).max_lines(1));
                        if let Some(page) = bot_page(s, id) {
                            heading = heading.role("button").focusable(true).press_on_return()
                                .cursor(Cursor::Pointer).on_press(move |s: &mut State| s.open(page.clone()));
                        }
                    } else {
                        heading = heading.child(mark(s, None, 20., &c)).child(label(speaker, LABEL, c.text));
                    }
                    if earlier_request {
                        heading = heading.child(label("Earlier request", META, c.secondary)
                            .key(format!("{entry}/earlier-request")).max_lines(1));
                    }
                    item = item.child(heading);
                } else if !handoff {
                    if overview.is_none() && speaker != assistant && !same_speaker_group {
                        item = item.child(role_pill(speaker, &c));
                    }
                    if earlier_request {
                        item = item.child(label("Earlier request", META, c.secondary)
                            .key(format!("{entry}/earlier-request")).max_lines(1));
                    }
                }
                if let Some(result) = result {
                    let ident = message_row_id(message).unwrap_or(body).to_owned();
                    let open = s.expanded_messages.contains(&ident);
                    let (icon, tint, outcome) = if result.failed {
                        (&icons::STATUS_FAILED, c.error, "Failed")
                    } else {
                        (&icons::STATUS_DONE, c.working, "Done")
                    };
                    let subject = if result.subject.is_empty() { "Worker result" } else { result.subject };
                    let heading = row().key(format!("{entry}/worker-result-heading")).w_full().gap(8.).items_center()
                        .child(glyph(icon, 14., tint).a11y_hidden())
                        .child(label(subject, LABEL, c.text).grow(1.).min_w(0.).wrap().max_lines(2))
                        .child(label(outcome, META, tint));
                    let anchor = format!("{entry}/worker-result");
                    let toggle = row().key(format!("{entry}/worker-result-toggle")).min_h(26.).px(6.).ml(-6.).gap(5.)
                        .items_center().radius(7.).role("button").label(if open { "Hide report" } else { "Show report" })
                        .expanded(open).focusable(true).cursor(rune::Cursor::Pointer).hover_fill(c.hover)
                        .child(glyph(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 12., c.muted))
                        .child(label(if open { "Hide report" } else { "Show report" }, META, c.secondary))
                        .on_press_tx({
                            let anchor = anchor.clone();
                            move |s: &mut State, tx| {
                                tx.keep_on_screen(anchor.clone());
                                if !s.expanded_messages.remove(&ident) { s.expanded_messages.insert(ident.clone()); }
                            }
                        });
                    let mut card = col().key(anchor).w_full().max_w(560.).min_w(0.).gap(6.).px(14.).py(12.)
                        .role("group").label(format!("{subject} · {outcome}"))
                        .child(heading);
                    card = if open {
                        card.child(content.w_full())
                    } else {
                        card.children((!result.summary.is_empty()).then(||
                            label(&result.summary, thread_body, c.secondary).w_full().wrap().max_lines(2)))
                    };
                    item = item.child(well(card.child(toggle), &c, 14.));
                } else if let Some((duration, interrupted, _)) = overview {
                    let heading = row().key(format!("{entry}/voice-overview")).gap(6.).items_center().justify_center()
                        .child(glyph(&icons::PHONE, 14., c.secondary).a11y_hidden())
                        .child(label("Voice call overview", LABEL, c.text))
                        .child(label(duration, META, c.secondary));
                    let card = col().key(format!("{entry}/voice-overview-card")).w_full().gap(10.).px(14.).py(14.)
                        .child(heading.w_full())
                        .children(interrupted.then(|| row().w_full().justify_center().child(label("Interrupted", META, c.waiting))))
                        .child(content.w_full());
                    item = item.child(well(card, &c, 14.));
                } else if inset && (!body.is_empty() || show_files) {
                    let mut bubble = col().key(format!("{entry}/agent-inset")).w(bubble_width).gap(8.);
                    if !body.is_empty() {
                        bubble = bubble.child(content.w_full());
                    }
                    if show_files {
                        bubble = bubble.child(composer_files::sent_files(s, &entry, &message.photos, bubble_width - 28., false, &c));
                    }
                    item = item.child(message_bubble(bubble, true, &c).corners([16., 16., 16., 6.]));
                } else if !body.is_empty() {
                    item = item.child(content.w_full());
                }
                if !inset && show_files {
                    item = item.child(composer_files::sent_files(s, &entry, &message.photos, column, false, &c));
                }
            }
            message_actions::attach(item, s, &entry, message.id.as_deref(), body, (s.page == Page::Main).then_some(sender_id).flatten(), &c)
        };
        // A draft edit need not rebuild durable rows. Media and attributed rows can change
        // independently of text, so leave their previews, badges and names live.
        let stable = message.photos.is_empty() && sender_id.is_none() && !handoff
            && !(mine && s.page == Page::Main && message.addressed_recipient().is_some())
            && !body.contains("![") && !body.contains("tot-result");
        let item = if stable {
            let expanded = s.expanded_messages.contains(message_row_id(message).unwrap_or(body));
            let menu = s.message_actions.as_ref().is_some_and(|(page, key)| page == &s.page && key == &entry);
            rune::memo::memo(
                &entry,
                (
                    (&s.page, &participants, body, speaker, assistant, &message.role, same_speaker_group, earlier_request, (paced, streaming)),
                    (&palette.id, c.dark, column.to_bits(), bubble_width.to_bits(), trailing && sliding_split, s.embedded, thread_body.family),
                    (found, expanded, menu, s.can_chat, message.queue_status, delivery_unconfirmed, follows_merge, continues_project_reply, verified_merges, live_prs.version()),
                ),
                build_entry,
            )
        } else {
            build_entry()
        };
        // Growth stacks space each direct child uniformly. Keep the tighter
        // margin for a continuation inside the measured row.
        let item = if let Some(continuation) = continuation {
            col().key(continuation).w(column).child(item)
        } else { item };
        previous_speaker = Some(speaker_group);
        previous_project_reply = project_reply;
        // A reply still arriving grows through the feathered edge; finished rows glide in whole.
        let item = item.arrives_whole();
        transcript = transcript.child(if sliding_split && trailing {
            // Keep sent messages on the moving right edge even while the text
            // waits for its single rewrap. Apply the animated width outside memo.
            item.w(resting_column).frame_motion(pane_motion).animate_layout()
                .motion(rune::Spring::smooth(0.2, 0.))
        } else if sliding_split {
            item.frame_motion(rune::Anim::INSTANT)
        } else if mine || message.role == "assistant" {
            item.instant_changes()
        } else { item });
        rendered_entries += 1;
        if main && mine && !message.project_handoffs.is_empty() && let Some(id) = &message.id {
            transcript = transcript.child(project_exchanges(s, message, id, &c).w(column)
                .fold_glide(RAIL_MOTION).fold_feather(0.));
        }
    }

    if worker_view {
        transcript = transcript.children(worker_activity::history_row(s, None, column, &c));
    }
    if in_worker && !opening && !latest_has_live_work && s.history_error.is_none()
        && let Some(status @ ("Starting" | "Working")) = s.worker_response_status()
    {
        transcript = transcript.child(worker_activity::receipt(s, status, column, &c));
        rendered_entries += 1;
    }

    for (_, item) in pr_events {
        transcript = transcript.child(pr_row(item));
        rendered_entries += 1;
    }
    for (_, entry) in outgoing_slots {
        transcript = render_outgoing(transcript, entry);
        rendered_entries += 1;
    }

    if let Some(status) = composer_files::generation_status(s, &c) {
        transcript = transcript.child(el().w(column).child(status));
        rendered_entries += 1;
    }

    if !opening && rendered_entries == 0 && s.history_error.is_none() && (s.history_loaded || !s.history_pending()) && !in_worker {
        transcript = transcript.child(
            col()
                .w(column)
                .pt(64.)
                .gap(8.)
                .items_center()
                .child(mark(s, project, 36., &c))
                .child(label(title, TITLE, c.text)),
        );
    }

    if rendered_entries > 0 {
        // Scroll extent ends at the last child, so padding alone can't clear the floating card.
        transcript = transcript.child(el().key("transcript-end").w(1.).h(TRANSCRIPT_TRAILING + activity_clearance));
    }
    // Briefly soften the line swap in proportion to the change in wrapping width.
    // The return to sharp text starts when the viewport crosses the wrap point.
    let transcript = scroll.child(transcript)
        .blur(if wait { ((wide_column - split_column) / 140.).min(1.) } else { 0. })
        .blur_motion(rune::Curve::tween(0.12, rune::Easing::EASE_IN_OUT));
    let column = resting_column;

    let mut stage = col()
        .key("transcript-stage")
        .drawn_rect_into(&s.transcript_bounds)
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .child(transcript);
    if !opening && s.away_from_latest && rendered_entries > 0 {
        // Like a messaging app: when replies arrived below while you read back, say so.
        let fresh = matches!(s.unread_visit,
            Some(crate::UnreadVisit::Waiting { live: true, .. } | crate::UnreadVisit::Placed { live: true, .. }));
        stage = stage.child(
            row().pin(Some(0.), None, Some(0.), Some(10. + activity_clearance))
                .justify_center()
                .child(jump_button("jump-latest", s.embedded, mini, fresh, &c)
                    .on_press_tx(|s: &mut State, tx| {
                            // Land on the first new message when it's below; otherwise the end.
                            if matches!(s.unread_visit, Some(crate::UnreadVisit::Placed { live: true, .. }))
                                && s.unread_divider_below() {
                                tx.scroll_key_to("unread-divider", 16.);
                            } else {
                                s.away_from_latest = false;
                                tx.scroll_to_bottom("transcript");
                            }
                        })),
        );
    }
    // Anchor the fade inside the live stage so it never paints over the panel rim or scrollbar.
    stage = stage.children(activity.is_some().then(|| {
        el().key("composer-activity-backdrop").h(ACTIVITY_CARD_SLOT + 18.)
            .linear_gradient(0., [(0., c.panel), (0.55, c.panel), (1., c.panel.alpha(0.))])
            .a11y_hidden().pin(Some(margin * 0.5), None, Some(margin * 0.5), Some(0.))
    }));
    stage = stage.children(activity.map(|card| {
        card.pin(Some((panel_width - column) / 2.), None, None, Some(ACTIVITY_CARD_INSET))
    }));
    // Keyed so it keeps its identity when the rail beside it mounts or unmounts, and moves
    // with it rather than cross-fading as a new pane.
    let mut body = col()
        .key("conversation-pane")
        .shrink()
        .min_w(0.)
        .items_center();
    if mini {
        body = body.child(mini_chat_header(s, project, title, &c, work_area_size, worker_status()));
    } else if s.page != Page::Main {
        body = body.child(header);
    } else if s.embedded {
        body = body.child(open_channels(&c));
    }
    // Compact keeps only the draft and its controls.
    if !compact {
        if s.chat_find.open { body = body.child(matches.bar(s, &c)); }
        body = body.grow(1.).h_full().child(stage).children(mini_status);
    }

    if !compact && !opening && reconnecting {
        body = body.child(label("Reconnecting to Tot’s conversation backend…", META, c.secondary)
            .key("history-reconnecting").role("status").w(column).py(6.).transition(rune::Transition::none()));
    }
    if !compact && let Some(super::HistoryNotice::Failed(error) | super::HistoryNotice::EarlierFailed(error)) = &s.history_error {
        body = body.child(
            row()
                .w(column)
                .px(12.)
                .py(8.)
                .radius(8.)
                .fill(c.waiting_bg)
                .border(1., c.waiting.alpha(0.3))
                .role("status")
                .child(label(error, META, c.waiting).w_full().wrap_anywhere()),
        );
    }

    if !compact {
        if let Some(queue) = turn_control::queue(s, &c, column) {
            body = body.child(col().w_full().px(margin).pt(6.).items_center().child(queue));
        }
        if let Some(recovery) = turn_control::worktree_recovery(s, &c, column) {
            body = body.child(col().w_full().px(margin).pt(6.).items_center().child(recovery));
        }
        if in_worker && let Some(error) = turn_control::error(s).or_else(|| turn_control::steering_notice(s)) {
            body = body.child(row().w(column).px(12.).py(8.).role("status")
                .child(label(error, META, c.waiting).w_full().wrap_anywhere()));
        }
    }

    if !compact && let Some(status) = voice_strip::overview_status(s, &c) {
        body = body.child(col().w_full().px(margin).items_center().child(col().w(column).child(status)));
    }

    // Open questions and approvals for this conversation, pinned above the composer.
    let environment_id = &s.catalog.environment_id;
    let thread_scope = |thread_id: String| DrawerScope::Thread {
        thread_id,
        environment_id: environment_id.clone(),
    };
    let scope = match &s.page {
        Page::Main => Some(DrawerScope::MainChat),
        Page::Worker { thread, .. } => Some(thread_scope(thread.clone())),
        Page::WorkerReference { .. } => None,
        Page::Persona { .. } => persona_thread.map(str::to_owned)
            .or_else(|| persona.and_then(|p| p.thread_id.clone())).map(thread_scope),
        Page::Project(_) => project.and_then(|p| p.project_id.clone()).map(|project_id| DrawerScope::Project {
            project_id,
            environment_id: environment_id.clone(),
        }),
    };
    let private_thread = match &s.page {
        Page::Worker { thread, .. } => Some(thread.as_str()),
        Page::Project(_) => project.and_then(|p| p.thread_id.as_deref()),
        Page::Persona { .. } => persona_thread.or_else(|| persona.and_then(|p| p.thread_id.as_deref())),
        _ => None,
    };
    if let Some(card) = decisions::private_card(&s.decisions, s.page == Page::Main, private_thread,
        column, &c, |s: &mut State| &mut s.decisions) {
        body = body.child(col().w_full().px(margin).pt(6.).items_center().child(card));
    }
    if let Some(drawer) = scope.filter(|_| !compact).and_then(|scope| {
        decisions::decision_drawer_themed(
            &s.decisions,
            scope,
            column,
            &c,
            narrow,
            |s: &mut State| &mut s.decisions,
            Some(|s: &mut State, target: &DecisionTarget| s.open_decision(target)),
        )
    }) {
        body = body.child(col().w_full().px(margin).pt(6.).items_center().child(drawer));
    }

    if !in_worker && (s.page == Page::Main || project.is_some() || persona.is_some()) {
        if s.can_chat {
            let sending = s.outbox.is_sending(&s.page);
            let ready = composer_files::send_ready(s) && !composer_commands::is_picking(s);
            let has_draft_files = s.accepts_attachments() && !s.attachments.entries(&s.page).is_empty();
            let composer_title = composer_commands::recipient(s).map_or(title, |to| to.name.as_str());
            let attach = composer_files::attach_button(s, &c);
            use rune::AnimExt;
            let send_motion = !sending && !has_draft_files && s.activity.motion_allowed(s.surfaces.motion_enabled());
            let action = match turn_control::composer_stop(s, &c).filter(|_| !ready) {
                Some(stop) => Some(stop),
                None if ready || has_draft_files || sending || s.embedded || cfg!(target_os = "ios") => Some(composer_chrome::send(
                    "send-button", "composer-send-face",
                    if !ready && sending {
                        if s.page == Page::Main { "Sending message" } else { "Message pending" }
                    } else { "Send message" },
                    ready, sending, &c,
                )
                    .transition(if send_motion {
                        rune::Transition::offset(9., 0.).combined(rune::Transition::opacity())
                    } else {
                        rune::Transition::none()
                    })
                    .transition_motion(
                        if send_motion { rune::Curve::tween(0.11, rune::Easing::EASE_OUT).delay(0.11) } else { rune::Anim::INSTANT },
                        if send_motion { rune::Curve::tween(0.07, rune::Easing::EASE_OUT).into() } else { rune::Anim::INSTANT },
                    )
                    .on_press_tx(|s: &mut State, tx| {
                        if s.send() {
                            tx.focus_when_shown("message", false);
                            tx.scroll_to_bottom("transcript");
                        }
                    })),
                None => None,
            };
            let action = action.map(|button| if sending {
                el().key("composer-pending-action").size(44., 44.).instant_entrances()
                    .transition(rune::Transition::none()).child(button)
            } else { button });
            let actions = row()
                .key("composer-actions")
                .items_center()
                .self_end()
                .children({
                    #[cfg(not(target_os = "ios"))]
                    { composer_dictation::button(s, &c) }
                    #[cfg(target_os = "ios")]
                    { None::<El> }
                })
                .children(action.as_ref().map(|_| el().size(44., 44.).a11y_hidden()));
            let actions = if sending { actions.frame_motion(rune::Anim::INSTANT) } else { actions };
            let suggestion = composer_suggestion::current(s);
            let input_row = composer_chrome::input_row("composer-input-row", attach)
                .child(
                    composer_chrome::editor("composer-text-viewport", text_input(&s.editor, thread_body)
                        .w_full()
                        .wrap_anywhere()
                        .key("message")
                        .on_focus_change(|s: &mut State, focused, tx| {
                            if focused { s.browser.composer_focused(); }
                            tx.request_poll();
                        })
                        .on_any_press(|s: &mut State, button, p, tx| {
                            // An already-focused Rune field can still be taking keyboard
                            // ownership back from native WebKit.
                            if button == rune::PointerButton::Primary && tx.focused() == Some("message")
                                && p.x >= 0. && p.y >= 0. && p.x < p.w && p.y < p.h
                            {
                                s.browser.composer_focused();
                            }
                        })
                        .label(format!("Message {composer_title}"))
                        .color(c.text)
                        .placeholder(if suggestion.is_some() { String::new() } else { format!("Message {composer_title}") }, c.muted)
                        .on_edit(|s: &mut State| &mut s.editor)
                        .on_input_paste(composer_files::paste)
                        .on_input_change(|s: &mut State, _| automatic_period(&mut s.editor, &mut s.previous_space))
                        .on_input_key(|s: &mut State, ev, tx| {
                            if ev.is_command('v') && ev.mods.shift && !ev.mods.alt {
                                composer_files::paste_inline(s, tx);
                                return true;
                            }
                            if composer_commands::on_input_key(s, ev, tx) { return true; }
                            if composer_suggestion::on_key(s, ev, tx) { return true; }
                            if ev.is_command('s') && !s.embedded && !ev.mods.shift && !ev.mods.alt {
                                composer_stash::save(s);
                                return true;
                            }
                            // The transcript keeps keyboard scrolling while the composer has focus.
                            let pages = match ev.key {
                                Key::PageUp => -1,
                                Key::PageDown => 1,
                                _ => return false,
                            };
                            tx.scroll_page("transcript", pages);
                            true
                        })
                        .on_submit(|s: &mut State, tx| {
                            if !composer_commands::submit_picker(s, tx) && s.send() {
                                tx.focus_when_shown("message", false);
                                tx.scroll_to_bottom("transcript");
                            }
                        }), mini, narrow)
                        .children(suggestion.as_ref().map(|hint| row()
                            .pin(Some(0.), Some(0.), Some(0.), Some(0.)).items_center().gap(7.)
                            .child(label(&hint.text, thread_body, c.muted).shrink().min_w(0.).truncate().a11y_hidden())
                            .child(composer_suggestion::badge(hint, &c)))),
                )
                .child(actions)
                // Anchor Send to the composer, not to the row that widens to make room for it.
                .children(action.map(|button| button.pin(None, None, Some(4.), Some(0.))));
            #[cfg(not(target_os = "ios"))]
            let input_row = composer_dictation::recording_controls(s, &c).unwrap_or(input_row);
            let composer = composer_chrome::shell("composer", mini, &c)
                .w(column)
                .on_background_press_tx(|s: &mut State, tx| {
                    s.browser.composer_focused();
                    #[cfg(not(target_os = "ios"))]
                    tx.focus(composer_dictation::focus_key(s), false);
                    #[cfg(target_os = "ios")]
                    tx.focus("message", false);
                })
                .children(composer_files::draft_strip(s, &c, column))
                .child(input_row);
            #[cfg(not(target_os = "ios"))]
            if let Some(status) = composer_dictation::status(s, &c, column) {
                body = body.child(status);
            }
            body = body.child(
                col()
                    .w_full()
                    .px(margin)
                    .pt(if compact { 10. } else { 6. })
                    .pb(if mini || narrow { 10. } else { DESKTOP_FOOTER_INSET })
                    .items_center()
                    .child(composer_model::with_model_strip(
                        s,
                        &c,
                        column,
                        !mini && !narrow,
                        composer_commands::toolbar(s, &c, column, composer_files::with_draft_files(s, &c, column, composer)),
                    )),
            );
        } else {
            body = body.child(label("Read-only connection", META, c.muted).py(14.));
        }
    }

    if let Some([x, y, w, h]) = pip {
        // A sized slot bottom-aligns the card and lets the compact composer take its natural
        // height, including draft attachments, without changing the saved expanded position.
        // Match the circular aperture in the GTK host's GPU layer.
        #[cfg(target_os = "linux")]
        let continuous = !(crate::gtk_host::selected() && s.work_area_state.is_browser_visible());
        #[cfg(not(target_os = "linux"))]
        let continuous = true;
        let mut chat = floating_surface_with_curve(col()
            .key("mini-chat")
            .role("region")
            .label("Mini chat")
            .w_full()
            .max_h(h), &c, crate::browser_engine::MINI_CHAT_RADIUS as f32, continuous)
            .on_background_press(|_: &mut State| {})
            // A native page paints above Rune; it makes room for this frame (see `Browser::occlude`).
            .on_layout(|s: &mut State, rect| {
                if s.work_area && !s.narrow.get() && s.work_area_state.bench.overlay() && s.work_area_state.mini_chat.open {
                    s.browser.occlude(Some(rect));
                }
            })
            .child(body);
        if !compact {
            chat = chat.h(h);
        }
        let float = col().key("mini-chat-slot").absolute(x, y).size(w, h).justify_end().child(chat);
        return finish(root, Some(float));
    }
    // Keep the same chat mounted when a split hides the inspector. Reparenting
    // it cross-fades two copies instead of resizing the existing conversation.
    let body = if project_layout && matches!(s.page, Page::Project(_)) {
        row().key("project-inspector-layout").grow(1.).min_w(0.).h_full()
            .child(body)
            .children(context_open.then(|| project_context::view(s, &c).w(inspector_width)
                .border_sides([0., 0., 0., 1.], c.edge_soft)))
    } else { body };
    let team_popup = (team_open && wide_project).then(|| project.zip(roster.as_ref()))
        .flatten().map(|(p, roster)| {
            project_team(s, p, roster, &c, 388., TeamLayout { popover: true, motion: team_motion })
        });
    let chat = panel_frame(body.children(team_popup), &c);
    let chat = if !wide_project && project.is_some() { team_fade(chat, team_motion) } else { chat };
    if bench_split {
        return finish(root.child(chat_slot(chat)).child(work_space()), None);
    }

    finish(root.child(chat_slot(chat)), None)
}

/// The mini chat's header: a drag handle with the conversation's mark (arrow keys move it too),
/// then compact/expand and hide.
fn mini_chat_header(
    s: &State, project: Option<&Channel>, title: &str, c: &Colors, area: [f32; 2], worker_status: Option<El>,
) -> El {
    let minimized = s.work_area_state.mini_chat.minimized;
    let small = |key: &str, name: &str, body: El, press: fn(&mut State)| {
        el().key(key)
            .size(26., 26.)
            .center()
            .radius(7.)
            .continuous_corners()
            .role("button")
            .label(name)
            .help(name)
            .cursor(Cursor::Pointer)
            .focusable(true)
            .hover_fill(c.hover)
            .on_press(move |s: &mut State| press(s))
            .child(body)
    };
    let size_button = small(
        "mini-chat-size",
        if minimized { "Expand mini chat" } else { "Minimize mini chat" },
        if minimized {
            glyph(&crate::work_area_view::ICON_PLUS, 13., c.secondary)
        } else {
            el().w(11.).h(1.5).radius(1.).fill(c.secondary)
        },
        |s| {
            let m = &mut s.work_area_state.mini_chat;
            m.minimized = !m.minimized;
        },
    )
    .expanded(!minimized);
    let close = small("mini-chat-close", "Hide mini chat", glyph(&icons::CLEAR, 11., c.secondary), |s| {
        s.work_area_state.mini_chat.open = false;
    });
    row()
        .key("mini-chat-header").border_sides([0., 0., 1., 0.], c.edge_soft)
        .w_full()
        .h(40.)
        .items_center()
        .children(worker_status)
        .child(
            row()
                .key("mini-chat-move")
                .grow(1.)
                .h_full()
                .pl(12.).gap(7.).min_w(0.)
                .items_center()
                .role("button")
                .label("Move mini chat")
                .help("Drag to move, or use the arrow keys")
                .cursor(Cursor::Grab)
                .focusable(true)
                .on_drag(move |s: &mut State, d, _| {
                    let cancelled = d.cancelled();
                    s.work_area_state.mini_chat.drag(area, d.phase, d.dx, d.dy, cancelled);
                })
                .on_key(move |s: &mut State, ev, _| {
                    let step = if ev.mods.shift { 64. } else { 16. };
                    let (dx, dy) = match ev.key {
                        Key::Left => (-step, 0.),
                        Key::Right => (step, 0.),
                        Key::Up => (0., -step),
                        Key::Down => (0., step),
                        _ => return false,
                    };
                    s.work_area_state.mini_chat.nudge(area, dx, dy);
                    true
                })
                .child(mark(s, project, 18., c))
                .child(label(title, LABEL, c.text).max_lines(1).shrink().min_w(0.)),
        )
        .child(row().w(60.).pr(8.).gap(2.).justify_end().items_center().child(size_button).child(close))
}

fn main_flight_wait_label(s: &State) -> Option<String> {
    if s.page != Page::Main { return None; }
    let states = s.catalog.project_bots.iter().flat_map(|p| &p.workers)
        .filter_map(|w| s.decisions.reconcile_run_activity(&w.thread_id, &w.run));
    let (snoozed, pending) = states.fold((0, false), |(n, pending), status| {
        (n + usize::from(status == "Snoozed"), pending || status != "Working")
    });
    if snoozed > 0 {
        return Some(format!("{snoozed} {} snoozed", if snoozed == 1 { "worker" } else { "workers" }));
    }
    (pending || s.decisions.live_decision_count() > 0 ||
        s.attention.items(&s.catalog).is_some_and(|items| !items.is_empty()) ||
        s.catalog.personas.iter().any(|persona| persona.status().is_some()) ||
        s.catalog.project_bots.iter().any(|project| activity::project_bot_status(s, project).is_some()))
        .then(|| "Work in flight".into())
}

/// Text with a soft light sweep across it while work runs, like a live status line.
pub(super) fn shimmer_text(s: &State, key: &str, text: &str, style: TextStyle, c: &Colors, color: Color) -> El {
    let mut node = el().key(key).shrink().min_w(0.).clip_rounded(0.)
        .child(label(text, style, color).max_lines(1));
    if s.activity.motion_allowed(s.surfaces.motion_enabled()) {
        let sweep = |from, to| rune::LoopSpec::slide(2.4, [from, 0.], [to, 0.]).easing(rune::Easing::LINEAR);
        node = node.child(
            el().key(format!("{key}-sweep")).pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .clip_fade(24., 0., 24., 0.).looping(sweep(-1., 1.))
                .child(el().w_full().h_full().looping(sweep(1., -1.))
                    .child(label(text, style, c.text).max_lines(1))),
        );
    }
    node
}

/// `12s`, `1m 05s` or `1h 02m` since `started`.
fn elapsed_since(started: &str) -> Option<String> {
    let at = crate::work_area_project::models::parse_timestamp(started)?;
    let secs = (crate::work_area_project::models::now_secs() - at).max(0);
    Some(match secs {
        0..60 => format!("{secs}s"),
        60..3_600 => format!("{}m {:02}s", secs / 60, secs % 60),
        _ => format!("{}h {:02}m", secs / 3_600, secs % 3_600 / 60),
    })
}

/// Light, made-up-sounding verbs shown while Tot is thinking with nothing more specific to say.
const WHIMSY: &[&str] = &[
    "Percolating…", "Noodling…", "Mulling it over…", "Pondering…", "Tinkering…", "Simmering…",
    "Brewing…", "Ruminating…", "Puzzling…", "Cogitating…", "Untangling…", "Connecting dots…",
    "Sketching…", "Whittling…", "Marinating…", "Ideating…", "Concocting…", "Rummaging…",
    "Wrangling…", "Calibrating…", "Synthesizing…", "Daydreaming productively…", "Spelunking…",
    "Finessing…", "Orchestrating…", "Hatching a plan…", "Herding thoughts…", "Shuffling notes…",
];
/// How long each word stays before the next.
const WHIMSY_SECONDS: i64 = 6;

#[cfg(test)]
pub(crate) fn whimsy_for_test(since: Option<&str>) -> String { whimsy(since) }

/// A playful stand-in for a generic "thinking" step. It starts at a word picked from when the
/// step began, so each turn opens differently, and moves on every few seconds.
fn whimsy(since: Option<&str>) -> String {
    let now = crate::work_area_project::models::now_secs();
    // Without a start time the words still advance on the clock, just from a fixed point.
    let started = since.and_then(crate::work_area_project::models::parse_timestamp).unwrap_or(0);
    let seed = (started.unsigned_abs() / 7) as usize;
    let tick = ((now - started).max(0) / WHIMSY_SECONDS) as usize;
    // A stride coprime with the list length visits every word before repeating.
    WHIMSY[(seed + tick * 7) % WHIMSY.len()].to_owned()
}

/// The live status line above the composer: what this chat is doing now, and the workers
/// running for it. Plain text on the page, not boxed cards.
fn composer_activity_cards(s: &State, title: &str, c: &Colors, column: f32) -> Option<El> {
    let activity = activity::composer_activity(s);
    let waiting = (!activity.has_workers()).then(|| main_flight_wait_label(s)).flatten();
    let can_open = activity.has_workers() || waiting.is_some();
    let worker_label = waiting.or_else(|| {
        if (!s.catalog_loaded || s.catalog.waiting_for_workers) && s.catalog_error.is_none() && !activity.has_workers() { return None; }
        activity.worker_label()
    })
        .map(|label| label.replace(" in progress", " running"));
    let reply = activity.reply_label();
    if worker_label.is_none() && reply.is_none() { return None; }
    let line = row().key("composer-activity-slot").w(column).h(ACTIVITY_CARD_HEIGHT)
        .px(6.).gap(8.).items_center();
    let bot = reply.map(|reply| {
        let working = matches!(reply, "Working" | "Starting");
        let session = (s.page == Page::Main).then(|| s.activity.coordinator_session()).flatten();
        let project = match &s.page {
            Page::Project(id) => s.catalog.project_bots.iter().find(|bot| bot.id == *id),
            _ => None,
        };
        let phrase = if working {
            let (step, since) = match project {
                Some(bot) if bot.working => (bot.step.as_deref(), bot.started_at.as_deref()),
                Some(_) => (None, None),
                None => (
                    session.and_then(|session| session.step.as_deref()),
                    session.and_then(|session| session.step_started_at.as_deref()),
                ),
            };
            let phrase = match step {
                None | Some("Working on it…" | "Thinking…" | "Waiting for first reply…" | "Project lead working…") =>
                    whimsy(since),
                Some(step) => step.to_owned(),
            };
            match project.and_then(|_| since).and_then(elapsed_since) {
                Some(elapsed) => format!("{phrase} · {elapsed}"),
                None => phrase,
            }
        } else {
            reply.to_owned()
        };
        // A steady label, so assistive tech is not re-announced on every step change.
        let status = if working { format!("{title} is working") } else { phrase.clone() };
        let key = if working { "working-indicator" } else { "composer-send-status" };
        let mut bot = row().key("composer-bot-activity").gap(7.).items_center().shrink().min_w(0.)
            .role("status").label(status);
        if working {
            bot = bot.child(activity::composer_glyph(&s.activity));
        }
        bot = bot.child(if working {
            // Keep the phrase legible from the first frame, including static captures.
            let key_phrase = phrase.split(" · ").next().unwrap_or(&phrase);
            el().key(format!("composer-phrase-{key_phrase}")).shrink().min_w(0.)
                .transition(rune::Transition::opacity())
                .transition_motion(rune::Curve::tween(0.14, rune::Easing::EASE_OUT), rune::Anim::INSTANT)
                .child(shimmer_text(s, key, &phrase, META, c, c.secondary))
                .a11y_hidden()
        } else {
            label(&phrase, META, c.secondary).key(key).max_lines(1).shrink().min_w(0.).a11y_hidden()
        });
        if let Some(elapsed) = working.then(|| session.and_then(|session| session.step_started_at.as_deref())
            .and_then(elapsed_since)).flatten()
        {
            bot = bot.child(label(&elapsed, META, c.muted).key("composer-elapsed").a11y_hidden());
        }
        bot
    });
    let line = line.children(bot).child(el().grow(1.));
    let Some(workers) = worker_label else { return Some(line); };
    let mut card = row().key("composer-activity").h(24.).px(8.).gap(6.).items_center()
        .radius(7.).continuous_corners().max_w(column * 0.6).min_w(0.);
    card = card.child(if activity.has_workers() {
        el().size(6., 6.).radius(3.).fill(c.working).a11y_hidden()
    } else {
        el().size(6., 6.).radius(3.).fill(c.muted).a11y_hidden()
    });
    card = card.child(label(&workers, META, c.secondary).key("project-workers-indicator").max_lines(1).min_w(0.).a11y_hidden());
    match (can_open, &s.page) {
        (true, Page::Main | Page::Project(_)) => {
            let project = matches!(s.page, Page::Project(_));
            let action = if project { "Open project team" } else { "Inspect work in flight" };
            card = card.role("button").label(format!("{workers}. {action}"))
                .cursor(Cursor::Pointer).focusable(true).press_on_return().hover_fill(c.hover)
                .on_press_tx(move |s: &mut State, tx: &mut rune::Tx| {
                    if project {
                        open_team(s, tx);
                    } else {
                        s.show_flight_inspector = true;
                        crate::in_flight::refresh_on_open(s);
                        tx.focus_when_shown("close-flight-inspector", tx.by_keys());
                    }
                })
                .child(glyph(if project { &icons::CHEVRON_RIGHT } else { &icons::CHEVRON_UP }, 11., c.muted).a11y_hidden());
            if !project {
                card = card.has_popup(rune::HasPopup::Dialog);
            }
        }
        _ => card = card.role("status").label(workers),
    }
    Some(line.child(card))
}

fn scheduled_row(s: &State, entry: &str, job: &crate::transcript::ScheduledRoutine, width: f32, c: &Colors) -> El {
    let ident = format!("routine/{}/{}", job.routine_id, job.run_id);
    let open = s.expanded_messages.contains(&ident);
    let stamp = job.scheduled_for.get(..16).filter(|_| job.scheduled_for.ends_with('Z'))
        .map(|value| format!("{} UTC", value.replace('T', " ")))
        .unwrap_or_else(|| job.scheduled_for.clone());
    let toggle = row().key(format!("{entry}/scheduled")).w_full().min_h(30.).gap(7.).px(6.)
        .items_center().radius(7.).hover_fill(c.hover).cursor(Cursor::Pointer)
        .role("button").label(format!("Scheduled routine · {} · {stamp}", job.title))
        .expanded(open).focusable(true).press_on_return()
        .child(glyph(&crate::hugeicons::CALENDAR_CLOCK, 15., c.secondary).a11y_hidden())
        .child(label("Scheduled routine", META, c.secondary))
        .child(label(&job.title, LABEL, c.text).min_w(0.).grow(1.).max_lines(1).help(job.title.clone()))
        .children((width >= 500.).then(|| label(&stamp, META, c.muted)))
        .child(glyph(if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT }, 12., c.muted))
        .on_press(move |s: &mut State| {
            if !s.expanded_messages.remove(&ident) { s.expanded_messages.insert(ident.clone()); }
        });
    col().key(entry.to_owned()).w(width).gap(5.).child(toggle)
        .children((width < 500.).then(|| label(&stamp, META, c.secondary)))
        .children(open.then(|| label(&job.task, NAV_ITEM, c.text).w_full().wrap_anywhere().selectable(true)))
}

fn sent_row(s: &State, node: El) -> El {
    let row = node.arrives_whole().instant_changes();
    if s.activity.motion_allowed(s.surfaces.motion_enabled()) {
        row.transition(rune::Transition::offset(0., 6.).combined(rune::Transition::opacity()))
            .transition_motion(rune::Curve::tween(0.16, rune::Easing::EASE_OUT), rune::Anim::INSTANT)
            .enter_in_instant()
    } else {
        row.transition(rune::Transition::none())
    }
}

fn message_bubble(node: El, handoff: bool, c: &Colors) -> El {
    node.px(14.)
        .py(9.)
        .corners([16., 16., 6., 16.])
        .continuous_corners()
        .fill(if handoff { c.well } else { c.raised })
        .border_gradient(1., if handoff { c.well_top } else { c.shine },
            if handoff { c.well_rim } else { c.raised })
}

struct BubbleKeys<'a> {
    ident: &'a str,
    entry: &'a str,
}

fn user_text_bubble(
    s: &State, body: &str, BubbleKeys { ident, entry }: BubbleKeys<'_>, handoff: bool, bubble_width: f32, c: &Colors,
    answers: Option<&[crate::transcript::QuestionAnswer]>,
) -> El {
    let foldable = if handoff {
        body.chars().count() > 96 || body.lines().count() > 1
    } else {
        body.chars().count() > 460 || body.lines().count() > 7
    };
    let folded = foldable && !s.expanded_messages.contains(ident);
    let copy = |text: &str, style, color, limit| {
        let line = label(text, thread_font(s, style), color).wrap_anywhere().max_w(bubble_width - 28.).selectable(true);
        if folded { line.max_lines(limit) } else { line }
    };
    let content = if let Some(answers) = answers {
        col().gap(9.).items_start().role("group").label("Answered questions")
            .child(label("Answered", META, c.muted))
            .children(answers.iter().map(|pair| col().gap(3.).items_start()
                .child(copy(&pair.question, LABEL, c.secondary, 2))
                .child(copy(&pair.answer, BUBBLE_BODY, c.text, 4))))
    } else {
        copy(body, BUBBLE_BODY, c.text, if handoff { 1 } else { 4 })
    };
    let mut bubble = message_bubble(col(), handoff, c)
        .max_w(bubble_width)
        .shrink()
        .items_start()
        .child(content);
    if foldable {
        // A quiet disclosure under the text. The same keyed control stays focused as it
        // flips, and the bubble's top holds still on screen while the text opens or
        // closes below it.
        let anchor = entry.to_owned();
        let ident = ident.to_owned();
        bubble = bubble.child(
            row()
                .key(format!("more/{ident}"))
                .h(if s.embedded { 44. } else { 24. })
                .mt(4.)
                .ml(-6.)
                .px(6.)
                .gap(4.)
                .items_center()
                .radius(6.)
                .continuous_corners()
                .hover_fill(c.hover)
                .cursor(Cursor::Pointer)
                .role("button")
                .label(if folded { "Show full message" } else { "Show less" })
                .expanded(!folded)
                .focusable(true)
                .child(label(if folded { "Show more" } else { "Show less" }, LABEL, c.secondary))
                .child(glyph(
                    if folded { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_UP },
                    11.,
                    c.muted,
                ))
                .on_press_tx(move |s: &mut State, tx| {
                    tx.keep_on_screen(anchor.clone());
                    if !s.expanded_messages.remove(&ident) {
                        s.expanded_messages.insert(ident.clone());
                    }
                }),
        );
    }
    bubble
}

fn outgoing_status(key: &str, status: &str, icon: &'static rune::Icon, c: &Colors) -> El {
    row()
        .key(format!("{key}/delivery-status"))
        .pin(None, None, Some(-12.), Some(5.))
        .size(12., 16.)
        .center()
        .role("status")
        .label(status)
        .help(status)
        .child(glyph(icon, 12., c.muted).a11y_hidden())
}

fn outgoing_bubble(
    s: &State,
    entry: &outbox::OutboxEntry,
    primary_failed: bool,
    c: &Colors,
    column: f32,
    bubble_width: f32,
) -> El {
    let error = entry.error();
    let key = format!("entry/{}", entry.id);
    let dim = |node: El| if error.is_some() { node.layer_opacity(0.7) } else { node };
    let mut item = col()
        .key(key.clone())
        .w(column)
        .gap(6.)
        .items_end();
    if let outbox::DeliveryTarget::Addressed(to) = &entry.target {
        item = item.child(addressed_label(s, to, format!("{key}/recipient"), c));
    }
    if let Some(reply) = &entry.reply {
        item = item.child(message_actions::quote(s, reply, c).max_w(bubble_width));
    }
    // A message of files alone has no text bubble, only its files.
    if !entry.text.is_empty() {
        item = item.child(dim(user_text_bubble(s, &entry.text, BubbleKeys { ident: &entry.id, entry: &key }, false, bubble_width, c, None)));
    }
    if !entry.attachments.is_empty() {
        item = item.child(dim(composer_files::sent_files(s, &key, &entry.attachments, bubble_width, true, c)));
    }
    if let Some(error) = error {
        let retry_key = if primary_failed {
            "retry-send".to_owned()
        } else {
            format!("retry-send/{}", entry.id)
        };
        let edit_key = if primary_failed {
            "edit-failed".to_owned()
        } else {
            format!("edit-failed/{}", entry.id)
        };
        // Discrete controls: Retry is a small raised pill, Edit a quiet text button beside it.
        let action = |key: String, name: &'static str, primary: bool| {
            let node = row()
                .key(key)
                .h(if s.embedded { 36. } else { 26. })
                .px(10.)
                .items_center()
                .radius(8.)
                .continuous_corners()
                .cursor(Cursor::Pointer)
                .role("button")
                .label(name)
                .focusable(true)
                .child(label(name, LABEL, if primary { c.text } else { c.secondary }));
            if primary {
                node.fill(c.raised).border_gradient(1., c.shine, c.edge).hover_fill(c.hover)
            } else {
                node.hover_fill(c.hover)
            }
        };
        let retry_id = entry.id.clone();
        let edit_id = entry.id.clone();
        // A failed request can have lost its receipt after the host accepted it.
        let status = row()
            .gap(5.)
            .items_center()
            .role("status")
            .label(format!("Delivery unconfirmed. {error}"))
            .help(error.to_owned())
            .child(glyph(&icons::STATUS_FAILED, 13., c.error))
            .child(label("Delivery unconfirmed", LABEL, c.text));
        let reason = label(error, META, c.secondary)
            .key(format!("{key}/failure"))
            .align(rune::Align::End)
            .max_w(bubble_width.min(440.))
            .wrap()
            .max_lines(2)
            .help(error.to_owned())
            .selectable(true);
        let actions = row()
            .gap(4.)
            .items_center()
            .child(action(retry_key, "Retry", true).on_press(move |s: &mut State| {
                s.retry_entry(Some(&retry_id));
            }))
            .child(action(edit_key, "Edit", false).on_press(move |s: &mut State| {
                s.discard_failed_entry(Some(&edit_id));
            }));
        item = item.child(
            col()
                .max_w(bubble_width)
                .gap(2.)
                .items_end()
                .child(row().gap(10.).items_center().child(status).child(actions))
                .child(reason),
        );
    } else if entry.is_held() {
        // Waits under the reply; Steer sends it into the reply now, Edit takes it back.
        let small = |key: String, name: &'static str, help: &'static str| row()
            .key(key).h(if s.embedded { 32. } else { 22. }).px(7.).items_center().radius(6.)
            .cursor(Cursor::Pointer).role("button").label(name).help(help).focusable(true)
            .hover_fill(c.hover).child(label(name, META, c.secondary));
        let steer_id = entry.id.clone();
        let edit_id = entry.id.clone();
        item = item.child(row().key(format!("{key}/held")).gap(2.).items_center()
            .child(row().gap(5.).items_center().role("status").label("Queued until the reply finishes")
                .child(glyph(&icons::STATUS_QUEUED, 12., c.muted)).child(label("Queued", META, c.muted)))
            .child(small(format!("{key}/steer"), "Steer", "Send this now so the current reply takes it into account")
                .on_press(move |s: &mut State| s.steer_held(&steer_id)))
            .child(small(format!("{key}/edit"), "Edit", "Take this back to the composer")
                .on_press(move |s: &mut State| s.edit_held(&edit_id))));
    } else if entry.is_queued() {
        item = item.child(if matches!(entry.target, outbox::DeliveryTarget::Project(_)) {
            outgoing_status(&key, "Waiting to send", &icons::STATUS_QUEUED, c)
        } else {
            label("Waiting to send", META, c.muted).role("status")
        });
    }
    item
}
