//! Window chrome-band pieces the Work area shares with the workspace frame: compact tab
//! geometry and borderless toolbar buttons that sit on the traffic lights' centreline.

use crate::appearance::ThemeColors;
use rune::{Cursor, El, Icon, el, icon};

/// Height of the Work area's tabs, add button and actions when they live in the chrome band.
pub const CHROME_TAB_H: f32 = 26.;
/// A borderless toolbar button, the same footprint as the sidebar toggle.
pub const CHROME_BUTTON_W: f32 = 32.;
pub const CHROME_BUTTON_H: f32 = 24.;

/// Changes: the pull-request glyph Tot 0.79's header used for its Changes inventory.
pub const ICON_CHANGES: Icon = Icon {
    name: "chrome-changes",
    view: 24.0,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8L6 16"/><path d="M18 16V12C18 9.17 18 7.76 17.12 6.88C16.24 6 14.83 6 12 6H11M11 6C11 5.3 12.99 3.99 13.5 3.5M11 6C11 6.7 12.99 8.01 13.5 8.5"/><circle cx="6" cy="18" r="2"/><circle cx="6" cy="6" r="2"/><circle cx="18" cy="18" r="2"/></g>"#,
};

pub struct ChromeButton<'a> {
    pub key: &'a str,
    pub label: &'a str,
    pub help: String,
    pub glyph: &'static Icon,
    /// The surface or menu it opens is showing.
    pub active: bool,
    /// It opens a popover, so assistive tech hears its expanded state.
    pub menu: bool,
}

/// A borderless toolbar button as AppKit draws one in a unified titlebar: the glyph at rest, a
/// soft rounded fill under the pointer, focus or while what it opens is showing.
pub fn chrome_button<S: 'static>(b: ChromeButton<'_>, c: &ThemeColors, on_press: impl Fn(&mut S) + 'static) -> El {
    let node = el()
        .key(b.key)
        .size(CHROME_BUTTON_W, CHROME_BUTTON_H)
        .center()
        .radius(6.)
        .continuous_corners()
        .role("button")
        .label(b.label)
        .help(b.help)
        .focusable(true)
        .no_window_drag()
        .focus_fill(c.hover)
        .focus_ring(2., 1.5, c.secondary)
        .cursor(Cursor::Pointer)
        .on_press(on_press)
        .child(icon(b.glyph, 16.).color(if b.active { c.text } else { c.secondary }));
    let node = if b.menu { node.expanded(b.active) } else { node };
    if b.active { node.fill(c.active) } else { node.hover_fill(c.hover) }
}
