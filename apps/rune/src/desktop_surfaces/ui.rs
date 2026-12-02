//! Shared Rune UI primitives for Settings and Usage surfaces.

use crate::appearance::ThemeColors;
use super::models::valid_external_url;
use rune::{Color, Cursor, El, Shadow, TextEdit, TextStyle, col, el, row, text, text_input};

pub const PAGE_TITLE: TextStyle = TextStyle::new(15., 600.).lh(20.);
pub const SECTION_TITLE: TextStyle = TextStyle::new(12., 600.).lh(16.);
pub const LABEL: TextStyle = TextStyle::new(13., 500.).lh(18.);
pub const BODY: TextStyle = TextStyle::new(13., 400.).lh(18.);
pub const META: TextStyle = TextStyle::new(12., 400.).lh(16.);
pub const BADGE: TextStyle = TextStyle::new(11., 500.).lh(14.);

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

/// Raised card inside the inset panel with lit top edge and quiet bottom edge.
pub fn card_box(node: El, c: &ThemeColors, radius: f32) -> El {
    node.fill(c.card)
        .radius(radius)
        .continuous_corners()
        .border_gradient(1., c.edge_top, c.edge)
}

/// A settings row keeps actions at the trailing edge. Text fields move under their labels
/// when the available column is too narrow to read both at once.
pub fn preference_row(title: &str, note: &str, control: El, stacked: bool, c: &ThemeColors) -> El {
    let copy = col().gap(2.)
        .child(txt(title, LABEL, c.text).wrap())
        .child(txt(note, META, c.secondary).w_full().wrap());
    if stacked {
        col().w_full().gap(8.).child(copy.w_full()).child(control)
    } else {
        row().w_full().gap(16.).items_center().child(copy.grow(1.).min_w(0.)).child(control)
    }
}

pub fn badge_pill(label_text: &str, bg: Color, fg: Color) -> El {
    row()
        .h(20.)
        .px(7.)
        .items_center()
        .radius(6.)
        .continuous_corners()
        .fill(bg)
        .child(txt(label_text, BADGE, fg))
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
    row()
        .key(key.into())
        .h(30.)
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
        .child(txt(label_text, LABEL, fg))
        .on_press(on_press)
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
    row()
        .key(key.into())
        .h(28.)
        .px(10.)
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

pub fn secondary_button<S: 'static>(
    key: String,
    label_text: &str,
    selected: bool,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let bg = if selected { c.active } else { c.card };
    let fg = if disabled {
        c.muted
    } else if selected {
        c.text
    } else {
        c.secondary
    };
    row()
        .key(key)
        .h(28.)
        .px(10.)
        .items_center()
        .justify_center()
        .radius(7.)
        .continuous_corners()
        .fill(bg)
        .hover_fill(if disabled { bg } else { c.hover })
        .border_gradient(
            1.,
            if selected { c.edge_top } else { c.edge_soft },
            c.edge,
        )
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
    let bg = c.card;
    let fg = if disabled { c.muted } else { c.text };
    row()
        .key(key)
        .h(28.)
        .px(10.)
        .items_center()
        .justify_center()
        .radius(7.)
        .continuous_corners()
        .fill(bg)
        .hover_fill(if disabled { bg } else { c.hover })
        .border_gradient(1., c.edge_soft, c.edge)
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

pub fn toggle_pill<S: 'static>(
    key: impl Into<String>,
    label_text: &str,
    checked: bool,
    disabled: bool,
    c: &ThemeColors,
    on_press: impl Fn(&mut S) + 'static,
) -> El {
    let track_bg = if disabled {
        c.pill
    } else if checked {
        c.action
    } else {
        c.well
    };
    let thumb_fg = if disabled {
        c.muted
    } else if checked {
        c.on_action
    } else {
        c.secondary
    };
    row()
        .key(key.into())
        .h(26.)
        .px(10.)
        .gap(6.)
        .items_center()
        .radius(13.)
        .continuous_corners()
        .fill(track_bg)
        .border_gradient(
            1.,
            if checked { c.action_top } else { c.well_top },
            if checked { c.action } else { c.well_rim },
        )
        .role("switch")
        .label(label_text)
        .focusable(true)
        .disabled(disabled)
        .cursor(if disabled {
            Cursor::Default
        } else {
            Cursor::Pointer
        })
        .child(el().size(7., 7.).radius(4.).fill(thumb_fg))
        .child(txt(if checked { "On" } else { "Off" }, BADGE, thumb_fg))
        .on_press(on_press)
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
        .child(txt(message, META, fg).w_full().wrap())
}

pub fn input_field<S: 'static>(
    key: impl Into<String>,
    edit: &TextEdit,
    aria_label: &str,
    placeholder: &str,
    c: &ThemeColors,
    on_edit: impl Fn(&mut S) -> &mut TextEdit + 'static,
) -> El {
    well_box(
        text_input(edit, BODY)
            .key(key.into())
            .w_full()
            .h(30.)
            .py(5.)
            .color(c.text)
            .label(aria_label)
            .placeholder(placeholder, c.muted)
            .on_edit(on_edit),
        c,
        8.,
    )
    .px(10.)
    .h(32.)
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
