//! Shared Rune UI primitives for Settings and Usage surfaces.

use crate::appearance::ThemeColors;
use super::models::valid_external_url;
use rune::{Color, Cursor, El, LineCap, Shadow, Shape, TextEdit, TextStyle, canvas, col, el, row, text, text_input};

pub const PAGE_TITLE: TextStyle = TextStyle::new(15., 600.).lh(20.);
pub const SECTION_TITLE: TextStyle = TextStyle::new(14., 600.).lh(20.);
pub const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
pub const LABEL_STRONG: TextStyle = TextStyle::new(13., 600.).lh(18.);
pub const BODY: TextStyle = TextStyle::new(13., 400.).lh(18.);
pub const META: TextStyle = TextStyle::new(12., 400.).lh(16.);
pub const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);
/// A chosen segment or button's label: the same size as [`META`], heavier.
pub const META_ON: TextStyle = TextStyle::new(12., 600.).lh(16.);

pub fn txt(value: &str, font: TextStyle, color: Color) -> El {
    text(value.to_owned()).font(font).color(color)
}

/// Recessed well container with theme-aware top/bottom contrast.
pub fn well_box(node: El, c: &ThemeColors, radius: f32) -> El {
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

/// A text field's inset: the well's bevel, lifted toward the card so fields inside a card read
/// as gently recessed rather than as black holes.
pub fn field_box(node: El, c: &ThemeColors, radius: f32) -> El {
    let fill = if c.dark { c.well.mix(c.card, 0.8) } else { c.well.mix(c.card, 0.45) };
    well_box(node, c, radius).fill(fill).hover_fill(fill.mix(c.hover, 0.5))
}

/// Raised card inside the inset panel with lit top edge, quiet bottom edge, and subtle 3D depth.
pub fn card_box(node: El, c: &ThemeColors, radius: f32) -> El {
    let shadow_alpha = if c.dark { 0.21 } else { 0.07 };
    node.fill(c.card)
        .radius(radius)
        .continuous_corners()
        .border_gradient(1., c.edge_top, c.edge)
        .shadow(1., 4., c.shadow.alpha(shadow_alpha))
}

/// A settings row keeps actions at the trailing edge. Text fields move under their labels
/// when the available column is too narrow to read both at once.
pub fn preference_row(title: &str, note: &str, control: El, stacked: bool, c: &ThemeColors) -> El {
    let copy = col().gap(2.)
        .child(txt(title, LABEL, c.text).wrap())
        .children((!note.trim().is_empty()).then(|| txt(note, META, c.secondary).w_full().wrap()));
    if stacked {
        col().w_full().gap(8.).child(copy.w_full()).child(control)
    } else {
        row().w_full().gap(16.).items_center().child(copy.grow(1.).min_w(0.)).child(control)
    }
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
        .radius(6.)
        .continuous_corners()
        .fill(bg)
        .border(1., fg.alpha(0.26))
        .child(txt(label_text, META_ON, fg).shrink().min_w(0.).truncate().help(label_text))
}

fn contrast(a: Color, b: Color) -> f32 {
    let light = |c: Color| 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b + 0.05;
    let (a, b) = (light(a), light(b));
    a.max(b) / a.min(b)
}

fn readable_ink(bg: Color, tone: Color) -> Color {
    let black = Color::BLACK;
    let white = Color::WHITE;
    let target = if contrast(bg, black) > contrast(bg, white) { black } else { white };
    (0..=10)
        .map(|step| tone.mix(target, step as f32 / 10.))
        .find(|candidate| contrast(bg, *candidate) >= 4.5)
        .unwrap_or(target)
}

pub fn primary_button<S: 'static>(
    key: impl Into<String>,
    label_text: &str,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let bg = if disabled { c.pill } else { c.action };
    let fg = if disabled { c.muted } else { c.on_action };
    let top_edge = if disabled { c.edge_soft } else { c.action_top };
    let bottom_edge = if disabled { c.edge } else { c.action };
    let mut btn = row()
        .key(key.into())
        .min_h(34.)
        .px(12.)
        .items_center()
        .justify_center()
        .radius(8.)
        .continuous_corners()
        .fill(bg)
        .border_gradient(1., top_edge, bottom_edge)
        .role("button")
        .label(label_text)
        .focusable(true)
        .disabled(disabled)
        .cursor(if disabled {
            Cursor::Default
        } else {
            Cursor::Pointer
        })
        .child(txt(label_text, LABEL, fg).shrink().min_w(0.).truncate())
        .on_press(on_press);
    if !disabled {
        btn = neutral_focus(btn, c)
            .hover_fill(c.action_top)
            .press_fill(c.action.mix(Color::BLACK, 0.12))
            .shadow(1., 3., c.shadow.alpha(if c.dark { 0.45 } else { 0.16 }));
    }
    btn
}

