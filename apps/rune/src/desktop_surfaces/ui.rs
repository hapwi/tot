//! Shared Rune UI primitives for Settings and Usage surfaces.

use crate::appearance::ThemeColors;
use super::models::valid_external_url;
use rune::{Color, Cursor, El, LineCap, Shape, TextEdit, TextStyle, canvas, col, el, row, text, text_input};

pub const PAGE_TITLE: TextStyle = TextStyle::new(15., 600.).lh(20.);
pub const SECTION_TITLE: TextStyle = TextStyle::new(14., 600.).lh(20.);
pub const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
pub const LABEL_STRONG: TextStyle = TextStyle::new(13., 600.).lh(18.);
pub const BODY: TextStyle = TextStyle::new(13., 400.).lh(18.);
pub const META: TextStyle = TextStyle::new(12., 400.).lh(16.);
pub const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);
/// A chosen segment or button's label: the same size as [`META`], heavier.
pub const META_ON: TextStyle = TextStyle::new(12., 600.).lh(16.);
/// A button's label.
pub const BUTTON: TextStyle = TextStyle::new(12.5, 500.).lh(16.);
/// Every Settings button is this tall, so rows of actions line up.
pub const BUTTON_H: f32 = 30.;

pub fn txt(value: &str, font: TextStyle, color: Color) -> El {
    text(value.to_owned()).font(font).color(color)
}

/// A quiet sunken area for fields, choice lists and notes inside a card: one step below the
/// card, with a hairline edge and no inner shadow.
pub fn well_box(node: El, c: &ThemeColors, radius: f32) -> El {
    node.fill(c.settings_inset_fill())
        .radius(radius)
        .continuous_corners()
        .border(1., hairline(c))
}

/// A text field: gently recessed in dark themes, and paper-white in light ones so it never
/// looks disabled.
pub fn field_box(node: El, c: &ThemeColors, radius: f32) -> El {
    let fill = if c.dark { field_fill(c) } else { c.panel.mix(Color::WHITE, 0.6) };
    node.fill(fill).radius(radius).continuous_corners().border(1., hairline(c))
        .hover_fill(fill.mix(c.hover, 0.5))
}

/// An outline button's fill: a touch lighter than the card so it reads as a control.
pub fn button_fill(c: &ThemeColors) -> Color {
    if c.dark { c.card.mix(Color::WHITE, 0.035) } else { Color::WHITE }
}

/// The hairline around buttons, fields and cards.
pub fn hairline(c: &ThemeColors) -> Color {
    c.text.alpha(if c.dark { 0.11 } else { 0.13 })
}

/// A field's fill: a step below the card it sits on, never a black hole.
pub fn field_fill(c: &ThemeColors) -> Color {
    if c.dark { c.card.mix(c.well, 0.35) } else { c.card.mix(c.well, 0.25) }
}

/// Raised card inside the inset panel with lit top edge, quiet bottom edge, and subtle 3D depth.
pub fn card_box(node: El, c: &ThemeColors, radius: f32) -> El {
    let shadow_alpha = if c.dark { 0.16 } else { 0.05 };
    node.fill(c.card)
        .radius(radius)
        .continuous_corners()
        .border(1., hairline(c))
        .shadow(1., 2., c.shadow.alpha(shadow_alpha))
}

/// The card related settings share, with its rows divided inside it.
pub fn settings_group(node: El, c: &ThemeColors) -> El {
    node.w_full().fill(c.settings_group_fill()).radius(SETTINGS_RADIUS).continuous_corners()
        .border(1., row_line(c))
}

/// A quiet block inside a row or a sheet: help, or a value being replaced.
pub fn settings_note(node: El, c: &ThemeColors) -> El {
    node.fill(c.settings_inset_fill()).radius(8.).continuous_corners()
}

pub const SETTINGS_HEADING: TextStyle = TextStyle::new(14., 600.).lh(20.);
/// Settings pages read a little larger than the panels and pickers around them.
pub const SETTINGS_LABEL: TextStyle = TextStyle::new(13.5, 500.).lh(19.);
pub const SETTINGS_LABEL_STRONG: TextStyle = TextStyle::new(13.5, 600.).lh(19.);
pub const SETTINGS_BODY: TextStyle = TextStyle::new(13.5, 400.).lh(20.);
pub const SETTINGS_NOTE: TextStyle = TextStyle::new(12., 400.).lh(17.);
pub const SETTINGS_NOTE_ON: TextStyle = TextStyle::new(12., 600.).lh(17.);

