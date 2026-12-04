use rune::{Color, El, Icon};

/// An icon that draws at one size at rest and while it moves. Rune centres an icon on whole
/// pixels inside a parent that paints (a fill, hover fill or border) by giving up a pixel of its
/// size, and draws a gliding icon at that box but a resting one at its exact size. A 15 pt icon in
/// an even-width button then shrinks for a whole slide at 1x and grows back as it lands. A
/// transparent box of the icon's own size takes the centring instead.
pub fn steady(shape: &'static Icon, size: f32, color: Color) -> El {
    rune::el().size(size, size).child(rune::icon(shape, size).color(color))
}

/// Magnifying glass for the project filter input.
pub const SEARCH: Icon = Icon {
    name: "search",
    view: 16.0,
    body: r#"<circle cx="7.2" cy="7.2" r="4.6" fill="none" stroke="currentColor" stroke-width="1.5"/>
<path d="M10.7 10.7L13.8 13.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

/// Clear button inside the project filter input.
pub const CLEAR: Icon = Icon {
    name: "clear",
    view: 16.0,
    body: r#"<path d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

/// Orbital activity mark for the In flight destination.
pub const IN_FLIGHT: Icon = Icon {
    name: "in-flight",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.4 2.2" stroke-linecap="round"/>
<circle cx="8" cy="8" r="2.1" fill="currentColor"/>"#,
};

/// People icon for the Personas directory.
pub const PERSONAS: Icon = Icon {
    name: "personas",
    view: 24.0,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="9" cy="8" r="3"/><path d="M3 19a6 6 0 0 1 12 0M17 5a3 3 0 0 1 0 6m0 3a5 5 0 0 1 4 5"/></g>"#,
};

/// Bar chart icon for Usage utility navigation.
pub const USAGE: Icon = Icon {
    name: "usage",
    view: 16.0,
    body: r#"<path d="M3.5 12.5V8.5M8 12.5V3.5M12.5 12.5V6.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>"#,
};

/// Gear for the icon-only Settings control.
pub const SETTINGS: Icon = Icon {
    name: "settings",
    view: 24.0,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round"><path d="m10 2-.6 2.4-1.7 1-2.4-.7-2 3.5L5 10l-.1 2 .1 2-1.7 1.8 2 3.5 2.4-.7 1.7 1 .6 2.4h4l.6-2.4 1.7-1 2.4.7 2-3.5L19 14l.1-2-.1-2 1.7-1.8-2-3.5-2.4.7-1.7-1L14 2Z"/><circle cx="12" cy="12" r="3.4"/></g>"#,
};

/// Back chevron for narrow / iPhone channel navigation.
pub const CHEVRON_LEFT: Icon = Icon {
    name: "chevron-left",
    view: 16.0,
    body: r#"<path d="M10 3.5L5.5 8L10 12.5" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

/// Subtle disclosure chevron for activity cards and worker rows.
pub const CHEVRON_RIGHT: Icon = Icon {
    name: "chevron-right",
    view: 16.0,
    body: r#"<path d="M6 3.5L10.5 8L6 12.5" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

/// Upward send arrow inside the composer action button.
pub const ARROW_UP: Icon = Icon {
    name: "arrow-up",
    view: 16.0,
    body: r#"<path d="M8 12.6V3.6M4.2 7.2L8 3.4L11.8 7.2" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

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

/// Empty ring for idle work.
pub const STATUS_IDLE: Icon = Icon {
    name: "status-idle",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
};

/// Split panes for the desktop Work area destination.
pub const WORK_AREA: Icon = Icon {
    name: "work-area",
    view: 16.0,
    body: r#"<rect x="2.4" y="3" width="11.2" height="10" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.35"/>
<path d="M6.4 3.2V12.8M6.4 7.4H13.4" fill="none" stroke="currentColor" stroke-width="1.35"/>"#,
};


/// Window with a leading pane, for the sidebar toggle.
pub const SIDEBAR: Icon = Icon {
    name: "sidebar",
    view: 20.0,
    body: r#"<rect x="2.6" y="4" width="14.8" height="12" rx="2.8" fill="none" stroke="currentColor" stroke-width="1.4"/>
<path d="M8 4.4V15.6" fill="none" stroke="currentColor" stroke-width="1.4"/>
<path d="M4.6 7.3H6.1M4.6 9.5H6.1M4.6 11.7H6.1" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>"#,
};

/// Downward arrow for Jump to latest.
pub const ARROW_DOWN: Icon = Icon {
    name: "arrow-down",
    view: 16.0,
    body: r#"<path d="M8 3.4V12.4M4.2 8.8L8 12.6L11.8 8.8" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

/// Disclosure chevrons for Show more / Show less.
pub const CHEVRON_DOWN: Icon = Icon {
    name: "chevron-down",
    view: 16.0,
    body: r#"<path d="M3.5 6L8 10.5L12.5 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
pub const CHEVRON_UP: Icon = Icon {
    name: "chevron-up",
    view: 16.0,
    body: r#"<path d="M3.5 10L8 5.5L12.5 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

/// Quiet angled pushpin for pinned project channels and the pin menu action.
pub const PIN: Icon = Icon {
    name: "pin",
    view: 16.0,
    body: r#"<path d="M9.8 2.4L13.6 6.2M10.4 3.4L7.7 6.1C6.5 5.8 5.2 6.1 4.3 7.0L9.0 11.7C9.9 10.8 10.2 9.5 9.9 8.3L12.6 5.6M6.6 9.4L2.8 13.2" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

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

pub const ARCHIVE: Icon = Icon {
    name: "archive", view: 16.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M2 3h12v3H2zM3.5 6v7h9V6M6.5 8.5h3"/></g>"#,
};
pub const ANNOTATE: Icon = Icon {
    name: "annotate", view: 16.,
    body: r#"<path d="m3 10 7.6-7.6 3 3L6 13l-3.8.8zM9.5 3.5l3 3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>"#,
};

/// Sidebar badge for an available desktop or host update.
pub const UPDATE: Icon = Icon {
    name: "update",
    view: 16.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.9"/><path d="M8 5v5.2M5.8 8.2 8 10.4l2.2-2.2"/></g>"#,
};

/// Model favorites: outline when off, filled when on.
pub const STAR: Icon = Icon {
    name: "star",
    view: 16.,
    body: r#"<path d="M8 2.4l1.7 3.5 3.8.5-2.8 2.6.7 3.8L8 11l-3.4 1.8.7-3.8-2.8-2.6 3.8-.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>"#,
};
pub const STAR_FILLED: Icon = Icon {
    name: "star-filled",
    view: 16.,
    body: r#"<path d="M8 2.4l1.7 3.5 3.8.5-2.8 2.6.7 3.8L8 11l-3.4 1.8.7-3.8-2.8-2.6 3.8-.5z" fill="currentColor" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>"#,
};

/// The current choice in a picker list.
pub const CHECK: Icon = Icon {
    name: "check",
    view: 16.,
    body: r#"<path d="M3.8 8.4l2.7 2.7 5.7-6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

/// "All" in a picker's section rail.
pub const GRID: Icon = Icon {
    name: "grid",
    view: 16.,
    body: r#"<g fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.8" y="2.8" width="4.2" height="4.2" rx="1"/><rect x="9" y="2.8" width="4.2" height="4.2" rx="1"/><rect x="2.8" y="9" width="4.2" height="4.2" rx="1"/><rect x="9" y="9" width="4.2" height="4.2" rx="1"/></g>"#,
};

/// Microphone for starting Live Voice from the empty composer and unmuted call controls.
pub const MIC: Icon = Icon {
    name: "mic",
    view: 16.0,
    body: r#"<rect x="5.6" y="1.9" width="4.8" height="8" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.5"/>
<path d="M3.4 7.8a4.6 4.6 0 0 0 9.2 0M8 12.4V14.3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

/// Muted microphone for active Live Voice controls.
pub const MIC_OFF: Icon = Icon {
    name: "mic-off",
    view: 16.0,
    body: r#"<rect x="5.6" y="1.9" width="4.8" height="8" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.45"/>
<path d="M3.4 7.8a4.6 4.6 0 0 0 7.7 3.4M8 12.4V14.3M2.4 2.4L13.6 13.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};

/// Handset for starting a Live Voice call.
pub const PHONE: Icon = Icon {
    name: "phone",
    view: 16.0,
    body: r#"<path d="M4.9 2.2l1.4 2.4a.9.9 0 0 1-.2 1.1l-1 .9a8.4 8.4 0 0 0 4.3 4.3l.9-1a.9.9 0 0 1 1.1-.2l2.4 1.4a.9.9 0 0 1 .4 1.1l-.4 1.1a1.6 1.6 0 0 1-1.7 1A10.6 10.6 0 0 1 2.1 4.3a1.6 1.6 0 0 1 1-1.7l1.1-.4a.9.9 0 0 1 .7 0Z" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"/>"#,
};

/// Downward handset for ending a Live Voice call.
pub const PHONE_OFF: Icon = Icon {
    name: "phone-off",
    view: 16.0,
    body: r#"<path d="M2.2 10.1c1.6-1.5 3.6-2.2 5.8-2.2s4.2.7 5.8 2.2a.9.9 0 0 1 .1 1.2l-1 1.2a.9.9 0 0 1-1.2.1l-1.5-1.1a.8.8 0 0 1-.3-.7v-.9a7.6 7.6 0 0 0-3.8 0v.9a.8.8 0 0 1-.3.7l-1.5 1.1a.9.9 0 0 1-1.2-.1l-1-1.2a.9.9 0 0 1 .1-1.2Z" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"/>"#,
};

/// Ascending signal bars for a connected Live Voice call.
pub const VOICE_SIGNAL: Icon = Icon {
    name: "voice-signal",
    view: 16.0,
    body: r#"<path d="M3.5 12.5V9.8M8 12.5V6.6M12.5 12.5V3.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>"#,
};

/// Six-dot drag handle for the movable Live Voice overlay.
pub const GRIP: Icon = Icon {
    name: "grip",
    view: 16.0,
    body: r#"<circle cx="5.7" cy="4.2" r="1.1" fill="currentColor"/><circle cx="10.3" cy="4.2" r="1.1" fill="currentColor"/><circle cx="5.7" cy="8" r="1.1" fill="currentColor"/><circle cx="10.3" cy="8" r="1.1" fill="currentColor"/><circle cx="5.7" cy="11.8" r="1.1" fill="currentColor"/><circle cx="10.3" cy="11.8" r="1.1" fill="currentColor"/>"#,
};