pub fn danger_button<S: 'static>(
    key: impl Into<String>,
    label_text: &str,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let bg = if disabled { c.pill } else { c.error };
    let fg = if disabled { c.muted } else { c.on_action };
    neutral_focus(row(), c)
        .key(key.into())
        .min_h(34.)
        .px(11.)
        .items_center()
        .justify_center()
        .radius(7.)
        .continuous_corners()
        .fill(bg)
        .border(1., if disabled { c.edge } else { c.error })
        .role("button")
        .label(label_text)
        .focusable(true)
        .disabled(disabled)
        .cursor(if disabled {
            Cursor::Default
        } else {
            Cursor::Pointer
        })
        .child(txt(label_text, META, fg))
        .on_press(on_press)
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

/// One choice in the model pickers (composer and Settings): an optional leading mark, a
/// single-line name and, when chosen, a check on a [`lifted`] row. `in_well` picks the hover
/// tone for rows sunk in a [`picker_well`].
pub fn picker_row(key: String, a11y: String, name: &str, lead: Option<El>, selected: bool, disabled: bool, in_well: bool, c: &ThemeColors) -> El {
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
        return node
            .fill(c.well.alpha(0.72))
            .border(1., c.edge_soft);
    }
    if selected {
        return lifted(node, c).hover_fill(c.hover).press_fill(c.well_hover);
    }
    node.fill(c.card)
        .border_gradient(1., c.edge_top, c.edge)
        .hover_fill(c.hover)
        .press_fill(c.well_hover)
}