/// The inset of every row in a group.
pub const ROW_X: f32 = 16.;
pub const ROW_Y: f32 = 11.;
/// The inset of a sheet: an open editor or a decision.
pub const SHEET_PAD: f32 = 18.;
pub const SETTINGS_RADIUS: f32 = 12.;
/// The mark that leads a row, and how far its text starts from the row's edge.
pub const TILE: f32 = 30.;
pub const TILE_GAP: f32 = 12.;

/// A short state beside a name: tinted, with no outline.
pub fn state_pill(label_text: &str, bg: Color, tone: Color) -> El {
    row().min_h(18.).px(7.).py(1.).shrink().min_w(0.).center().radius(9.).fill(bg)
        .child(txt(label_text, TextStyle::new(11., 500.).lh(16.), readable_ink(bg, tone)).shrink().min_w(0.).truncate().help(label_text))
}

/// The line between two rows of a group, and around the group.
pub fn row_line(c: &ThemeColors) -> Color {
    c.text.alpha(if c.dark { 0.075 } else { 0.095 })
}

/// The rounded tile behind a mark that leads a row.
pub fn row_tile(mark: El, c: &ThemeColors) -> El {
    el().size(TILE, TILE).radius(8.).continuous_corners().fill(c.settings_inset_fill()).center().child(mark)
}

/// One padded row of a [`settings_list`].
pub fn list_row(content: El) -> El {
    col().w_full().px(ROW_X).py(ROW_Y).child(content)
}

/// Related rows in one group, divided by hairlines. Rows bring their own [`list_row`] padding.
pub fn settings_list(rows: impl IntoIterator<Item = El>, c: &ThemeColors) -> El {
    settings_group(rows.into_iter().enumerate().fold(col(), |list, (index, item)| {
        list.child(if index > 0 { item.border_sides([1., 0., 0., 0.], row_line(c)) } else { item })
    }), c)
}

/// A titled group of a Settings page: heading, an optional note for what the rows can't say,
/// and actions for the whole group at the trailing edge.
pub fn settings_section(title: &str, note: Option<&str>, action: Option<El>, body: El, c: &ThemeColors) -> El {
    col().w_full().gap(8.).child(section_heading(title, note, action, c)).child(body)
}

pub fn section_heading(title: &str, note: Option<&str>, action: Option<El>, c: &ThemeColors) -> El {
    heading_row(col().grow(1.).min_w(150.).gap(1.)
        .child(txt(title, SETTINGS_HEADING, c.text).role("heading").level(2).w_full().wrap())
        .children(note.map(|copy| txt(copy, SETTINGS_NOTE, c.secondary).w_full().wrap())), action)
}

/// A page whose title already names its only list needs just a note and its actions.
pub fn page_toolbar(note: &str, actions: El, c: &ThemeColors) -> El {
    heading_row(txt(note, SETTINGS_NOTE, c.secondary).grow(1.).min_w(150.).wrap().role("status"), Some(actions)).mb(TOOLBAR_LIFT)
}

/// The space between two sections of a page.
pub const SECTION_GAP: f32 = 26.;
/// Pulls the list a toolbar controls up under it, against the wider gap between sections.
pub const TOOLBAR_LIFT: f32 = 10. - SECTION_GAP;

/// A heading with a note is taller than a button, so an action can come or go beside it.
fn heading_row(copy: El, action: Option<El>) -> El {
    row().w_full().gap(12.).items_center().flex_wrap().child(copy).children(action)
}

/// An empty or unavailable list, where its rows would start.
pub fn empty_list(title: &str, note: &str, c: &ThemeColors) -> El {
    settings_group(list_row(col().w_full().gap(2.).role("status")
        .child(txt(title, SETTINGS_LABEL, c.text).w_full().wrap())
        .child(txt(note, SETTINGS_NOTE, c.secondary).w_full().wrap())), c)
}

/// [`rune::auto_grow`] for a field in `style` whose empty lines take a press too.
pub fn text_box(field: El, style: TextStyle, min_lines: usize, max_lines: usize) -> El {
    rune::auto_grow(field.min_h(min_lines as f32 * style.line_px()), min_lines, max_lines)
}

/// An editor or a decision, shown over its page so the rows under it keep their places.
pub struct Sheet {
    pub body: El,
    /// The control that takes the keyboard as it opens.
    pub focus: String,
    /// Where the keyboard returns as it closes.
    pub back: String,
}

impl Sheet {
    pub fn new(body: El, focus: impl Into<String>, back: impl Into<String>) -> Self {
        Self { body, focus: focus.into(), back: back.into() }
    }

    /// A [`confirm_bar`], ready on its safe answer.
    pub fn confirm(key: &str, bar: El, back: impl Into<String>) -> Self {
        Self::new(bar.padding(SHEET_PAD).gap(16.), format!("{key}-cancel"), back)
    }
}

