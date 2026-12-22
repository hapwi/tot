//! Shared native glyphs. Controls alias the pinned Hugeicons in `hugeicons`; work-state rings,
//! delivery dots, voice signal bars and the Hapstack mark stay Tot-drawn.

use crate::hugeicons;
use rune::{Color, El, Icon};

/// An icon that draws at one size at rest and while it moves. Rune centres an icon on whole
/// pixels inside a parent that paints (a fill, hover fill or border) by giving up a pixel of its
/// size, and draws a gliding icon at that box but a resting one at its exact size. A 15 pt icon in
/// an even-width button then shrinks for a whole slide at 1x and grows back as it lands. A
/// transparent box of the icon's own size takes the centring instead.
pub fn steady(shape: &'static Icon, size: f32, color: Color) -> El {
    rune::el().size(size, size).child(rune::icon(shape, size).color(color))
}

/// GitHub mark from T3 Code's source-control provider. See GitHub-icon.NOTICE.txt.
pub const GITHUB: Icon = Icon {
    name: "github-mark",
    view: 16.,
    body: r#"<path fill="currentColor" fill-rule="evenodd" d="M8 0C3.58 0 0 3.58 0 8C0 11.54 2.29 14.53 5.47 15.59C5.87 15.66 6.02 15.42 6.02 15.21C6.02 15.02 6.01 14.39 6.01 13.72C4 14.09 3.48 13.23 3.32 12.78C3.23 12.55 2.84 11.84 2.5 11.65C2.22 11.5 1.82 11.13 2.49 11.12C3.12 11.11 3.57 11.7 3.72 11.94C4.44 13.15 5.59 12.81 6.05 12.6C6.12 12.08 6.33 11.73 6.56 11.53C4.78 11.33 2.92 10.64 2.92 7.58C2.92 6.71 3.23 5.99 3.74 5.43C3.66 5.23 3.38 4.41 3.82 3.31C3.82 3.31 4.49 3.1 6.02 4.13C6.66 3.95 7.34 3.86 8.02 3.86C8.7 3.86 9.38 3.95 10.02 4.13C11.55 3.09 12.22 3.31 12.22 3.31C12.66 4.41 12.38 5.23 12.3 5.43C12.81 5.99 13.12 6.7 13.12 7.58C13.12 10.65 11.25 11.33 9.47 11.53C9.76 11.78 10.01 12.26 10.01 13.01C10.01 14.08 10 14.94 10 15.21C10 15.42 10.15 15.67 10.55 15.59C13.71 14.53 16 11.53 16 8C16 3.58 12.42 0 8 0Z"/>"#,
};

/// Magnifying glass for the project filter input.
pub const SEARCH: Icon = hugeicons::SEARCH;

/// Clear button inside the project filter input.
pub const CLEAR: Icon = hugeicons::CANCEL;

/// Standalone controls for the worker card. Keep the ring for status indicators.
pub const PAUSE: Icon = Icon {
    name: "worker-pause",
    view: 16.0,
    body: r#"<rect x="3" y="2" width="3" height="12" rx="1" fill="currentColor"/>
<rect x="10" y="2" width="3" height="12" rx="1" fill="currentColor"/>"#,
};

/// Playback action for a paused worker.
pub const PLAY: Icon = Icon {
    name: "play",
    view: 16.0,
    body: r#"<path d="M5 2.8 13 8 5 13.2Z" fill="currentColor"/>"#,
};

/// Dashed ring around a dot for the In flight destination.
pub const IN_FLIGHT: Icon = hugeicons::CIRCLE_DOT_DASHED;

pub const PROJECT_TEAM: Icon = hugeicons::USER_MULTIPLE;

/// Theater masks for the Personas directory, as on web.
pub const PERSONAS: Icon = hugeicons::MASK_THEATER;

/// Line chart for Usage utility navigation, as on web and iPhone Provider limits.
pub const USAGE: Icon = hugeicons::CHART_LINE;

/// Gear for the icon-only Settings control.
pub const SETTINGS: Icon = hugeicons::SETTINGS;

/// Back chevron for narrow / iPhone channel navigation.
pub const CHEVRON_LEFT: Icon = hugeicons::CHEVRON_LEFT;

/// Subtle disclosure chevron for activity cards and worker rows.
pub const CHEVRON_RIGHT: Icon = hugeicons::CHEVRON_RIGHT;

/// Upward send arrow inside the composer action button.
pub const ARROW_UP: Icon = hugeicons::ARROW_UP;

/// Three-dot progress glyph when a message is being delivered.
pub const SENDING: Icon = Icon {
    name: "sending",
    view: 16.0,
    body: r#"<circle cx="4.2" cy="8" r="1.2" fill="currentColor"/>
<circle cx="8" cy="8" r="1.2" fill="currentColor"/>
<circle cx="11.8" cy="8" r="1.2" fill="currentColor"/>"#,
};

/// Half-filled ring for a worker that is actively running.
pub const STATUS_WORKING: Icon = Icon {
    name: "status-working",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.5"/>
<path d="M8 4.6A3.4 3.4 0 0 1 8 11.4Z" fill="currentColor"/>"#,
};