/// An inset track holding a few mutually exclusive [`segment`]s, as Appearance and the
/// sidebar draw their choices: one recessed well with the chosen segment raised in it.
pub fn segment_track(key: impl Into<String>, c: &ThemeColors) -> El {
    row().key(key.into()).role("radiogroup").self_start().gap(2.).padding(3.).items_center()
        .fill(c.well)
        .radius(10.)
        .continuous_corners()
        .border_gradient(1., c.well_top, c.well_rim)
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
        .child(txt(label_text, if selected { META_ON } else { META }, if disabled { c.muted } else if selected { c.text } else { c.secondary }))
        .on_press(on_press);
    let node = neutral_focus(node, c);
    if selected {
        lifted(node, c)
    } else if disabled {
        node
    } else {
        node.hover_fill(c.well_hover).focus_fill(c.well_hover)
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
    inset_control(row().key(key).min_h(34.).px(11.).items_center().justify_center()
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
        .child(txt(label_text, if selected { META_ON } else { META }, fg).shrink().min_w(0.).truncate())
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
    let validated = valid_external_url(url);
    let disabled = validated.is_none();
    let fg = if disabled { c.muted } else { c.text };
    inset_control(row().key(key).min_h(34.).px(11.).items_center().justify_center()
        .radius(7.).continuous_corners(), false, disabled, c)
        .role("link")
        .label(label_text)
        .focusable(true)
        .disabled(disabled)
        .cursor(if disabled {
            Cursor::Default
        } else {
            Cursor::Pointer
        })
        .child(txt(label_text, META, fg))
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
    let (track_bg, top_border, bottom_border) = match (checked, disabled) {
        (true, false) => (c.action, c.action_top, c.action),
        // Keep an On switch visibly filled even when locked so it never reads as Off.
        (true, true) => (
            c.action.alpha(if c.dark { 0.45 } else { 0.55 }),
            c.action_top.alpha(0.55),
            c.action.alpha(0.5),
        ),
        (false, false) => (c.well, c.well_top, c.well_rim),
        (false, true) => (c.well.alpha(0.68), c.edge_soft, c.edge_soft),
    };
    let knob_fill = match (checked, disabled) {
        (_, true) => c.card.mix(c.muted, 0.18),
        (true, false) => Color::WHITE,
        (false, false) => if c.dark { c.secondary.mix(Color::WHITE, 0.35) } else { Color::WHITE },
    };
    let knob = el()
        .size(18., 18.)
        .radius(9.)
        .fill(knob_fill)
        .border(1., c.shadow.alpha(if c.dark { 0.35 } else { 0.10 }))
        .shadow(1., 2., c.shadow.alpha(if c.dark { 0.5 } else { 0.22 }));
    let mut track = neutral_focus(row(), c)
        .key(key.into())
        .size(40., 24.)
        .padding(3.)
        .items_center()
        .radius(12.)
        .fill(track_bg)
        .border_gradient(1., top_border, bottom_border)
        .role("switch")
        .checked(checked)
        .label(label_text)
        .help(label_text)
        .focusable(true)
        .disabled(disabled)
        .cursor(if disabled { Cursor::Default } else { Cursor::Pointer })
        .on_press(on_press);
    track = if checked { track.justify_end() } else { track.justify_start() };
    track = track.child(knob);
    if checked && !disabled {
        track = track.hover_fill(c.action_top).press_fill(c.action.mix(Color::BLACK, 0.12));
    } else if !checked {
        track = track.box_shadow(Shadow {
            x: 0.,
            y: 1.,
            blur: 2.,
            spread: 0.,
            color: c.well_shade,
            inset: true,
        });
        if !disabled {
            track = track.hover_fill(c.well_hover);
        }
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
        neutral_focus(text_input(edit, BODY).single_line(), c)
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
    .px(10.)
    .min_h(36.)
    .grow(1.)
    .shrink()
    .min_w(0.)
}

/// Scoped inline confirmation bar for irreversible or destructive actions.
pub fn confirm_bar<S: 'static>(
    key_prefix: &str,
    prompt: &str,
    confirm_label: &str,
    cancel_label: &str,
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
    well_box(
        col()
            .key(format!("{key_prefix}-box"))
            .w_full()
            .padding(10.)
            .gap(8.)
            .child(txt(prompt, META, c.text).w_full().wrap())
            .child(
                row()
                    .w_full()
                    .gap(8.)
                    .justify_end()
                    .child(secondary_button(
                        format!("{key_prefix}-cancel"),
                        cancel_label,
                        false,
                        busy,
                        c,
                        on_cancel,
                    ))
                    .child(confirm_btn),
            ),
        c,
        8.,
    )
    .w_full()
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
    fn settings_badge_ink_meets_text_contrast_in_every_palette() {
        for theme in crate::appearance::bundled_themes() {
            for dark in [false, true] {
                let c = ThemeColors::from_theme(theme, dark);
                for (bg, fg) in [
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
    let tone = usage_tone(remaining, c);
    let r = (size - stroke) / 2.;
    let center = size / 2.;
    let point = |turn: f32| {
        let angle = turn * std::f32::consts::TAU - std::f32::consts::FRAC_PI_2;
        [center + r * angle.cos(), center + r * angle.sin()]
    };
    let track: Vec<[f32; 2]> = (0..72).map(|i| point(i as f32 / 72.)).collect();
    let share = remaining / 100.;
    let mut shape = Shape::new().view_box(size, size)
        .stroke_with(track, true, stroke, LineCap::Butt, c.text.alpha(if c.dark { 0.12 } else { 0.10 }));
    if share > 0.004 {
        let steps = ((share * 96.).ceil() as usize).max(2);
        let arc: Vec<[f32; 2]> = (0..=steps).map(|i| point(share * i as f32 / steps as f32)).collect();
        shape = shape.stroke(arc, stroke, tone);
    }
    let label = format!("{:.0}", remaining.round());
    el().size(size, size).center()
        .role("meter").label(format!("{label}% left"))
        .child(canvas(shape).size(size, size).absolute(0., 0.).a11y_hidden())
        .child(txt(&label, number, c.text).a11y_hidden())
}