pub(super) fn refresh_button<S: 'static>(
    key: &str, name: &str, busy: bool, c: &ThemeColors, refresh: impl Fn(&mut S) + 'static,
) -> El {
    neutral_focus(el().key(key).size(BUTTON_H, BUTTON_H).center().radius(7.), c)
        .role("button").label(name).help(name).focusable(true).press_on_return()
        .disabled(busy).hover_fill(c.hover)
        .cursor(if busy { Cursor::Default } else { Cursor::Pointer })
        .child(rune::icon(&crate::hugeicons::REFRESH, 15.).color(if busy { c.muted } else { c.secondary }))
        .on_press(refresh)
}

/// A settings row keeps actions at the trailing edge. Text fields move under their labels
/// when the available column is too narrow to read both at once.
pub fn preference_row(title: &str, note: &str, control: El, stacked: bool, c: &ThemeColors) -> El {
    let copy = col().gap(1.)
        .child(txt(title, SETTINGS_LABEL, c.text).wrap())
        .children((!note.trim().is_empty()).then(|| txt(note, SETTINGS_NOTE, c.secondary).w_full().wrap()));
    if stacked {
        col().w_full().gap(8.).child(copy.w_full()).child(control)
    } else {
        row().w_full().gap(20.).items_center().child(copy.grow(1.).min_w(0.)).child(control)
    }
}

/// A setting whose value is typed: the field sits at the trailing edge, or under its name when
/// the row is too narrow for both.
pub fn field_row(title: &str, note: &str, field: El, c: &ThemeColors) -> El {
    row().w_full().flex_wrap().gaps(6., 20.).items_center()
        .child(col().w(170.).grow(1.).min_w(118.).gap(1.)
            .child(txt(title, SETTINGS_LABEL, c.text).w_full().wrap())
            .children((!note.is_empty()).then(|| txt(note, SETTINGS_NOTE, c.secondary).w_full().wrap())))
        .child(row().w(250.).grow(1.).max_w(320.).min_w(200.).child(field))
}

/// A setting chosen from a few named options, which go under its name when they need the room.
pub fn choice_row(title: &str, note: &str, options: El, c: &ThemeColors) -> El {
    row().w_full().flex_wrap().gaps(8., 16.).items_center()
        .child(col().w(150.).grow(1.).min_w(118.).gap(1.)
            .child(txt(title, SETTINGS_LABEL, c.text).w_full().wrap())
            .children((!note.is_empty()).then(|| txt(note, SETTINGS_NOTE, c.secondary).w_full().wrap())))
        .child(options)
}

pub fn badge_pill(label_text: &str, bg: Color, tone: Color) -> El {
    let fg = readable_ink(bg, tone);
    row()
        .min_h(24.)
        .px(8.)
        .py(3.)
        .shrink()
        .min_w(0.)
        .items_center()
        .justify_center()
        .radius(6.)
        .continuous_corners()
        .fill(bg)
        .border(1., fg.alpha(0.26))
        .child(txt(label_text, META_ON, fg).shrink().min_w(0.).truncate().help(label_text))
}

fn luminance(c: Color) -> f32 {
    0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b + 0.05
}

fn contrast(a: Color, b: Color) -> f32 {
    let (a, b) = (luminance(a), luminance(b));
    a.max(b) / a.min(b)
}

pub(super) fn readable_ink(bg: Color, tone: Color) -> Color {
    let black = Color::BLACK;
    let white = Color::WHITE;
    let target = if contrast(bg, black) > contrast(bg, white) { black } else { white };
    (0..=10)
        .map(|step| tone.mix(target, step as f32 / 10.))
        .find(|candidate| contrast(bg, *candidate) >= 4.5)
        .unwrap_or(target)
}

#[derive(Clone, Copy)]
enum ActionTone {
    Primary,
    Destructive,
}

fn action_colors(tone: ActionTone, c: &ThemeColors) -> (Color, Color, Color, Color) {
    let base = match tone {
        ActionTone::Primary => c.action,
        ActionTone::Destructive => c.error,
    };
    let fg = readable_ink(base, c.on_action);
    let (toward_fg, away_from_fg) = if luminance(fg) > luminance(base) {
        (Color::WHITE, Color::BLACK)
    } else {
        (Color::BLACK, Color::WHITE)
    };
    let hover_base = match tone {
        ActionTone::Primary => c.action_top,
        ActionTone::Destructive => base.mix(toward_fg, 0.08),
    };
    let hover = if contrast(hover_base, fg) >= 4.5 { hover_base } else { base.mix(away_from_fg, 0.08) };
    let press = base.mix(away_from_fg, 0.15);
    (base, hover, press, fg)
}