/// Clock ring for work that is waiting on someone.
pub const STATUS_WAITING: Icon = Icon {
    name: "status-waiting",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.5"/>
<path d="M8 5.3V8.2L9.9 9.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

/// Paused ring.
pub const STATUS_PAUSED: Icon = Icon {
    name: "status-paused",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.5"/>
<path d="M6.7 6.1V9.9M9.3 6.1V9.9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

/// Dashed ring for queued or starting work.
pub const STATUS_QUEUED: Icon = Icon {
    name: "status-queued",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="1.7 2.1" stroke-linecap="round"/>"#,
};

/// Checked ring for finished work.
pub const STATUS_DONE: Icon = Icon {
    name: "status-done",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.5"/>
<path d="M5.7 8.2L7.3 9.7L10.3 6.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

/// Stop symbol, distinct from both pause and the empty idle ring.
pub const STATUS_STOPPED: Icon = Icon {
    name: "status-stopped",
    view: 16.0,
    body: r#"<rect x="3.5" y="3.5" width="9" height="9" rx="1.9" fill="currentColor"/>"#,
};

pub const STATUS_FAILED: Icon = Icon {
    name: "status-failed",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m6 6 4 4m0-4-4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>"#,
};

pub const PULL_REQUEST_CLOSED: Icon = Icon {
    name: "pull-request-closed",
    view: 24.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="5" r="2.4"/><circle cx="5" cy="19" r="2.4"/><circle cx="18" cy="19" r="2.4"/><path d="M5 7.4v9.2M18 16.6V12M14 2.5l7 7m0-7-7 7"/></g>"#,
};

pub const CHECKS_FAILED: Icon = Icon {
    name: "checks-failed",
    view: 24.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 4a2 2 0 0 1 3.4 0l8.2 14a2 2 0 0 1-1.7 3H3.8a2 2 0 0 1-1.7-3Z M12 9v5 M12 17h.01"/></g>"#,
};

/// Empty ring for idle work.
pub const STATUS_IDLE: Icon = Icon {
    name: "status-idle",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
};

/// Mirrored counterpart to the sidebar toggle.
pub const WORK_AREA: Icon = Icon {
    name: "work-area-panel-right",
    view: 24.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="5"/><path d="M15 3v18"/></g>"#,
};

/// Window with a leading pane, for the sidebar toggle, as on web.
pub const SIDEBAR: Icon = hugeicons::PANEL_LEFT;

/// Downward arrow for Jump to latest.
pub const ARROW_DOWN: Icon = hugeicons::ARROW_DOWN;

/// Disclosure chevrons for Show more / Show less.
pub const CHEVRON_DOWN: Icon = hugeicons::CHEVRON_DOWN;
pub const CHEVRON_UP: Icon = hugeicons::CHEVRON_UP;

/// Pushpin for pinned project channels and the pin menu action.
pub const PIN: Icon = hugeicons::PIN;

/// A four-point spark for the composer's model control.
/// Hapstack: three stacked layers, one per bundle part (skills, playbooks, principles).
pub const HAPSTACK: Icon = Icon {
    name: "hapstack",
    view: 16.0,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"><path d="M8 2.4 13.4 5.2 8 8 2.6 5.2Z"/><path d="M2.6 8.1 8 10.9 13.4 8.1"/><path d="M2.6 10.9 8 13.7 13.4 10.9"/></g>"#,
};

pub const SPARK: Icon = Icon {
    name: "spark",
    view: 16.0,
    body: r#"<path d="M8 2.2C8.5 5.4 10.6 7.5 13.8 8C10.6 8.5 8.5 10.6 8 13.8C7.5 10.6 5.4 8.5 2.2 8C5.4 7.5 7.5 5.4 8 2.2Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>"#,
};

pub const ARCHIVE: Icon = hugeicons::ARCHIVE;
pub const ANNOTATE: Icon = hugeicons::PEN_LINE;

/// Sidebar badge for an available desktop or host update.
pub const UPDATE: Icon = hugeicons::CIRCLE_ARROW_DOWN;

/// Model favorites: outline when off, filled when on.
pub const STAR: Icon = hugeicons::STAR;
pub const STAR_FILLED: Icon = hugeicons::STAR_FILLED;

/// The current choice in a picker list.
pub const CHECK: Icon = hugeicons::CHECK;

/// "All" in a picker's section rail.
pub const GRID: Icon = hugeicons::LAYOUT_GRID;

/// Microphone for starting Live Voice from the empty composer and unmuted call controls.
pub const MIC: Icon = hugeicons::MIC;

/// Muted microphone for active Live Voice controls.
pub const MIC_OFF: Icon = hugeicons::MIC_OFF;

/// Handset for starting a Live Voice call.
pub const PHONE: Icon = hugeicons::CALL;

/// Hung-up handset for ending a Live Voice call.
pub const PHONE_OFF: Icon = hugeicons::CALL_END;

/// Six-dot drag handle for the movable Live Voice overlay.
pub const GRIP: Icon = hugeicons::DRAG_DROP_VERTICAL;
