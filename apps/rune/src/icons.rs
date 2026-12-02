use rune::Icon;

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

/// Bar chart icon for Usage utility navigation.
pub const USAGE: Icon = Icon {
    name: "usage",
    view: 16.0,
    body: r#"<path d="M3.5 12.5V8.5M8 12.5V3.5M12.5 12.5V6.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>"#,
};

/// Sliders icon for Settings utility navigation.
pub const SETTINGS: Icon = Icon {
    name: "settings",
    view: 16.0,
    body: r#"<path d="M2.5 5H6.5M9.5 5H13.5M2.5 11H9.5M12.5 11H13.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/>
<circle cx="8" cy="5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.45"/>
<circle cx="11" cy="11" r="1.6" fill="none" stroke="currentColor" stroke-width="1.45"/>"#,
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

/// Speech bubble for the main conversation.
pub const CHAT: Icon = Icon {
    name: "chat",
    view: 16.0,
    body: r#"<path d="M3 2.8h10a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1H7l-3.2 2.4v-2.4H3a1 1 0 0 1-1-1V3.8a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>"#,
};