fn action_button<S: 'static>(
    key: String,
    label_text: &str,
    disabled: bool,
    tone: ActionTone,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let (base, hover, press, ink) = action_colors(tone, c);
    let (bg, border, fg) = if disabled {
        (c.card.mix(c.panel, 0.55), c.edge_soft, c.muted)
    } else {
        (base, ink.alpha(0.17), ink)
    };
    let button = row().key(key).h(BUTTON_H).px(12.).items_center().justify_center()
        .radius(7.).continuous_corners().fill(bg).border(1., border)
        .role("button").label(label_text).focusable(true).disabled(disabled)
        .child(txt(label_text, BUTTON, fg).shrink().min_w(0.).truncate());
    if disabled {
        return button;
    }
    button.focus_ring(1.5, 1., c.focus).cursor(Cursor::Pointer)
        .hover_fill(hover).press_fill(press)
        .on_press(on_press)
}

pub fn primary_button<S: 'static>(
    key: impl Into<String>,
    label_text: &str,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    action_button(key.into(), label_text, disabled, ActionTone::Primary, c, on_press)
}

pub fn danger_button<S: 'static>(
    key: impl Into<String>,
    label_text: &str,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    action_button(key.into(), label_text, disabled, ActionTone::Destructive, c, on_press)
}

/// The neutral raised surface the sidebar's selected rows and Settings gear use: a lit card
/// lifted out of its well by its edge and a soft shadow, never a colored outline.
pub fn lifted(node: El, c: &ThemeColors) -> El {
    if c.dark {
        node.fill(c.active).border_gradient(1., c.edge_top, c.edge).shadow(1., 3., c.shadow.alpha(0.5))
    } else {
        node.fill(c.active).border_gradient(1., c.edge_soft, c.edge).shadow(1., 3., c.shadow.alpha(0.12))
    }
}

pub const PICK_ROW: TextStyle = TextStyle::new(13., 400.).lh(18.);
pub const PICK_ROW_ON: TextStyle = TextStyle::new(13., 500.).lh(18.);
pub const PICK_GROUP: TextStyle = TextStyle::new(11., 500.).lh(14.);

/// A chosen row's label stays primary ink even when locked; others dim when locked.
pub fn picker_text_color(selected: bool, disabled: bool, c: &ThemeColors) -> Color {
    if selected {
        c.text
    } else if disabled {
        c.muted
    } else {
        c.secondary
    }
}

/// A model picker's small group heading.
pub fn picker_heading(name: &str, c: &ThemeColors) -> El {
    text(name.to_owned()).font(PICK_GROUP).color(c.muted).px(8.).pt(2.).pb(2.).max_lines(1)
}

pub struct PickerState {
    pub selected: bool,
    pub disabled: bool,
    pub in_well: bool,
}

/// One choice in the model pickers (composer and Settings): an optional leading mark, a
/// single-line name and, when chosen, a check on a [`lifted`] row. `in_well` picks the hover
/// tone for rows sunk in a [`picker_well`].
pub fn picker_row(key: String, a11y: String, name: &str, lead: Option<El>, PickerState { selected, disabled, in_well }: PickerState, c: &ThemeColors) -> El {
    let hover = if selected { c.active } else if in_well { c.well_hover } else { c.hover };
    let mut node = neutral_focus(row(), c)
        .key(key)
        .w_full()
        .min_h(if in_well { 24. } else { 30. })
        .px(8.)
        .gap(8.)
        .items_center()
        .radius(if in_well { 6. } else { 7. })
        .continuous_corners()
        .role("button")
        .label(a11y)
        .checked(selected)
        .focusable(true)
        .disabled(disabled)
        .cursor(if disabled { Cursor::Default } else { Cursor::Pointer });
    if let Some(lead) = lead {
        node = node.child(lead);
    }
    node = node.child(
        text(name.to_owned())
            .font(if selected { PICK_ROW_ON } else { PICK_ROW })
            .color(picker_text_color(selected, disabled, c))
            .max_lines(1)
            .grow(1.)
            .shrink()
            .min_w(0.),
    );
    if !disabled {
        node = node.hover_fill(hover).focus_fill(hover);
    }
    if selected {
        node = lifted(node.child(rune::icon(&crate::icons::CHECK, 12.).color(c.text)), c);
    }
    node
}

/// A titled stack of [`picker_row`]s sunk into one inset well.
pub fn picker_well(heading: &str, rows: Vec<El>, c: &ThemeColors) -> El {
    col().w_full().gap(3.)
        .child(picker_heading(heading, c))
        .child(well_box(col().w_full().gap(1.).padding(3.).children(rows), c, 9.))
}

/// The keyboard-only focus ring for neutral controls: visible, but not an accent color.
pub fn neutral_focus(node: El, c: &ThemeColors) -> El {
    node.focus_ring(1.5, 1., c.secondary)
}

/// A neutral control: recessed in a well until chosen, then [`lifted`] like the sidebar gear.
pub(crate) fn inset_control(node: El, selected: bool, disabled: bool, c: &ThemeColors) -> El {
    let node = neutral_focus(node, c);
    if disabled {
        return node.fill(c.card.mix(c.panel, 0.55)).border(1., c.edge_soft);
    }
    let fill = button_fill(c);
    let hover = if c.dark { fill.mix(Color::WHITE, 0.06) } else { c.hover };
    if selected {
        return lifted(node, c).hover_fill(c.active.mix(c.hover, 0.25)).press_fill(c.well_hover);
    }
    node.fill(fill)
        .border(1., hairline(c))
        .shadow(1., 1., c.shadow.alpha(if c.dark { 0.25 } else { 0.06 }))
        .hover_fill(hover)
        .press_fill(c.well_hover)
}

/// An inset track holding a few mutually exclusive [`segment`]s, as Appearance and the
/// sidebar draw their choices: one recessed well with the chosen segment raised in it.
pub fn segment_track(key: impl Into<String>, c: &ThemeColors) -> El {
    row().key(key.into()).role("radiogroup").self_start().gap(2.).padding(3.).items_center()
        .fill(field_fill(c))
        .radius(10.)
        .continuous_corners()
        .border(1., hairline(c))
}

/// One choice in a [`segment_track`]: flat until chosen, then a raised card in the track.
pub fn segment<S: 'static>(
    key: String,
    label_text: &str,
    selected: bool,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let node = row().key(key).h(28.).px(12.).items_center().justify_center()
        .radius(7.).continuous_corners()
        .role("radio").label(label_text).checked(selected)
        .focusable(true).disabled(disabled)
        .cursor(if disabled || selected { Cursor::Default } else { Cursor::Pointer })
        .child(txt(label_text, if selected { META_ON } else { META }, if disabled { c.muted } else if selected { c.text } else { c.secondary })
            .shrink().min_w(0.).truncate())
        .on_press(on_press);
    let node = neutral_focus(node, c);
    if selected {
        lifted(node, c)
    } else if disabled {
        node
    } else {
        node.hover_fill(c.well_hover).focus_fill(c.well_hover).press_fill(c.active)
    }
}

pub fn secondary_button<S: 'static>(
    key: String,
    label_text: &str,
    selected: bool,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let fg = if disabled { c.muted } else { c.text };
    inset_control(row().key(key).h(BUTTON_H).px(12.).items_center().justify_center()
        .radius(7.).continuous_corners(), selected, disabled, c)
        .role("button")
        .label(label_text)
        .focusable(true)
        .disabled(disabled)
        .cursor(if disabled {
            Cursor::Default
        } else {
            Cursor::Pointer
        })
        .child(txt(label_text, BUTTON, fg).shrink().min_w(0.).truncate())
        .on_press(move |root: &mut S| if !disabled { on_press(root) })
}

pub struct IconState {
    pub on: bool,
    pub danger: bool,
    pub disabled: bool,
}

/// A square icon-only button for row actions such as delete or pin: quiet until hovered.
/// `danger` tints the hover for destructive actions; `on` keeps it filled, as for a pin.
pub fn icon_button<S: 'static>(
    key: impl Into<String>,
    icon: &'static rune::Icon,
    label_text: &str,
    IconState { on, danger, disabled }: IconState,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let ink = if disabled { c.muted } else if on { c.action } else { c.secondary };
    let mut node = neutral_focus(row(), c)
        .key(key.into())
        .size(BUTTON_H, BUTTON_H)
        .center()
        .radius(7.)
        .continuous_corners()
        .role("button")
        .label(label_text)
        .help(label_text)
        .checked(on)
        .focusable(true)
        .disabled(disabled)
        .child(rune::icon(icon, 15.).color(ink));
    if on {
        node = node.fill(c.action.alpha(if c.dark { 0.16 } else { 0.10 }));
    }
    if disabled {
        return node;
    }
    node.cursor(Cursor::Pointer)
        .hover_fill(if danger { c.error.alpha(0.14) } else { c.hover })
        .press_fill(c.well_hover)
        .on_press(on_press)
}

/// Interactive button that opens a validated `https://` or `http://` URL in the system browser
/// via `tx.open_url`, and records the URL in `on_opened` for feedback / test verification.
pub fn external_url_button<S: 'static>(
    key: String,
    label_text: &str,
    url: &str,
    c: &ThemeColors,
    on_opened: impl Fn(&mut S, Result<String, String>) + 'static,
) -> El {
    external_url_control(key, label_text, url, c, false, on_opened)
}

pub(super) fn external_url_control<S: 'static>(
    key: String,
    label_text: &str,
    url: &str,
    c: &ThemeColors,
    inline: bool,
    on_opened: impl Fn(&mut S, Result<String, String>) + 'static,
) -> El {
    let validated = valid_external_url(url);
    let disabled = validated.is_none();
    let fg = if disabled { c.muted } else { c.text };
    let control = if inline {
        row().key(key).h(20.).items_center().radius(3.).hover_fill(c.hover)
            .child(txt(&format!("{label_text} ↗"), META, c.secondary))
    } else {
        inset_control(row().key(key).h(BUTTON_H).px(12.).items_center().justify_center()
            .radius(7.).continuous_corners(), false, disabled, c)
            .child(txt(label_text, BUTTON, fg))
    };
    control
        .role("link")
        .label(label_text)
        .focusable(true)
        .disabled(disabled)
        .cursor(if disabled {
            Cursor::Default
        } else {
            Cursor::Pointer
        })
        .on_press_tx(move |root: &mut S, tx| {
            let Some(target) = validated.as_deref() else {
                on_opened(root, Err("Blocked invalid external URL.".into()));
                return;
            };
            match tx.open_url(target) {
                Ok(()) => on_opened(root, Ok(target.to_owned())),
                Err(_) => on_opened(root, Err("Could not open system browser.".into())),
            }
        })
}

/// A sliding switch: an inset track that fills with the action color when on, with a raised
/// knob that sits at the leading edge when off and the trailing edge when on.
pub fn toggle_pill<S: 'static>(
    key: impl Into<String>,
    label_text: &str,
    checked: bool,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    // A locked switch looks exactly like an unlocked one in the same position, so a provider
    // that can't be turned off still reads plainly as On; its help text says why.
    let off_track = if c.dark { c.card.mix(Color::WHITE, 0.10) } else { c.card.mix(Color::BLACK, 0.12) };
    let track_bg = if checked { c.action } else { off_track };
    let knob = el()
        .size(16., 16.)
        .radius(8.)
        .fill(Color::WHITE)
        .shadow(1., 2., c.shadow.alpha(if c.dark { 0.35 } else { 0.18 }));
    let mut track = neutral_focus(row(), c)
        .key(key.into())
        .size(34., 20.)
        .padding(2.)
        .items_center()
        .radius(10.)
        .fill(track_bg)
        .role("switch")
        .checked(checked)
        .label(label_text)
        .help(label_text)
        .focusable(true)
        .disabled(disabled)
        .cursor(if disabled { Cursor::Default } else { Cursor::Pointer })
        .on_press(move |root: &mut S| if !disabled { on_press(root) });
    track = if checked { track.justify_end() } else { track.justify_start() };
    track = track.child(knob);
    if disabled && !checked {
        track = track.opacity(0.55);
    } else if !disabled {
        track = track.hover_fill(if checked { c.action_top } else { off_track.mix(c.hover, 0.6) });
    }
    track
}

pub fn banner(message: &str, is_error: bool, c: &ThemeColors) -> El {
    let (bg, fg) = if is_error {
        (c.waiting_bg, c.waiting)
    } else {
        (c.working_bg, c.working)
    };
    row()
        .w_full()
        .px(12.)
        .py(8.)
        .radius(8.)
        .continuous_corners()
        .fill(bg)
        .border(1., fg.alpha(0.28))
        .role(if is_error { "alert" } else { "status" })
        .child(txt(message, META, readable_ink(bg, fg)).w_full().wrap())
}

pub fn permission_note(message: &str, c: &ThemeColors) -> El {
    row().w_full().px(12.).py(9.).radius(8.).continuous_corners()
        .fill(c.card).border(1., c.edge_soft).role("status")
        .child(txt(message, META, c.secondary).w_full().wrap())
}

pub fn input_field<S: 'static>(
    key: impl Into<String>,
    edit: &TextEdit,
    aria_label: &str,
    placeholder: &str,
    c: &ThemeColors,
    on_edit: impl Fn(&mut S) -> &mut TextEdit + 'static,
) -> El {
    field_box(
        text_input(edit, BODY).single_line()
            .key(key.into())
            .w_full()
            .py(9.)
            .color(c.text)
            .label(aria_label)
            .placeholder(placeholder, c.muted)
            .on_edit(on_edit),
        c,
        8.,
    )
    .border(1., if edit.focused { c.focus } else { hairline(c) })
    .hover_border(if edit.focused { c.focus } else { c.secondary.alpha(0.42) })
    .focus_ring(1.5, 1., c.focus)
    .px(10.)
    .min_h(36.)
    .grow(1.)
    .shrink()
    .min_w(0.)
}

pub struct ConfirmText<'a> {
    pub prompt: &'a str,
    pub confirm_label: &'a str,
    pub cancel_label: &'a str,
}

/// Scoped inline confirmation bar for irreversible or destructive actions.
pub fn confirm_bar<S: 'static>(
    key_prefix: &str,
    ConfirmText { prompt, confirm_label, cancel_label }: ConfirmText<'_>,
    destructive: bool,
    busy: bool,
    c: &ThemeColors,
    on_cancel: impl Fn(&mut S) + 'static,
    on_confirm: impl Fn(&mut S) + 'static,
) -> El {
    let confirm_btn = if destructive {
        danger_button(
            format!("{key_prefix}-confirm"),
            confirm_label,
            busy,
            c,
            on_confirm,
        )
    } else {
        primary_button(
            format!("{key_prefix}-confirm"),
            confirm_label,
            busy,
            c,
            on_confirm,
        )
    };
    let fill = if destructive {
        c.settings_inset_fill().mix(c.error, if c.dark { 0.05 } else { 0.025 })
    } else {
        c.settings_inset_fill()
    };
    let border = if destructive { c.error.alpha(0.35) } else { hairline(c) };
    col()
        .key(format!("{key_prefix}-box"))
        .w_full()
        .padding(12.)
        .gap(10.)
        .fill(fill).border(1., border).radius(9.).continuous_corners()
        .role("group").label("Confirm action")
        .child(txt(prompt, BODY, c.text).w_full().wrap())
        .child(
            row()
                .w_full()
                .gap(8.)
                .flex_wrap()
                .justify_end()
                .child(secondary_button(
                    format!("{key_prefix}-cancel"),
                    cancel_label,
                    false,
                    busy,
                    c,
                    on_cancel,
                ).press_on_return())
                .child(confirm_btn.press_on_return()),
        )
}

/// A provider's brand mark, resolved by driver kind so a renamed instance keeps its logo.
/// Single-colour marks follow the text colour; Claude and the multicolour Antigravity mark keep
/// their own colours in light and dark themes. `None` when Tot has no mark for the driver.
pub fn provider_brand_mark(driver_kind: &str, size: f32, c: &ThemeColors) -> Option<El> {
    let lower = driver_kind.trim().to_ascii_lowercase();
    let key = match lower.as_str() {
        "claude" | "claudeagent" => "claudeAgent",
        other => other,
    };
    if key == "antigravity" {
        thread_local! {
            static MARK: Option<rune::Pixels> = rune::image::png_rgba_bytes(include_bytes!("../provider-antigravity.png"))
                .map(|(w, h, rgba)| rune::Pixels::from_rgba(w, h, rgba));
        }
        return MARK.with(|mark| mark.as_ref().map(|m| el().size(size, size).pixels_fit(m, rune::SurfaceFit::Fit)));
    }
    let (mark, tinted) = crate::provider_icons::mark(key)?;
    let node = rune::icon(mark, size);
    Some(if tinted { node.color(c.text) } else { node })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enabled_action_ink_stays_readable_in_hover_and_press() {
        for theme in crate::appearance::bundled_themes() {
            for dark in [false, true] {
                let c = ThemeColors::from_theme(theme, dark);
                for tone in [ActionTone::Primary, ActionTone::Destructive] {
                    let (base, hover, press, ink) = action_colors(tone, &c);
                    for (state, fill) in [("rest", base), ("hover", hover), ("press", press)] {
                        assert!(contrast(fill, ink) >= 4.5, "{} palette, dark={dark}, {state}", theme.label);
                    }
                }
            }
        }
    }

    #[test]
    fn compact_confirmation_wraps_and_keeps_busy_actions_inert() {
        #[derive(Default)]
        struct Fixture {
            busy: bool,
            cancelled: usize,
            confirmed: usize,
        }
        let env = rune::Env::new(true, 1.);
        let view = |s: &Fixture, cx: &mut rune::Cx<Fixture>| {
            let colors = ThemeColors::new(cx.system_dark());
            confirm_bar(
                "fixture",
                ConfirmText {
                    prompt: "Remove the selected worker from this host? Existing transcripts stay available.",
                    confirm_label: "Remove selected worker",
                    cancel_label: "Keep this worker",
                },
                true,
                s.busy,
                &colors,
                |s: &mut Fixture| s.cancelled += 1,
                |s: &mut Fixture| s.confirmed += 1,
            )
        };
        let mut rt = rune::Runtime::new(Fixture::default(), view, (240., 400.), env);
        rt.frame(0.);
        let rect = |rt: &rune::Runtime<Fixture>, key| rt.elements().into_iter()
            .find(|el| el.key.as_deref() == Some(key)).unwrap().rect;
        let cancel = rect(&rt, "fixture-cancel");
        let confirm = rect(&rt, "fixture-confirm");
        for [x, _, w, _] in [cancel, confirm] {
            assert!(x >= 0. && x + w <= 240. && w >= 90.);
        }
        assert!(confirm[1] >= cancel[1] + cancel[3], "long action labels wrap");
        let enter = || rune::KeyEvent { key: rune::Key::Enter, mods: Default::default() };
        rt.update(|_, tx| tx.focus("fixture-cancel", true));
        rt.frame(0.);
        assert_eq!(rt.presented_focus_key(), Some("fixture-cancel"));
        rt.key(enter());
        rt.frame(0.);
        assert_eq!((rt.state.cancelled, rt.state.confirmed), (1, 0));
        let click = |rt: &mut rune::Runtime<Fixture>| {
            let [x, y, w, h] = rect(rt, "fixture-confirm");
            rt.pointer_down(x + w / 2., y + h / 2.);
            rt.pointer_up(x + w / 2., y + h / 2.);
            rt.frame(0.);
        };
        click(&mut rt);
        assert_eq!((rt.state.cancelled, rt.state.confirmed), (1, 1));
        rt.update(|s, tx| {
            s.busy = true;
            tx.focus("fixture-cancel", true);
        });
        rt.frame(0.);
        rt.key(enter());
        rt.frame(0.);
        click(&mut rt);
        assert_eq!((rt.state.cancelled, rt.state.confirmed), (1, 1));
    }

    #[test]
    fn settings_tabs_and_badges_meet_text_contrast_in_every_palette() {
        for theme in crate::appearance::bundled_themes() {
            for dark in [false, true] {
                let c = ThemeColors::from_theme(theme, dark);
                for (bg, fg) in [
                    (c.panel, c.muted),
                    (c.working_bg, c.working), (c.paused_bg, c.paused),
                    (c.waiting_bg, c.error), (c.pill, c.muted),
                ] {
                    assert!(contrast(bg, readable_ink(bg, fg)) >= 4.5,
                        "{} palette, dark={dark}", theme.label);
                }
            }
        }
    }
}

/// The color for a quota with `remaining` percent left: green while there is plenty,
/// then yellow at half, orange at a quarter and red in the last tenth.
pub fn usage_tone(remaining: f32, c: &ThemeColors) -> Color {
    if remaining <= 10. {
        c.error
    } else if remaining <= 25. {
        rune::oklch(if c.dark { 0.74 } else { 0.66 }, 0.17, 52.)
    } else if remaining <= 50. {
        rune::oklch(if c.dark { 0.84 } else { 0.72 }, 0.16, 88.)
    } else {
        c.working
    }
}

/// A usage ring: a faint full track with an arc for the share left, starting at twelve
/// o'clock and running clockwise, and the percent left written in the middle.
pub fn usage_ring(remaining: f32, size: f32, stroke: f32, number: TextStyle, c: &ThemeColors) -> El {
    let remaining = remaining.clamp(0., 100.);
    let label = format!("{:.0}", remaining.round());
    el().size(size, size).center()
        .role("meter").label(format!("{label}% left"))
        .child(usage_arc(remaining, size, stroke, c).absolute(0., 0.).a11y_hidden())
        .child(txt(&label, number, c.text).a11y_hidden())
}

/// Just the ring of [`usage_ring`], with no number, for tight spots like the top bar.
pub fn usage_arc(remaining: f32, size: f32, stroke: f32, c: &ThemeColors) -> El {
    let remaining = remaining.clamp(0., 100.);
    meter_arc(remaining, size, stroke, usage_tone(remaining, c), c)
}

pub(crate) fn meter_arc(percent: f32, size: f32, stroke: f32, tone: rune::Color, c: &ThemeColors) -> El {
    let remaining = percent.clamp(0., 100.);
    let r = (size - stroke) / 2.;
    let center = size / 2.;
    let point = |turn: f32| {
        let angle = turn * std::f32::consts::TAU - std::f32::consts::FRAC_PI_2;
        [center + r * angle.cos(), center + r * angle.sin()]
    };
    let track: Vec<[f32; 2]> = (0..72).map(|i| point(i as f32 / 72.)).collect();
    let share = remaining / 100.;
    let mut shape = Shape::new().view_box(size, size)
        .stroke_with(track, true, stroke, LineCap::Butt, c.text.alpha(if c.dark { 0.14 } else { 0.12 }));
    if share > 0.004 {
        let steps = ((share * 96.).ceil() as usize).max(2);
        let arc: Vec<[f32; 2]> = (0..=steps).map(|i| point(share * i as f32 / steps as f32)).collect();
        shape = shape.stroke_with(arc, false, stroke, LineCap::Round, tone);
    }
    canvas(shape).size(size, size)
}
